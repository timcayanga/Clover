import {loadPreview} from "@/lib/group-payment-preview";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { groupPaymentOption, groupPaymentOptionSelect } from "@/lib/group-payment-options";
import { prisma } from "@/lib/prisma";
import { isSplitBillResolved } from "@/lib/split-bill-resolution";
import { requestPlan, groupPaymentPersonAnchor, type GroupPaymentBreakdown } from "../../../../../shared/group-payment-request";
import { GROUP_PAYMENT_TOKEN } from "../../../../../shared/payment-request-links";

type Context = { params: Promise<{ token: string }> };
const audienceSchema = z.array(z.object({ name: z.string(), planSnapshot:z.string().optional(), original:z.boolean().optional(), requestIds: z.array(z.string()) }));
const reportSchema = z.object({ person: z.string().regex(/^person-[1-9]\d{0,5}$/) });

function respond(payload: unknown, status = 200) {
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function loadShare(db: Prisma.TransactionClient, token: string) {
  if (!GROUP_PAYMENT_TOKEN.test(token)) return null;
  const share = await db.splitBillGroupPaymentShare.findUnique({
    where: { token },
    include: { group: { select: { name: true, archivedAt: true } } },
  });
  if (!share || share.group.archivedAt) return null;
  const parsed = audienceSchema.safeParse(share.audience);
  return parsed.success ? { ...share, audience: parsed.data } : null;
}

export async function GET(_request: Request, { params }: Context) {
  const { token } = await params;
  const share = await loadShare(prisma, token);
  if (!share) return respond({ error: "Group payment request unavailable." }, 404);
  const snapshot = share.audience[0]?.planSnapshot;
  if (snapshot) {
    const owner = await prisma.user.findUnique({where:{id:share.userId}});
    const current = owner && await loadPreview(prisma,owner,share.groupId);
    if (!current?.allPlan || current.snapshot !== snapshot || current.hasAdjustedRequests)
      return respond({error:"Balances changed. Ask for a new group link."},410);
    const options = await prisma.splitBillPaymentProfile.findMany({
      where:{userId:share.userId,id:{in:current.profiles.filter(p=>share.paymentProfileIds.includes(p.id)).map(p=>p.id)}},select:groupPaymentOptionSelect
    });
    return respond({group:share.group.name,plan:requestPlan(current.allPlan,share.audience[0].original),people:[],paymentOptions:await Promise.all(options.map(groupPaymentOption))});
  }
  const [requests, profiles] = await Promise.all([
    prisma.splitBillPaymentRequest.findMany({
      where: {
        id: { in: share.audience.flatMap(({ requestIds }) => requestIds) },
        bill: { groupId: share.groupId, userId: share.userId },
      },
      select: {
        id: true, billId: true, recipientParticipantId: true, amount: true, currency: true, status: true,
        bill: {
          select: {
            title: true, rawPayload: true,
            items: {
              select: { description: true, amount: true, participants: { select: { participantId: true } } },
              orderBy: { sortOrder: "asc" },
            },
          },
        },
      },
    }),
    prisma.splitBillPaymentProfile.findMany({
      where: { id: { in: share.paymentProfileIds }, userId: share.userId },
      select: groupPaymentOptionSelect,
      orderBy: [{ currency: "asc" }, { isDefault: "desc" }, { label: "asc" }],
    }),
  ]);
  const requestsById = new Map(requests.map((entry) => [entry.id, entry]));
  const billKeys = new Map<string, string>();
  const people = share.audience.flatMap(({ name, requestIds }, index) => {
    const bills = requestIds.flatMap((id) => {
      const entry = requestsById.get(id);
      if (!entry) return [];
      const billKey = billKeys.get(entry.billId) ?? String(billKeys.size + 1);
      billKeys.set(entry.billId, billKey);
      return [{
        billKey,
        title: entry.bill.title,
        amount: entry.amount.toString(),
        currency: entry.currency,
        status: isSplitBillResolved(entry.bill.rawPayload) && entry.status === "requested" ? "resolved" : entry.status,
        items: entry.bill.items
          .filter(({ participants }) => participants.length === 0 || participants.some(({ participantId }) => participantId === entry.recipientParticipantId))
          .map(({ description, amount }) => ({ description, amount: amount.toString() })),
      }];
    });
    return bills.length ? [{ name, anchor: groupPaymentPersonAnchor(index), bills }] : [];
  });
  if (!people.length) return respond({ error: "Group payment request unavailable." }, 404);
  const data: GroupPaymentBreakdown = {
    group: share.group.name,
    people,
    paymentOptions: people.some(({ bills }) => bills.some(({ status }) => status === "requested"))
      ? await Promise.all(profiles.map(groupPaymentOption))
      : [],
  };
  return respond(data);
}

export async function POST(request: Request, { params }: Context) {
  const { token } = await params;
  const parsed = reportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return respond({ error: "Choose your name to report payment." }, 400);

  const result = await prisma.$transaction(async (tx) => {
    const share = await loadShare(tx, token);
    const index = Number(parsed.data.person.slice("person-".length)) - 1;
    const person = share?.audience[index];
    if (!share || !person || person.planSnapshot) return "missing";

    // Serialize with other Split Bills writes and re-read bill resolution once locked.
    await tx.$queryRaw`SELECT id FROM "SplitBill" WHERE "groupId" = ${share.groupId} AND "userId" = ${share.userId} ORDER BY id FOR UPDATE`;
    const requests = await tx.splitBillPaymentRequest.findMany({
      where: { id: { in: person.requestIds }, bill: { groupId: share.groupId, userId: share.userId } },
      select: { id: true, status: true, bill: { select: { rawPayload: true } } },
    });
    const openIds = requests.filter((entry) => entry.status === "requested" && !isSplitBillResolved(entry.bill.rawPayload)).map(({ id }) => id);
    if (openIds.length) {
      const { count } = await tx.splitBillPaymentRequest.updateMany({
        where: { id: { in: openIds }, status: "requested" },
        data: { status: "payment_reported", paymentReportedAt: new Date() },
      });
      if (count) return "reported";
    }
    return requests.some(({ status }) => status === "payment_reported" || status === "paid") ? "reported" : "closed";
  });
  if (result === "missing") return respond({ error: "Group payment request unavailable." }, 404);
  if (result === "closed") return respond({ error: "There are no open requests to report for this person." }, 409);
  return respond({ ok: true });
}
