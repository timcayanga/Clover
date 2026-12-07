import type { ReceiptPreviewResult as Bill } from "./split-bill";

// Read only the delimited sale table. Numbers above it can be address,
// registration or telephone fields. Never repair a price by subtraction.
export function recoverPrintedColumns(bill: Bill, text: string): Bill {
  if (
    !bill.total ||
    bill.currencyWarning ||
    bill.participants.length ||
    bill.splitAllocations.length ||
    bill.reviewOnlyItems?.length ||
    !["restaurant_receipt", "generic_receipt"].includes(bill.receiptType) ||
    [bill.tax, bill.discount, bill.serviceCharge, bill.rounding, bill.tip].some(
      Number,
    ) ||
    /\b(?:void|refund|reversal|deposit|partial|unpaid|balance|change|tip|service charge)\b/i.test(
      text,
    )
  )
    return bill;
  const rows = text
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const headers = rows.filter((s) =>
    /^(?:item(?: name)? (?:rate|price) qty amount|qty item price total)$/i.test(
      s,
    ),
  );
  if (headers.length !== 1) return bill;
  const total = Number(bill.total);
  const end = rows.findIndex((s) => /^total(?: amount)? +\d+\.\d\d$/i.test(s));
  const start = rows.indexOf(headers[0]) + 1;
  if (
    end <= start ||
    Number(rows[end].split(" ").pop()) !== total ||
    rows
      .slice(end + 1)
      .some(
        (s) =>
          /\d[.,]\d\d\b/.test(s) &&
          (!/\b(?:grand total(?: Rs\.?)?|tendered) +\d+\.\d\d$/i.test(s) ||
            Number(s.split(" ").pop()) !== total),
      )
  )
    return bill;
  const body = rows.slice(start, end);
  const items: Bill["items"] = [];
  const cents = (v: string) => Math.round(Number(v) * 100);
  if (/^item/i.test(headers[0])) {
    if (Number(body[body.length - 1]) === total) body.pop();
    for (const row of body) {
      const m =
        /^(.+?) (\d{1,7}(?:\.\d\d)?) (\d{1,3}(?:\.0+)?) (\d{1,8}\.\d\d)$/.exec(
          row,
        );
      if (
        !m ||
        !/[a-z]/i.test(m[1]) ||
        !Number(m[3]) ||
        !Number(m[4]) ||
        cents(m[2]) * Number(m[3]) !== cents(m[4])
      )
        return bill;
      items.push({
        description: m[1],
        unitPrice: Number(m[2]).toFixed(2),
        quantity: Number(m[3]),
        amount: m[4],
      });
    }
  } else {
    // The right column is already net. Require a discount beside each
    // reduced row and a matching receipt recap before using that amount.
    if (!/^\(RM\) \(RM\)$/i.test(body.shift() ?? "") || bill.currency !== "MYR")
      return bill;
    const discount = /^discount (\d+\.\d\d)$/i.exec(body.pop() ?? "");
    if (!discount) return bill;
    let saved = 0;
    while (body.length) {
      const m = /^(?:(\d{1,3})x )?(.+?) (\d+\.\d\d) (\d+\.\d\d)$/i.exec(
        body.shift()!,
      );
      if (!m || !/[a-z]/i.test(m[2]) || !Number(m[4])) return bill;
      const qty = m[1] ?? /^(\d{1,3})x$/i.exec(body.shift() ?? "")?.[1];
      if (!Number(qty)) return bill;
      let description = m[2];
      while (body.length && /^[a-z][a-z0-9 '-]{0,55}$/i.test(body[0]))
        description += " " + body.shift();
      const diff = cents(m[3]) * Number(qty) - cents(m[4]);
      if (diff) {
        const d = /^\(Disc: (\d+\.\d\d)0*\)$/i.exec(body.shift() ?? "");
        if (diff < 0 || !d || cents(d[1]) !== diff) return bill;
        saved += diff;
      }
      items.push({
        description,
        quantity: Number(qty),
        amount: m[4],
        ...(diff ? {} : { unitPrice: m[3] }),
      });
    }
    if (saved !== cents(discount[1])) return bill;
  }
  if (
    !items.length ||
    items.some((i) =>
      /\b(?:subtotal|total|tax|cash|discount|paid|tendered)\b/i.test(
        i.description,
      ),
    ) ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(bill.total)
  )
    return bill;
  return {
    ...bill,
    items,
    subtotal: bill.total,
    requiresReview: true,
    confidence: Math.min(45, bill.confidence),
  };
}
