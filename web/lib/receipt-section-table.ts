import type { ReceiptPreviewResult as Bill } from "./split-bill";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { money } from "./receipt-balanced-columns";

const cents = (s: string) => Number(s.replace(/[.,]/, ""));
function date(year: string, month: string, day: string) {
  const d = year + "-" + month + "-" + day;
  return Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().startsWith(d) &&
    Date.parse(d) <= Date.now() + 86400000
    ? d + "T00:00:00.000Z"
    : null;
}
// These are suggestions only. A reimbursement copy may cover only part of
// a purchase, and column reconstruction does not verify spelling.
function suggested(
  p: Bill,
  items: Bill["items"],
  total: number,
  tax = 0,
): Bill | null {
  if (
    !total ||
    !Number.isSafeInteger(total) ||
    items.length === 0 ||
    items.some((i) => !(Number(i.amount) > 0)) ||
    items.reduce((a, i) => a + cents(i.amount ?? ""), tax) !== total ||
    (p.total && Number(p.total) !== total / 100) ||
    (p.tax && Number(p.tax) !== tax / 100)
  )
    return null;
  return {
    ...p,
    items,
    total: money(total),
    subtotal: money(total - tax),
    tax: tax ? money(tax) : null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
function healthCopy(p: Bill, t: string) {
  if (p.currency !== "USD" || !/\bFSA\b/.test(t) || !/\bHRA\b/.test(t))
    return null;
  const flat = t.replace(/\s+/g, " ");
  const match = flat.match(
    /\bHEALT\s*H RECEIPT (.+?) TAX \$(\d+\.\d\d) HEALTH IT\s*EM TOTAL \$(\d+\.\d\d)\b/i,
  );
  if (!match) return null;
  if (
    flat.match(/HEALTH IT\s*EM TOTAL/gi)?.length !== 1 ||
    t.match(/\b\d\d\/\d\d\/20\d\d\b/g)?.length !== 1
  )
    return null;
  if (
    /^(?:grand +total|total +due|amount +due|balance +due|total) *:? *\$?\d/im.test(
      t,
    )
  )
    return null;
  const chunks = match[1].split(/ (?=\d{7,14} )/);
  const items: Bill["items"] = [];
  for (const chunk of chunks) {
    const row = chunk.match(/^\d{7,14} ([^$]{2,90}) \$(\d+\.\d\d) ?\+?$/);
    if (!row) return null;
    items.push({ description: row[1], amount: row[2], wrapped: true });
  }
  const stamp = t.match(/^(\d\d)\/(\d\d)\/(20\d\d) +\d{1,2}:\d\d [AP]M$/im);
  const heading = t.split("\n")[0].trim();
  const merchantName =
    heading &&
    p.merchantName &&
    t.split("\n")[1]?.replace(/:$/, "") === p.merchantName &&
    /^[\p{L} &'.-]{2,50}$/u.test(heading)
      ? heading
      : p.merchantName;
  return suggested(
    {
      ...p,
      reviewedSectionEvidence: "scoped-tax",
      merchantName,
      billDate:
        p.billDate ?? (stamp ? date(stamp[3], stamp[1], stamp[2]) : null),
    },
    items,
    cents(match[3]),
    cents(match[2]),
  );
}
function quantityColumns(p: Bill, t: string, lines: OpticalTextLine[]) {
  if (
    p.currency !== "EUR" ||
    !/^Cantidad$/im.test(t) ||
    !/Descripci[oó]n/i.test(t) ||
    !/\bImporte\b/i.test(t)
  )
    return null;
  const count = t.match(/\bde (?:art|at)[ií]culos *: *(\d+)$/im);
  const totals = [...t.matchAll(/^Total *: *(\d+,\d\d) *€$/gim)];
  if (!count || totals.length !== 1) return null;
  const sorted = lines
    .filter((l) => l.box)
    .sort((a, b) => a.box![1] - b.box![1]);
  const quantities = sorted.filter((l) => l.text === "1,00");
  const prices = sorted.filter((l) => /^\d+,\d\d *€$/.test(l.text));
  if (
    quantities.length !== Number(count[1]) ||
    prices.length !== quantities.length ||
    prices.length < 2
  )
    return null;
  const items: Bill["items"] = [];
  for (let i = 0; i < prices.length; i++) {
    const q = quantities[i].box!,
      h = q[3] - q[1],
      price = prices[i].box!;
    if (h <= 0 || price[0] <= q[2] || Math.abs(price[1] - q[1]) > h)
      return null;
    const bottom = quantities[i + 1]?.box?.[1] ?? q[1] + h;
    const words = sorted.filter(
      (l) =>
        l.box![0] < q[0] - 0.12 &&
        l.box![1] >= q[1] - 0.35 * h &&
        l.box![1] < bottom - 0.35 * h,
    );
    if (
      !words.length ||
      words.length > 3 ||
      words.some((l) => /\d[.,]\d\d|€/.test(l.text))
    )
      return null;
    items.push({
      description: words.map((l) => l.text).join(" "),
      amount: prices[i].text.split("€")[0].trim().replace(",", "."),
      quantity: 1,
      wrapped: words.length > 1,
    });
  }
  const stamp = t.match(/^CAJA +\d+ +(\d\d)\/(\d\d)\/(20\d\d) +\d\d:/im);
  return suggested(
    {
      ...p,
      billDate:
        p.billDate ?? (stamp ? date(stamp[3], stamp[2], stamp[1]) : null),
    },
    items,
    cents(totals[0][1]),
  );
}
export function sectionTable(p: Bill, t: string, lines: OpticalTextLine[]) {
  if (
    p.disputedSaleDate ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    p.discount ||
    p.tip ||
    p.rounding ||
    p.serviceCharge ||
    /\b(?:refund|return|credit note|void|reversal|discount)\b/i.test(t)
  )
    return null;
  return (
    euroCash(p, t) ??
    annotatedMenu(p, t) ??
    healthCopy(p, t) ??
    quantityColumns(p, t, lines)
  );
}

// A damaged price bullet may look like a minus. Never change a sign on
// arithmetic alone. Require repeated bullet prices, checked department
// subtotals and a second optical view with an explicit bullet on the total.
export function bulletCandidate(p: Bill, t: string) {
  if (
    p.total ||
    p.currency !== "GBP" ||
    !p.itemAmountsNeedReview ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    /\b(refund|void|return|credit|reversal)\b/i.test(t)
  )
    return null;
  const match = t.match(/^TOTAL -(\d+\.\d\d)$/im);
  return match && (t.match(/ •\d+\.\d\d$/gm) ?? []).length >= 2
    ? match[1]
    : null;
}
const oneLetter = (a: string, b: string) =>
  a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;
function stems(p: Bill) {
  return p.items.map((i) => i.description.match(/^([A-Z]{6,}) (.+)$/));
}
export function needsColumnSpelling(p: Bill, t: string) {
  if (
    !p.total ||
    !p.itemAmountsNeedReview ||
    !/^Cantidad$/im.test(t) ||
    !/\bImporte\b/i.test(t)
  )
    return false;
  const names = stems(p);
  return names.some(
    (a, i) =>
      a &&
      names.some(
        (b, j) =>
          j > i &&
          b &&
          a[2] !== b[2] &&
          a[1].length === b[1].length &&
          [...a[1]].filter((c, k) => c !== b[1][k]).length === 2,
      ),
  );
}
// Two separate product rows must independently converge on the same
// spelling, at the same positions, without changing either qualifier.
export function repeatedColumnWord(
  p: Bill,
  original: OpticalTextLine[],
  other: OpticalTextLine[],
) {
  const matches = stems(p).map((m, i) => {
    if (!m) return null;
    const before = original.filter((l) => l.text === p.items[i].description);
    if (before.length !== 1 || (before[0].confidence ?? 1) > 0.85) return null;
    const a = before[0].box;
    const after = other.filter(
      (l) =>
        Math.abs(l.box[0] - a[0]) < 0.04 && Math.abs(l.box[1] - a[1]) < 0.018,
    );
    if (after.length !== 1 || (after[0].confidence ?? 0) < 0.65) return null;
    const b = after[0].text.split(" ")[0];
    return /^[A-Z]+$/.test(b) &&
      oneLetter(m[1], b) &&
      after[0].text === b + " " + m[2]
      ? { word: b, old: m[1], tail: m[2] }
      : null;
  });
  const items = p.items.map((item, i) => {
    const m = matches[i];
    return m &&
      matches.some(
        (n) => n && n.word === m.word && n.old !== m.old && n.tail !== m.tail,
      )
      ? { ...item, description: m.word + " " + m.tail }
      : item;
  });
  return items.some((item, i) => item !== p.items[i])
    ? {
        ...p,
        items,
        reviewedSectionEvidence: "paired-columns" as const,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : null;
}

// One misread payable digit can be detected independently from the printed
// extensions, tender less change and inclusive tax summary. Keep the original
// conflicting text and require review. Do not add included GST a second time.
export function countedInclusiveCash(p: Bill, raw: string): Bill | null {
  if (
    p.currency !== "MYR" ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    p.discount ||
    p.serviceCharge ||
    p.rounding ||
    p.tip ||
    /\b(?:return|void|refund|reversal)\b/i.test(raw)
  )
    return null;
  const t = raw.replace(/(\d\.) +(\d\d)\b/g, "$1$2");
  const m = t.match(
    /^Description +Amount\n([\s\S]{1,2400}?)\nTotal RM Incl\. of GST (\d+\.\d\d)\nCash -?(\d+\.\d\d)\nCHANGE (\d+\.\d\d)\nItem Count (\d+)\nGST Summary Amount \(RM\) Tax \(RM\)\n[A-Z]@ [\d.]+% (\d+\.\d\d) (\d+\.\d\d)\nTotal Savings 0\.00$/im,
  );
  if (
    !m ||
    !p.total ||
    cents(p.total) !== cents(m[2]) ||
    t.match(/^Total RM /gim)?.length !== 1
  )
    return null;
  const payable = cents(m[3]) - cents(m[4]);
  if (
    payable <= 0 ||
    payable !== cents(m[6]) + cents(m[7]) ||
    !oneLetter(m[2], money(payable))
  )
    return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  let count = 0;
  for (let i = 0; i < rows.length; i++) {
    const direct = rows[i].match(/^(.+?) (\d+\.\d\d) [A-Z]$/);
    if (direct) {
      items.push({ description: direct[1], amount: direct[2] });
      count++;
      continue;
    }
    const label = rows[i],
      qty = rows[++i]?.match(
        /^(\d{1,3})p[ce] @ (\d+\.\d\d) (\d+\.\d\d) [A-Z]$/i,
      );
    if (
      !qty ||
      !Number(qty[1]) ||
      Number(qty[1]) * cents(qty[2]) !== cents(qty[3])
    )
      return null;
    items.push({
      description: label,
      amount: qty[3],
      quantity: Number(qty[1]),
      unitPrice: qty[2],
      wrapped: true,
    });
    count += Number(qty[1]);
  }
  if (
    count !== Number(m[5]) ||
    items.length < 2 ||
    items.reduce((s, i) => s + cents(i.amount ?? ""), 0) !== payable
  )
    return null;
  return {
    ...p,
    items,
    total: money(payable),
    subtotal: money(payable),
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// A payment-network banner is not the shop. Require the first heading to
// recur in a Malaysian merchant domain and the tax summary to name RM.
export function merchantDomain(p: Bill, t: string): Bill {
  if (
    !["MYR", "USD"].includes(p.currency ?? "") ||
    !/^(mastercard|visa|amex)\b/i.test(p.merchantName ?? "") ||
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    !/\(RM\)/i.test(t)
  )
    return p;
  const heading = t
    .split("\n")[0]
    .replace(/^[ -]+/, "")
    .trim();
  if (!/^[a-z][a-z '&.-]{3,40}$/i.test(heading)) return p;
  const stem = heading.toLowerCase().replace(/[^a-z]/g, "");
  if (
    stem.length < 5 ||
    !Array.from(
      t.toLowerCase().matchAll(/(?:^|[^a-z])([a-z]+)\.com\.my\b/g),
    ).some((m) => m[1] === stem)
  )
    return p;
  return {
    ...p,
    merchantName: heading,
    currency: "MYR",
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// On tilted dining checks the price column can sit a whole row above
// the corresponding dish. Match ordered columns only when both optical
// views agree on all prices, the final payable and the number of dishes.
// Preserve the kitchen instructions in raw evidence.
export function kitchenGap(p: Bill, t: string) {
  return (
    !p.total &&
    !p.invoiceSuggestion &&
    !p.currencyWarning &&
    !p.disputedSaleDate &&
    !p.participants?.length &&
    !p.splitAllocations?.length &&
    !p.items.some((i) => i.participantIds?.length) &&
    !p.tax &&
    !p.tip &&
    !p.serviceCharge &&
    !p.discount &&
    !p.rounding &&
    /^Table *: *\d+/im.test(t) &&
    /^> /m.test(t) &&
    /^AMOUNT D[UJ]E *:/im.test(t) &&
    !/\b(?:void|return|refund|discount|credit)\b/i.test(t)
  );
}
export function pairedKitchen(
  p: Bill,
  t: string,
  a: OpticalTextLine[],
  b: OpticalTextLine[],
) {
  if (!kitchenGap(p, t)) return null;
  const ordered = (lines: OpticalTextLine[]) =>
    [...lines].sort((x, y) => x.box[1] - y.box[1]);
  const primary = ordered(a),
    detail = ordered(b);
  const table = detail.filter((l) => /^Table *: *\d+$/i.test(l.text));
  const end = detail.filter((l) => /^SUB TOTA[L-]? *:/i.test(l.text));
  const due = primary.filter((l) => /^AMOUNT D[UJ]E *:/i.test(l.text));
  if (table.length !== 1 || end.length !== 1 || due.length !== 1) return null;
  const top = table[0].box[1],
    bottom = end[0].box[1];
  const pay = primary.filter(
    (l) =>
      /^\$\d+\.\d\d$/.test(l.text) && Math.abs(l.box[1] - due[0].box[1]) < 0.05,
  );
  if (pay.length !== 1) return null;
  const prices = (lines: OpticalTextLine[]) =>
    lines.filter(
      (l) =>
        l.box[1] >= top - 0.01 &&
        l.box[1] < bottom &&
        l.box[0] > 0.45 &&
        /^\d+\.\d\d$/.test(l.text),
    );
  const costs = prices(primary),
    other = prices(detail);
  if (
    costs.length < 3 ||
    costs.length !== other.length ||
    costs.some(
      (l, i) =>
        l.text !== other[i].text || Math.abs(l.box[0] - costs[0].box[0]) > 0.04,
    )
  )
    return null;
  const names = detail.filter(
    (l) =>
      l.box[0] < 0.4 &&
      l.box[1] > top &&
      l.box[1] < bottom &&
      !/^>/.test(l.text),
  );
  if (
    names.length !== costs.length ||
    names.filter((l) => /^1 /.test(l.text)).length < 2 ||
    names.some((l) => !/^[1It] [a-z]/i.test(l.text))
  )
    return null;
  const delta = names[0].box[1] - other[0].box[1];
  if (
    Math.abs(delta) > 0.06 ||
    names.some((l, i) => Math.abs(l.box[1] - other[i].box[1] - delta) > 0.015)
  )
    return null;
  return suggested(
    p,
    names.map((l, i) => ({
      description: l.text.slice(2),
      amount: costs[i].text,
      quantity: 1,
    })),
    cents(pay[0].text.slice(1)),
  );
}

// A second local view can recover a payable even when the products are
// illegible. Never synthesize a balancing item or authorize a split.
export function tenderGap(p: Bill, t: string) {
  if (
    p.currencyWarning ||
    p.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    /\b(?:return|refund|void|reversal|credit note)\b/i.test(t)
  )
    return false;
  return (
    (!p.total &&
      !p.items.length &&
      /^TOTAL TAX/im.test(t) &&
      /TENDER/im.test(t)) ||
    (p.itemAmountsNeedReview &&
      /^CASH \d+\.\d\d$/im.test(t) &&
      /^CHANGE DUE \d+\.\d\d$/im.test(t))
  );
}
export function pairedTender(p: Bill, t: string, other: string): Bill | null {
  if (
    !tenderGap(p, t) ||
    /\b(?:return|refund|void|reversal|credit note)\b/i.test(other)
  )
    return null;
  let total: string | undefined;
  const cash = t.match(/^CASH (\d+\.\d\d)$/im),
    change = t.match(/^CHANGE DUE (\d+\.\d\d)$/im);
  if (cash && change) {
    const expected = cents(cash[1]) - cents(change[1]);
    if (
      expected <= 0 ||
      t.match(/^CASH /gim)?.length !== 1 ||
      t.match(/^CHANGE DUE /gim)?.length !== 1
    )
      return null;
    const printed = other.match(/^Total *:? *(\d+\.\d\d)$/im);
    if (
      !printed ||
      other.match(/^Total *:? *\d/gim)?.length !== 1 ||
      cents(printed[1]) !== expected ||
      !other
        .split("\n")
        .some((s) => s.toLowerCase() === "change due " + change[1]) ||
      !other.split("\n").some((s) => s.toLowerCase() === "cash " + cash[1]) ||
      (p.total && !oneLetter(p.total, printed[1]))
    )
      return null;
    total = printed[1];
  } else if (!p.total && !p.items.length) {
    const m = other.match(
      /^SUBTOTAL (\d+\.\d\d)\nTOTAL TAX 0?\.00\n\1\n[^\n]*TENDER \1$/im,
    );
    if (
      !m ||
      !t.split("\n").includes(m[1]) ||
      other.match(/^SUBTOTAL /gim)?.length !== 1 ||
      !/^CASH CHANGE 0+$/im.test(t)
    )
      return null;
    total = m[1];
  }
  if (!total) return null;
  return {
    ...p,
    total,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// Several restaurant tills repeat each price in parentheses underneath
// the dish. Treat those lines as annotations only when the extensions,
// subtotal, tax and payable all reconcile without them.
export function annotatedMenu(p: Bill, t: string): Bill | null {
  if (
    p.invoiceSuggestion ||
    p.currencyWarning ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length) ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    /\b(?:refund|return|void|reversal)\b/i.test(t)
  )
    return null;
  const block = t.match(
    /^Table *:[^\n]*\n([\s\S]{1,2600}?)\nSU[B8] TOTAL: (\d+\.\d\d)\nTax(?: \d+)?: (\d+\.\d\d)\nTOTAL: (\d+\.\d\d)$/im,
  );
  if (
    !block ||
    cents(block[2]) + cents(block[3]) !== cents(block[4]) ||
    t.match(/^TOTAL:/gim)?.length !== 1
  )
    return null;
  const items: Bill["items"] = [];
  let notes = 0,
    last = "";
  for (const row of block[1].split("\n")) {
    const note = row.match(/^[a-z][a-z .'-]+ \((\d+\.\d\d)\)$/i);
    if (note) {
      if (!last || last !== note[1]) return null;
      notes++;
      last = "";
      continue;
    }
    const dish = row.match(/^(?:(\d{1,2}) )?([a-z].+?) (\d+[.,]\d\d)$/i);
    if (!dish || Number(dish[1] ?? 1) < 1) return null;
    last = dish[3].replace(",", ".");
    const quantity = Number(dish[1] ?? 1);
    items.push({ description: dish[2], quantity, amount: last });
  }
  if (notes < 2) return null;
  // A terminal character may have been dropped on another instance of
  // the same word. Require two independently printed longer spellings.
  const endings = items.map((i) => i.description.split(" ").pop()!);
  for (const item of items) {
    const word = item.description.split(" ").pop()!;
    if (
      /^[A-Za-z]{2,}l[1!E]$/.test(word) &&
      endings.filter(
        (w) => w.startsWith(word.slice(0, -1)) && /l(?:[1!El])?$/.test(w),
      ).length >= 2
    )
      item.description = item.description.slice(0, -1) + "l";
  }
  const words = items.map((i) => i.description.split(" ").pop()!);
  for (const item of items) {
    const word = item.description.split(" ").pop()!;
    if (
      /^[A-Za-z]{2,}l$/.test(word) &&
      words.filter((w) => w === word + "l").length >= 2
    )
      item.description += "l";
  }
  return suggested(p, items, cents(block[4]), cents(block[3]));
}

// German cash invoices can list free modifiers between charged rows.
// Require the final amount, cash less change and every extension to agree.
function euroCash(p: Bill, raw: string): Bill | null {
  if (p.currency !== "EUR") return null;
  const t = raw.replace(/(\d)[,.] *(\d\d)\b/g, "$1.$2");
  const paid = t.match(
    /^Rech[nr]ungsbetrag EUR (\d+\.\d\d)\nBar gegeben (\d+\.\d\d)\nRückgeld (\d+\.\d\d)$/im,
  );
  if (
    !paid ||
    paid.index == null ||
    cents(paid[2]) - cents(paid[3]) !== cents(paid[1])
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of t.slice(0, paid.index).split("\n")) {
    const m = row.match(
      /^(\d{1,2}) *x[. ]*([^\d].*?) (\d+\.\d\d)(?: (\d+\.\d\d))?$/i,
    );
    if (!m) continue;
    const quantity = Number(m[1]),
      amount = m[4] ?? m[3];
    if (!quantity || quantity * cents(m[3]) !== cents(amount)) return null;
    items.push({
      description: m[2].replace(/\.$/, ""),
      quantity,
      unitPrice: m[3],
      amount,
    });
  }
  return items.length >= 2 ? suggested(p, items, cents(paid[1])) : null;
}

// Preserve online product spelling, but use a printed invoice timestamp
// and matching merchant domain when the online header differs by one glyph.
export function reconcileInvoiceHeader(
  server: Bill,
  phone: Bill | null | undefined,
  raw: string,
): Bill {
  if (
    !phone?.billDate ||
    !phone.merchantName ||
    !phone.total ||
    Number(phone.total) !== Number(server.total) ||
    phone.currency !== server.currency ||
    phone.currency !== "EUR" ||
    [phone, server].some(
      (p) =>
        p.currencyWarning ||
        p.invoiceSuggestion ||
        p.disputedSaleDate ||
        p.participants?.length ||
        p.splitAllocations?.length ||
        p.items.some((i) => i.participantIds?.length),
    )
  )
    return server;
  const dates = [
    ...raw.matchAll(/\b(\d\d)\. *(\d\d)\. *(20\d\d) +\d\d:\d\d[:\-]\d\d\b/g),
  ];
  if (
    dates.length !== 1 ||
    !/^Rech[nr]ungsbetrag EUR /im.test(raw) ||
    !/^Rückgeld /im.test(raw)
  )
    return server;
  const [, day, month, year] = dates[0];
  const stamp = date(year, month, day);
  if (!stamp || phone.billDate.slice(0, 10) !== stamp.slice(0, 10))
    return server;
  const name = phone.merchantName.toLowerCase();
  const domain =
    /^[a-z]{5,}$/.test(name) &&
    new RegExp("(?:^|[^a-z])" + name + "(?:-[a-z]+)?[.,] *de\\b", "i").test(
      raw,
    );
  const merchantName =
    domain && oneLetter(name, server.merchantName?.toLowerCase() ?? "")
      ? phone.merchantName
      : server.merchantName;
  // Optical timestamps can be consistently wrong across resized views.
  // Keep an independent conflicting date visible and explicitly disputed.
  const billDate = server.billDate ?? stamp;
  const disputedSaleDate = billDate.slice(0, 10) !== stamp.slice(0, 10);
  if (
    !disputedSaleDate &&
    merchantName === server.merchantName &&
    server.billDate
  )
    return server;
  return {
    ...server,
    merchantName,
    billDate,
    disputedSaleDate,
    alternateOpticalDate: disputedSaleDate ? stamp.slice(0,10) : undefined,
    deviceItemEvidence: phone.receiptText,
    requiresReview: true,
    confidence: Math.min(45, server.confidence),
  };
}

// A trading name often spans two lines or precedes the registered company.
// Prefer it only when the selected name is a footer or the legal operator.
export function tradingHeading(p: Bill, t: string): Bill {
  if (
    !p.merchantName ||
    p.invoiceSuggestion ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return p;
  const [first, second] = t.trim().split("\n");
  if (!second || first.length > 55) return p;
  let name: string | undefined;
  if (
    /^[\p{L} .'-]+ &$/u.test(first) &&
    /^[\p{L} .'-]{2,24}$/u.test(second) &&
    /^(?:service|thank you|please|total)\b/i.test(p.merchantName)
  )
    name = first + " " + second;
  if (
    /\bSdn\.? Bhd\.?$/i.test(second) &&
    p.merchantName.toLowerCase() === second.toLowerCase()
  ) {
    const heading = first.replace(/\bGri[1l]{2}$/i, "Grill");
    if (
      /^[\p{L} &.'-]+ (?:Grill|Restaurant|Cafe|Bakery|Kitchen|Bistro|Bar)$/iu.test(
        heading,
      )
    )
      name = heading;
  }
  return name
    ? {
        ...p,
        merchantName: name,
        requiresReview: true,
        confidence: Math.min(45, p.confidence),
      }
    : p;
}
export function splitHeading(p: Bill, t: string) {
  const [a, b] = t.trim().split("\n");
  return a?.endsWith(" &") && b && p.merchantName === a + " " + b;
}
export function corroborateHeading(p: Bill, t: string, other: string) {
  if (!splitHeading(p, t)) return null;
  const [a, b] = other.trim().split("\n");
  const name = a + " " + b;
  if (
    !a.endsWith(" &") ||
    name === p.merchantName ||
    name.length >= p.merchantName!.length ||
    name.replace(/ /g, "") !== p.merchantName!.replace(/ /g, "")
  )
    return null;
  return {
    ...p,
    merchantName: name,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}
