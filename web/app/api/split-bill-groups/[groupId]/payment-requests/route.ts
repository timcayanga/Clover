import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSplitBillCurrentUser } from "@/lib/split-bill-access";
import { splitBillRecordInclude } from "@/lib/split-bill-loaders";
import { serializeSplitBillRecord } from "@/lib/split-bill";
import { prisma } from "@/lib/prisma";
import { getUserDisplayName } from "@/lib/user-display-name";
import { paymentOptionBrand } from "@/lib/payment-option-brand";
import { groupPaymentOption, groupPaymentOptionSelect } from "@/lib/group-payment-options";
import { personKey } from "../../../../../../shared/split-debts";
import { groupPaymentRequestPath } from "../../../../../../shared/payment-request-links";
import {
  groupPaymentPeople,
  groupPaymentShares,
  type GroupPaymentMessage,
} from "../../../../../../shared/group-payment-request";

type Viewer = Awaited<ReturnType<typeof getSplitBillCurrentUser>>;
type Params = { params: Promise<{ groupId: string }> };
const bodySchema = z.object({
  snapshot: z.string().length(64),
  people: z.array(z.string().min(1)).min(1),
  methods: z.record(
    z.string().regex(/^[A-Z]{3}$/),
    z.array(z.string().min(1)).min(1).max(30),
  ),
});

class RequestChanged extends Error {}

function isWriteConflict(error: unknown) {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "P2034"
  );
}

async function loadPreview(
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
  const profiles = await db.splitBillPaymentProfile.findMany({
    where: { userId: user.id },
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

  const viewer = getUserDisplayName(user);
  const byBill = new Map(bills.map((bill) => [bill.id, bill.paymentRequests]));
  const { shares, hasAdjustedRequests } = groupPaymentShares(
    bills.map(({ rawPayload, ...bill }) => ({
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
    })),
    viewer,
    (id, from, to) =>
      (byBill.get(id) ?? []).filter(
        (row) =>
          row.recipientParticipantId === from && row.payeeParticipantId === to,
      ),
  );
  // Reservations created by a successful attempt do not change the amount due.
  const amounts = shares
    .map(({ billId, currency, from, to, key, name, totalCents }) =>
      JSON.stringify([billId, currency, from, to, key, name, totalCents]),
    )
    .sort();
  const snapshot = createHash("sha256")
    .update(JSON.stringify([group.name, amounts]))
    .digest("hex");

  return { group, viewer, shares, profiles, snapshot, hasAdjustedRequests };
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const user = await getSplitBillCurrentUser();
    const { groupId } = await params;
    const preview = await loadPreview(prisma, user, groupId);
    if (!preview)
      return NextResponse.json({ error: "Group not found." }, { status: 404 });
    const people = groupPaymentPeople(preview.shares);
    const contacts = people.length ? await prisma.splitBillPerson.findMany({
      where: { userId: user.id, avatarUrl: { not: null } },
      select: { name: true, displayName: true, avatarUrl: true },
    }) : [];
    const avatarByName = new Map(contacts.filter(({ avatarUrl }) =>
      avatarUrl && /^data:image\/(?:jpeg|png|webp);base64,/i.test(avatarUrl),
    ).map((contact) => [personKey(contact.displayName || contact.name), contact.avatarUrl]));
    return NextResponse.json(
      {
        snapshot: preview.snapshot,
        people: people.map((person) => ({ ...person, avatarUrl: avatarByName.get(person.key) ?? null })),
        profiles: preview.profiles.map(
          ({ id, label, provider, currency, isDefault }) => ({
            id,
            label,
            provider,
            currency,
            isDefault,
            ...paymentOptionBrand(provider, label),
          }),
        ),
        hasAdjustedRequests: preview.hasAdjustedRequests,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Unable to load group payment balances." },
      { status: 400 },
    );
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const user = await getSplitBillCurrentUser();
    const { groupId } = await params;
    const input = bodySchema.parse(await request.json());
    const prepare = () =>
      prisma.$transaction(
        async (tx) => {
          // Individual requests acquire the same bill lock before reserving a share.
          // One ordering lets overlapping group requests retry without deadlocks.
          await tx.$queryRaw`SELECT id FROM "SplitBill" WHERE "groupId" = ${groupId} AND "userId" = ${user.id} ORDER BY id FOR UPDATE`;
          const preview = await loadPreview(tx, user, groupId);
          if (!preview) return null;
          if (input.snapshot !== preview.snapshot) throw new RequestChanged();

          const selected = new Set(input.people);
          const shares = preview.shares.filter((share) =>
            selected.has(share.key),
          );
          const people = groupPaymentPeople(shares);
          if (people.length !== selected.size) throw new RequestChanged();

          const currencies = new Set(shares.map((share) => share.currency));
          const bankDetails = new Set<string>();
          const methods = new Map<
            string,
            {
              paymentProfileId: string;
              additionalProfileIds: string[];
              updateIds: string[];
            }
          >();
          for (const currency of currencies) {
            const ids = [...new Set(input.methods[currency] ?? [])].sort();
            const profiles = preview.profiles.filter(
              (profile) =>
                ids.includes(profile.id) && profile.currency === currency,
            );
            const [paymentProfileId, ...additionalProfileIds] = ids;
            if (!paymentProfileId || profiles.length !== ids.length)
              throw new Error(`Choose saved payment options in ${currency}.`);
            methods.set(currency, {
              paymentProfileId,
              additionalProfileIds,
              updateIds: [],
            });
            for (const profile of profiles) {
              bankDetails.add(
                [
                  currencies.size > 1 ? currency : null,
                  profile.provider,
                  profile.accountName,
                  profile.accountNumber,
                  profile.routingCode,
                ]
                  .filter(Boolean)
                  .join(" · "),
              );
            }
          }

          const links = new Map<string, string[]>();
          const requestsByPerson = new Map<string, string[]>();
          const newRequests: Prisma.SplitBillPaymentRequestCreateManyInput[] =
            [];
          for (const share of shares) {
            const paymentOptions = methods.get(share.currency);
            if (!paymentOptions)
              throw new Error(
                `Choose saved payment options in ${share.currency}.`,
              );
            const { paymentProfileId, additionalProfileIds } = paymentOptions;
            const paths = links.get(share.key) ?? [];
            const requestIds = requestsByPerson.get(share.key) ?? [];
            requestsByPerson.set(share.key, requestIds);
            for (const existing of share.reusable) {
              if (
                existing.paymentProfileId !== paymentProfileId ||
                JSON.stringify(existing.additionalProfileIds) !==
                  JSON.stringify(additionalProfileIds)
              ) {
                paymentOptions.updateIds.push(existing.id);
              }
              paths.push(`/split-bill/request/${existing.shareToken}`);
              requestIds.push(existing.id);
            }

            if (share.newCents > 0) {
              const amount = (share.newCents / 100).toFixed(2);
              const shareToken = randomUUID().replaceAll("-", "");
              const id = randomUUID();
              requestIds.push(id);
              newRequests.push({
                id,
                billId: share.billId,
                recipientParticipantId: share.from,
                payeeParticipantId: share.to,
                recipientName: share.name,
                payeeName: preview.viewer,
                amount,
                currency: share.currency,
                billAmount: amount,
                billCurrency: share.currency,
                paymentProfileId,
                additionalProfileIds,
                shareToken,
              });
              paths.push(`/split-bill/request/${shareToken}`);
            }
            links.set(share.key, paths);
          }

          for (const { updateIds, ...paymentOptions } of methods.values()) {
            if (updateIds.length) {
              await tx.splitBillPaymentRequest.updateMany({
                where: { id: { in: updateIds }, status: "requested" },
                data: paymentOptions,
              });
            }
          }
          if (newRequests.length)
            await tx.splitBillPaymentRequest.createMany({ data: newRequests });

          const paymentProfileIds = [...currencies].flatMap((currency) => input.methods[currency]);
          const orderedProfileIds = [...new Set(paymentProfileIds)].sort();
          const audience = people.map(({ key, name }) => ({ name, requestIds: (requestsByPerson.get(key) ?? []).sort() }));
          const scopeKey = createHash("sha256")
            .update(JSON.stringify([groupId, user.id, audience, orderedProfileIds]))
            .digest("hex");
          const shareLink = await tx.splitBillGroupPaymentShare.upsert({
            where: { scopeKey },
            create: {
              scopeKey, groupId, userId: user.id, audience,
              paymentProfileIds: orderedProfileIds,
              token: `group_${randomUUID().replaceAll("-", "")}`,
            },
            update: {},
            select: { token: true },
          });
          return {
            group: preview.group.name,
            people,
            bankDetails: [...bankDetails],
            groupPath: groupPaymentRequestPath(shareLink.token),
            profileIds: orderedProfileIds,
            links: people.map(({ key, name }) => ({
              person: name,
              paths: links.get(key) ?? [],
            })),
          };
        },
        { isolationLevel: "Serializable", timeout: 15_000 },
      );

    const result = await prepare().catch((error: unknown) => {
      if (isWriteConflict(error)) return prepare();
      throw error;
    });
    if (!result)
      return NextResponse.json({ error: "Group not found." }, { status: 404 });
    const { profileIds, ...message } = result;
    const profiles = await prisma.splitBillPaymentProfile.findMany({
      where: { id: { in: profileIds }, userId: user.id },
      orderBy: [{ currency: "asc" }, { isDefault: "desc" }, { label: "asc" }],
      select: groupPaymentOptionSelect,
    });
    const response: GroupPaymentMessage = {
      ...message,
      paymentOptions: await Promise.all(profiles.map(groupPaymentOption)),
    };
    return NextResponse.json(response, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof RequestChanged || isWriteConflict(error))
      return NextResponse.json(
        {
          error: "Group balances changed. Reload the amounts before sharing.",
          code: "refresh_group_payment",
        },
        { status: 409 },
      );
    return NextResponse.json(
      {
        error:
          error instanceof z.ZodError
            ? "Choose the people and payment options to include."
            : error instanceof Error &&
                error.message.startsWith("Choose saved payment options")
              ? error.message
              : "Unable to prepare the group payment request. Try again.",
      },
      { status: 400 },
    );
  }
}
