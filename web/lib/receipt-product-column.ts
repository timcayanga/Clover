import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, eligible } from "./receipt-checked-layout";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

export function productColumnNeeded(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  return (
    !p.checkedLayout &&
    !!p.billDate &&
    !!p.total &&
    p.currency === "USD" &&
    eligible(p, t) &&
    !classifyUnsettledPurchaseDocument(t) &&
    /RETURN POL/i.test(t) &&
    /X{4,}\d{4} (?:DEBIT|CREDIT) USD/i.test(t) &&
    /\b\d{12}/.test(t)
  );
}
export function productColumn(p: Bill, input: unknown): Bill {
  if (!productColumnNeeded(p)) return p;
  const read = normalizeDeviceTextEvidence(input);
  if (
    !read?.complete ||
    !read.opticalLines ||
    /\b(?:refund|discount|coupon|return amount|cashback|void|reversal)\b/i.test(
      read.text,
    )
  )
    return p;
  const rows = [...read.opticalLines].sort((a, b) => a.box[1] - b.box[1]);
  const start = rows.findIndex((l) => /^SALE CASHIER\b/i.test(l.text)),
    end = rows.findIndex((l) => /^SUBTOTAL$/i.test(l.text));
  if (
    start < 0 ||
    end <= start ||
    !rows.some((l) => /^SALES TAX$/i.test(l.text))
  )
    return p;
  const region = rows.slice(start + 1, end);
  const prices = region.filter((l) => /^\d+\.\d\d$/.test(l.text));
  const codes = region.filter((l) => /^\d{12} .+ <[A-Z]>?$/.test(l.text));
  if (codes.length < 2 || prices.length !== codes.length + 1) return p;
  const subtotal = amount(prices.pop()!.text);
  const taxes = rows
    .slice(end, end + 4)
    .filter((l) => /^\d+\.\d\d$/.test(l.text));
  if (taxes.length !== 1) return p;
  const tax = amount(taxes[0].text),
    due = subtotal + tax;
  if (
    due !== amount(p.total!) ||
    !read.text.includes("$" + p.total) ||
    !read.text.includes("USD$ " + p.total)
  )
    return p;
  const items: Bill["items"] = [];
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i],
      price = prices[i];
    if (
      Array.from(code.text.slice(0, 12)).reduce(
        (s, c, k) => s + Number(c) * (k % 2 ? 1 : 3),
        0,
      ) %
        10 !==
      0
    )
      return p;
    const h = code.box[3] - code.box[1];
    if (price.box[0] < code.box[2] || Math.abs(price.box[1] - code.box[1]) > h)
      return p;
    const short = code.text.slice(13).replace(/ <[A-Z]>?$/, "");
    const descriptions = region.filter(
      (l) =>
        l.box[1] > code.box[1] &&
        l.box[1] < (codes[i + 1]?.box[1] ?? rows[end].box[1]) &&
        l.box[0] < price.box[0] &&
        /\p{L}/u.test(l.text),
    );
    const full = descriptions.length === 1 ? descriptions[0].text : "";
    // Use a longer description only with a shared word. Otherwise retain
    // the label physically attached to the checksum-verified product code.
    const shared = short
      .split(" ")
      .some((w) => /^[A-Z]{3,}$/.test(w) && full.split(" ").includes(w));
    items.push({
      description: shared ? full : short,
      amount: price.text,
      quantity: 1,
    });
  }
  // A survey prize alone cannot identify a store. Require the same name
  // in its web domain and on the gift-card line.
  const domain = read.text
    .match(/\bwww\.([a-z]{4,})\.com\b/i)?.[1]
    .toLowerCase();
  const words = read.text.match(/^A \$[\d,]+ ([A-Z ]+) GIFT CARD$/m)?.[1];
  const merchant =
    words && words.replace(/ /g, "").toLowerCase() === domain
      ? words
      : undefined;
  return balanced(p, items, due, { tax, merchant }) ?? p;
}
