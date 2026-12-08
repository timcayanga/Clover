import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  receiptDateDisagreements,
  hasConflictingReceiptTotalReading,
} from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingCashSettlement } from "./receipt-item-table";

const cents = (s: string) => Math.round(Number(s) * 100);
const prices = (s: string): string[] => s.match(/\b\d+\.\d\d\b/g) ?? [];
const key = (s: string) => s.toLowerCase().replace(/\s+/g, "");

// UK customer checks can put each amount immediately before its label on
// the phone. Require every label and price in order, including both gross
// readings, and verify the VAT already included in the merchandise subtotal.
export function pairedInclusiveVat(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.total ||
    !p.merchantName ||
    p.merchantName !== h.merchantName ||
    [p, h].some(
      (x) =>
        x.currency !== "GBP" ||
        x.currencyWarning ||
        x.participants.length ||
        x.splitAllocations.length ||
        x.reviewOnlyItems?.length ||
        Number(x.discount) ||
        Number(x.rounding) ||
        Number(x.tip) ||
        (x.total && x.total !== p.total),
    )
  )
    return null;
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = readLocalReceiptOcrText(h.receiptText)?.trim();
  if (
    !a ||
    !b ||
    ![a, b].every(
      (t) =>
        /^Customer Check #\d+$/im.test(t) &&
        /\b[A-Z]{1,2}\d[A-Z0-9]? \d[A-Z]{2}\b/.test(t) &&
        /^\+44/m.test(t) &&
        t.split("\n").slice(0, 5).includes(p.merchantName!) &&
        /^Service Charge Included$/im.test(t) &&
        !classifyUnsettledPurchaseDocument(t) &&
        !hasConflictingCashSettlement(t) &&
        !/\b(?:refund|void|unpaid|partial|deposit|discount|coupon|reversal|tip|gratuity|balance|payment|paid|cash|change|tender|credit|due)\b|[(−-] *£? *\d+\.\d\d/i.test(
          t,
        ),
    )
  )
    return null;
  for (const x of [p, h]) {
    const e = readReceiptOpticalEvidence(x.receiptText);
    if (
      receiptDateDisagreements(e).length ||
      hasConflictingReceiptTotalReading(e)
    )
      return null;
  }
  const stamp = (s: string) =>
    /^Open *: *(\d\d)\/(\d\d)\/(20\d\d) +([0-2]\d:[0-5]\d)$/im.exec(s);
  const date = stamp(a);
  if (
    !date ||
    date[0] !== stamp(b)?.[0] ||
    ![a, b].every(
      (t) => t.match(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g)?.length === 1,
    ) ||
    /^Customer Check #\d+$/im.exec(a)?.[0] !==
      /^Customer Check #\d+$/im.exec(b)?.[0]
  )
    return null;
  const iso = date[3] + "-" + date[2] + "-" + date[1],
    dt = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(+dt) ||
    !dt.toISOString().startsWith(iso) ||
    +dt > Date.now() + 86400000 ||
    [p, h].some((x) => x.billDate && !x.billDate.startsWith(iso))
  )
    return null;
  const recap =
    /^Total Items (\d{1,3})\nSub total[ A-Z]*£ *(\d+\.\d\d)\nService Charge £ *(\d+\.\d\d)\nSub tota[ A-Z.]*£ *(\d+\.\d\d)\nVAT (\d{1,2})% £ *(\d+\.\d\d)\nGrand Total £ *\4$/im.exec(
      a,
    );
  if (!recap) return null;
  const [, count, sub, fee, gross, rate, vat] = recap;
  if (
    !cents(sub) ||
    !cents(fee) ||
    !cents(vat) ||
    gross !== p.total ||
    cents(sub) + cents(fee) !== cents(gross) ||
    Math.round((cents(sub) * Number(rate)) / (100 + Number(rate))) !==
      cents(vat) ||
    [p, h].some(
      (x) =>
        (x.tax && x.tax !== vat) ||
        (x.serviceCharge && x.serviceCharge !== fee),
    )
  )
    return null;
  const head = a
    .slice(0, recap.index)
    .trim()
    .split(/^Item Amount$/im);
  const witness = b.split(/^Item(?: Amount)?$/im);
  if (head.length !== 2 || witness.length !== 2) return null;
  const parts = witness[1].split(/^Total Items /im);
  if (
    parts.length !== 2 ||
    !parts[1].match(/^\d+\b/) ||
    parts[1].match(/^\d+/)?.[0] !== count ||
    !parts[1].includes("VAT " + rate + "%") ||
    !/^Service Charge(?: £ *\d+\.\d\d)?$/im.test(parts[1])
  )
    return null;
  // A clipped final digit is tolerable only with an independent, full gross
  // and exact agreement on every other price. Never round a conflicting value.
  const last = /^Grand Total *[:£]? *(\d+\.\d{1,2})$/im.exec(parts[1]);
  if (
    !last ||
    !gross.startsWith(last[1]) ||
    last[1].length < gross.length - 1 ||
    ![a, b].every((t) => t.match(/^Grand Total\b/gim)?.length === 1) ||
    JSON.stringify(prices(parts[1].replace(last[0], ""))) !==
      JSON.stringify([sub, fee, gross, vat]) ||
    prices(a).length !== Number(count) + 5 ||
    prices(witness[0]).length
  )
    return null;
  const items: Bill["items"] = [];
  for (const line of head[1].trim().split("\n")) {
    const row = /^(.{2,90}) (\d+\.\d\d)$/.exec(line);
    if (
      !row ||
      !/[a-z]/i.test(row[1]) ||
      !cents(row[2]) ||
      /\b(?:subtotal|total|tax|vat|charge|tender)\b/i.test(row[1])
    )
      return null;
    items.push({ description: row[1], amount: row[2] });
  }
  if (
    items.length !== Number(count) ||
    items.reduce((s, i) => s + cents(i.amount!), 0) !== cents(sub) ||
    ![true, false].some(
      (priceFirst) =>
        key(parts[0]) ===
        key(
          items
            .map((i) =>
              priceFirst
                ? i.amount + " " + i.description
                : i.description + " " + i.amount,
            )
            .join(" "),
        ),
    )
  )
    return null;
  return {
    ...p,
    items,
    subtotal: sub,
    serviceCharge: fee,
    tax: null,
    billDate: dt.toISOString(),
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// When both unit and extended prices are printed, verify every extension
// and the independent net + VAT recap. VAT is already in each item price.
export function recoverGrossPriceTable(p: Bill): Bill {
  if (
    p.total ||
    p.currencyWarning ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.reviewOnlyItems?.length ||
    [p.tip, p.serviceCharge, p.discount, p.rounding].some(Number) ||
    hasConflictingReceiptTotalReading(readReceiptOpticalEvidence(p.receiptText))
  )
    return p;
  const text = readLocalReceiptOcrText(p.receiptText)
    ?.trim()
    .replace(/(\d),(\d\d)\b/g, "$1.$2");
  if (
    !text ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(?:refund|return|void|partial|discount|deposit|change|gratuity|tip|cash|avoir|remise|acompte)\b|[$₱]|[-−(] *\d+\.\d\d/i.test(
      text,
    )
  )
    return p;

  const euro =
    /^TOTAL EURO \*?(\d+\.\d\d)\nH\.T TVA (\d+(?:\.\d+)?)% \*?(\d+\.\d\d)\nDONT TVA \2% \*?(\d+\.\d\d)\nTOTAL TTC \2% \*?(\d+\.\d\d)$/im.exec(
      text,
    );
  const pounds =
    /^Net SubTotal *: *(\d+\.\d\d)\nTax:\n(\d+(?:\.\d+)?)%VAT (\d+\.\d\d)\nTotal to Pay: (\d+\.\d\d)\nReceived:\n(?:VISA|MASTERCARD) (\d+\.\d\d)$/im.exec(
      text,
    );
  const recap = euro ?? pounds;
  if (
    !recap ||
    (euro && pounds) ||
    prices(
      text
        .slice(recap.index + recap[0].length)
        .replace(/^T[ée]l: *\d\d(?:\.\d\d){4}$/gim, ""),
    ).length
  )
    return p;
  const currency = euro ? "EUR" : "GBP";
  if (
    (p.currencySource !== "user_default" && p.currency !== currency) ||
    p.currencyMentions?.some((code) => code !== currency) ||
    (euro ? /£|\bGBP\b/i : /€|\bEUR\b/i).test(text)
  )
    return p;
  const gross = cents(recap[5]),
    net = cents(euro ? recap[3] : recap[1]),
    vat = cents(euro ? recap[4] : recap[3]);
  if (
    gross !== cents(euro ? recap[1] : recap[4]) ||
    net + vat !== gross ||
    !(net > 0 && vat > 0) ||
    Math.abs(Math.round((net * Number(recap[2])) / 100) - vat) > 1
  )
    return p;
  const parts = text
    .slice(0, recap.index)
    .split(euro ? /^NOTE$/im : /^Qty Name Price Total £$/im);
  if (parts.length !== 2 || prices(parts[0]).length) return p;
  const items: Bill["items"] = [];
  let sum = 0;
  for (const line of parts[1].trim().split("\n")) {
    const row = /^(?:(\d+) +)?(.+?) +(\d+\.\d\d) +\*?(\d+\.\d\d)$/.exec(line);
    if (
      !row ||
      !/\p{L}/u.test(row[2]) ||
      /\b(?:total|tax|vat|tva|charge|payment)\b/i.test(row[2])
    )
      return p;
    const quantity = Number(row[1] ?? 1),
      amount = cents(row[4]);
    if (
      !(
        amount > 0 &&
        quantity > 0 &&
        quantity <= 999 &&
        quantity * cents(row[3]) === amount
      )
    )
      return p;
    sum += amount;
    items.push({ description: row[2], quantity, amount: row[4] });
  }
  if (sum !== gross) return p;
  return {
    ...p,
    currency,
    currencySource: undefined,
    currencyMentions: [currency],
    items,
    total: recap[5],
    subtotal: recap[5],
    tax: null,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(40, p.confidence),
  };
}

// French restaurant tickets include VAT and service in each menu price.
// A register ID, local telephone and postal address together can resolve
// a default currency. Require agreement on every extended price and VAT
// gross column, with at least one independently balanced net/tax breakdown.
function frenchTable(p: Bill) {
  if (
    !p.total ||
    !p.billDate ||
    (p.currency !== "EUR" && p.currencySource !== "user_default") ||
    [p.tip, p.discount, p.rounding, p.serviceCharge].some(Number)
  )
    return null;
  const text = readLocalReceiptOcrText(p.receiptText);
  if (
    !text ||
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /[$£₱]|\b(?:USD|CHF|GBP|CAD|annul[eé]|remise|acompte|pourboire|refund|deposit|discount|change)\b/i.test(
      text,
    )
  )
    return null;
  const rows = text
    .trim()
    .replace(/(\d),(\d\d)\b/g, "$1.$2")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const merchant = rows[0];
  const registration = rows.find((s) => /^RCS[. :] +(?:\d *){14}$/i.test(s));
  const city = rows.slice(2, 6).find((s) => /^\d{5} +[A-Z -]+$/i.test(s));
  if (
    !registration ||
    !city ||
    !/^[A-Z][A-Z '&.-]{3,58}$/i.test(merchant) ||
    key(rows[1] ?? "") !== "restaurant" ||
    !/^TEL *:? *0[1-5](?:[. ]\d\d){4}$/im.test(text)
  )
    return null;
  const vat = rows.findIndex((s) => /^HT.*T[UV]A +[TI][TI]C$/i.test(s));
  const end = rows.findIndex((s) => /^TOTAL +\d+\.\d\d$/i.test(s));
  if (
    vat < 1 ||
    end <= vat + 1 ||
    rows[end].split(/ +/)[1] !== p.total ||
    rows.filter((s) => /^total\b/i.test(s)).length !== 1
  )
    return null;
  const stamp = /\b(\d\d)-(\d\d)-(20\d\d) +\d\d:\d\d:\d\d\b/.exec(
    rows[end + 1] ?? "",
  );
  if (
    !stamp ||
    !p.billDate.startsWith([stamp[3], stamp[2], stamp[1]].join("-"))
  )
    return null;
  const gross: string[] = [];
  let balanced = true;
  for (const row of rows.slice(vat + 1, end)) {
    if (/^[BD]ont Service\b/i.test(row)) continue;
    const parts = prices(row);
    if (!/^T[UV]A /i.test(row) || parts.length !== 3) return null;
    if (cents(parts[0]) + cents(parts[1]) !== cents(parts[2])) balanced = false;
    gross.push(parts[2]);
  }
  if (
    !gross.length ||
    gross.reduce((s, v) => s + cents(v), 0) !== cents(p.total)
  )
    return null;
  const items = [];
  let start = vat;
  while (start > 0) {
    const m = /^([1-9]\d?) +([a-z][a-z0-9 '&.-]{1,74}) +(\d+\.\d\d)$/i.exec(
      rows[start - 1],
    );
    if (!m) break;
    if (!cents(m[3]) || /\b(?:total|service|taxe|tva)\b/i.test(m[2]))
      return null;
    items.unshift({
      quantity: Number(m[1]),
      description: m[2].replace(/^UERRE\b/i, "VERRE"),
      amount: m[3],
    });
    start--;
  }
  if (
    items.length < 2 ||
    items.reduce((s, i) => s + cents(i.amount), 0) !== cents(p.total) ||
    [...rows.slice(0, start), ...rows.slice(end + 1)].some(
      (s) => !/^TEL\b/i.test(s) && prices(s).length,
    )
  )
    return null;
  return { merchant, registration, city, gross, balanced, items };
}

export function pairedFrenchTable(p: Bill, h?: Bill | null): Bill | null {
  if (
    !h ||
    !p.total ||
    p.total !== h.total ||
    p.billDate !== h.billDate ||
    p.receiptText === h.receiptText ||
    !/\bRCS\b/i.test(p.receiptText)
  )
    return null;
  const a = frenchTable(p),
    b = frenchTable(h);
  if (
    !a ||
    !b ||
    a.merchant !== b.merchant ||
    a.registration !== b.registration ||
    a.city !== b.city ||
    a.gross.join("/") !== b.gross.join("/") ||
    (!a.balanced && !b.balanced) ||
    a.items.length !== b.items.length
  )
    return null;
  const items: Bill["items"] = [];
  for (const [i, left] of a.items.entries()) {
    const right = b.items[i];
    if (left.amount !== right.amount || left.quantity !== right.quantity)
      return null;
    const words = left.description.split(/ +/),
      other = right.description.split(/ +/);
    if (words.length !== other.length) return null;
    for (let j = 0; j < words.length; j++) {
      if (words[j] === other[j]) continue;
      // Prefer an observed alphabetic spelling for common OCR confusions.
      const fold = (s: string) =>
        s.toUpperCase().replace(/2/g, "Z").replace(/U/g, "V");
      if (fold(words[j]) !== fold(other[j])) return null;
      const standard = [words[j], other[j]].filter((word) =>
        /^(?:verre|provence|vin|olive|pizza|veau|vert|vapeur|vigne|vanille)$/i.test(
          word,
        ),
      );
      if (standard.length !== 1) return null;
      words[j] = standard[0];
    }
    items.push({
      ...left,
      description:
        (left.quantity > 1 ? left.quantity + " × " : "") + words.join(" "),
    });
  }
  return {
    ...p,
    merchantName: a.merchant,
    currency: "EUR",
    currencySource: "receipt_location",
    total: p.total,
    subtotal: p.total,
    tax: null,
    items,
    deviceItemEvidence: h.receiptText,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 45),
  };
}

// French cash registers often put the day-first date beside the till number.
// The phone may detach it and drop a leading zero. Keep VAT inside the total.
export function recoverFrenchRegister(
  p: Bill,
  raw: string,
  second?: string,
): Bill {
  if (
    !second ||
    p.currency !== "EUR" ||
    p.currencyWarning ||
    !p.total ||
    !p.items.length ||
    p.participants.length ||
    p.splitAllocations.length ||
    [p.discount, p.tip, p.rounding, p.serviceCharge].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(second);
  if (
    !a ||
    !b ||
    a === b ||
    ![a, b].every(
      (t) =>
        /\bCAISSE\b/i.test(t) &&
        /\bDONT TVA\b/i.test(t) &&
        /\bTOTAL TTC\b/i.test(t) &&
        !/\b(?:annul[eé]|avoir|refund|void|MM[-/]DD)\b/i.test(t),
    )
  )
    return p;
  const recap =
    /^H\.?T\.? +TVA +(\d{1,2})% +(\d+\.\d\d)\s+DONT TVA +\1% +\*?(\d+\.\d\d)\s+TOTAL TTC +\1% +\*?(\d+\.\d\d)\s*$/im.exec(
      a,
    );
  if (
    !recap ||
    ![recap[2], recap[3], recap[4]].every(value =>
      prices(b.replace(/(\d),(\d{2})\b/g, "$1.$2")).includes(value),
    ) ||
    cents(recap[2]) + cents(recap[3]) !== cents(p.total) ||
    Math.round((cents(recap[2]) * Number(recap[1])) / 100) !==
      cents(recap[3]) ||
    cents(recap[4]) !== cents(p.total) ||
    (p.tax && cents(p.tax) !== cents(recap[3])) ||
    p.items.some((i) => !i.amount || cents(i.amount) <= 0) ||
    p.items.reduce((sum, i) => sum + cents(i.amount!), 0) !== cents(p.total)
  )
    return p;
  const dates = (t: string) => [
    ...t.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d\d)\b/g),
  ];
  const [d] = dates(a),
    [e] = dates(b);
  if (
    !d ||
    !e ||
    dates(a).length !== 1 ||
    dates(b).length !== 1 ||
    !a
      .split(/\r?\n/)
      .some((s) => /\bCAISSE +\d+\b/i.test(s) && s.includes(d[0])) ||
    ![1, 2, 3].every((i) => Number(d[i]) === Number(e[i]))
  )
    return p;
  const iso = d[3] + "-" + d[2].padStart(2, "0") + "-" + d[1].padStart(2, "0");
  const date = new Date(iso + "T00:00:00Z");
  if (
    !Number.isFinite(+date) ||
    !date.toISOString().startsWith(iso) ||
    +date > Date.now() + 86400000 ||
    (p.billDate && !p.billDate.startsWith(iso))
  )
    return p;
  const names = [
    ...new Set(
      [
        ...b.split(/\r?\n/),
        ...readReceiptOpticalEvidence(second).map((line) => line.text),
      ].map((s) => s.trim().toUpperCase().replace(/^1 +/, "")),
    ),
  ];
  const items = p.items.map((item) => {
    const word = item.description.toUpperCase();
    // Restrict substitutions to a single drink name independently read on
    // the phone. Never replace product sizes, numbers, or other modifiers.
    const matches = names.filter(
      (s) =>
        /^(?:PERRIER|BADOIT|EVIAN|VITTEL|ORANGINA|LIMONADE|GRENADINE|ESPRESSO|CAPPUCCINO)$/.test(
          s,
        ) &&
        word.length === s.length &&
        [...word].filter((c, i) => c !== s[i]).length === 1,
    );
    if (
      matches.length === 1 &&
      !names.includes(word) &&
      a.toUpperCase().includes(word) &&
      !p.items.some((i) => i.description.toUpperCase() === matches[0])
    )
      return { ...item, description: matches[0] };
    // Only suggest a fruit when the juice prefix and spelling agree
    // across both reads after common glyph substitutions.
    const juice = (s: string) =>
      s.replace(/^3US /, "JUS ").replace(/0/g, "O").replace(/D/g, "G");
    if (
      /^JUS [A-Z]{5,}$/.test(word) &&
      a.toUpperCase().includes(word) &&
      names.some((s) => juice(s) === juice(word))
    ) {
      const fruit = [
        "ORANGE",
        "MANGUE",
        "POMME",
        "ANANAS",
        "RAISIN",
        "GOYAVE",
        "GRENADE",
        "CITRON",
        "TOMATE",
      ]
        .map((f) => "JUS " + f)
        .filter(
          (s) =>
            juice(s) === juice(word) &&
            [...s].filter((c, i) => c !== word[i]).length === 1,
        );
      if (
        fruit.length === 1 &&
        !p.items.some((i) => i.description.toUpperCase() === fruit[0])
      )
        return { ...item, description: fruit[0] };
    }
    return item;
  });
  return {
    ...p,
    items,
    billDate: p.billDate ?? date.toISOString(),
    requiresReview: true,
    confidence: Math.min(55, p.confidence),
  };
}
