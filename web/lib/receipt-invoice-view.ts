import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { printedInvoiceSuggestion } from "./receipt-counted-sale";
import { key, minor } from "./receipt-balanced-columns";

// Unsettled documents must stay behind the existing approval gate.
// Normalize reading order temporarily and retain both original views.
export function needsInvoiceView(p: Bill, t: string) {
  return (
    !p.total &&
    !p.tax &&
    !p.serviceCharge &&
    !p.discount &&
    !p.tip &&
    !p.rounding &&
    !p.invoiceSuggestion &&
    !p.disputedSaleDate &&
    !p.currencyWarning &&
    !p.participants.length &&
    !p.splitAllocations.length &&
    !/\b(?:paid|change|deposit|refund|void|tender|discount|credit)\b/i.test(
      t,
    ) &&
    ((/^Tax Invoice$/im.test(t) && /^Bar Tab No\./im.test(t)) ||
      (/^Invoice$/im.test(t) && /Dirhams Only/i.test(t)) ||
      (/^Invo[lI]ce No\./im.test(t) && /VAT Analysis/i.test(t)))
  );
}
export function invoiceView(p: Bill, t: string, other: string): Bill | null {
  if (!needsInvoiceView(p, t) || !needsInvoiceView(p, other)) return null;
  const base = {
    ...p,
    items: [],
    tax: null,
    subtotal: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 40),
  };
  const balance = t.match(/^Balance: \$(\d+\.\d\d)$/m);
  if (balance) {
    const check = t.match(/^Check # \d+$/m)?.[0];
    const day = t.match(/^DATE: .+$/m)?.[0];
    if (
      !check ||
      !day ||
      !other.includes(check) ||
      !other.includes(day) ||
      !other.replace(/O/g, "0").includes(balance[0])
    )
      return null;
    // A damaged subtotal is never treated as independent evidence. Require
    // each label in the original and a complete table matching the balance.
    const block = other.split(check + "\n")[1]?.split(/\nSubtotal *:/)[0];
    if (!block) return null;
    const rows = block.split("\n");
    if (
      rows.some((row) => !t.includes(row.replace(/(?: \d+)? \d+\.\d\d$/, "")))
    )
      return null;
    const parsed = rows.map((row) => row.match(/^(.+?) (\d+) (\d+\.\d\d)$/));
    if (
      parsed.some((m) => !m || !+m[2] || !minor(m[3])) ||
      parsed.reduce((s, m) => s + Number(minor(m![3])), 0) !== minor(balance[1])
    )
      return null;
    if (
      !/^A\.?B\.?N\.? *[:=] *\d{2} \d{3} \d{3} \d{3}$/im.test(t) ||
      p.currencyMentions.some((c) => c !== "AUD")
    )
      return null;
    return {
      ...base,
      merchantName: /^\d+[- ]/.test(p.merchantName ?? "")
        ? null
        : p.merchantName,
      currency: "AUD",
      currencySource: "receipt_location",
      invoiceSuggestion: {
        currency: "AUD",
        total: balance[1],
        items: parsed.map((m) => ({ description: m![1], amount: m![3] })),
      },
    };
  }
  if (/Dirhams Only/i.test(t)) {
    const summary = other.match(
      /^(\d+\.\d\d)\nSub Total\n\1\nTotal Qty: (\d+) A[mn]t:$/m,
    );
    const timestamp = other.match(
      /^Memo# \d+ (\d\d:\d\d [AP]M) (\d\d)-[A-Za-z]{3}-(20\d\d)$/m,
    );
    if (
      !summary ||
      !timestamp ||
      !t.includes(summary[1] + "\nSub Total\n" + summary[1]) ||
      !t.includes(timestamp[1] + " " + timestamp[2] + "-") ||
      !t.includes("-" + timestamp[3]) ||
      p.currencyMentions.some((c) => c !== "AED")
    )
      return null;
    const primaryMonth = t.match(/^Memo# .* \d\d-([A-Za-z]{3})-20\d\d$/m)?.[1];
    if (
      !primaryMonth ||
      (/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/i.test(
        primaryMonth,
      ) &&
        !timestamp[0]
          .toLowerCase()
          .includes("-" + primaryMonth.toLowerCase() + "-"))
    )
      return null;
    const normalized = other
      .replace(
        summary[0],
        "Sub Total " +
          summary[1] +
          "\n" +
          summary[1] +
          "\nTotal Qty: " +
          summary[2] +
          " Amt:",
      )
      .replace(/^1 (\d+\.\d\d)\n([A-Za-z -]+)$/gm, "$2 1 $1");
    const result = printedInvoiceSuggestion(base, normalized);
    if (
      !result?.invoiceSuggestion ||
      result.invoiceSuggestion.items.some(
        (i) => !key(t).includes(key(i.description)) || !t.includes(i.amount),
      )
    )
      return null;
    return result;
  }
  // A VAT summary confirms the invoice face value even when the small
  // product print is unreadable. Never substitute address or advert prices.
  const gross = t.match(/^([0-9]+\.\d\d) (\d+\.\d\d) (\d+\.\d\d)$/m);
  const header = t.split("\n")[0];
  if (
    !gross ||
    !header ||
    other.split("\n")[0] !== header ||
    !other.includes(gross[0]) ||
    !p.currencyMentions.includes("GBP") ||
    p.currency !== "GBP" ||
    !t
      .split("\n")
      .some((l) => l.includes("Total Amount") && l.includes(gross[3])) ||
    !other.includes("Total Amount") ||
    Number(minor(gross[1])) + Number(minor(gross[2])) !== minor(gross[3])
  )
    return null;
  return {
    ...base,
    merchantName: header,
    invoiceSuggestion: { currency: p.currency, total: gross[3], items: [] },
  };
}

// Keep the invoice behind approval even when the full optical table
// reconciles. VAT is already included in each extension.
export function extendedVatInvoice(
  p: Bill,
  raw: string,
  local?: Bill | null,
): Bill | null {
  const face = local?.invoiceSuggestion;
  if (
    !local ||
    !face ||
    face.items.length ||
    !local.merchantName ||
    !local.billDate ||
    !needsInvoiceView(p, raw) ||
    raw.trim().split("\n")[0] !== local.merchantName
  )
    return null;
  const table = raw.match(
    /^Date: (\d\d)\.(\d\d)\.(\d\d) Time: [^\n]+\n([\s\S]{1,4800}?)\nTotal No\. Items: (\d+) Total Amount ([$£€]?)(\d+\.\d\d)\nVAT Analysis/im,
  );
  if (
    !table ||
    table[7] !== face.total ||
    +table[1] <= 12 ||
    local.billDate.slice(2, 10) !== [table[3], table[2], table[1]].join("-")
  )
    return null;
  const gross = raw.match(/^(\d+\.\d\d) (\d+\.\d\d) (\d+\.\d\d)$/m);
  if (
    !gross ||
    gross[3] !== face.total ||
    Number(minor(gross[1])) + Number(minor(gross[2])) !== minor(face.total)
  )
    return null;
  const items: {
    description: string;
    amount: string;
    quantity: number;
    unitPrice: string;
  }[] = [];
  let units = 0;
  for (const line of table[4].split("\n")) {
    const row = line.match(
      /^(.+?) (\d{1,3}) *[×x] *(\d+\.\d\d) (\d+\.\d\d)(?: [A-Z])?$/,
    );
    if (!row) {
      if (!items.length || !/^\p{L}[\p{L} &'’-]{0,39}$/u.test(line))
        return null;
      items[items.length - 1].description += " " + line;
      continue;
    }
    if (
      !/\p{L}/u.test(row[1]) ||
      !minor(row[4]) ||
      +row[2] * Number(minor(row[3])) !== minor(row[4])
    )
      return null;
    units += Number(row[2]);
    items.push({
      description: row[1],
      quantity: Number(row[2]),
      unitPrice: row[3],
      amount: row[4],
    });
  }
  if (
    units !== Number(table[5]) ||
    items.reduce((sum, i) => sum + Number(minor(i.amount)), 0) !==
      minor(face.total)
  )
    return null;
  const symbol: Record<string, string> = { "£": "GBP", "€": "EUR" };
  const conflict =
    p.currency !== face.currency ||
    (!!table[6] && symbol[table[6]] !== face.currency);
  return {
    ...p,
    total: null,
    subtotal: null,
    tax: null,
    items: [],
    merchantName: local.merchantName,
    billDate: local.billDate,
    currency: face.currency,
    currencySource: local.currencySource,
    currencyWarning: conflict
      ? "Check the printed currency"
      : p.currencyWarning,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
    invoiceSuggestion: { ...face, items },
  };
}
