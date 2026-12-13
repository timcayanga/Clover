import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { balanced, eligible, sum } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { key, meta, total } from "./receipt-layout-features";
import { editableReceiptItems } from "../../shared/split-bill-experience";

const minor = (n: unknown) =>
  typeof n === "number" &&
  n > 0 &&
  n < 1e8 &&
  Math.abs(n * 100 - Math.round(n * 100)) < 1e-6
    ? Math.round(n * 100)
    : NaN;
const glyph = (s: string) =>
  key(s.replace(/×/g, "x")).replace(/[il1]/g, "l").replace(/0/g, "o");
const taxes = /^(?:sales tax|tax|gst|hst|vat|sttx|igic)\b/i;
const service = /^service (?:charge|fee)\b/i;

// An independent optical row must support every visual charge. Consume
// each occurrence once. Never use generated source_text as optical proof.
export function recoverWitnessedBasket(
  p: Bill,
  v: Record<string, unknown> | undefined,
  source: string,
) {
  if (
    !v ||
    !p.requiresReview ||
    !p.backupParser?.schemaValidated ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    v.line_items.length > 100 ||
    typeof v.confidence_score !== "number" ||
    !(v.confidence_score >= 85) ||
    !p.currency ||
    p.currency === "MIXED" ||
    v.currency !== p.currency ||
    v.discount ||
    v.tip ||
    p.tip ||
    p.rounding ||
    (Array.isArray(v.split_allocations) && v.split_allocations.length) ||
    editableReceiptItems(p).length
  )
    return p;
  const t = readLocalReceiptOcrText(source) ?? source;
  if (
    !eligible(p, t) ||
    classifyUnsettledPurchaseDocument(t) ||
    /\b(?:discount|optional|deposit|coupon|cashback|rounding|refund|gratuity|suggested|credit note|split tender)\b|[-−]\s*[$£€]?\d+[.,]\d\d/i.test(
      t,
    )
  )
    return p;
  const pay = minor(v.total),
    tax = v.tax ? minor(v.tax) : 0,
    fee = v.service_charge ? minor(v.service_charge) : 0;
  if (!pay || (p.total && Number(p.total) !== pay / 100)) return p;
  const lines = t
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length > 350) return p;
  const rows: { label: string; value: number }[] = [];
  let proved = false;
  for (const line of lines) {
    const m = line.match(/^(.+?)\s+[$£€₱]?\s*(\d[\d ]*?)[., ](\d\s?\d)$/);
    if (!m) continue;
    const label = m[1].replace(/[:= ]+$/, ""),
      value = Number((m[2] + m[3]).replace(/ /g, ""));
    if (total.test(label) || /^sldo pte$/i.test(label)) {
      if (value !== pay) return p;
      // A missing decimal separator needs an independent, intact
      // occurrence (for example the matching card tender).
      if (
        !/[.,]\d\d$/.test(line) &&
        !lines.some(
          (other) =>
            other !== line &&
            /^(?:credit|debit|crdt|card|visa|mastercard|paid|payment|cash|tend)\b/i.test(
              other,
            ) &&
            other.replace(",", ".").endsWith(money(pay)),
        )
      )
        return p;
      proved = true;
    } else if (/[.,]\d\d$/.test(line)) rows.push({ label, value });
  }
  if (!proved) return p;
  const take = (value: number, matches: (s: string) => boolean) => {
    const i = rows.findIndex((r) => r.value === value && matches(r.label));
    if (i < 0) return false;
    rows.splice(i, 1);
    return true;
  };
  if (
    (tax && !take(tax, (s) => taxes.test(s))) ||
    (fee && !take(fee, (s) => service.test(s)))
  )
    return p;
  const items: Bill["items"] = [];
  for (const r of v.line_items) {
    const name = typeof r?.description === "string" ? r.description.trim() : "",
      value = minor(r?.amount),
      q = r?.quantity ?? 1;
    if (
      !value ||
      name.length > 140 ||
      glyph(name).length < 3 ||
      meta.test(name) ||
      taxes.test(name) ||
      service.test(name) ||
      !(typeof r.confidence_score === "number" && r.confidence_score >= 82) ||
      r.participant_allocations?.length ||
      (r.currency && r.currency !== p.currency) ||
      !Number.isSafeInteger(q) ||
      q < 1 ||
      q > 999 ||
      (r.unit_price != null && minor(r.unit_price) * q !== value)
    )
      return p;
    if (
      !take(value, (s) => {
        const count = s.match(/^(\d+)[.]?\s+(?:[x×]\s+)?(.+)$/i);
        return (
          (q === 1 && glyph(s) === glyph(name)) ||
          (!!count && Number(count[1]) === q && glyph(count[2]) === glyph(name))
        );
      })
    )
      return p;
    items.push({
      description: q > 1 ? q + " × " + name : name,
      quantity: q,
      unitPrice: r.unit_price == null ? null : money(minor(r.unit_price)),
      amount: money(value),
    });
  }
  if (v.subtotal != null && minor(v.subtotal) !== sum(items)) return p;
  return balanced(p, items, pay, { tax, fee }) ?? p;
}
