import type { ReceiptPreviewResult as Bill } from "./split-bill";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { minor } from "./receipt-balanced-columns";
import { readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
const plain = (s: string) => norm(s.normalize("NFD"));
const clean = (s: string) => s.replace(/^1\s+/, "").trim();
function weak(p: Bill, lines: OpticalTextLine[]) {
  if (
    !p.total ||
    !p.merchantName ||
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.participants.length ||
    p.splitAllocations.length ||
    !p.items.length ||
    p.items.some((i) => i.participantIds?.length || !minor(i.amount)) ||
    p.items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(p.total)
  )
    return [];
  const targets = new Set(
    [p.merchantName, ...p.items.map((i) => i.description)].map(norm),
  );
  const words = new Set(
    lines
      .flatMap((l) => l.text.toLowerCase().split(/[^a-z]+/))
      .filter((w) => w.length >= 5),
  );
  const near = (w: string) =>
    [...words].some(
      (v) =>
        w.length === v.length &&
        [...v].filter((c, i) => c !== w[i]).length === 1,
    );
  return lines.filter(
    (l) =>
      (/[a-z]\\[a-z]/i.test(l.text) ||
        /\u0323/u.test(l.text.normalize("NFD")) ||
        l.text
          .toLowerCase()
          .split(/[^a-z]+/)
          .some(near)) &&
      (l.confidence ?? 1) < 0.81 &&
      targets.has(norm(l.text)) &&
      /\p{L}{3}/u.test(l.text),
  );
}
export function needsSpellingView(p: Bill) {
  return weak(p, readReceiptOpticalEvidence(p.receiptText)).length > 0;
}
// Compare the same printed position only. A different spelling needs both
// stronger OCR and an independent occurrence of the corrected word.
export function corroborateSpelling(p: Bill, other: OpticalTextLine[]) {
  const original = readReceiptOpticalEvidence(p.receiptText),
    changes = new Map<string, string>();
  const words = new Set(
    original.flatMap((l) => l.text.toLowerCase().split(/[^a-z]+/)),
  );
  for (const l of weak(p, original)) {
    const before = norm(l.text);
    if (original.filter((o) => norm(o.text) === before).length !== 1) continue;
    const matches = other.filter(
      (o) =>
        Math.abs(norm(clean(o.text)).length - before.length) <= 1 &&
        (o.confidence ?? 0) >
          (l.confidence ?? 1) + (l.text.includes("\\") ? 0 : 0.02) &&
        Math.abs(o.box[0] - l.box[0]) < 0.04 &&
        Math.abs(o.box[1] - l.box[1]) < 0.014,
    );
    if (matches.length !== 1) continue;
    const after = clean(matches[0].text);
    if (!after || after === l.text || /\d/.test(after + l.text)) continue;
    const a = l.text.toLowerCase().split(/[^a-z]+/),
      b = after.toLowerCase().split(/[^a-z]+/);
    const changed = b.filter((w, i) => a[i] !== w);
    const repeated =
      a.length === b.length &&
      changed.length === 1 &&
      changed[0].length >= 5 &&
      words.has(changed[0]) &&
      before.length === norm(after).length &&
      [...before].filter((c, i) => c !== norm(after)[i]).length === 1;
    const mark =
      plain(after) === plain(l.text) &&
      /\u0323/u.test(l.text.normalize("NFD")) &&
      !/[\u0300-\u036f]/.test(after.normalize("NFD"));
    // A low-confidence slash can be a broken letter. Require an
    // independent repeated word at the same position on the detail view.
    const twin =
      /^([a-z]{3,}) +\1$/i.test(after) &&
      norm(l.text.replace("\\", "l")) === norm(after);
    if (repeated || mark || twin) changes.set(before, after);
  }
  if (!changes.size) return p;
  return {
    ...p,
    merchantName: changes.get(norm(p.merchantName ?? "")) ?? p.merchantName,
    items: p.items.map((i) => ({
      ...i,
      description: changes.get(norm(i.description)) ?? i.description,
    })),
    requiresReview: true,
    confidence: Math.min(50, p.confidence),
  };
}
