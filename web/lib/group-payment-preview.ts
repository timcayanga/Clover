import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { getSplitBillCurrentUser } from "@/lib/split-bill-access";
import { splitBillRecordInclude } from "@/lib/split-bill-loaders";
import { serializeSplitBillRecord } from "@/lib/split-bill";
import { getUserDisplayName } from "@/lib/user-display-name";
import { personKey } from "../../shared/split-debts";
import {
  paymentPlan,
  groupPaymentShares,
} from "../../shared/group-payment-request";
type Viewer = Awaited<ReturnType<typeof getSplitBillCurrentUser>>;
export async function loadPreview(
  db: Prisma.TransactionClient,
  user: Viewer,
  groupId: string,
) {
  const group = await db.splitBillGroup.findFirst({
    where: {
      id: groupId,
      archivedAt: null,
      OR: [
        { userId: user.id },
        { collaborators: { some: { userId: user.id } } },
        {
          circle: {
            memberships: { some: { userId: user.id, status: "active" } },
          },
        },
      ],
    },
    select: { name: true },
  });
  if (!group) return null;

  const bills = await db.splitBill.findMany({
    where: { groupId, userId: user.id },
    orderBy: { id: "asc" },
    include: {
      ...splitBillRecordInclude,
      transferSettlements: { orderBy: { createdAt: "asc" } },
      paymentRequests: {
        where: { status: { in: ["requested", "payment_reported"] } },
        orderBy: { id: "asc" },
      },
    },
  });
  const viewer = getUserDisplayName(user);
  const profiles = await db.splitBillPaymentProfile.findMany({
    where: {
      userId: user.id,
      OR: [{ personName: null }, { personName: "" }, { personName: viewer }],
    },
    orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      label: true,
      provider: true,
      currency: true,
      isDefault: true,
      accountName: true,
      accountNumber: true,
      routingCode: true,
    },
  });

  const byBill = new Map(bills.map((bill) => [bill.id, bill.paymentRequests]));
  const serialized = bills.map(({ rawPayload, ...bill }) => ({
    ...serializeSplitBillRecord({
      ...bill,
      rawPayload:
        rawPayload &&
        typeof rawPayload === "object" &&
        !Array.isArray(rawPayload)
          ? rawPayload
          : null,
    }),
    recorder: viewer,
  }));
  const active = (id: string, from: string, to: string) =>
    (byBill.get(id) ?? []).filter(
      (row) =>
        row.recipientParticipantId === from && row.payeeParticipantId === to,
    );
  const { shares, hasAdjustedRequests } = groupPaymentShares(
    serialized,
    viewer,
    active,
  );
  const all = groupPaymentShares(serialized, viewer, active, true);
  const bySource = new Map<string, typeof all.shares>();
  for (const share of all.shares) {
    const rows = bySource.get(share.billId) ?? [];
    rows.push(share);
    bySource.set(share.billId, rows);
  }
  const plan = paymentPlan(
    viewer,
    serialized.map((bill) => ({
      title: bill.title,
      total: bill.total,
      currency: bill.currency,
      items: bill.items.map(({ description, amount }) => ({
        description,
        amount,
      })),
      transfers: (bySource.get(bill.id) ?? []).map((x) => ({
        from: x.name,
        to: x.payee,
        currency: x.currency,
        cents: x.totalCents,
      })),
    })),
  );
  const multi = all.shares.some(
    (x) => personKey(x.payee) !== personKey(viewer),
  );
  // Reservations created by a successful attempt do not change the amount due.
  const amounts = shares
    .map(({ billId, currency, from, to, key, name, totalCents }) =>
      JSON.stringify([billId, currency, from, to, key, name, totalCents]),
    )
    .sort();
  const snapshot = createHash("sha256")
    .update(
      JSON.stringify([group.name, amounts, plan, all.hasAdjustedRequests]),
    )
    .digest("hex");

  return {
    plan: multi ? plan : undefined,
    allPlan: plan,
    group,
    viewer,
    shares,
    profiles,
    snapshot,
    hasAdjustedRequests: hasAdjustedRequests || all.hasAdjustedRequests,
  };
}
