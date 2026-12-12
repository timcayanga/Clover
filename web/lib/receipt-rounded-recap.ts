import type { ReceiptPreviewResult as Bill } from "./split-bill";

// Keep the printed basket available for review when a till rounds the amount
// paid. Never manufacture an adjustment or distribute the difference.
export function roundedRegisterRecap(p: Bill, rows: string[]): Bill | null {
  if (
    p.disputedSaleDate ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.discount, p.rounding, p.tip].some(Number)
  )
    return null;
  const price =
    /^(.+?)\s+(?:(USD|CAD|AUD|NZD|SGD|EGP|PHP|GBP|EUR|INR|MYR|HKD)\s+)?[$£€₱]?\s*(\d{1,7})[.,]\s*(\d{2})$/;
  const money = (s: string) => {
    const m = price.exec(s);
    return m
      ? {
          title: m[1].replace(/[:.]+$/, "").trim(),
          code: m[2],
          cents: Number(m[3]) * 100 + Number(m[4]),
        }
      : null;
  };
  const netAt = rows.findIndex((s) => /^sub[ -]?total\b/i.test(s));
  if (netAt < 1) return null;
  const amounts = rows.map(money),
    net = amounts[netAt];
  if (!net || !/^sub[ -]?total$/i.test(net.title)) return null;
  const charges: Bill["items"] = [];
  let i = netAt + 1;
  for (; i < rows.length && i <= netAt + 2; i++) {
    const v = amounts[i];
    if (
      !v ||
      !/^(?:\d+(?:\.\d+)?%\s+)?(?:gst|vat|sales tax|svc charge|service charge)(?:\s*\(\s*\d+(?:\.\d+)?%\s*\))?$/i.test(
        v.title,
      )
    )
      break;
    charges.push({ description: v.title, amount: (v.cents / 100).toFixed(2) });
  }
  if (!charges.length) return null;
  const total = amounts[i],
    paid = amounts[i + 1];
  if (
    !total ||
    !/^(?:\d{1,2}:\d{2}\s+)?(?:grand )?total$/i.test(total.title) ||
    !paid ||
    !/^(?:(?:payment\s*-\s*)?(?:cash|visa|master(?:card)?|card))$/i.test(
      paid.title,
    ) ||
    paid.cents !== total.cents ||
    (p.total && Math.round(100 * Number(p.total)) !== total.cents)
  )
    return null;
  if (amounts.slice(i + 2).some(Boolean)) return null;
  const diff =
    total.cents -
    net.cents -
    charges.reduce((n, c) => n + Math.round(Number(c.amount) * 100), 0);
  if (!diff || Math.abs(diff) > 5) return null;
  let start = netAt - 1;
  while (start >= 0 && amounts[start]) start--;
  if (
    start < 0 ||
    !/^(?:cashier\s*[:#]|qty\s+[il]tem\s+price$|.*\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?$)/i.test(
      rows[start],
    )
  )
    return null;
  const goods = amounts.slice(start + 1, netAt).filter((v) => v !== null);
  if (
    !goods.length ||
    goods.some(
      (v) =>
        !v.cents ||
        !/\p{L}/u.test(v.title) ||
        /\b(?:total|subtotal|tax|discount|refund|balance|void|cashier|date|time|receipt)\b/i.test(
          v.title,
        ),
    ) ||
    goods.reduce((n, v) => n + v.cents, 0) !== net.cents
  )
    return null;
  const denominated = amounts
    .slice(start + 1, i + 2)
    .flatMap((v) => (v?.code ? [v.code] : []));
  if (denominated.some((c) => c !== p.currency)) return null;
  return {
    ...p,
    total: (total.cents / 100).toFixed(2),
    items: [
      ...goods.map((g) => ({
        description: g.title,
        amount: (g.cents / 100).toFixed(2),
      })),
      ...charges,
    ],
    subtotal: (net.cents / 100).toFixed(2),
    tax: null,
    serviceCharge: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 65),
  };
}
