import {checkedSplit} from "../../../../shared/conversational-split";
import {receiptCreditsMatch} from "../../../../shared/split-bill-experience";
import {mergeSplitBillItemSplitMetadata} from "@/lib/split-bill";
import { normalizeRegionalPreferences } from "@/lib/regional-preferences";
import {displayRates} from "@/lib/display-rates";
import {directoryPersonBalances} from "@/lib/split-bill-balance-summary";
import { transactionMerchantLogo } from "@/lib/transaction-merchant-logo";
import { upsertSplitBillPeopleFromNames } from "@/lib/split-bill-people";
import { invalidateWorkspaceSummaryCache, invalidateUserSummaryCache } from "@/lib/workspace-summary-cache";
import { suggestBillCategory } from "../../../../shared/split-bill-experience";
import { createDirectBillExpense } from "@/lib/split-bill-direct-expense";
import { splitBillReadSurface, type SplitBillReadErrorCode } from "../../../../shared/split-bill-read";
import { homePendingSplitBills } from "../../../../shared/home-split-bills";
import { splitBillBalanceSummary } from "@/lib/split-bill-balance-summary";
import { loadSplitBillWorkspaceData } from "@/lib/split-bill-loaders";
import { getUserDisplayName } from "@/lib/user-display-name";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSplitBillCurrentUser } from "@/lib/split-bill-access";
import { assertTrustedRequestOrigin, assertContentLengthWithin } from "@/lib/request-security";
import { getMobileRequestContext } from "@/lib/mobile-request-context";
import { resolveReceiptAccountHintToAccount } from "@/lib/receipt-account-resolution";
import {
  appendSplitBillActivity,
  serializeSplitBillRecord,
  splitBillGroupMemberOrderBy,
  splitBillItemOrderBy,
} from "@/lib/split-bill";
import { loadSplitBillTransferSettlementsForBill, loadSplitBillTransferSettlementsForBills } from "@/lib/split-bill-transfer-settlements";

export const dynamic = "force-dynamic";

const participantSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1),
});

const itemSchema = z.object({
  id: z.string().optional(),
  description: z.string().trim().min(1),
  amount: z.union([z.string(), z.number()]),
  splitMethod: z.enum(["equal", "exact", "percentage", "shares"]).optional(),
  allocations: z.array(z.object({ participantId: z.string(), value: z.string() })).optional(),
  participantIds: z.array(z.string()).default([]),
});

const paymentSchema = z.object({
  id: z.string().optional(),
  participantId: z.string().min(1),
  amount: z.union([z.string(), z.number()]),
  note: z.string().trim().nullable().optional(),
});

const billSchema = z.object({
  guidedSplit:z.boolean().optional(),
  creditEvidence:z.object({discount:z.string().nullish(),discountParts:z.array(z.string()).optional()}).optional(),
  expense: z.object({ workspaceId:z.string().min(1).max(128), attemptId:z.string().uuid(), splitOnly:z.boolean().optional(), accountId:z.string().nullable().optional(), categoryId:z.string().nullable().optional() }).optional(),
  title: z.string().trim().min(1),
  note: z.string().trim().nullable().optional(),
  billDate: z.string().min(1),
  currency: z.string().trim().min(1).default("PHP"),
  sourceType: z.enum(["manual", "receipt"]).default("manual"),
  transactionId: z.string().nullable().optional(),
  merchantName: z.string().trim().nullable().optional(),
  receiptFileName: z.string().trim().nullable().optional(),
  receiptMimeType: z.string().trim().nullable().optional(),
  receiptStorageKey: z.string().trim().nullable().optional(),
  receiptText: z.string().nullable().optional(),
  receiptConfidence: z.number().int().min(0).max(100).optional().default(0),
  subtotal: z.union([z.string(), z.number(), z.null()]).optional(),
  tax: z.union([z.string(), z.number(), z.null()]).optional(),
  tip: z.union([z.string(), z.number(), z.null()]).optional(),
  discount: z.union([z.string(), z.number(), z.null()]).optional(),
  total: z.union([z.string(), z.number(), z.null()]).optional(),
  groupId: z.string().nullable().optional(),
  circleId: z.string().min(1).max(128).optional(),
  rawPayload: z.record(z.string(), z.unknown()).nullable().optional(),
  participants: z.array(participantSchema).default([]),
  items: z.array(itemSchema).default([]),
  payments: z.array(paymentSchema).default([]),
});

const normalizeOptionalString = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const normalizeOptionalDecimal = (value: string | number | null | undefined) => {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue.toFixed(2) : null;
};

const resolveReceiptAccountResolution = async (
  userId: string,
  rawPayload: Record<string, unknown> | null | undefined
) => {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return rawPayload ?? null;
  }

  const receiptAccountMatch = rawPayload.receiptAccountMatch;
  if (!receiptAccountMatch || typeof receiptAccountMatch !== "object" || Array.isArray(receiptAccountMatch)) {
    return rawPayload;
  }

  const receiptAccountMatchRecord = receiptAccountMatch as Record<string, unknown>;
  const accountName = typeof receiptAccountMatchRecord.accountName === "string" ? receiptAccountMatchRecord.accountName : null;
  const accountLast4 = typeof receiptAccountMatchRecord.accountLast4 === "string" ? receiptAccountMatchRecord.accountLast4 : null;
  const confidence = typeof receiptAccountMatchRecord.confidence === "number" ? receiptAccountMatchRecord.confidence : 0;
  const reason = typeof receiptAccountMatchRecord.reason === "string" ? receiptAccountMatchRecord.reason : null;

  if (!accountName && !accountLast4) {
    return rawPayload;
  }

  const workspaces = await prisma.workspace.findMany({
    where: { userId },
    select: { id: true },
  });

  if (workspaces.length !== 1) {
    return rawPayload;
  }

  const workspace = workspaces[0];
  if (!workspace) {
    return rawPayload;
  }

  const accounts = await prisma.account.findMany({
    where: { workspaceId: workspace.id },
    select: {
      id: true,
      name: true,
      institution: true,
      accountNumber: true,
      type: true,
      currency: true,
    },
  });

  const resolution = resolveReceiptAccountHintToAccount(
    {
      accountName,
      accountLast4,
      confidence,
      reason,
    },
    accounts
  );

  if (!resolution) {
    return rawPayload;
  }

  return {
    ...rawPayload,
    receiptAccountResolution: resolution,
  };
};

const resolveLinkedTransactionId = async (userId: string, transactionId: string | null | undefined, existingBillId?: string) => {
  const normalizedTransactionId = transactionId?.trim() || null;
  if (!normalizedTransactionId) {
    return null;
  }

  const transaction = await prisma.transaction.findFirst({
    where: {
      id: normalizedTransactionId,
      deletedAt: null,
      isExcluded: false,
    },
    select: {
      id: true,
      workspaceId: true,
    },
  });

  if (!transaction) {
    throw new Error("Linked transaction not found.");
  }

  const workspace = await prisma.workspace.findFirst({
    where: {
      id: transaction.workspaceId,
      userId,
    },
    select: { id: true },
  });

  if (!workspace) {
    throw new Error("Linked transaction does not belong to this Clover account.");
  }

  const existingLink = await prisma.splitBill.findFirst({
    where: {
      transactionId: normalizedTransactionId,
      ...(existingBillId ? { id: { not: existingBillId } } : {}),
    },
    select: { id: true },
  });

  if (existingLink) {
    throw new Error("That transaction is already linked to a split bill.");
  }

  return normalizedTransactionId;
};

const getBillInclude = {
  transaction: {
    select: {
      id: true,
      merchantRaw: true, category: { select: { name: true } },
      merchantClean: true,
      date: true,
      amount: true,
      currency: true,
      account: {
        select: {
          name: true,
        },
      },
    },
  },
  group: {
    include: {
      members: {
        orderBy: splitBillGroupMemberOrderBy,
      },
    },
  },
  participants: true,
  items: {
    include: {
      participants: true,
    },
    orderBy: splitBillItemOrderBy,
  },
  payments: true,
};

const buildBillPayload = async (userId: string, input: z.infer<typeof billSchema>, existingBillId?: string) => {
  const groupId = normalizeOptionalString(input.groupId ?? null);
  const transactionId = await resolveLinkedTransactionId(userId, input.transactionId ?? null, existingBillId);
  const groupMembers = groupId
    ? await prisma.splitBillGroup.findFirst({
        where: {
          id: groupId,
          OR: [
            { userId },
            { collaborators: { some: { userId } } },
            {
              circle: {
                memberships: {
                  some: {
                    userId,
                    status: "active",
                    role: { in: ["organizer", "member"] },
                  },
                },
              },
            },
          ],
        },
        select: {
          id: true,
          members: {
            orderBy: splitBillGroupMemberOrderBy,
            select: {
              name: true,
            },
          },
        },
      })
    : null;
  if (groupId) {
    if (!groupMembers) {
      throw new Error("Selected group does not belong to this Clover account.");
    }
  }

  const participantEntries = input.participants.map((participant) => ({
    sourceId: participant.id?.trim() || randomUUID(),
    name: participant.name.trim(),
  }));

  if (groupMembers && !input.circleId) {
    const existingNames = new Set(participantEntries.map((participant) => participant.name.trim().toLowerCase()));
    for (const member of groupMembers.members) {
      const memberName = member.name.trim();
      if (!memberName || existingNames.has(memberName.toLowerCase())) {
        continue;
      }
      participantEntries.push({
        sourceId: randomUUID(),
        name: memberName,
      });
      existingNames.add(memberName.toLowerCase());
    }
  }

  if (participantEntries.length === 0) {
    throw new Error("Add at least one person to split the bill.");
  }

  const participantIdMap = new Map(participantEntries.map((entry) => [entry.sourceId, entry.sourceId]));
  const participantIds = participantEntries.map((entry) => entry.sourceId);

  const itemEntries = input.items.length > 0 ? input.items : input.expense?.splitOnly && !input.total ? [] : [{ description: "Total", amount: input.total ?? "0", participantIds: [] }];
  const normalizedItems = itemEntries.map((item, index) => {
    const itemId = item.id?.trim() || randomUUID();
    const itemParticipantIds = item.participantIds.length > 0 ? item.participantIds.filter((participantId) => participantIdMap.has(participantId)) : participantIds;

    return {
      sourceId: itemId,
      description: item.description.trim(),
      amount: normalizeOptionalDecimal(item.amount) ?? "0.00",
      participantIds: itemParticipantIds.length > 0 ? itemParticipantIds : participantIds,
      sortOrder: index,
    };
  });

  if (input.guidedSplit) {
    if (
      existingBillId ||
      !input.expense ||
      input.transactionId ||
      ![input.tax, input.tip, input.discount].every((v) => !Number(v))
    )
      throw Error("Check this new split before saving.");
    const rows = input.items.map((i, index) => ({
      ...i,
      id: normalizedItems[index].sourceId,
      amount: String(i.amount),
    }));
    if (new Set(rows.map((i) => i.id)).size !== rows.length) throw Error("Duplicate bill item.");
    const people = participantEntries.map((p) => ({ id: p.sourceId, name: p.name }));
    const plan = checkedSplit(people, rows, String(input.total));
    if (
      rows.some((i) => Number(i.amount) < 0) &&
      (input.sourceType !== "receipt" ||
        !input.receiptStorageKey ||
        !receiptCreditsMatch(
          rows,
          input.creditEvidence?.discount,
          input.creditEvidence?.discountParts,
          input.receiptText,
        ))
    )
      throw Error("Check the printed discount.");
    if (
      input.payments.length &&
      (input.payments.some(
        (p) =>
          !participantIds.includes(p.participantId) || !/^\d+(?:\.\d{1,2})?$/.test(String(p.amount)),
      ) ||
        input.payments.reduce((s, p) => s + Math.round(Number(p.amount) * 100), 0) !==
          Math.round(Number(input.total) * 100))
    )
      throw Error("Match payments to the bill total.");
    input.rawPayload = mergeSplitBillItemSplitMetadata(
      { ...input.rawPayload, guidedSplit: true, userItemAllocations: true },
      plan.items,
    );
  }
  const normalizedPayments = input.payments.map((payment) => {
    const participantId = payment.participantId.trim();
    if (!participantIdMap.has(participantId)) {
      throw new Error("Every payment must be assigned to a listed person.");
    }

    return {
      sourceId: payment.id?.trim() || randomUUID(),
      participantId,
      amount: normalizeOptionalDecimal(payment.amount) ?? "0.00",
      note: normalizeOptionalString(payment.note ?? null),
    };
  });
  const resolvedRawPayload = await resolveReceiptAccountResolution(userId, input.rawPayload ?? null);
  const requestedReceiptStorageKey = normalizeOptionalString(input.receiptStorageKey ?? null);
  const existingReceiptStorageKey = existingBillId
    ? (
        await prisma.splitBill.findFirst({
          where: { id: existingBillId, userId },
          select: { receiptStorageKey: true },
        })
      )?.receiptStorageKey ?? null
    : null;
  const receiptStorageKey = requestedReceiptStorageKey?.startsWith(`split-bill-receipts/${userId}/`)
    ? requestedReceiptStorageKey
    : existingReceiptStorageKey;
  const rawPayloadWithActivity = appendSplitBillActivity(
    resolvedRawPayload,
    existingBillId ? "edited" : "created",
    existingBillId ? `Edited ${input.title.trim()}` : `Created ${input.title.trim()}`
  );

    return {
    groupId,
    transactionId,
    participants: participantEntries,
    items: normalizedItems,
    payments: normalizedPayments,
    billData: {
      title: input.title.trim(),
      note: normalizeOptionalString(input.note ?? null),
      billDate: new Date(input.billDate),
      currency: input.currency.trim().toUpperCase(),
      sourceType: input.sourceType,
      merchantName: normalizeOptionalString(input.merchantName ?? null),
      receiptFileName: normalizeOptionalString(input.receiptFileName ?? null),
      receiptMimeType: normalizeOptionalString(input.receiptMimeType ?? null),
      receiptStorageKey,
      receiptText: normalizeOptionalString(input.receiptText ?? null),
      receiptConfidence: input.receiptConfidence ?? 0,
      subtotal: normalizeOptionalDecimal(input.subtotal ?? null),
      tax: normalizeOptionalDecimal(input.tax ?? null),
      tip: normalizeOptionalDecimal(input.tip ?? null),
      discount: normalizeOptionalDecimal(input.discount ?? null),
      total: normalizeOptionalDecimal(input.total ?? null),
      rawPayload: rawPayloadWithActivity,
    } as Omit<Prisma.SplitBillUncheckedCreateInput, "userId">,
  };
};

const persistSplitBill = async (
  userId: string,
  input: z.infer<typeof billSchema>,
  mode: "create" | "update",
  billId?: string,
  bulkSourceIds?: string[],
) => {
  const payload = await buildBillPayload(userId, input, billId);

  return prisma.$transaction(async (tx) => {
    if(mode === "create" && input.expense){
      if(input.expense.splitOnly && input.circleId) throw Error("Circle expenses cannot be standalone.");
      if(input.expense.splitOnly && !await tx.workspace.findFirst({where:{id:input.expense.workspaceId,userId},select:{id:true}})) throw Error("Choose an available Profile.");
      if(input.transactionId)throw Error("An existing transaction cannot also create a new expense.");
      const key=`direct-bill:${userId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      // Keep the lookup inside the same per-user lock. A literal JSON key
      // lets PostgreSQL use the expression index even with a generic plan.
      const [existing] = await tx.$queryRaw<{id:string}[]>`
        SELECT id FROM "SplitBill"
        WHERE "userId" = ${userId}
          AND ("rawPayload" -> 'directEntryAttemptId') = to_jsonb(${input.expense.attemptId}::text)
        LIMIT 1
      `;
      const prior = existing ? await tx.splitBill.findFirstOrThrow({
        where: {id:existing.id, userId, rawPayload:{path:["directEntryAttemptId"],equals:input.expense.attemptId}},
        include:getBillInclude,
      }) : null;
      if(prior){if((prior.rawPayload as Record<string,unknown>|null)?.directEntryWorkspaceId!==input.expense.workspaceId)throw Error("This save attempt belongs to another Profile.");return prior;}
      if (input.expense.splitOnly) {
        const { workspaceId, accountId, categoryId } = input.expense;
        const suggested = suggestBillCategory(input.title, payload.items.map(item => item.description))?.name || "Other";
        const [account, category] = await Promise.all([
          tx.account.findFirst({where:{workspaceId, currency:input.currency, ...(accountId ? {id:accountId,type:{not:"investment"}} : {type:"cash"})}, orderBy:{createdAt:"asc"}, select:{id:true,name:true}}),
          tx.category.findFirst({where:{workspaceId,isArchived:false,...(categoryId ? {id:categoryId} : {name:{equals:suggested,mode:"insensitive"}})},select:{id:true,name:true}}),
        ]);
        if (accountId && !account) throw Error("Choose an account in this Profile and currency.");
        if (categoryId && !category) throw Error("Choose a category in this Profile.");
        payload.billData.rawPayload = {...(payload.billData.rawPayload as object), accountId:account?.id ?? null, accountName:account?.name ?? "Cash", categoryId:category?.id ?? null, categoryName:category?.name ?? suggested};
      }
      payload.billData.rawPayload={...(payload.billData.rawPayload as object),directEntryAttemptId:input.expense.attemptId,directEntryWorkspaceId:input.expense.workspaceId};
    }
    if (input.circleId) {
      const circle = await tx.circle.findFirst({
        where: { id: input.circleId, archivedAt: null, memberships: { some: { userId, status: "active", role: { in: ["organizer", "member"] } } } },
        select: { ownerUserId:true, name:true, avatarUrl:true, splitBillGroup: {select: {id: true}}, memberships: {where: {status: {in: ["active", "invited"]}}, select: {displayName: true}} },
      });
      if (!input.expense || !circle || (input.groupId && circle.splitBillGroup?.id !== input.groupId)) throw Error("Choose an available Circle for this expense.");
      const allowed = new Set(circle.memberships.map(member => member.displayName.trim()));
      if (!payload.participants.length || payload.participants.some(person => !allowed.has(person.name))) throw Error("Choose people from this Circle.");
      const group = circle.splitBillGroup ?? await tx.splitBillGroup.upsert({
        where:{circleId:input.circleId}, update:{},
        create:{circleId:input.circleId,userId:circle.ownerUserId,name:circle.name,avatarUrl:circle.avatarUrl,
          members:{create:[...allowed].map((name,sortOrder)=>({name,sortOrder}))}},
        select:{id:true},
      });
      payload.groupId = group.id;
    }
    const sourceIds = bulkSourceIds ?? (payload.transactionId ? [payload.transactionId] : []);
    if (mode === "create" && sourceIds.length) {
      const lockKey = `split-bulk:${userId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const conflicts = await tx.splitBill.findFirst({
        where: { userId, OR: [
          { transactionId: { in: sourceIds } },
          ...sourceIds.map(id => ({ rawPayload: { path: ["bulkSourceTransactionIds"], array_contains: [id] } })),
        ] },
        select: { id: true },
      });
      if (conflicts) throw new Error("One or more expenses are already in a Split Bill.");
    }
    if (mode === "update") {
      if (!billId) {
        throw new Error("Bill id is required.");
      }

      const existing = await tx.splitBill.findFirst({
        where: { id: billId, userId },
        select: { id: true },
      });

      if (!existing) {
        throw new Error("Bill not found.");
      }

      await tx.splitBill.update({
        where: { id: billId },
        data: {
          ...payload.billData,
          groupId: payload.groupId,
          transactionId: payload.transactionId,
        } as Prisma.SplitBillUncheckedUpdateInput,
      });

      await tx.splitBillItemParticipant.deleteMany({
        where: {
          item: {
            billId,
          },
        },
      });
      await tx.splitBillPayment.deleteMany({
        where: { billId },
      });
      await tx.splitBillItem.deleteMany({
        where: { billId },
      });
      await tx.splitBillParticipant.deleteMany({
        where: { billId },
      });

    }

    const bill = mode === "create"
      ? await tx.splitBill.create({
          // The complete row is fetched after inserting its children. Avoid
          // sending the OCR transcript and raw payload back from Postgres twice.
          select: { id: true, title: true, billDate: true, currency: true, total: true, note: true },
          data: {
            userId,
            groupId: payload.groupId,
            transactionId: payload.transactionId,
            ...payload.billData,
          },
        })
      : await tx.splitBill.findUniqueOrThrow({
          where: { id: billId as string },
        });

    if (mode === "create") {
      await tx.splitBillParticipant.createMany({
        data: payload.participants.map((participant) => ({
          id: participant.sourceId,
          billId: bill.id,
          name: participant.name,
        })),
      });

      await tx.splitBillItem.createMany({
        data: payload.items.map((item) => ({
          id: item.sourceId,
          billId: bill.id,
          description: item.description,
          amount: item.amount,
          sortOrder: item.sortOrder,
        })),
      });

      await tx.splitBillPayment.createMany({
        data: payload.payments.map((payment) => ({
          id: payment.sourceId,
          billId: bill.id,
          participantId: payment.participantId,
          amount: payment.amount,
          note: payment.note,
        })),
      });

      await tx.splitBillItemParticipant.createMany({
        data: payload.items.flatMap((item) =>
          item.participantIds.map((participantId) => ({
            itemId: item.sourceId,
            participantId,
          }))
        ),
      });
    } else if (billId) {
      await tx.splitBillParticipant.createMany({
        data: payload.participants.map((participant) => ({
          id: participant.sourceId,
          billId,
          name: participant.name,
        })),
      });

      await tx.splitBillItem.createMany({
        data: payload.items.map((item) => ({
          id: item.sourceId,
          billId,
          description: item.description,
          amount: item.amount,
          sortOrder: item.sortOrder,
        })),
      });

      await tx.splitBillPayment.createMany({
        data: payload.payments.map((payment) => ({
          id: payment.sourceId,
          billId,
          participantId: payment.participantId,
          amount: payment.amount,
          note: payment.note,
        })),
      });

      await tx.splitBillItemParticipant.createMany({
        data: payload.items.flatMap((item) =>
          item.participantIds.map((participantId) => ({
            itemId: item.sourceId,
            participantId,
          }))
        ),
      });
    }

    await upsertSplitBillPeopleFromNames(tx, userId, payload.participants.map(person => person.name));
    if (mode === "create" && input.expense && !input.expense.splitOnly)
      await createDirectBillExpense(
        tx,
        userId,
        bill,
        input.expense,
        payload.items.map((i) => ({ description: i.description, amount: String(i.amount) })),
        input.circleId ? 1 : 2,
        input.guidedSplit === true,
      );
    return tx.splitBill.findUniqueOrThrow({
      where: { id: bill.id },
      include: getBillInclude,
    });
  });
};

export async function GET(request: Request) {
  const native = getMobileRequestContext()?.request === request;
  const query = new URL(request.url).searchParams;
  const surface = splitBillReadSurface(query);
  let code: SplitBillReadErrorCode = "split_bills_user_context_failed";
  try {
    const user = await getSplitBillCurrentUser();
    if (native && query.has("receiptAttempt")) {
      const attempt = z.string().uuid().safeParse(query.get("receiptAttempt"));
      const workspaceId = query.get("workspaceId");
      if (!attempt.success || !workspaceId) return NextResponse.json({error:"Invalid receipt lookup."},{status:400});
      const [existing] = await prisma.$queryRaw<{id:string}[]>`
        SELECT id FROM "SplitBill"
        WHERE "userId" = ${user.id} AND "sourceType" = 'receipt'
          AND ("rawPayload" -> 'directEntryAttemptId') = to_jsonb(${attempt.data}::text)
          AND ("rawPayload" -> 'directEntryWorkspaceId') = to_jsonb(${workspaceId}::text)
        LIMIT 1
      `;
      const bill = existing ? await prisma.splitBill.findFirst({where:{id:existing.id,userId:user.id,sourceType:"receipt",AND:[
        {rawPayload:{path:["directEntryAttemptId"],equals:attempt.data}},
        {rawPayload:{path:["directEntryWorkspaceId"],equals:workspaceId}},
      ]},include:getBillInclude}) : null;
      const transferSettlements = bill ? await loadSplitBillTransferSettlementsForBill(bill.id) : [];
      return NextResponse.json({bill:bill ? serializeSplitBillRecord({...bill,transferSettlements,rawPayload:bill.rawPayload && typeof bill.rawPayload === "object" && !Array.isArray(bill.rawPayload) ? bill.rawPayload : null}) : null},
        {headers:{"Cache-Control":"private, no-store"}});
    }
    if (surface === "home_split_bills_summary" || (native && surface === "split_bills_balance_summary")) {
      code = "split_bills_summary_load_failed";
      const { bills, groups, people } = await loadSplitBillWorkspaceData(user.id);
      code = "split_bills_response_failed";
      const currency = normalizeRegionalPreferences(user.regionalPreferences).baseCurrency;
      const rates = surface === "split_bills_balance_summary" && bills.some(bill => bill.currency !== currency)
        ? Object.fromEntries(await displayRates(bills.map(b=>b.currency),currency)) : {};
      return NextResponse.json(surface === "home_split_bills_summary"
        ? { pending: homePendingSplitBills(bills, { groups, people, currentUserId: user.id, currentUserName: getUserDisplayName(user) }, transactionMerchantLogo) }
        : { summary: splitBillBalanceSummary(bills, getUserDisplayName(user)), personBalances: directoryPersonBalances(bills, getUserDisplayName(user), people, currency, rates) },
      { headers: { "Cache-Control": "private, no-store" } });
    }
    const ledger = native && query.get("view") === "ledger";
    const requestedPage = native ? Number(query.get("page") ?? 1) : 1;
    const groupFilter = native ? query.get("groupId") : null;
    const personFilter = native ? query.get("person") : null;
    const page = Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage < 100000 ? requestedPage : 1;
    code = "split_bills_list_query_failed";
    const bills = await prisma.splitBill.findMany({
      where: {
        ...(groupFilter ? {groupId:groupFilter} : {}),
        ...(personFilter ? {participants:{some:{name:personFilter}}} : {}),
        OR: [
          { userId: user.id },
          { group: { collaborators: { some: { userId: user.id } } } },
          { group: { circle: { memberships: { some: { userId: user.id, status: "active" } } } } },
        ],
      },
      orderBy: [{ billDate: "desc" }, { updatedAt: "desc" }],
      ...(native && !ledger ? { skip: (page - 1) * 30, take: 31 } : {}),
      include: {...getBillInclude, _count: native && !ledger ? {select:{paymentRequests:true}} : false, user: ledger ? {select:{firstName:true,lastName:true}} : false},
    });
    code = "split_bills_settlement_load_failed";
    const transferSettlementsByBillId = await loadSplitBillTransferSettlementsForBills(bills.map((bill) => bill.id));

    code = "split_bills_response_failed";
    return NextResponse.json({
      ...(native ? { page, hasMore: !ledger && bills.length > 30, ...(ledger ? {viewerName:getUserDisplayName(user)} : {}) } : {}),
      bills: (native && !ledger ? bills.slice(0, 30) : bills).map((bill) => ({
        ...serializeSplitBillRecord({
          ...bill,
          transferSettlements: transferSettlementsByBillId.get(bill.id) ?? [],
        } as Parameters<typeof serializeSplitBillRecord>[0]),
        ...(bill.userId === user.id && bill.rawPayload && typeof bill.rawPayload === "object" && "categoryName" in bill.rawPayload && typeof bill.rawPayload.categoryName === "string" ? {categoryName:bill.rawPayload.categoryName} : {}),
        ...(native && !ledger ? {payerLocked:bill.userId !== user.id || bill._count.paymentRequests > 0} : {}),
        ...(native && bill.userId === user.id ? {canReviewReceipt:true} : {}),
        ...(ledger ? {recorder: bill.userId===user.id ? getUserDisplayName(user) : [bill.user?.firstName,bill.user?.lastName].filter(Boolean).join(" ") || undefined} : {}),
      })),
    });
  } catch (error) {
    const reason = code === "split_bills_user_context_failed" && error instanceof Error ? error.message : "";
    const status = reason === "UNAUTHORIZED" ? 401 : reason === "ADMIN_ONLY" ? 403 : reason === "IDENTITY_ENVIRONMENT_CONFLICT" ? 409 : 500;
    if (status === 401) code = "split_bills_unauthorized";
    if (status === 403) code = "split_bills_forbidden";
    if (status === 409) code = "split_bills_identity_conflict";
    const message = status === 401 ? "Sign in to view your split bills."
      : status === 403 ? "This account cannot access split bills."
      : status === 409 ? "Use your original sign-in method or contact support."
      : "Unable to load split bills. Please try again.";
    return NextResponse.json({ error: message, code }, { status, headers: { "Cache-Control": "private, no-store" } });
  }
}

const transactionBillSchema = z.object({
  title: z.string().trim().min(1).max(120),
  workspaceId: z.string().min(1).max(128),
  transactionIds: z.array(z.string().min(1).max(128)).min(1).max(100),
  people: z.array(z.string().trim().min(1).max(100)).max(29),
  circleId: z.string().min(1).max(128).optional(),
});

export async function POST(request: Request) {
  try {
    assertTrustedRequestOrigin(request);
    assertContentLengthWithin(request, 300_000);
    const user = await getSplitBillCurrentUser();
    const input = await request.json();
    let body: z.infer<typeof billSchema>;
    let bulkSourceIds: string[] | undefined;
    if (input?.fromTransactions) {
      assertTrustedRequestOrigin(request);
      assertContentLengthWithin(request, 250_000);
      const selection = transactionBillSchema.parse(input.fromTransactions);
      const ids = [...new Set(selection.transactionIds)];
      bulkSourceIds = ids;
      const rows = await prisma.transaction.findMany({
        where: { id: { in: ids }, workspaceId: selection.workspaceId, workspace: { userId: user.id },
          type: "expense", isTransfer: false, isExcluded: false, deletedAt: null },
        orderBy: [{ date: "desc" }, { id: "asc" }],
        select: { id: true, currency: true, date: true, merchantRaw: true, merchantClean: true, amount: true },
      });
      if (!rows.length || rows.length !== ids.length || rows.some((row) => row.currency !== rows[0].currency || row.amount.isZero())) {
        return NextResponse.json({ error: "Choose available, nonzero expenses in one currency." }, { status: 400 });
      }
      const members = selection.circleId ? await prisma.circleMembership.findMany({
        where: { circleId: selection.circleId, status: "active", circle: {
          archivedAt: null,
          memberships: { some: { userId: user.id, status: "active" } },
        } },
        select: { userId: true, displayName: true },
      }) : [];
      if (selection.circleId && !members.length) {
        return NextResponse.json({ error: "Choose an available Circle." }, { status: 400 });
      }
      const people = [getUserDisplayName(user), ...selection.people, ...members.filter(member => member.userId !== user.id).map(member => member.displayName.trim()).filter(Boolean)];
      if (people.length < 2 || people.length > 30) {
        return NextResponse.json({ error: "Choose between 1 and 29 other people." }, { status: 400 });
      }
      if (new Set(people.map((person) => person.toLowerCase())).size !== people.length) {
        return NextResponse.json({ error: "Enter a different name for each person. You are included automatically." }, { status: 400 });
      }
      body = billSchema.parse({
        title: selection.title,
        currency: rows[0].currency,
        billDate: rows[0].date.toISOString().slice(0, 10),
        ...(rows.length === 1 ? { transactionId: rows[0].id } : {}),
        participants: people.map((name) => ({ name })),
        items: rows.map((row) => ({ description: row.merchantClean || row.merchantRaw || "Expense", amount: row.amount.abs().toFixed(2) })),
        total: rows.reduce((total, row) => total.plus(row.amount.abs()), new Prisma.Decimal(0)).toFixed(2),
        rawPayload: { bulkSourceTransactionIds: rows.map((row) => row.id), workspaceId: selection.workspaceId },
      });
    } else {
      body = billSchema.parse(input);
    }
    const bill = await persistSplitBill(user.id, body, "create", undefined, bulkSourceIds);
    if(body.expense){try{invalidateWorkspaceSummaryCache(body.expense.workspaceId);invalidateUserSummaryCache(user.id,"circles");}catch{console.warn("[split-bills] committed bill saved; summary cache refresh deferred");}}
    const transferSettlements = await loadSplitBillTransferSettlementsForBill(bill.id);

    return NextResponse.json(
      {
        bill: serializeSplitBillRecord({
          ...bill,
          transferSettlements,
        } as Parameters<typeof serializeSplitBillRecord>[0]),
      },
      { status: 201 }
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Unable to create split bill",
      },
      { status: 400 }
    );
  }
}
