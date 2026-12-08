import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
const cents = (value: number) => Math.round(value * 100);
export const stationText = (s: string) =>
  s.replace(/(\d),(\d\d)\b/g, "$1.$2").replace(/^Sub\/Tt[1l] /im, "Subtotal ");
// The offline suggestion always needs review. The server can skip vision
// only after an independent optical transcript matches the entire table.
export function stationMenu(p: Bill, a: string): Bill | null {
  if (
    !a ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    p.items.some(
      (i) =>
        i.participantIds?.length || i.complimentary || Number(i.amount) < 0,
    ) ||
    p.disputedSaleDate ||
    p.currency !== "USD" ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding
  )
    return null;
  if (
    classifyUnsettledPurchaseDocument(a) ||
    /refund|void|discount|change|deposit|unpaid|coupon|credit|[-−] *\d/i.test(a)
  )
    return null;
  const m =
    /^([A-Za-z][A-Za-z &'.]{2,55})\nStation \d+\n(SUN|MON|TUE|WED|THU|FRI|SAT) (\d\d?)\/(\d\d?)\/(\d\d) \d\d?:\d\d[ap]m\n([\s\S]{1,2000}?)\nSubtotal (\d+\.\d\d)\nTax (\d+\.\d\d)\nTotal (\d+\.\d\d)$/i.exec(
      stationText(a),
    );
  if (!m) return null;
  const iso =
    "20" + m[5] + "-" + m[3].padStart(2, "0") + "-" + m[4].padStart(2, "0");
  const date = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(+date) ||
    +date > Date.now() + 86400000 ||
    !date.toISOString().startsWith(iso)
  )
    return null;
  const day = date.toISOString();
  if (
    !day ||
    "SUN MON TUE WED THU FRI SAT".split(" ")[new Date(day).getUTCDay()] !==
      m[2].toUpperCase() ||
    (p.billDate && !p.billDate.startsWith(day.slice(0, 10)))
  )
    return null;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const line of m[6].split("\n")) {
    const row = /^(?:1 )?([*a-z][a-z '/&*.]{1,70}) (\d+\.\d\d)$/i.exec(line);
    if (!row) {
      if (!items.length || !/^\p{L}[\p{L} /&'.]{0,60}$/u.test(line))
        return null;
      continue;
    }
    if (
      +row[2] <= 0 ||
      /total|tax|cash|tend|payment|gratuity|tip|service charge/i.test(row[1])
    )
      return null;
    items.push({ description: row[1], amount: row[2] });
    sum += cents(+row[2]);
  }
  if (
    items.length < 2 ||
    sum !== cents(+m[7]) ||
    sum + cents(+m[8]) !== cents(+m[9]) ||
    cents(Number(p.total)) !== cents(+m[9])
  )
    return null;
  return {
    ...p,
    merchantName: m[1],
    billDate: day,
    items,
    subtotal: m[7],
    tax: m[8],
    total: m[9],
    reviewOnlyItems: [],
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
