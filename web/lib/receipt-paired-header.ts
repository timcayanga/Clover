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
  // Greetings sometimes outrank a broken-up logo. Replace one only
  // when both headers print the proposed business on the next line.
  const opticalKey = (s: string) => key(s).replace(/[i1]/g, "l");
  if (
    /^welcometo/.test(opticalKey(current)) &&
    usable(visual) &&
    key(visual).length >= 5 &&
    [a, b].every((rows) =>
      rows.some(
        (row, i) =>
          /^welcometo/.test(opticalKey(row)) &&
          opticalKey((rows[i + 1] ?? "").replace(/^0 +/, "")) ===
            opticalKey(visual),
      ),
    )
  )
    return visual;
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

// A compact register timestamp can look numeric when a narrow lowercase L
// is read as 1. Require a literal month on at least one read, matching time,
// and the same year and day. Never infer a month from digits alone.
function compactRegisterDate(a: string, b: string): string | null {
  const read = (s: string) => {
    const m =
      /^([a-z]{3}|Ju1)(\d\d)['’](\d\d) +(0[1-9]|1[012]):([0-5]\d)(AM|PM)$/im.exec(
        s,
      );
    if (!m) return null;
    const month = months.indexOf(m[1].toLowerCase().replace("ju1", "jul")) + 1;
    if (!month) return null;
    const other = s
      .replace(m[0], "")
      .replace(/^Date: *(\d{1,2})-(\d{1,2})-(\d\d)$/gim, (line, mm, dd, yy) =>
        Number(mm) === month && Number(dd) === Number(m[2]) && yy === m[3]
          ? ""
          : line,
      );
    if (
      /\b(?:expiry|expires?|valid|delivery|due date|birth)\b|\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b|(?:[a-z]{3}|Ju1) *\d{1,2}['’ ,]+\d\d/i.test(
        other,
      )
    )
      return null;
    return {
      iso: "20" + m[3] + "-" + String(month).padStart(2, "0") + "-" + m[2],
      literal: !m[1].endsWith("1"),
      time: m.slice(4).join("").toLowerCase(),
    };
  };
  const x = read(a),
    y = read(b);
  if (
    !x ||
    !y ||
    !(x.literal || y.literal) ||
    x.iso !== y.iso ||
    x.time !== y.time
  )
    return null;
  const d = new Date(x.iso + "T00:00:00Z");
  return Number.isFinite(+d) &&
    +d < Date.now() + 86400000 &&
    d.toISOString().startsWith(x.iso)
    ? d.toISOString()
    : null;
}

// Two identical register timestamps a few seconds apart can be the payment
// and print times. Only resolve numeric month/day with US address evidence,
// both transcripts, and a third matching visual date. Never use majority
// voting when different calendar dates are printed.
function repeatedRegisterDate(
  a: string,
  b: string,
  visual: unknown,
): string | null {
  if (typeof visual !== "string") return null;
  const address =
    /\b(AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY) (\d{5})\b/.exec(
      b,
    );
  if (!address || !a.replace(/\b0(?=[A-Z] \d{5}\b)/g, "O").includes(address[0]))
    return null;
  const read = (s: string) => {
    const found = [
      ...s.matchAll(
        /^(\d\d)\/(\d\d)\/(\d\d) +((?:[01]\d|2[0-3]):[0-5]\d):[0-5]\d\b/gm,
      ),
    ];
    if (
      found.length < 2 ||
      found.length > 4 ||
      s
        .replace(
          /^(?:DEBIT TEND|CREDIT TEND|CASH TEND|CHANGE DUE) +\d+\.\d+\.\d\d$/gim,
          "",
        )
        .match(/\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b/g)?.length !== found.length ||
      /\b(?:expiry|expires?|valid until|delivery|due date|birth|dd\/mm)\b/i.test(
        s,
      )
    )
      return null;
    if (!found.every((m) => m.slice(1).join() === found[0].slice(1).join()))
      return null;
    const [, m, d, y, time] = found[0];
    return { iso: "20" + y + "-" + m + "-" + d, time };
  };
  const x = read(a),
    y = read(b);
  if (!x || !y || x.iso !== visual || y.iso !== visual || x.time !== y.time)
    return null;
  const dt = new Date(visual + "T00:00:00Z");
  return Number.isFinite(+dt) &&
    +dt < Date.now() + 86400000 &&
    dt.toISOString().startsWith(visual)
    ? dt.toISOString()
    : null;
}

// A possessive house name is often repeated on a menu item. Correct a
// one-letter OCR error only if the phone prints the complete corrected
// line and the merchant independently contains that same possessive.
function houseLabels(
  p: Bill,
  merchant: string,
  phone: string,
  visual: unknown,
) {
  if (typeof visual !== "string" || key(merchant) !== key(visual))
    return p.items;
  const lines = new Set(phone.split("\n").map((l) => l.trim().toLowerCase()));
  const names = merchant.match(/\b[a-z]{4,}['’]s\b/gi) ?? [];
  let changed = false;
  const items = p.items.map((item) => {
    for (const name of names) {
      const word = name.replace(/['’]/g, ""),
        old = item.description.split(" ")[0];
      if (
        !/^[a-z]+$/i.test(old) ||
        old.length !== word.length ||
        old[0].toLowerCase() !== word[0].toLowerCase() ||
        [...old.toLowerCase()].filter((c, i) => c !== word[i].toLowerCase())
          .length !== 1
      )
        continue;
      const description = word + item.description.slice(old.length);
      if (
        !lines.has(description.toLowerCase()) ||
        lines.has(item.description.toLowerCase()) ||
        p.items.some((i) => key(i.description) === key(description))
      )
        continue;
      changed = true;
      return { ...item, description };
    }
    return item;
  });
  return changed ? items : p.items;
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
    p.currency === h.currency &&
    !h.currencyWarning &&
    [p, h].every(
      (t) =>
        !receiptDateDisagreements(readReceiptOpticalEvidence(t.receiptText))
          .length,
    )
  ) {
    billDate =
      compactRegisterDate(a, b) ??
      (p.currency === "GBP"
        ? ukRegisterDate(a, b)
        : p.currency === "USD"
          ? repeatedRegisterDate(a, b, v.transaction_date)
          : null);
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
  const primaryLines = readReceiptOpticalEvidence(h.receiptText)
    .map((line) => line.text)
    .join("\n");
  const items = houseLabels(
    p,
    merchantName ?? "",
    b + "\n" + primaryLines,
    v.merchant_raw,
  );
  if (
    merchantName === p.merchantName &&
    billDate === p.billDate &&
    items === p.items
  )
    return p;
  return {
    ...p,
    merchantName,
    items,
    billDate,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A damaged short heading can survive the merge even when the visual
// transcript contains a longer, better reading. Offer it only for review.
export function reviewFaintHeading(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  const name = String(v.merchant_raw ?? "").trim();
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 95 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    !usable(name) ||
    !p.total ||
    Number(p.total) !== v.total ||
    !p.billDate ||
    p.billDate.slice(0, 10) !== v.transaction_date ||
    h.billDate !== p.billDate ||
    p.items.some((i) => key(i.description) === key(name))
  )
    return p;
  const a = header(readLocalReceiptOcrText(p.receiptText) ?? "");
  const b = header(readLocalReceiptOcrText(h.receiptText) ?? "");
  const evidence = v.parser_evidence as { source_text?: unknown } | undefined;
  const quoted = header(String(evidence?.source_text ?? ""));
  const old = key(p.merchantName ?? ""),
    proposed = key(name);
  if (
    old.length < 9 ||
    old.length >= proposed.length ||
    proposed.length > old.length * 1.6 ||
    key(a[0] ?? "") !== old ||
    key(quoted[0] ?? "") !== proposed ||
    old[0] !== proposed[0]
  )
    return p;
  const line = readReceiptOpticalEvidence(p.receiptText).find(
    (l) => key(l.text) === old,
  );
  if (!line || line.confidence == null || line.confidence >= 0.65) return p;
  // Postal districts may follow a street on the same line. Require a
  // single consistent district in each transcript, including the quote.
  const district = (rows: string[]) => {
    const keys = new Set(
      rows.flatMap((row) =>
        row.split(",").flatMap((part) => {
          const match = /^(\d{5})\s+([a-z]{5})/i.exec(part.trim());
          return match ? [match[1] + match[2].toLowerCase()] : [];
        }),
      ),
    );
    return keys.size === 1 ? [...keys][0] : null;
  };
  const place = district(quoted);
  if (!place || district(a) !== place || district(b) !== place) return p;
  // Compare letters in order, allowing dropped or misread characters.
  const matches = Array<number>(proposed.length + 1).fill(0);
  for (const c of old) {
    let diagonal = 0;
    for (let j = 1; j <= proposed.length; j++) {
      const prior = matches[j];
      matches[j] =
        c === proposed[j - 1] ? diagonal + 1 : Math.max(prior, matches[j - 1]);
      diagonal = prior;
    }
  }
  if (matches[proposed.length] * 4 < old.length * 3) return p;
  return {
    ...p,
    merchantName: name,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    confidence: Math.min(35, p.confidence),
  };
}

export function receiptEditDistance(a: string, b: string) {
  const costs = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = costs[0];
    costs[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = costs[j];
      costs[j] = Math.min(
        old + 1,
        costs[j - 1] + 1,
        prev + Number(a[i - 1] !== b[j - 1]),
      );
      prev = old;
    }
  }
  return costs[b.length];
}

// Two independent transcripts can corroborate a damaged heading without
// a common postcode. Require the quoted visual name, a matching purchase
// total and close first lines. Keep a complete existing name intact.
export function reviewDamagedHeading(
  p: Bill,
  h: Bill | null | undefined,
  v: Record<string, unknown>,
): Bill {
  const name = String(v.merchant_raw ?? "").trim(),
    target = key(name),
    old = key(p.merchantName ?? "");
  if (
    !h ||
    !p.backupParser?.schemaValidated ||
    (p.backupParser.confidence ?? 0) < 85 ||
    !usable(name) ||
    target.length < 14 ||
    !old ||
    old === target ||
    old.includes(target) ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    !p.total ||
    Number(p.total) !== v.total
  )
    return p;
  const quote = String(
    (v.parser_evidence as { source_text?: string })?.source_text ?? "",
  ).split(/\r?\n/)[0];
  if (key(quote) !== target) return p;
  const a = readLocalReceiptOcrText(p.receiptText),
    b = readLocalReceiptOcrText(h.receiptText);
  if (!a || !b || a === b) return p;
  const names = [a, b].map((t) => key(header(t)[0] ?? ""));
  if (
    names.some((n) => !n || n.length > 75 || n === target) ||
    !names.some((n) => n.startsWith(old) || n === old)
  )
    return p;
  const errors = names
    .map((n) => receiptEditDistance(n, target))
    .sort((x, y) => x - y);
  if (
    errors[0] > target.length * 0.18 ||
    errors[1] > target.length * 0.36 ||
    receiptEditDistance(old, target) > target.length * 0.6
  )
    return p;
  return {
    ...p,
    merchantName: name,
    requiresReview: true,
    confidence: Math.min(35, p.confidence),
    deviceItemEvidence: p.deviceItemEvidence ?? h.receiptText,
  };
}
