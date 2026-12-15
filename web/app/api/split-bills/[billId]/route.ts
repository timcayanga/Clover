import {checkedSplit} from "../../../../../shared/conversational-split";
import {mergeSplitBillItemSplitMetadata} from "@/lib/split-bill";
import { upsertSplitBillPeopleFromNames } from "@/lib/split-bill-people";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSplitBillCurrentUser } from "@/lib/split-bill-access";
import { resolveReceiptAccountHintToAccount } from "@/lib/receipt-account-resolution";
import {
  appendSplitBillActivity,
  serializeSplitBillRecord,
  splitBillGroupMemberOrderBy,
  splitBillItemOrderBy,
} from "@/lib/split-bill";
import { loadSplitBillTransferSettlementsForBill } from "@/lib/split-bill-transfer-settlements";
import { recordAdviserActionCompletion } from "@/lib/adviser-actions";
import { deleteImportObject } from "@/lib/s3-delete";

export const dynamic = "force-dynamic";

const participantSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1),
});

const itemSchema = z.object({
  id: z.string().optional(),
  description: z.string().trim().min(1),
  amount: z.union([z.string(), z.number()]),
  participantIds: z.array(z.string()).default([]),
});

const paymentSchema = z.object({
  id: z.string().optional(),
  participantId: z.string().min(1),
  amount: z.union([z.string(), z.number()]),
  note: z.string().trim().nullable().optional(),
});

const billSchema = z.object({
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

const getBillInclude = {
  transaction: {
    select: {
      id: true,
      workspaceId: true,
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
  _count: { select: { paymentRequests: true } },
};

const getUserWorkspaceId = async (userId: string) => {
  const workspace = await prisma.workspace.findFirst({
    where: { userId },
    orderBy: [{ type: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  if (!workspace) throw new Error("Workspace not found.");
  return workspace.id;
};

const resolveLinkedTransactionId = async (userId: string, transactionId: string | null | undefined, existingBillId: string) => {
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
      id: { not: existingBillId },
    },
    select: { id: true },
  });

  if (existingLink) {
    throw new Error("That transaction is already linked to a split bill.");
  }

  return normalizedTransactionId;
};

const buildBillPayload = async (userId: string, input: z.infer<typeof billSchema>, billId: string) => {
  const groupId = normalizeOptionalString(input.groupId ?? null);
  const transactionId = await resolveLinkedTransactionId(userId, input.transactionId ?? null, billId);
  const groupMembers = groupId
    ? await prisma.splitBillGroup.findFirst({
        where: {
          id: groupId,
          OR: [{userId}, {circle: {memberships: {some: {userId, status: "active", role: {in: ["organizer", "member"]}}}}}],
        },
        select: {
          id: true,
          circleId: true,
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
    sourceId: participant.id?.trim() || participant.name.trim(),
    name: participant.name.trim(),
  }));

  if (groupMembers && !groupMembers.circleId) {
    const existingNames = new Set(participantEntries.map((participant) => participant.name.trim().toLowerCase()));
    for (const member of groupMembers.members) {
      const memberName = member.name.trim();
      if (!memberName || existingNames.has(memberName.toLowerCase())) {
        continue;
      }
      participantEntries.push({
        sourceId: `${billId}-${memberName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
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

  const itemEntries = input.items.length > 0 ? input.items : input.total ? [{ description: "Total", amount: input.total, participantIds: [] }] : [];
  const normalizedItems = itemEntries.map((item, index) => {
    const itemId = item.id?.trim() || `${billId}-item-${index}`;
    const itemParticipantIds = item.participantIds.length > 0 ? item.participantIds.filter((participantId) => participantIdMap.has(participantId)) : participantIds;

    return {
      sourceId: itemId,
      description: item.description.trim(),
      amount: normalizeOptionalDecimal(item.amount) ?? "0.00",
      participantIds: itemParticipantIds.length > 0 ? itemParticipantIds : participantIds,
      sortOrder: index,
    };
  });

  const normalizedPayments = input.payments.map((payment, index) => {
    const participantId = payment.participantId.trim();
    if (!participantIdMap.has(participantId)) {
      throw new Error("Every payment must be assigned to a listed person.");
    }

    return {
      sourceId: payment.id?.trim() || `${billId}-payment-${index}`,
      participantId,
      amount: normalizeOptionalDecimal(payment.amount) ?? "0.00",
      note: normalizeOptionalString(payment.note ?? null),
    };
  });
  const existingSource = await prisma.splitBill.findFirst({
    where: { id: billId, userId },
    select: {
      receiptStorageKey: true,
      receiptText: true,
      rawPayload: true,
      items: { where: { amount: { lt: 0 } }, select: { id: true, amount: true, description: true } },
    },
  });
  const existingRaw = existingSource?.rawPayload && typeof existingSource.rawPayload === "object" && !Array.isArray(existingSource.rawPayload) ? existingSource.rawPayload as Record<string, unknown> : {};
  const preservedRaw = { ...existingRaw, ...input.rawPayload, ...(existingRaw.splitBillActivity ? { splitBillActivity: existingRaw.splitBillActivity } : {}), ...(existingRaw.billResolvedAt ? { billResolvedAt: existingRaw.billResolvedAt } : {}) };
  if (existingRaw.guidedSplit === true) {
    if (
      input.payments.length &&
      (input.payments.some((p) => Number(p.amount) < 0) ||
        input.payments.reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0) !==
          Math.round(Number(input.total) * 100))
    )
      throw Error("Match payments to the bill total.");
    const metadata = z
      .record(
        z.string(),
        z.object({
          splitMethod: z.enum(["equal", "exact", "percentage", "shares"]),
          allocations: z.array(z.object({ participantId: z.string(), value: z.string() })),
        }),
      )
      .parse((preservedRaw as Record<string, unknown>).splitBillItemSplits);
    const rows = input.items.map((item, index) => {
      const id = normalizedItems[index].sourceId;
      if (
        Number(item.amount) < 0 &&
        !existingSource?.items.some(
          (i) => i.id === id && i.description === item.description && i.amount.equals(item.amount),
        )
      )
        throw Error("Keep the original receipt discount.");
      if (!metadata[id]) throw Error("Check the split for each item.");
      return { ...item, id, amount: String(item.amount), ...metadata[id] };
    });
    if ([input.tax, input.tip, input.discount].some(Number))
      throw Error("Include fees and discounts as individual lines.");
    const plan = checkedSplit(
      participantEntries.map((p) => ({ id: p.sourceId, name: p.name })),
      rows,
      String(input.total),
    );
    Object.assign(preservedRaw, mergeSplitBillItemSplitMetadata(null, plan.items), {
      guidedSplit: true,
      userItemAllocations: true,
    });
  }
  const resolvedRawPayload = await resolveReceiptAccountResolution(userId, preservedRaw);
  const requestedReceiptStorageKey = normalizeOptionalString(input.receiptStorageKey ?? null);
  const existingReceiptStorageKey = existingSource?.receiptStorageKey ?? null;
  const receiptStorageKey = requestedReceiptStorageKey?.startsWith(`split-bill-receipts/${userId}/`)
    ? requestedReceiptStorageKey
    : existingReceiptStorageKey;
  const rawPayloadWithActivity = appendSplitBillActivity(
    resolvedRawPayload,
    "edited",
    `Edited ${input.title.trim()}`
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
      // Receipt text is source evidence, not an editable bill field.
      receiptText: existingSource?.receiptText ?? normalizeOptionalString(input.receiptText ?? null),
      receiptConfidence: input.receiptConfidence ?? 0,
      subtotal: normalizeOptionalDecimal(input.subtotal ?? null),
      tax: normalizeOptionalDecimal(input.tax ?? null),
      tip: normalizeOptionalDecimal(input.tip ?? null),
      discount: normalizeOptionalDecimal(input.discount ?? null),
      total: normalizeOptionalDecimal(input.total ?? null),
      rawPayload: rawPayloadWithActivity,
    } as Omit<Prisma.SplitBillUncheckedUpdateInput, "userId">,
  };
};

export async function GET(_request: Request, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const user = await getSplitBillCurrentUser();
    const { billId } = await params;
    const bill = await prisma.splitBill.findFirst({
      where: {
        id: billId,
        OR: [
          { userId: user.id },
          { group: { collaborators: { some: { userId: user.id } } } },
          { group: { circle: { memberships: { some: { userId: user.id, status: "active" } } } } },
        ],
      },
      include: getBillInclude,
    });

    if (!bill) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    const transferSettlements = await loadSplitBillTransferSettlementsForBill(bill.id);

    return NextResponse.json({
      bill: { ...serializeSplitBillRecord({
        ...bill,
        transferSettlements,
      } as Parameters<typeof serializeSplitBillRecord>[0]), canReviewReceipt: bill.userId === user.id, payerLocked: bill.userId !== user.id || bill._count.paymentRequests > 0 },
    });
  } catch (error) {
    return NextResponse.json({ error: "Unable to load split bill" }, { status: 400 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const user = await getSplitBillCurrentUser();
    const { billId } = await params;
    const body = billSchema.parse(await request.json());
    const bill = await buildBillPayload(user.id, body, billId);
    const workspaceId = await getUserWorkspaceId(user.id);

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.splitBill.findFirst({
        where: { id: billId, userId: user.id },
        select: { id: true, currency: true, payments: { select: { participantId: true } } },
      });

      if (!existing) {
        throw new Error("Bill not found.");
      }

      const changedPayer = existing.payments.length !== bill.payments.length ||
        existing.payments.some(p => !bill.payments.some(next => next.participantId === p.participantId));
      const protectBalances = changedPayer || existing.currency !== bill.billData.currency;
      const changed = await tx.splitBill.updateMany({
        where: {
          id: billId, userId: user.id, currency: existing.currency,
          ...(protectBalances ? { paymentRequests: { none: {} }, transferSettlements: { none: {} } } : {}),
        },
        data: {
          ...bill.billData,
          groupId: bill.groupId,
          transactionId: bill.transactionId,
        } as Prisma.SplitBillUncheckedUpdateManyInput,
      });
      if (!changed.count) throw new Error("Reopen this bill. Check for an existing payment request or settlement before changing the payer or currency.");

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

      await upsertSplitBillPeopleFromNames(tx, user.id, bill.participants.map(person => person.name));
      await tx.splitBillParticipant.createMany({
        data: bill.participants.map((participant) => ({
          id: participant.sourceId,
          billId,
          name: participant.name,
        })),
      });

      await tx.splitBillItem.createMany({
        data: bill.items.map((item) => ({
          id: item.sourceId,
          billId,
          description: item.description,
          amount: item.amount,
          sortOrder: item.sortOrder,
        })),
      });

      await tx.splitBillPayment.createMany({
        data: bill.payments.map((payment) => ({
          id: payment.sourceId,
          billId,
          participantId: payment.participantId,
          amount: payment.amount,
          note: payment.note,
        })),
      });

      await tx.splitBillItemParticipant.createMany({
        data: bill.items.flatMap((item) =>
          item.participantIds.map((participantId) => ({
            itemId: item.sourceId,
            participantId,
          }))
        ),
      });

      await tx.auditLog.create({
        data: {
          workspaceId,
          actorUserId: user.id,
          action: "split_bill_updated",
          entity: "SplitBill",
          entityId: billId,
          metadata: {
            title: bill.billData.title,
            sourceType: bill.billData.sourceType,
          },
        },
      });

      return tx.splitBill.findUniqueOrThrow({
        where: { id: billId },
        include: getBillInclude,
      });
    });

    await recordAdviserActionCompletion({
      workspaceId,
      actorUserId: user.id,
      group: "cashflow",
      itemId: billId,
      label: `Updated split bill: ${bill.billData.title}`,
      sourceAction: "split_bill_updated",
      href: "/split-bill",
      pathname: "/split-bill",
    });

    const transferSettlements = await loadSplitBillTransferSettlementsForBill(updated.id);

    return NextResponse.json({
      bill: { ...serializeSplitBillRecord({
        ...updated,
        transferSettlements,
      } as Parameters<typeof serializeSplitBillRecord>[0]), canReviewReceipt: updated.userId === user.id, payerLocked: updated.userId !== user.id || updated._count.paymentRequests > 0 },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Unable to update split bill",
      },
      { status: 400 }
    );
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const user = await getSplitBillCurrentUser();
    const { billId } = await params;
    const workspaceId = await getUserWorkspaceId(user.id);

    const existing = await prisma.splitBill.findFirst({
      where: {
        id: billId,
        userId: user.id,
      },
      select: { id: true, receiptStorageKey: true },
    });

    if (!existing) {
      return NextResponse.json({ error: "Bill not found" }, { status: 404 });
    }

    await prisma.splitBill.delete({
      where: { id: billId },
    });

    if (existing.receiptStorageKey?.startsWith(`split-bill-receipts/${user.id}/`)) {
      const draft = /^split-bill-receipts\/([^/]+)\/([^/]+)\/([a-f0-9]{64})\.[a-f0-9-]{36}\.source$/.exec(existing.receiptStorageKey);
      if (draft) {
        const prefix = `receipt-drafts/${draft[1]}/${draft[2]}/${draft[3]}`;
        await Promise.all([".early.json", ".final.json"].map(suffix => deleteImportObject(prefix + suffix).catch(() => undefined)));
      }
      await deleteImportObject(existing.receiptStorageKey).catch(() => undefined);
    }

    await prisma.auditLog.create({
      data: {
        workspaceId,
        actorUserId: user.id,
        action: "split_bill_deleted",
        entity: "SplitBill",
        entityId: billId,
        metadata: {
          deleted: true,
        },
      },
    });

    await recordAdviserActionCompletion({
      workspaceId,
      actorUserId: user.id,
      group: "cashflow",
      itemId: billId,
      label: "Deleted split bill",
      sourceAction: "split_bill_deleted",
      href: "/split-bill",
      pathname: "/split-bill",
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Unable to delete split bill",
      },
      { status: 400 }
    );
  }
}
