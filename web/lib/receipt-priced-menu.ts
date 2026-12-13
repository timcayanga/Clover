import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";

const cents = (s: string) => Math.round(Number(s.replace(",", ".")) * 100);
const money = (n: number) => (n / 100).toFixed(2);
const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
const oneDigit = (a: number, b: number) =>
  String(a).length === String(b).length &&
  [...String(a)].filter((c, i) => c !== String(b)[i]).length === 1;

// The unit price and quantity provide an independent check on the extension.
// Recover at most one disputed digit, only if the whole table then matches
// both printed totals. Keep every repaired row editable and unconfirmed.
export function pricedMenu(
  p: Bill,
  server: string,
  phone: string,
): Bill | null {
  if (
    !phone ||
    phone === server ||
    p.currency === "MIXED" ||
    /[$£₱]|\b(?:USD|GBP|PHP|CAD|AUD|SGD|MYR)\b/i.test(server + "\n" + phone) ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.discount ||
    p.rounding ||
    p.tip ||
    p.serviceCharge ||
    /\b(?:refund|discount|void|deposit|coupon|remise|acompte|avoir|rabais|pourboire)\b/i.test(
      server + "\n" + phone,
    )
  )
    return null;
  const rows = server
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const heading = rows[0];
  if (
    !heading ||
    receiptNonMerchantText(heading, server) ||
    key(heading) !== key(phone.trim().split("\n")[0]) ||
    (p.merchantName && key(heading) !== key(p.merchantName))
  )
    return null;
  const start = rows.findIndex((l) => /\bP\.?U\.?\s+TOTAL$/i.test(l));
  const end = rows.findIndex((l) => /^TOTAL\s+EURO\s+\d+[.,]\d\d$/i.test(l));
  if (
    start < 1 ||
    end < start + 3 ||
    end > start + 100 ||
    !/^TVA\b/im.test(server)
  )
    return null;
  const total = cents(rows[end].split(/\s+/).pop()!);
  if (
    !total ||
    (p.total && cents(p.total) !== total) ||
    p.currencyMentions.some((c) => c !== "EUR") ||
    (p.currency !== "EUR" && p.currencySource !== "user_default")
  )
    return null;
  const due = rows.filter((l) => /^RESTE A PAYER\s+\d+[.,]\d\d$/i.test(l));
  if (
    due.length !== 1 ||
    cents(due[0].split(/\s+/).pop()!) !== total ||
    rows.filter((l) => /^TOTAL\b/i.test(l)).length !== 1
  )
    return null;
  const stamps = server.match(
    /^\s*(?:LUN|MAR|MER|JEU|VEN|SAM|DIM)\s+\d\d?\s+[A-ZÉÛ]{3,4}\s+20\d\d\s+\d\d?:\d\d\s*$/gim,
  );
  if (stamps?.length !== 1) return null;
  const [weekday, d, month, y] = stamps[0].trim().toUpperCase().split(/\s+/);
  const index = "JAN FEV MAR AVR MAI JUN JUL AOU SEP OCT NOV DEC"
    .split(" ")
    .indexOf(month.normalize("NFD").replace(/\p{M}/gu, ""));
  if (index < 0) return null;
  const date = new Date(Date.UTC(+y, index, +d));
  if (
    date.getUTCDate() !== +d ||
    date.getTime() > Date.now() + 86400000 ||
    "DIM LUN MAR MER JEU VEN SAM".split(" ")[date.getUTCDay()] !== weekday ||
    (p.billDate && date.toISOString().slice(0, 10) !== p.billDate.slice(0, 10))
  )
    return null;
  let sum = 0,
    repairs = 0;
  const items: Bill["items"] = [];
  for (const row of rows.slice(start + 1, end)) {
    const m = row.match(
      /^(?:(\d{1,2})\s+)?([\p{L}][\p{L} &'’.-]{1,80})\s+(\d{1,6}[.,]\d\d)\s+(\d{1,6}[.,]\d\d)$/u,
    );
    if (
      !m ||
      /\b(?:total|tva|service|carte|especes|taxe|solde|paid|payment|cash|balance)\b/i.test(
        m[2],
      )
    )
      return null;
    const q = Number(m[1] ?? 1),
      value = q * cents(m[3]),
      printed = cents(m[4]);
    if (!value || !printed) return null;
    if (value !== printed) {
      if (
        q < 2 ||
        ++repairs > 1 ||
        !oneDigit(value, printed) ||
        !phone.split("\n").some((l) => key(l).includes(key(m[2]))) ||
        !phone.includes(m[3])
      )
        return null;
    }
    sum += value;
    items.push({
      description: (q > 1 ? q + " × " : "") + m[2],
      amount: money(value),
    });
  }
  if (sum !== total) return null;
  return {
    ...p,
    merchantName: heading,
    currency: "EUR",
    currencySource: undefined,
    currencyMentions: ["EUR"],
    billDate: date.toISOString(),
    total: money(total),
    subtotal: money(total),
    tax: null,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(60, p.confidence),
  };
}
