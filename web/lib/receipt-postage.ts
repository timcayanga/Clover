import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";

// A postage slip repeats each charge after tracking metadata. The insurance
// limit is part of the service description. Never copy tracking numbers into
// the editable item name. Require both paid copies and a phone witness.
export function pairedPostage(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    !phone ||
    server === phone ||
    server.length > 24000 ||
    phone.length > 24000 ||
    p.currency !== "USD" ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.tax ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /\b(?:refund|void|change|discount|coupon|return postage|balance due|additional fee)\b/i.test(
      server + "\n" + phone,
    )
  )
    return null;
  const text = server.trim().replace(/\r/g, "");
  const header = text.match(
    /^([^\n]{2,70})\n(?:[^\n]+\n){0,4}([A-Z]{2})?[^\n]*\b[A-Z]{2} +\d{5}(?:-\d{4})?\n(\d\d?)\/(\d\d?)\/(20\d\d) +\d\d?:\d\d(?::\d\d)?(?: [AP]M)?\nSales Receipt\b/i,
  );
  if (
    !header ||
    !p.merchantName ||
    p.merchantName.trim().toLowerCase() !== header[1].trim().toLowerCase() ||
    receiptNonMerchantText(p.merchantName, text)
  )
    return null;
  const date =
    header[5] +
    "-" +
    header[3].padStart(2, "0") +
    "-" +
    header[4].padStart(2, "0");
  if (
    !(Date.parse(date) <= Date.now() + 86400000) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (p.billDate && p.billDate.slice(0, 10) !== date)
  )
    return null;
  const paid = (s: string) =>
    s
      .trim()
      .match(
        /(?:^|\n)Total:\s*\$(\d+\.\d\d)\s+Paid by:\s*\$(\d+\.\d\d)\s+(?:VISA|MASTERCARD|CASH|AMEX)$/i,
      );
  const a = paid(text),
    b = paid(phone);
  if (
    !a ||
    !b ||
    a[1] !== a[2] ||
    a[1] !== b[1] ||
    a[1] !== b[2] ||
    (p.total && Number(p.total) !== Number(a[1]))
  )
    return null;
  const body = text.split(/Description\s+Qty\s+Price\s+Price\s*\n/i);
  if (body.length !== 2) return null;
  const blocks = body[1].split(/^Issue Postage:\s*\$(\d+\.\d\d)\s*$/gim);
  if (
    blocks.length < 5 ||
    blocks.length > 41 ||
    !/^\s*[-=]*\s*Total:/i.test(blocks.pop()!)
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (let i = 0; i < blocks.length; i += 2) {
    const block = blocks[i].trim();
    const line = block.match(
      /^([A-Z][A-Z .'’-]{1,45},\s*[A-Z]{2})\s+(\d{5})(?:-\d{4})?\s+\$(\d+\.\d\d)\s*\n(Zone-\d+\n[^\n]{2,52}(?:\n[^\n]{1,56}){0,2}?)\s*\n(?:\*\s*)?Expected Delivery Day\b/i,
    );
    if (
      !line ||
      line[3] !== blocks[i + 1] ||
      !Number(line[3]) ||
      !phone.includes(line[2]) ||
      !phone.includes("$" + line[3]) ||
      !phone.includes(line[4].split("\n")[0]) ||
      !/USPS Tracking #/i.test(block) ||
      /tracking|\d{6}|@|https?:|\b(?:paid|cash|total|fee)\b/i.test(line[4])
    )
      return null;
    const description = (line[1] + " " + line[4]).replace(/\s+/g, " ");
    items.push({ description, amount: line[3] });
    sum += Math.round(Number(line[3]) * 100);
  }
  if (sum !== Math.round(Number(a[1]) * 100)) return null;
  return {
    ...p,
    billDate: date + "T00:00:00.000Z",
    items,
    total: a[1],
    subtotal: a[1],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(65, p.confidence),
  };
}
