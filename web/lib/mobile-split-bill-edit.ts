import { splitItemTotals } from "../../shared/split-bill-experience";
import { z } from "zod";
import {
  mergeSplitBillItemSplitMetadata,
  hasSplitBillAllocationChanges,
  type SplitBillSerializedBill,
} from "./split-bill";
const amount = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/)
  .refine((v) => Number(v) > 0 && Number(v) <= 1_000_000_000);
// Edits awaiting reconciliation stay separate from both OCR and payable items.
export const reviewItemsSchema=z.array(z.object({
  id:z.string().min(1).max(200),description:z.string().max(500),amount:z.string().max(32),
  participantIds:z.array(z.string().max(200)).max(30),
  splitMethod:z.enum(["equal","exact","percentage","shares"]),
  allocations:z.array(z.object({participantId:z.string().max(200),value:z.string().max(32)})).max(30),
})).max(500);
export const mobileBillEdit = z
  .object({
    billDate: z.string().date().optional(),
    reviewItems:reviewItemsSchema.optional(),
    reviewedReceipt: z.literal(true).optional(),
    missingTotal: amount.optional(),
    total: amount.optional(),
    payerId: z.string().min(1).optional(),
    currency: z.string().regex(/^[A-Z]{3,8}$/).optional(),
    title: z.string().trim().min(1).max(100),
    addedParticipants: z
      .array(
        z
          .object({
            id: z.string().min(1),
            name: z.string().trim().min(1).max(100),
          })
          .strict(),
      )
      .max(30)
      .optional(),
    items: z
      .array(
        z
          .object({
            id: z.string().min(1),
            description: z.string().trim().min(1).max(500),
            amount: z.string().regex(/^-?\d+(?:\.\d{1,2})?$/)
              .refine(v=>Math.abs(Number(v))<=1_000_000_000),
            participantIds: z.array(z.string().min(1)).min(1).max(30),
            splitMethod: z.enum(["equal", "exact", "percentage", "shares"]),
            allocations: z
              .array(
                z
                  .object({
                    participantId: z.string(),
                    value: z.string().regex(/^\d+(\.\d{1,4})?$/),
                  })
                  .strict(),
              )
              .max(30),
          })
          .strict(),
      )
      .max(500),
  })
  .strict();
export function mergeMobileBillEdit(
  bill: SplitBillSerializedBill,
  input: unknown,
) {
  const body = mobileBillEdit.parse(input);
  if (body.reviewItems && (!("canReviewReceipt" in bill && bill.canReviewReceipt===true) ||
      bill.sourceType!=="receipt" || !bill.rawPayload?.receiptNeedsReview || body.reviewedReceipt ||
      bill.items.some(i=>i.description!=="Unitemized amount"))) throw Error("This receipt is unavailable for review.");
  if (body.currency && body.currency !== bill.currency && (bill.transferSettlements?.length || bill.paymentRequests?.length)) {
    throw new Error("This bill already has a payment request or settlement. Choose a currency when requesting payment instead.");
  }
  const participants = [
    ...bill.participants,
    ...(body.addedParticipants ?? []),
  ];
  if (
    participants.length > 30 ||
    new Set(participants.map((p) => p.id)).size !== participants.length ||
    new Set(participants.map((p) => p.name.trim().toLowerCase())).size !==
      participants.length
  )
    throw new Error("Choose distinct people in this bill.");
  const people = new Set(participants.map((p) => p.id));
  if (new Set(body.items.map((item) => item.id)).size !== body.items.length)
    throw new Error("Each line item must have a distinct ID.");
  // Existing receipt credits and printed free items must survive unrelated edits.
  // Never allow an edit to introduce a new credit or duplicate an existing one.
  const nonpositive=body.items.filter(item=>Number(item.amount)<=0);
  if (nonpositive.length) {
    const original=new Map(bill.items.map(item=>[item.id,item]));
    for (const item of nonpositive) {
      const saved=original.get(item.id);
      if (bill.sourceType!=="receipt" || !saved || saved.amount==null ||
          Number(saved.amount)!==Number(item.amount) ||
          (Number(item.amount)<0 && (item.description!==saved.description ||
            item.splitMethod!=="equal" || item.allocations.length))) {
        throw new Error("Keep the original receipt credit or free item amount.");
      }
    }
    if (nonpositive.some(item=>Number(item.amount)<0) &&
        Object.values(splitItemTotals(participants,body.items)).some(value=>value<0))
      throw new Error("Assign the discount to people with enough purchases.");
  }
  for (const item of body.items) {
    if (
      item.participantIds.some((id) => !people.has(id)) ||
      new Set(item.participantIds).size !== item.participantIds.length
    )
      throw new Error("Choose people in this bill.");
    if (item.splitMethod !== "equal") {
      if (
        item.allocations.length !== item.participantIds.length ||
        new Set(item.allocations.map((a) => a.participantId)).size !==
          item.participantIds.length ||
        item.allocations.some(
          (a) => !item.participantIds.includes(a.participantId),
        )
      )
        throw new Error("Enter an allocation for each selected person.");
      const total = item.allocations.reduce((s, a) => s + Number(a.value), 0);
      if (item.splitMethod === "percentage" && Math.abs(total - 100) > 0.001)
        throw new Error("Percentages must total 100%.");
      if (
        item.splitMethod === "exact" &&
        Math.abs(total - Number(item.amount)) > 0.005
      )
        throw new Error("Amounts must match the item total.");
      if (item.splitMethod === "shares" && total <= 0)
        throw new Error("Enter at least one share.");
    }
  }
  // Preserve original receipt, payment and transaction-link fields on the server.
  // Changing items preserves existing tax/tip/discount adjustments.
  if (body.reviewedReceipt && bill.rawPayload?.receiptDateMissing && !body.billDate) throw new Error("Enter the receipt date before marking it reviewed.");
  const oldItems = bill.items.reduce((sum, i) => sum + Number(i.amount), 0);
  if (body.missingTotal && Number(bill.total) > 0) throw new Error("The amount has already been recorded.");
  if (body.total && body.missingTotal) throw new Error("Enter one bill amount.");
  if (body.total && Number(body.total) !== Number(bill.total) && (bill.transferSettlements?.length || bill.paymentRequests?.length))
    throw new Error("Resolve outstanding requests and settlements before changing the amount.");
  if (body.total && !body.items.length) {
    body.items.push({id:`${bill.id}-total`, description:bill.rawPayload?.receiptNeedsReview && bill.sourceType === "receipt" ? "Unitemized amount" : "Total", amount:body.total,
      participantIds:participants.map(person => person.id), splitMethod:"equal", allocations:[]});
  }
  const newItems = body.items.reduce((sum, i) => sum + Number(i.amount), 0);
  if (body.reviewedReceipt && bill.sourceType === "receipt" && bill.rawPayload?.receiptNeedsReview && body.items.length) {
    const payable = Number(body.total ?? body.missingTotal ?? bill.total);
    const itemCents = body.items.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0);
    if (!(payable > 0) || Math.round(payable * 100) !== itemCents)
      throw new Error("Check the bill amount and line items before splitting this receipt.");
  }
  const calculated = Number(bill.total ?? oldItems) + newItems - oldItems;
  const entered = body.total ?? body.missingTotal;
  const total = entered
    ? Number(entered)
    : bill.rawPayload?.guidedSplit === true
      ? Number(bill.total)
      : calculated;
  const adjustment = Number(bill.rawPayload?.billAmountAdjustment ?? 0) + total - calculated;
  const incomplete = !Number(bill.total) && !body.missingTotal && !body.items.length;
  if (!incomplete && (!body.items.length || !Number.isFinite(total) || total <= 0))
    throw new Error("The bill total must remain positive.");
  const payment = bill.payments[0];
  if (body.payerId && (("payerLocked" in bill && bill.payerLocked === true) || !people.has(body.payerId) || !(total > 0) || bill.resolved ||
      bill.transferSettlements?.length || bill.paymentRequests?.length ||
      bill.payments.length > 1 || (payment && Number(payment.amount) !== Number(bill.total)))) {
    throw new Error("Choose a participant on an open bill with one full payment or no payer.");
  }
  return {
    ...bill,
    ...(body.payerId ? {payments:[{
      id: payment?.id ?? crypto.randomUUID(),
      participantId: body.payerId,
      amount: total.toFixed(2),
      note: payment?.note ?? null,
    }]} : {}),
    title: body.title,
    billDate: body.billDate ?? bill.billDate,
    currency: body.currency ?? bill.currency,
    participants,
    total: incomplete ? null : total.toFixed(2),
    subtotal: newItems.toFixed(2),
    items: body.items.map((item, index) => ({ ...item, sortOrder: index })),
    rawPayload: {
      ...mergeSplitBillItemSplitMetadata(bill.rawPayload, body.items),
      ...(body.payerId ? {payerReviewRequired:false} : {}),
      ...(body.total ? {billAmountAdjustment:adjustment.toFixed(2)} : {}),
      ...(body.reviewItems ? {pendingReviewItems:body.reviewItems} : {}),
      ...(body.reviewedReceipt ? {receiptNeedsReview:false,pendingReviewItems:null} : {}),
      ...(body.billDate && bill.rawPayload?.receiptDateSource === "upload" ? {receiptDateSource:"user"} : {}),
      ...(body.billDate && bill.rawPayload?.receiptDateMissing ? {receiptDateMissing:false} : {}),
      userItemAllocations:
        bill.rawPayload?.userItemAllocations === true ||
        hasSplitBillAllocationChanges(bill, body.items),
    },
  };
}
