import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
} from "./local-receipt-ocr-envelope";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const header = (s: string) =>
  s
    .trim()
    .split(/\r?\n/)
    .slice(0, 12)
    .map((l) => l.trim())
    .filter(Boolean);
const usable = (s: string) =>
  /^[a-z][a-z '&.-]{3,60}$/i.test(s) &&
  !/\b(?:receipt|invoice|guest|order|table|register|cashier|payment|server|welcome|thank|subtotal|total|phone|street|road|customer|copy|tax|ticket|number|date|time|www)\b/i.test(
    s,
  );
function title(current: string, visual: string, a: string[], b: string[]) {
  const first = a[0] ?? "",
    second = b[0] ?? "";
  // Keep branch numbers in the original evidence. Only remove a suffix if the
  // printed header, device and visual name agree on the same store identifier.
  const branch = /^(.+?)\s+(?:#\s*\d{1,7}|\d{6,8})$/.exec(visual);
  if (
    branch &&
    usable(branch[1]) &&
    key(current) === key(visual) &&
    a.slice(0, 3).some((l) => l.toLowerCase() === visual.toLowerCase()) &&
    b
      .slice(0, 6)
      .some((l) =>
        (l + " ").toLowerCase().startsWith(visual.toLowerCase() + " "),
      ) &&
    [a, b].every((lines) =>
      lines.some((l) =>
        /\b(?:restaurants,? inc|register|drive ?thru|store #)\b/i.test(l),
      ),
    )
  )
    return branch[1].trim();
  // A URL can corroborate the trading name, but is a poor display name.
  if (
    usable(visual) &&
    key(first) === key(visual) &&
    /https?|www\.|\.com\b/i.test(current)
  ) {
    const domain = /(?:https?[:/ ]+|www\.)([a-z0-9-]+)\.com/i.exec(
      current,
    )?.[1];
    if (
      domain &&
      key(domain).length >= 5 &&
      (key(visual).includes(key(domain)) ||
        (key(first.split(" - ")[0]).length >= 5 &&
          key(domain).endsWith(key(first.split(" - ")[0])))) &&
      b.some((l) => l.toLowerCase().includes(domain.toLowerCase() + ".com")) &&
      second.split(" ")[0].toLowerCase() === first.split(" ")[0].toLowerCase()
    )
      return visual;
  }
  if (!usable(first) || !usable(visual) || key(current) !== key(visual))
    return current;
  // Recover a wrapped restaurant name only when the same suffix directly
  // precedes the street address in both reads.
  if (
    key(first) === key(visual) &&
    /^(?:[a-z]+ )?(?:restaurant|steakhouse|cafe|kitchen|grill)$/i.test(
      second,
    ) &&
    a[1]?.toLowerCase() === second.toLowerCase() &&
    /^\d+ /.test(a[2] ?? "") &&
    /^\d+ /.test(b[1] ?? "")
  )
    return visual + " " + second;
  // A short stylized name can be misread even when both optical headers agree.
  // Require matching address context and a small, bounded spelling difference.
  if (
    first === second &&
    /^[a-z]{5,16}$/i.test(first) &&
    first.length === visual.length &&
    first.slice(0, 2).toLowerCase() === visual.slice(0, 2).toLowerCase() &&
    [...key(first)].filter((c, i) => c !== key(visual)[i]).length <= 2 &&
    [a, b].every(
      (lines) =>
        /^\d+ /.test(lines[1] ?? "") &&
        lines.some((l) => /\b[A-Z]{2} \d{5}\b/.test(l)) &&
        !lines.some((l) => key(l) === key(visual)),
    )
  )
    return first;
  return current;
}

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function singleTimestamp(text: string) {
  const found = [
    ...text.matchAll(
      /\b(?:(\d{1,2})\/(\d{1,2})\/(\d{2}|20\d\d)|([A-Za-z]{3}) +(\d{1,2}), +(\d{2}|20\d\d)) +(\d{1,2}):([0-5]\d)\b/g,
    ),
  ];
  if (found.length !== 1) return null;
  const [token, m, d, y, word, day, year, h, min] = found[0];
  const rest = text.replace(token, " ");
  if (
    /\b(?:expires?|expiry|birth|valid until|due date|dd\/mm|issued on)\b|\b\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b|\b[a-z]{3} +\d{1,2}, +\d{2}/i.test(
      rest,
    ) ||
    Number(h) > 23
  )
    return null;
  if (m && Number(d) <= 12) return null;
  const mm = m ? Number(m) : months.indexOf(word.toLowerCase()) + 1;
  const iso =
    (y || year).padStart(4, "20") +
    "-" +
    String(mm).padStart(2, "0") +
    "-" +
    (d || day).padStart(2, "0");
  const date = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(+date) ||
    !date.toISOString().startsWith(iso) ||
    +date > Date.now() + 86400000
  )
    return null;
  return { iso, clock: h + ":" + min, named: !!word };
}

// Only recover a missing date. Require a UK market signal, two timed
// register dates and at least one undamaged day. Keep the result reviewable.
function ukRegisterDate(a: string, b: string) {
  if (!/\bco\. *uk\b/i.test(a) || !/\bco\. *uk\b/i.test(b)) return null;
  const read = (t: string) => {
    if (
      !t.includes("£") ||
      /\b(?:expires?|delivery|valid|refund|due date|appointment)\b/i.test(t) ||
      t.match(/[o\d]{1,4}[-/.][o\d]{1,2}[-/.]\d{2,4}\b/gi)?.length !== 1
    )
      return null;
    return /^([o\d]\d)\/(\d\d)\/(20\d\d) +([01]\d|2[0-3]):[0-5]\d[:.][0-5]\d$/im.exec(
      t,
    );
  };
  const x = read(a),
    y = read(b);
  if (
    !x ||
    !y ||
    !/^\d\d$/.test(x[1]) ||
    x[1] !== y[1].replace(/^o/i, "0") ||
    x[2] !== y[2] ||
    x[3] !== y[3] ||
    x[4] !== y[4]
  )
    return null;
  const iso = x[3] + "-" + x[2] + "-" + x[1],
    d = new Date(iso + "T00:00:00Z");
  return Number.isFinite(+d) &&
    +d <= Date.now() + 86400000 &&
    d.toISOString().startsWith(iso)
    ? d.toISOString()
    : null;
}

// Only adjust a newly extracted preview. Preserve the original transcripts and
// require review when a stronger header or timestamp replaces the visual guess.
export function pairedHeader(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
) {
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 90 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning
  )
    return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b) return p;
  const candidate = title(
    p.merchantName ?? "",
    String(v.merchant_raw ?? ""),
    header(a),
    header(b),
  );
  const merchantName =
    candidate && !p.items.some((i) => key(i.description) === key(candidate))
      ? candidate
      : p.merchantName;
  let billDate = p.billDate;
  if (
    !billDate &&
    !h.billDate &&
    p.currency === "GBP" &&
    h.currency === "GBP" &&
    !h.currencyWarning &&
    [p, h].every(
      (t) =>
        !receiptDateDisagreements(readReceiptOpticalEvidence(t.receiptText))
          .length,
    )
  ) {
    billDate = ukRegisterDate(a, b);
  }
  const x = singleTimestamp(a),
    y = singleTimestamp(b);
  if (
    x &&
    y &&
    x.iso === y.iso &&
    x.clock === y.clock &&
    x.named === y.named &&
    (!h.billDate || h.billDate.startsWith(x.iso)) &&
    [p, h].every(
      (t) =>
        !receiptDateDisagreements(readReceiptOpticalEvidence(t.receiptText))
          .length,
    )
  ) {
    const old = p.billDate?.slice(0, 10);
    // Correct only two known error shapes: a named month whose day was
    // mistaken for the year, or transposed day digits on an unambiguous date.
    const transposed =
      old &&
      old.slice(0, 8) === x.iso.slice(0, 8) &&
      old.slice(8) === x.iso[9] + x.iso[8];
    const shifted =
      x.named &&
      v.transaction_date === x.iso &&
      old === "20" + x.iso.slice(8) + "-" + x.iso.slice(5, 7) + "-01";
    if (transposed || shifted) billDate = x.iso + "T00:00:00.000Z";
  }
  if (merchantName === p.merchantName && billDate === p.billDate) return p;
  return {
    ...p,
    merchantName,
    billDate,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
