import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
const rows = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(s(?=\d+\.\d\d\))/g, "($")
    .replace(/[^a-z0-9]/g, "");
const dish = (s: string) => key(s.replace(/^\d+ +/, ""));
const price = /^(.+?) +[$£€₱]?(\d+\.\d\d)$/;
const cents = (s: string) => Math.round(Number(s) * 100);
const unsafe =
  /\b(?:cash|tax|tip|total|subtotal|balance|discount|refund|change|void|paid|order|table|guest|server|payment|card|tender|receipt|points|reward|visa|service|charge|thank|authorization)\b/i;

// Keep an option in its parent's description. The second transcript can
// order detached columns differently. Require unique names in both reads,
// a price anchor and the next priced item or a matching subtotal boundary.
export function restoreMenuDetails(p: Bill, h?: Bill | null): Bill {
  if (
    !h ||
    !p.total ||
    !p.items.length ||
    p.items.length > 120 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const primary = rows(a),
    other = rows(b);

  const items = p.items.map((item, j) => {
    if (
      !item.amount ||
      cents(item.amount) <= 0 ||
      p.items.filter((i) => dish(i.description) === dish(item.description))
        .length !== 1
    )
      return item;
    const candidates: string[] = [];
    for (let k = 0; k < primary.length - 2; k++) {
      // A comma-ended bundle can continue on the priced line. Require
      // both transcripts to agree on both lines and the next item.
      const bundle = /^(\d+) +([a-z '’-]+), +(\d+ [a-z ,'-]+,)$/i.exec(
        primary[k],
      );
      if (bundle && dish(bundle[2]) === dish(item.description)) {
        const tail = price.exec(primary[k + 1]),
          following = price.exec(primary[k + 2]);
        const count = tail && /^(\d+) +[a-z ,'-]+$/i.exec(tail[1]);
        const next = p.items[j + 1];
        const positions = other.flatMap((l, i) =>
          key(l) === key(primary[k]) ? [i] : [],
        );
        const idx = positions[0];
        if (
          tail &&
          count &&
          following &&
          next &&
          positions.length === 1 &&
          Number(bundle[1]) === parseInt(bundle[3]) + Number(count[1]) &&
          tail[2] === item.amount &&
          following[2] === next.amount &&
          dish(following[1]) === dish(next.description) &&
          key(other[idx + 1] ?? "") === key(primary[k + 1]) &&
          key(other[idx + 2] ?? "") === key(primary[k + 2]) &&
          !unsafe.test(bundle[3] + " " + tail[1])
        )
          candidates.push(bundle[3] + " " + tail[1]);
      }
      const m = price.exec(primary[k]);
      if (!m || m[2] !== item.amount || dish(m[1]) !== dish(item.description))
        continue;
      const skip = /^[A-Z]$/.test(primary[k + 1]) ? 1 : 0;
      const raw = primary[k + 1 + skip],
        boundary = primary[k + 2 + skip] ?? "";
      const option = raw.replace(/^[*=•]+ */, "").replace(/ +,/g, ",");
      if (
        !/^(?:(?:no|only|with|without|extra|add|side of|regular)\b|\d\/\d +)/i.test(
          option,
        ) ||
        unsafe.test(option) ||
        option.length > 90
      )
        continue;
      if (
        !/^[a-z /,'&()-]+$/i.test(
          option.replace(/^\d\/\d /, "").replace(/\(\$\d+\.\d\d\)$/, ""),
        )
      )
        continue;
      if (p.items.some((i) => key(i.description).includes(key(option))))
        continue;
      const matches = other.flatMap((l, i) => {
        const priced = price.exec(l);
        return key(l) === key(option) ||
          (priced?.[2] === item.amount && key(priced[1]) === key(option))
          ? [i]
          : [];
      });
      if (matches.length !== 1) continue;
      const pos = matches[0];
      const next = price.exec(boundary);
      if (!next) continue;
      const subtotal = /^sub *total:?$/i.test(next[1]);
      if (subtotal) {
        if (
          skip ||
          cents(next[2]) !==
            p.items.reduce((s, i) => s + cents(i.amount ?? ""), 0) ||
          !other.some((l) => /^sub *total\b/i.test(l))
        )
          continue;
      } else {
        const following = p.items[j + 1];
        if (
          !following ||
          following.amount !== next[2] ||
          dish(following.description) !== dish(next[1])
        )
          continue;
        const labels = other.map((l) => dish(price.exec(l)?.[1] ?? l));
        // Ignore a detached price or a clipped single-letter watermark
        // only between independently matched, consecutive dishes.
        const gap = other[pos - 1] ?? "";
        const detached: boolean = gap.replace(/^[$£€₱]/, "") === item.amount;
        const clipped: boolean =
          skip === 1 &&
          /^HappyCow$/i.test(gap) &&
          gap[0] === primary[k + 1] &&
          price.exec(other[pos - 2] ?? "")?.[2] === item.amount &&
          price.exec(other[pos + 1] ?? "")?.[2] === following.amount;
        const prev = pos - (detached || clipped ? 2 : 1);
        if (
          labels[prev] !== dish(item.description) ||
          labels[pos + 1] !== dish(following.description)
        )
          continue;
      }
      if (
        other.filter(
          (l) => dish(price.exec(l)?.[1] ?? l) === dish(item.description),
        ).length !== 1
      )
        continue;
      candidates.push(option);
    }
    return candidates.length === 1
      ? { ...item, description: item.description + " · " + candidates[0] }
      : item;
  });
  return items.some((i, j) => i !== p.items[j])
    ? {
        ...p,
        items,
        deviceItemEvidence: h.receiptText,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}

// A single counter-service meal may be preceded by card identifiers.
// Bypass backup only when both transcripts prove the entire charged table.
export function pairedCounterMeal(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.total ||
    p.total !== h.total ||
    !p.billDate ||
    p.billDate !== h.billDate ||
    !p.merchantName ||
    key(p.merchantName) !== key(h.merchantName ?? "") ||
    [p, h].some(
      (x) =>
        x.currency !== "USD" ||
        x.currencyWarning ||
        x.currencyMentions.some((c) => c !== "USD") ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        [x.discount, x.rounding, x.tip, x.serviceCharge].some(Number),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (
    !a ||
    !b ||
    a === b ||
    [a, b].some(
      (t) =>
        classifyUnsettledPurchaseDocument(t) ||
        /\b(?:void|refund|discount|tip|gratuity|change|balance|deposit|partial|cash|unpaid|service)\b|[€£₱]/i.test(
          t,
        ) ||
        key(rows(t)[0] ?? "") !== key(p.merchantName!),
    )
  )
    return null;
  if (
    [p, h].some((x) => {
      const e = readReceiptOpticalEvidence(x.receiptText);
      return (
        receiptDateDisagreements(e).length ||
        hasConflictingReceiptTotalReading(e)
      );
    })
  )
    return null;
  const m =
    /^FOR HERE\n([a-z][a-z &'’-]{3,60}) \$(\d+\.\d\d)\n(\d\/\d [a-z ,&'-]{4,80})\nSubtotal \$(\d+\.\d\d)\nSales Tax \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)(?:\n\d{1,3})?$/im.exec(
      a,
    );
  if (
    !m ||
    a.slice(m.index + m[0].length).trim() ||
    unsafe.test(m[1] + " " + m[3]) ||
    m[2] !== m[4] ||
    m[6] !== p.total ||
    !cents(m[2]) ||
    !cents(m[5]) ||
    cents(m[2]) + cents(m[5]) !== cents(m[6])
  )
    return null;
  const day = new Date(p.billDate);
  if (!Number.isFinite(day.getTime())) return null;
  const printedDay = day.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  if ([a, b].some((t) => !t.includes(printedDay))) return null;
  const amounts = (t: string) =>
    Array.from(t.matchAll(/\d+\.\d\d/g), (v) => v[0]).join("|");
  if (
    [a, b].some(
      (t) =>
        amounts(t) !== [m[2], m[4], m[5], m[6]].join("|") ||
        [m[1], m[3], "Subtotal", "Sales Tax", "Total"].some(
          (l) =>
            rows(t).filter(
              (s) => key(s.replace(/ +\$\d+\.\d\d$/, "")) === key(l),
            ).length !== 1,
        ),
    )
  )
    return null;
  if (
    [p, h].some(
      (x) => (x.tax && x.tax !== m[5]) || (x.subtotal && x.subtotal !== m[4]),
    )
  )
    return null;
  return {
    ...p,
    items: [
      { description: m[1] + " · " + m[3].replace(/ +,/g, ","), amount: m[2] },
    ],
    subtotal: m[4],
    tax: m[5],
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}
