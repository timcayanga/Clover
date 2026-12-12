import { koreanReceiptDate } from "./korean-receipt";
import { splitReceiptPromotionalFooter } from "./receipt-promotional-footer";
type ReceiptDateDetails = {
  transaction_date: string | null;
  receipt_type?: string | null;
  parser_evidence?: {
    source_text?: string | null;
  } | null;
};

type ReceiptDateContext = {
  referenceDate?: Date | string | null;
  sourceLocale?: string | null;
};

const monthIndexes = new Map<string, number>(
  [
    ["jan", 1], ["january", 1], ["feb", 2], ["february", 2], ["mar", 3], ["march", 3],
    ["apr", 4], ["april", 4], ["may", 5], ["jun", 6], ["june", 6], ["jul", 7], ["july", 7],
    ["aug", 8], ["august", 8], ["sep", 9], ["sept", 9], ["september", 9], ["oct", 10],
    ["october", 10], ["nov", 11], ["november", 11], ["dec", 12], ["december", 12],
  ] as const
);

const toIsoDate = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

export const normalizePrintedMonth = (sourceText: string) => {
  // A shopping centre unit range such as #04-02/14, #04-32/33
  // is not a transaction date. Mask only the range in the date reader.
  sourceText = sourceText.replace(/#\d{1,3}-\d{1,4}\/\d{1,4}, *#?\d{1,3}-\d{1,4}\/\d{1,4}\b/g, " ");
  // POS dates can use a dotted abbreviation between two hyphens. Preserve
  // surrounding text so expiry and permit labels still apply to the date.
  sourceText = sourceText.replace(/(?<![\p{L}\d_-])(\d{1,2})-([A-Za-z]{3,9})\.?-(20\d{2}|\d{2})(?![\p{L}\d_-])/gu,
    (raw, day: string, month: string, year: string) =>
      monthIndexes.has(month.toLowerCase()) ? [day, month, year].join(" ") : raw);
  // Correct a zero inside a printed month only in a complete date.
  // The month dictionary and calendar check still reject invalid dates.
  return sourceText.replace(/\b(\d{1,2}[ \t]+)([a-z0]{3,9})(?=,?[ \t]+20\d{2}\b)/gi,
    (_, day: string, month: string) => day + month.replace(/0/g, "o"));
};

export const getExplicitEvidenceDates = (sourceText: string) => {
  sourceText = normalizePrintedMonth(sourceText);
  const dates = new Set<string>();
  const add = (year: number, month: number, day: number) => {
    const iso = toIsoDate(year, month, day);
    if (iso) dates.add(iso);
  };

  for (const match of sourceText.matchAll(/\b(20\d{2})\s*(?:[-/.]|年)\s*(\d{1,2})\s*(?:[-/.]|月)\s*(\d{1,2})(?:日)?\b/g)) {
    add(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  for (const match of sourceText.matchAll(/\b(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(20\d{2}|\d{2})\b/g)) {
    const left = Number(match[1]);
    const right = Number(match[2]);
    const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    add(year, left, right);
    if (left !== right) add(year, right, left);
  }
  for (const match of sourceText.matchAll(/\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(20\d{2})\b/gi)) {
    const month = monthIndexes.get(match[1].toLowerCase());
    if (month) add(Number(match[3]), month, Number(match[2]));
  }
  for (const match of sourceText.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})[,]?\s+(20\d{2})\b/gi)) {
    const month = monthIndexes.get(match[2].toLowerCase());
    if (month) add(Number(match[3]), month, Number(match[1]));
  }

  // POS clocks often print a short year. Require the adjacent clock so item
  // descriptions and month/quantity pairs cannot become purchase dates.
  for (const match of sourceText.matchAll(/\b(\d{1,2})[ \t]+([a-z]{3,9})[ \t]+(\d{2})(?=[ \t]+(?:[01]?\d|2[0-3]):[0-5]\d\b)/gi)) {
    const month = monthIndexes.get(match[2].toLowerCase());
    if (month) add(2000 + Number(match[3]), month, Number(match[1]));
  }

  return Array.from(dates);
};

// Keep the separator consistent and avoid matching a fragment of an ISO date.
export const numericReceiptDatePattern = /\b(\d{1,2})([-/.])(\d{1,2})\2(20\d{2}|\d{2})\b/g;

export function validNumericReceiptDates(text: string) {
  return [...text.matchAll(numericReceiptDatePattern)].filter(([, left, , right, value]) => {
    const year = value.length === 2 ? 2000 + Number(value) : Number(value);
    return toIsoDate(year, Number(left), Number(right)) || toIsoDate(year, Number(right), Number(left));
  });
}

export function hasOnlyAmbiguousNumericDates(text: string, matches = validNumericReceiptDates(text)) {
  return matches.length > 0 && matches.every(([, left, , right]) =>
    Number(left) !== Number(right) && Number(left) >= 1 && Number(left) <= 12 &&
    Number(right) >= 1 && Number(right) <= 12);
}

const purchaseDateLabel = /\b(?:purchase|transaction|sale|order)\s+(?:date(?:\s*(?:and|\/|&)\s*time)?|time|timestamp)\b|\b(?:purchased|sold)\s+(?:on|at)\b/iu;
const otherDateLabel = /\b(?:re\s*-?\s*printed|printed|expires|validity|promo expiry)(?=\s*[:：])|\b(?:(?:re\s*-?\s*print(?:ed)?|print(?:ed)?|payment|settlement|posting|posted|terminal(?: local)?|authorization|authorisation|processing|expiry|expiration|due|invoice)\s+(?:date(?:\s*(?:and|\/|&)\s*time)?|time|timestamp)|(?:re\s*-?\s*printed|printed|paid|settled|posted|authorized|authorised)\s+(?:on|at)|returns?(?: with receipt)? (?:by|until|through|thru)|(?:valid|good)\s+(?:until|through|thru|to)|(?:offer|promo(?:tion)?|coupon|voucher)\s+(?:expires|ends)|expires(?:\s+on)?|date\s+issued|date\s+of\s+birth)\b/iu;
const ordinaryDateLabel = /\b(?:date(?:\s*(?:and|\/|&)\s*time)?)\s*[:：]/iu;
const dateLabels = new RegExp(
  [purchaseDateLabel, otherDateLabel, ordinaryDateLabel].map(pattern => pattern.source).join("|"), "giu",
);

export function resolveReceiptPurchaseDateRoles(source: string): { date: string | null } | null {
  const { body, footer } = splitReceiptPromotionalFooter(source.normalize("NFKC"));
  // Reuse the locale parser's labeled-date and clock validation. Do not let a
  // later print/expiry date replace a Korean purchase date during role repair.
  const koreanLines = body.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (koreanLines.some(line => /^(?:(?:거래|결제|승인|구매)일(?:자|시)?|날짜)\s*(?:[:：]|\s|$)/u.test(line))) {
    return { date: koreanReceiptDate(koreanLines) };
  }
  const primary = new Set<string>();
  const ordinary = new Set<string>();
  const invoiceDates = new Set<string>();
  const distinctOrdinary = new Set<string>();
  const lines = body.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const invoiceHeading = lines.slice(0, 12).some(line => /^(?:(?:sales|tax|vat|official)\s+)?invoice\s*$/iu.test(line));
  let hasPurchaseLabel = false;
  let hasSeparatedRole = Boolean(footer && getExplicitEvidenceDates(footer).length);
  let pendingLabel = "";
  for (const [index, line] of lines.entries()) {
    if (/\b(?:accred(?:itation)?|printer permit|validity|PTU[N]?)\b/i.test(line) && !purchaseDateLabel.test(line)) {
      hasSeparatedRole ||= getExplicitEvidenceDates(line).length > 0;
      pendingLabel = "date issued";
      continue;
    }
    const labels = [...line.matchAll(dateLabels)];
    const segments = [{ label: pendingLabel, text: line.slice(0, labels[0]?.index ?? line.length) },
      ...labels.map((match, index) => ({
        label: match[0],
        text: line.slice(match.index + match[0].length, labels[index + 1]?.index),
      }))];
    pendingLabel = "";
    for (const { label, text } of segments) {
      const excluded = otherDateLabel.test(label);
      const explicit = purchaseDateLabel.test(label);
      hasSeparatedRole ||= excluded || explicit;
      const dates = getExplicitEvidenceDates(text);
      if (label && !dates.length && /^[\s:：-]*$/u.test(text)) pendingLabel = label;
      hasPurchaseLabel ||= explicit;
      const invoiceIssue = invoiceHeading && /^(?:date issued|invoice date)$/iu.test(label) &&
        !lines.slice(Math.max(0, index - 4), index + 1).some(entry => /\b(?:printer|accred(?:itation)?|permit|PTU[N]?)\b/iu.test(entry));
      if (invoiceIssue) {
        for (const date of dates) invoiceDates.add(date);
      }
      if (excluded || !dates.length) continue;
      if (!explicit) distinctOrdinary.add(dates.sort().join(","));
      for (const date of dates) (explicit ? primary : ordinary).add(date);
    }
  }
  if (!hasSeparatedRole && distinctOrdinary.size <= 1) return null;
  const candidates = hasPurchaseLabel ? primary : ordinary.size ? ordinary : invoiceDates;
  return { date: candidates.size === 1 ? [...candidates][0] : null };
}

const toUtcDayNumber = (value: Date | string | null | undefined) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
};

const resolveRecentEvidenceDate = (
  dates: string[],
  referenceDate: Date | string | null | undefined
) => {
  const referenceDay = toUtcDayNumber(referenceDate);
  if (referenceDay === null || dates.length < 2) return null;

  const ranked = dates
    .map((date) => ({ date, distance: Math.abs((toUtcDayNumber(date) ?? Number.POSITIVE_INFINITY) - referenceDay) }))
    .sort((left, right) => left.distance - right.distance);
  const best = ranked[0];
  const runnerUp = ranked[1];

  // Camera receipts are overwhelmingly uploaded on or shortly after the
  // purchase. Use that evidence only when one interpretation is recent and
  // the competing interpretation is materially farther away. Old receipts
  // remain ambiguous instead of being silently rewritten.
  return best && runnerUp && best.distance <= 7 && runnerUp.distance - best.distance >= 30
    ? best.date
    : null;
};

export const repairReceiptDateFromEvidence = <T extends ReceiptDateDetails>(
  details: T,
  trustedSourceText?: string | null,
  context: ReceiptDateContext = {}
): T => {
  if (details.receipt_type === "wallet_transfer" || details.receipt_type === "travel_ticket") return details;
  const currentDate = /^20\d{2}-\d{2}-\d{2}$/.test(details.transaction_date ?? "")
    ? details.transaction_date
    : null;
  // Prefer Clover's own OCR/text extraction over model-returned evidence. A
  // model can transcribe the same wrong year into parser_evidence, while the
  // locally extracted receipt text remains an independent source of truth.
  const sourceText = trustedSourceText?.trim() || details.parser_evidence?.source_text?.trim() || "";
  if (!sourceText) return details;

  const roleDecision = resolveReceiptPurchaseDateRoles(sourceText);
  if (roleDecision) {
    return roleDecision.date === details.transaction_date ? details : { ...details, transaction_date: roleDecision.date };
  }

  const explicitEvidenceDates = getExplicitEvidenceDates(splitReceiptPromotionalFooter(sourceText).body);
  // A receipt with one explicit, valid date is stronger evidence than a model
  // transcription. This also repairs month/day hallucinations, not only an
  // incorrect year. Ambiguous numeric dates intentionally produce multiple
  // candidates and continue through the conservative matching path below.
  if (explicitEvidenceDates.length === 1) {
    const [explicitDate] = explicitEvidenceDates;
    return explicitDate === currentDate
      ? details
      : {
          ...details,
          transaction_date: explicitDate,
      };
  }

  const recentEvidenceDate = resolveRecentEvidenceDate(explicitEvidenceDates, context.referenceDate);
  if (recentEvidenceDate && recentEvidenceDate !== currentDate) {
    return {
      ...details,
      transaction_date: recentEvidenceDate,
    };
  }

  // A model may return the printed short date despite the ISO schema prompt.
  // Normalize only a supported interpretation; never guess an ambiguous date.
  if (!currentDate) {
    const reportedDates = getExplicitEvidenceDates(details.transaction_date ?? "");
    const supported = reportedDates.filter(date => explicitEvidenceDates.includes(date));
    return supported.length === 1 ? { ...details, transaction_date: supported[0] } : details;
  }

  const monthDay = currentDate.slice(4);
  const matchingEvidenceDates = explicitEvidenceDates.filter((date) => date.slice(4) === monthDay);
  const uniqueMatch = matchingEvidenceDates.length === 1 ? matchingEvidenceDates[0] : null;
  if (!uniqueMatch || uniqueMatch === currentDate) return details;

  return {
    ...details,
    transaction_date: uniqueMatch,
  };
};

// A US merchant address can disambiguate a single month-first sale date.
// The account currency alone is weak evidence, particularly for travelers.
export function suggestedUSPurchaseDate(text: string, corroborated = false) {
  const header = text.split(/\r?\n/).slice(0, 14).join("\n");
  const stateZip =
    /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY),?[ \t]+\d{5}(?:-\d{4})?\b/i;
  const hasState = header.split(/\r?\n/).some((line) => {
    const match = stateZip.exec(line);
    return (
      match &&
      (/^[A-Z]{2}/.test(match[0]) || /, *$/.test(line.slice(0, match.index)))
    );
  });
  const phone = /\b[2-9]\d{2}\)?[ .-]+\d{3}[ .-]+\d{4}\b/;
  const street =
    /\b\d{1,6}[ \t]+[^\n]{1,55}\b(?:st|street|ave|avenue|rd|road|blvd|drive|dr|hwy|lane|ln)\b/i;
  const address = street.test(header);
  const phoneNumber = phone.test(header);
  // A register may omit the ZIP. Require a city and uppercase US state,
  // the domestic phone on the following line, and a dated customer copy.
  const statePhone = /^[A-Z][A-Za-z .'-]+, (?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\r?\n\(?[2-9]\d{2}\)?[ .-]+\d{3}[ .-]+\d{4}$/m;
  const datedCopy = /^customer copy\r?\n\d{1,2}\/\d{1,2}\/20\d{2} [0-1]?\d:[0-5]\d(?::[0-5]\d)? [AP]M$/im;
  const strong = (hasState && (phoneNumber || address)) || (statePhone.test(header) && datedCopy.test(header));
  // Weaker regional clues are usable only if a second reader agrees.
  const supported =
    corroborated &&
    ((hasState && /\b\d{2,6} +[a-z]/i.test(header)) ||
      (address && phoneNumber && /(?:^|\n)\d{5}(?:\n|$)/.test(header)) ||
      (address &&
        /, *[A-Z]{2}\.? *$/m.test(header) &&
        /\b(?:table|guests?)\b/i.test(header)));
  if (!strong && !supported) return null;
  return reviewUSNumericDate(text, corroborated && hasState);
}

// Call only after establishing US location independently. This remains a
// review suggestion because both calendar orders are valid.
export function reviewUSNumericDate(text: string, allowRepeated = false) {
  const dates = validNumericReceiptDates(text);
  if (
    !dates.length ||
    !hasOnlyAmbiguousNumericDates(text, dates) ||
    dates.some((match) => match[0] !== dates[0][0]) ||
    (dates.length > 1 && !allowRepeated)
  )
    return null;
  const [token, month, separator, day, year] = dates[0];
  if (!["/", "-"].includes(separator) || /\bdd[/-]mm\b/i.test(text))
    return null;
  const row = text
    .split(/\r?\n/)
    .filter((line) => line.includes(token))
    .join("\n");
  if (
    !row ||
    otherDateLabel.test(row) ||
    /\b(?:expiry|expires|valid until|birth|reprint|due date)\b/i.test(row)
  )
    return null;
  if (getExplicitEvidenceDates(text.split(token).join(" ")).length) return null;
  const iso = toIsoDate(
    Number(year) + (year.length === 2 ? 2000 : 0),
    Number(month),
    Number(day),
  );
  return iso ? iso + "T00:00:00.000Z" : null;
}
// POS printers often omit the space after a comma or use hyphens
// between a day and a spelled-out month.
export function singlePrintedPurchaseDate(text: string) {
  const normalized = text
    // Thermal apostrophes can look like degree signs. Require a timestamp.
    .replace(/\b([a-z]{3,9} *\d{1,2})[°’'] *(\d{2})(?=\s+\d{1,2}:\d{2})/gi, "$1'$2")
    .replace(/\b([a-z]{3,9} \d{1,2}),(?=20\d\d\b)/gi, "$1, ")
    .replace(/\b(\d{1,2})-([a-z]{3,9})-(20\d{2})(?=\b)/gi, "$1 $2 $3");
  // OCR may read the second slash on a register timestamp as a comma.
  // Only the labeled clock line is eligible. Both possible dates still go
  // through calendar validation and the existing ambiguity checks.
  const timestampText = normalized.replace(
    /^(date\s*\/\s*time\s*:?\s*)(\d{1,2}\/\d{1,2}),(20\d{2}|\d{2})(?=[ \t]+(?:[01]?\d|2[0-3]):[0-5]\d[ \t]*$)/gim,
    "$1$2/$3",
  );
  const dates = getExplicitEvidenceDates(timestampText);
  const clocks = normalized.matchAll(
    /\b(?:(\d{1,2})[ -]?([a-z]{3,9})[ -]|([a-z]{3,9})[ ]?(\d{1,2})['’/])(\d{2})(?=\s+(?:[01]?\d|2[0-3]):[0-5]\d)/gi,
  );
  // Register timestamps can put the clock before a compact month stamp.
  for (const line of normalized.split(/\r?\n/)) {
    if (!/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/.test(line)) continue;
    for (const [, name, day, year] of line.matchAll(/\b([a-z]{3})\.(\d{1,2})['’](\d{2})\b/gi)) {
      const month = monthIndexes.get(name.toLowerCase());
      if (!month) continue;
      const iso = toIsoDate(2000 + Number(year), month, Number(day));
      if (iso && !dates.includes(iso)) dates.push(iso);
    }
  }
  for (const [, dayFirst, monthLast, monthFirst, dayLast, year] of clocks) {
    const month = monthIndexes.get((monthFirst ?? monthLast).toLowerCase());
    if (!month) continue;
    const iso = toIsoDate(
      2000 + Number(year),
      month,
      Number(dayFirst ?? dayLast),
    );
    if (iso && !dates.includes(iso)) dates.push(iso);
  }
  if (dates.length !== 1 || otherDateLabel.test(normalized)) return null;
  return dates[0] + "T00:00:00.000Z";
}

// A printed weekday can disambiguate month/day order without relying on
// the user's currency. Both possible orders sometimes land on that weekday.
export function weekdayRegisterDate(source: string) {
  if (otherDateLabel.test(source) || /\b(?:expires?|reprint|reservation|delivery date)\b/i.test(source)) return null;
  const stamps = [...source.matchAll(/^[ \t]*(Sun|Mon|Tue|Wed|Thu|Fri|Sat)[ \t]+(\d{1,2})\/(\d{1,2})\/(20\d\d|\d\d)[ \t]+(?:[01]?\d|2[0-3]):[0-5]\d(?:[ap]m?)?[ \t]*$/gim)];
  if (stamps.length !== 1) return null;
  const [stamp, weekday, a, b, year] = stamps[0];
  if (getExplicitEvidenceDates(source.replace(stamp, "")).length) return null;
  const weekdayIndex = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(weekday.toLowerCase());
  const candidates = getExplicitEvidenceDates(a + "/" + b + "/" + year)
    .filter(iso => new Date(iso).getUTCDay() === weekdayIndex);
  return candidates.length === 1 ? candidates[0] + "T00:00:00.000Z" : null;
}

// Repair tightly printed month stamps only when two transcripts and the
// visual date agree. The original strings remain available for review.
export function corroboratedRegisterDay(
  a: string,
  b: string,
  visual: unknown,
): string | null {
  if (
    !a ||
    !b ||
    a === b ||
    typeof visual !== "string" ||
    !/^20\d\d-\d\d-\d\d$/.test(visual)
  )
    return null;
  const [year, month, day] = visual.split("-").map(Number);
  if (
    toIsoDate(year, month, day) !== visual ||
    Date.parse(visual) > Date.now() + 86400000
  )
    return null;
  function compact(text: string) {
    const hits: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!/\b(?:[01]?\d|2[0-3]):[0-5]\d|\bREG[0O]\w*/i.test(line)) continue;
      for (const m of line.matchAll(
        /\b(?:([0-3O]?\d) *([a-z]{3})|([a-z]{3})\.? *([0-3O]?\d))['’" ] *(\d{2})\b/gi,
      )) {
        const mo = monthIndexes.get((m[2] || m[3]).toLowerCase());
        if (mo)
          hits.push(
            toIsoDate(
              2000 + Number(m[5]),
              mo,
              Number((m[1] || m[4]).replace(/o/i, "0")),
            ) ?? "",
          );
      }
    }
    return hits.length === 1 && hits[0] === visual;
  }
  if (
    [a, b].some(
      (t) =>
        otherDateLabel.test(t) ||
        getExplicitEvidenceDates(t).some((d) => d !== visual),
    )
  )
    return null;
  if ([a, b].every((t) => !validNumericReceiptDates(t).length && compact(t)))
    return visual + "T00:00:00.000Z";
  return null;
}

// A policy effective date in the footer is unrelated to a sale timestamp
// immediately above a ticket number. Require the same timestamp in both
// reads and a matching YYMMDD prefix on the independently printed ticket.
export function pairedTicketDate(a: string, b: string) {
  const stamp = (text: string) => {
    if (otherDateLabel.test(text)) return null;
    const rows = text
      .trim()
      .split(/\r?\n/)
      .map((row) => row.trim());
    const tickets = rows.flatMap((row, i) =>
      /^ticket *: *\d{9,14}$/i.test(row) ? [i] : [],
    );
    if (tickets.length !== 1 || tickets[0] < 1 || tickets[0] > 12) return null;
    const index = tickets[0];
    const time = rows[index - 1].replace(
      /^([A-Za-z]{2,6}) +([a-z]{1,5})(?= +\d)/,
      "$1$2",
    );
    if (
      !/^[a-z]{3,9} +\d{1,2}, +20\d\d +\d{1,2}:[0-5]\d(?: *[ap]m)?$/i.test(time)
    )
      return null;
    const date = singlePrintedPurchaseDate(time);
    const ticket = rows[index].replace(/\D/g, "");
    if (!date || !ticket.startsWith(date.slice(2, 10).replace(/-/g, "")))
      return null;
    return { date, ticket, time: time.toLowerCase() };
  };
  const left = stamp(a),
    right = stamp(b);
  return left &&
    right &&
    left.ticket === right.ticket &&
    left.time === right.time
    ? left.date
    : null;
}

// Two optical reads sometimes disagree only on the second slash of a
// timestamp. Require an unambiguous day, the same nearby clock, different
// replacement glyphs and no competing printed date. Suggest for review.
export function pairedBrokenDate(a: string, b: string) {
  const read = (text: string) => {
    if (
      otherDateLabel.test(text) ||
      validNumericReceiptDates(text).length ||
      getExplicitEvidenceDates(text).length
    )
      return null;
    const found = [
      ...text
        .replace(/\b[il](?=[0-2]:[0-5]\d *[ap]m\b)/gi, "1")
        .matchAll(
          /\b(0?[1-9]|1[012])\/(1[3-9]|2\d|3[01])(\d)(20\d\d)\b[^\n]{0,40}\n[^\n]{0,42}?\b((?:0?[1-9]|1[0-2]):[0-5]\d *[AP]M)\b/gi,
        ),
    ];
    if (found.length !== 1) return null;
    const [, month, day, separator, year, time] = found[0];
    const date =
      year + "-" + month.padStart(2, "0") + "-" + day + "T00:00:00.000Z";
    return Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString() === date
      ? { date, time, separator }
      : null;
  };
  const x = read(a),
    y = read(b);
  return x &&
    y &&
    x.date === y.date &&
    x.time === y.time &&
    x.separator !== y.separator
    ? x.date
    : null;
}

// A checkable Australian business number and local address establish the
// day-first convention. Only accept one dated register timestamp per image.
export function australianRegisterDate(text: string) {
  const match=/^ABN\s*:?\s*((?:\d[ \t]*){11})$/im.exec(text);
  if (!match || !/\b(?:NSW|VIC|QLD|TAS|WA|SA|NT|ACT)\b[ \t,\n]+\d{4}\b/.test(text))return null;
  const digits=match[1].replace(/\s/g,"");
  const weights=[10,1,3,5,7,9,11,13,15,17,19];
  if (weights.reduce((sum,w,i)=>sum+w*(Number(digits[i])-(i===0?1:0)),0)%89!==0)return null;
  const dates=[...text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/g)];
  if (dates.length!==1 || getExplicitEvidenceDates(text.replace(dates[0][0], "")).length || !/^(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[AP]M)?\s+\d{1,2}\/\d{1,2}\/20\d{2}$/im.test(text))return null;
  return toIsoDate(Number(dates[0][3]),Number(dates[0][2]),Number(dates[0][1]));
}

// A printed weekday can resolve a numeric month/day without guessing the
// locale. Require a single dated sale timestamp and only one calendar match.
export function weekdayPurchaseDate(text: string) {
  const match = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d{1,2})\/(\d{1,2})\/(20\d{2})\s+(?:[01]?\d|2[0-3]):[0-5]\d(?:\s+[AP]M)?$/im.exec(text);
  if (!match || validNumericReceiptDates(text).length !== 1 || otherDateLabel.test(text) ||
      /\b(?:expir(?:y|es|ation)|valid until|reprint|due date|delivery date|reservation)\b/i.test(text)) return null;
  const weekday = ["sun","mon","tue","wed","thu","fri","sat"].indexOf(match[1].toLowerCase());
  const year=Number(match[4]),a=Number(match[2]),b=Number(match[3]);
  if (getExplicitEvidenceDates(text.replace(match[0], " ")).length) return null;
  const dates=[...new Set([toIsoDate(year,a,b),toIsoDate(year,b,a)])].filter((iso): iso is string => !!iso && new Date(iso+"T12:00:00Z").getUTCDay()===weekday);
  return dates.length === 1 ? dates[0]+"T00:00:00.000Z" : null;
}

// Request a second local view only for a damaged, explicitly labeled date.
// A replacement must be printed clearly on that view and share the other
// components with the original. Both readings remain in the optical evidence.
export function damagedDateStamp(text: string) {
  if (otherDateLabel.test(text) || validNumericReceiptDates(text).length)
    return null;
  const dates = [
    ...text.matchAll(/^date\s*:\s*([\dO]{1,3})\/(\d{1,2})\/(20\d{2})\b/gim),
  ];
  if (
    dates.length !== 1 ||
    !/O/i.test(dates[0][1]) ||
    Number(dates[0][2]) <= 12
  )
    return null;
  return dates[0];
}
export function recoverLabeledDate(primary: string, detail: string) {
  const damaged = damagedDateStamp(primary);
  if (!damaged || otherDateLabel.test(detail)) return null;
  const stamps = [
    ...detail.matchAll(/^date\s*:\s*(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/gim),
  ];
  if (stamps.length !== 1 || validNumericReceiptDates(detail).length !== 1)
    return null;
  const [, month, day, year] = stamps[0];
  if (
    day !== damaged[2] ||
    year !== damaged[3] ||
    ![damaged[1].replace(/O/gi, ""), damaged[1].replace(/O/gi, "0")].includes(
      month,
    )
  )
    return null;
  return toIsoDate(Number(year), Number(month), Number(day));
}

type OpticalEvidence = import("../../shared/device-text-evidence").DeviceTextEvidence;
const monthStamp = /^[A-Za-z]{3,9}\s+\d{1,2},?\s+20\d{2}$/;
const saleClock = /\b(?:[01]?\d|2[0-3]):\s*[0-5]\d:\s*[0-5]\d\b/;

export function cashierDateBand(primary: OpticalEvidence) {
  const dates = primary.opticalLines?.filter(line => monthStamp.test(line.text.trim()));
  if (!primary.complete || primary.totalPages !== 1 || dates?.length !== 1) return null;
  const row = dates[0], height = row.box[3] - row.box[1];
  if (!height || row.confidence == null || row.confidence >= .82) return null;
  const cashier = primary.wordRows?.some(line => /^cashier\b/i.test(line.text) &&
    line.box[3] <= row.box[3] && row.box[1] >= line.box[1] && row.box[1] - line.box[3] < .06);
  const stamp = primary.wordRows?.find(line => line.text.includes(row.text.trim()) && saleClock.test(line.text));
  if (!cashier || !stamp) return null;
  return {row, clock:stamp.text.match(saleClock)![0].replace(/\s/g,""),
    top:Math.max(0,row.box[1]-height*2), bottom:Math.min(1,row.box[3]+height)};
}

export function corroboratedCashierDate(primary: OpticalEvidence, view: OpticalEvidence | null, original: string | null) {
  if (!view?.complete || view.totalPages !== 1 || view.source !== primary.source || !original) return null;
  const band = cashierDateBand(primary);
  if (!band || !view.text.replace(/\s*:\s*/g,":").includes(band.clock) ||
      /permit|accred|expir|issued/i.test(view.text)) return null;
  const rows = view.opticalLines?.filter(line => monthStamp.test(line.text.trim()));
  if (rows?.length !== 1 || rows[0].confidence == null || rows[0].confidence <= band.row.confidence!) return null;
  const dates = getExplicitEvidenceDates(view.text);
  const date = dates.length === 1 && dates[0];
  return date && date.slice(5) === original.slice(5,10) &&
    getExplicitEvidenceDates(band.row.text)[0] === original.slice(0,10) ? date : null;
}
