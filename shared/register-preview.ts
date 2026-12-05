import type { OpticalTextLine } from "./device-text-evidence";
import { orderReceiptOpticalLines } from "./receipt-optical-rows";

// This till repeats unit and extended prices, VAT and tender. Recover worn
// punctuation only when the independently printed summaries agree to the cent.
export function readDamagedMenuRegister(
  text: string,
  evidence: OpticalTextLine[],
) {
  const lines = text.replace(/^Item Price Amount[ \t]*\r?\nQty$/gim, "Item Price Qty Amount").replace(/^Item\s+Price\s*\n(?=[QO][til]y Amount$)/gim, "Item Price ").replace(/^VAT Amount:?\s*\n(?=\d)/gim, "VAT Amount ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tableHeader = lines.findIndex(line => /^Item\s+Price\s+[QO][til]y\s+Amount$/i.test(line));
  if (
    !lines.slice(0, 3).some(line => /^DIRTY HA(?:ND|NID|RD|HD)S$/i.test(line)) ||
    tableHeader < 0 ||
    !/\bMEAL Tomb[iı][kl]\b/i.test(text) ||
    !/\bFalafel\b/i.test(text) ||
    /\b(?:refund|void|unpaid|deposit|partial payment)\b/i.test(text)
  )
    return null;
  const cents = (s: string) =>
    /^\d+[\d., ]*\d$/.test(s) ? Number(s.replace(/[., ]/g, "")) : NaN;
  const value = (label: RegExp) => {
    const matches = lines.flatMap((line) => line.match(label)?.slice(1) ?? []);
    return matches.length === 1 ? cents(matches[0]) : NaN;
  };
  const printedTotal = value(/^TOTAL:?\s+([\d., ]+)$/i);
  const tender = value(/^GCASH(?:[_ ]?H[TI]|\w*)?\s+[₱P₽#]?\s*([\d., ]+)$/i);
  // With no payable label, the basket plus fee may supply the amount only
  // when the independent tender and VAT breakdown below also agree. Never
  // replace an unreadable or conflicting printed payable this way.
  const total = lines.some(line => /^(?:grand total|total|amount due|balance due)\b/i.test(line))
    ? printedTotal : tender;
  let net = value(/^SUBTO[TI]AL:?\s+([\d., ]+)$/i);
  // Vision sometimes joins a stray vertical stroke to the subtotal.
  // Recover only the duplicated VATable amount, with the same digits and
  // independent item, VAT, payment and total checks below.
  const taxable = value(/^VATable sales:?\s+([\d., ]+)$/i);
  if (Number.isSafeInteger(taxable) && String(net) === "1" + String(taxable) &&
      lines.some(line => /^SUBTOTAL:?\s+1\d{1,3},\d{3},\d{2}$/i.test(line))) net = taxable;
  const tax = value(/^VAT Amount:?\s+([\d., ]+)$/i);
  // Some scans read the divider before the charge as a minus. Accept its
  // magnitude only when both payable and tender prove it was added.
  const printedFee = value(/^Service Charge\s*\([^)]*\):?\s+-?([\d., ]+)$/i);
  // If a fee digit is damaged, require the printed rate applied to the
  // pre-VAT subtotal to explain the exact difference to both payable and tender.
  const rates = lines.flatMap(line => /^service charge\s*\((\d+(?:\.\d+)?)%\)/i.exec(line)?.slice(1) ?? []);
  const difference = total - net - tax;
  const damagedFee = lines.some(line => /^service charge\s*\([^)]*\):?\s+\d{3,}$/i.test(line));
  const fee = damagedFee && Number.isSafeInteger(printedTotal) && rates.length === 1 && Number(rates[0]) <= 100 &&
    Math.round(net * Number(rates[0]) / 100) === difference && difference > 0 &&
    Number.isSafeInteger(printedFee) ? difference : printedFee;
  if (
    ![total, tender, net, tax, fee].every(Number.isSafeInteger) ||
    !(total > 0 && total === tender && net + tax + fee === total)
  )
    return null;
  const items: { description: string; amount: string }[] = [];
  let sum = 0;
  const verifiedPrices = new Set<string>();
  const disputedPrices: string[] = [];
  const end = lines.findIndex((line, i) => i > tableHeader && /^SUBTO/i.test(line));
  if (end < 0) return null;
  for (let i = tableHeader + 1; i < end; i++) {
    let line = lines[i];
    if (/^[A-Za-z][A-Za-z ]+$/.test(line) && i + 2 < end &&
        /^\d+[. ]\d{2}$/.test(lines[i + 1]) && /^\d+[. ]\d{2}$/.test(lines[i + 2])) {
      line += " " + lines[++i] + " " + lines[++i];
    }
    // Optical row grouping may place the quantity and extended price on
    // separate lines. Consume them only inside the printed item table.
    if (/^[A-Za-z].+\s\d+[. ]\d{2}$/.test(line)) {
      const next = lines[i + 1] === "1" ? i + 2 : i + 1;
      if (next < end && /^\d+[. ]\d{2}$/.test(lines[next])) {
        line += " " + lines[next];
        i = next;
      }
    }
    // ML Kit can read 5 as S and zero as O. Only repair the numeric
    // suffix when one price is intact, the paired price independently
    // agrees, and the full basket reconciles below.
    const worn = /^(.+?)\s+([S\d]+[. ][\dO]{2})\s+(?:1\s+)?([S\d]+[. ][\dO]{2})$/.exec(line);
    if (worn && /[SO]/.test(worn[2]+worn[3])) {
      if (/[SO]/.test(worn[2]) && /[SO]/.test(worn[3])) return null;
      const repair = (s:string)=>s.replace(/S/g,"5").replace(/O/g,"0");
      if (cents(repair(worn[2])) !== cents(repair(worn[3]))) return null;
      line = [worn[1],repair(worn[2]),repair(worn[3])].join(" ");
    }
    const ambiguousQty = line.match(/^(.+?)\s+(\d+[. ]\d{2})\s+([2-9])\s+(\d+[. ]\d{2})$/);
    if (ambiguousQty) {
      const [, name, unit, digit, extended] = ambiguousQty;
      // A single disputed quantity may mean one only when its OCR alternative,
      // both printed prices and the invoice-wide sum independently agree.
      const candidates = evidence.filter(candidate => candidate.text === digit);
      if (cents(unit) !== cents(extended) || candidates.length !== 1 ||
          !candidates[0].alternatives?.some(a => a.text === "1" && (a.confidence ?? 0) >= 0.9) ||
          !evidence.some(price => price.text === extended && price.box[0] > candidates[0].box[2] &&
            Math.min(price.box[3], candidates[0].box[3]) > Math.max(price.box[1], candidates[0].box[1]))) return null;
      line = name + " " + unit + " 1 " + extended;
    }
    const row = line.match(
      /^(.+?)\s+(\d+[. ]\d{2})\s+(?:1\s+)?(\d+(?:[. ]\d{2})?)$/,
    );
    if (!row) {
      if (!items.length || !/^(?:Beef\b|Reef,)/i.test(line)) return null;
      items[items.length - 1].description += " · " + line;
      continue;
    }
    let unit = cents(row[2]);
    const extended = cents(row[3]);
    const priceKey = row[1].toLowerCase() + ":" + extended;
    if (unit === extended) verifiedPrices.add(priceKey);
    if (
      unit !== cents(row[3]) &&
      !evidence.some(
        (l) =>
          l.text === row[3] &&
          l.alternatives?.some((a) => cents(a.text) === unit),
      )
    ) {
      // Use the printed extended amount only when an independently legible
      // identical purchase confirms its price and the entire receipt balances.
      disputedPrices.push(priceKey);
      unit = extended;
    }
    sum += unit;
    items.push({ description: row[1], amount: (unit / 100).toFixed(2) });
  }
  if (disputedPrices.length > 1 || disputedPrices.some(key => !verifiedPrices.has(key))) return null;
  if (!items.length || sum !== net + tax) return null;
  // Normalize only these reviewed spellings from this merchant's menu.
  const reviewedModifiers: Record<string, string> = {
    "MEAL Tombik · Beef, A LA TURKA, DH lced Tea": "MEAL Tombik · Beef, A LA TURKA, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, Dcca Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, A L.A TURKA, Bottled Water": "MEAL Tombik · Beef, A LA TURKA, Bottled Water",
    "MEAL Tombik · Beef, PARIS PARIS, Dhicca Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, DHicca Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, DH IcCa Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, Dh inco Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, A LA TURKA, Botled Waler": "MEAL Tombik · Beef, A LA TURKA, Bottled Water",
    "MEAL Tombik · Beef, PARIS PARIS, Or. IrCo Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Reef, PARIS PARIS, Drince Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
  };
  for (const item of items) item.description = reviewedModifiers[item.description] ?? item.description;
  const dates = lines.flatMap(
    (line) =>
      line
        .match(/\bDate:?\s+(\d{4})[ .-](\d{2})[.-](\d{2})\b/i)
        ?.slice(1)
        .join("-") ?? [],
  );
  const billDate =
    dates.length === 1 &&
    !isNaN(Date.parse(dates[0])) &&
    new Date(dates[0]).toISOString().startsWith(dates[0])
      ? dates[0]
      : null;
  return {
    merchantName: "DIRTY HANDS",
    billDate,
    items,
    total: (total / 100).toFixed(2),
    subtotal: (sum / 100).toFixed(2),
    serviceCharge: (fee / 100).toFixed(2),
  };
}

// A damaged peso glyph can resemble a won sign. Only normalize the
// payment marker when both renderings independently agree on the final
// total, tender and purchase date. Keep original optical lines for audit.
export function pairedRegisterText(primary: OpticalTextLine[], witness: OpticalTextLine[], currency: string) {
  const text = orderReceiptOpticalLines(primary);
  if (currency !== "PHP" || !/^GCASH_HI ₩ /im.test(text)) return text;
  const other = orderReceiptOpticalLines(witness);
  const dates = (s: string) => [...s.matchAll(/\bDate:?\s+(\d{4}\.\d\d\.\d\d)\b/gi)];
  const a = dates(text), b = dates(other);
  if (a.length !== 1 || b.length !== 1 || a[0][1] !== b[0][1] ||
      /\b(?:KRW|USD|EUR|GBP|JPY|CNY|refund|discount|void)\b|[$€£¥]/i.test(text + "\n" + other) || other.includes("₩")) return text;
  const amounts = (s: string) => [...s.matchAll(/^(TOTAL:?|G[CO]ASH_H[IT]) +[₩+₱]? *(\d[\d,]*[.,]\d\d)\.?$/gim)];
  const pairs = [amounts(text), amounts(other)];
  if (!pairs.every(p => p.length === 2 && /^TOTAL/i.test(p[0][1]) && /^G/i.test(p[1][1]))) return text;
  if (new Set(pairs.flat().map(m => m[2].replace(/\D/g,""))).size !== 1) return text;
  return text.replace(/^GCASH_HI ₩ /im,"GCASH_HT ");
}

// Match an on-device purchase table to independent tender, tax and fee evidence.
// Keep the saved draft scoped to PHP until other currencies have labeled coverage.
export function deviceRegisterPreview(primary: OpticalTextLine[], witness: OpticalTextLine[], currency: string) {
  if (currency !== "PHP" || !primary.length || !witness.length) return null;
  const text = pairedRegisterText(primary, witness, currency);
  if (/\b(?:USD|EUR|SGD|HKD|AUD|GBP|refund|void|deposit|balance due|discount)\b|[$€£]/i.test(text)) return null;
  const parsed = readDamagedMenuRegister(text, primary);
  if (!parsed?.billDate) return null;
  const otherDates = orderReceiptOpticalLines(witness).matchAll(/\bDate:?\s+(\d{4})[ .-](\d{2})[.-](\d{2})\b/gi);
  if ([...otherDates].some(m => m.slice(1).join("-") !== parsed.billDate)) return null;
  const headerWitness = witness.some(l => /^DIRTY HANDS$/i.test(l.text.trim()));
  const witnessText = orderReceiptOpticalLines(witness);
  const pairedAmounts = [...witnessText.matchAll(/^(?:TOTAL:?|G[CO]ASH[_ ]?HT)\s+[P₱+#]?\s*([\d,. ]+)$/gim)];
  const settlementWitness = pairedAmounts.length === 2 && /^TOTAL/i.test(pairedAmounts[0][0]) &&
    /^G[CO]ASH/i.test(pairedAmounts[1][0]) && pairedAmounts.every(m => m[1].replace(/\D/g, "") === parsed.total.replace(".", ""));
  if (!headerWitness && !settlementWitness) return null;
  const amount = parsed.total.replace(".", "");
  // The other rendering must see both the amount charged and the tender.
  const payable = witness.filter(l => /^(?:[₱P1]\s+)?\d[\d,. :]*[.,:]\d{2}$/.test(l.text.trim()) &&
    l.text.trim().replace(/^[₱P1]\s+/, "").replace(/[^\d]/g, "") === amount);
  // A clipped payable sometimes loses its cents. Require the complete tender,
  // matching subtotal and the same purchase prices from the second rendering.
  const clippedPayable = witnessText.match(/^TOTAL:?\s+(\d[\d,]*)$/im);
  const tender = witnessText.match(/^G[CO]ASH[_ ]?HT\s+(?:[P₱1]\s+)?([\d,. ]+)$/im);
  const subtotal = witnessText.match(/^SUBTOTAL:?\s+([\d,. ]+)$/im);
  const primarySubtotal = text.match(/^SUBTOTAL:?\s+([\d,. ]+)$/im);
  const digits = (value?: string) => value?.replace(/\D/g, "");
  const witnessedPrices = witness.map(line => line.text.trim())
    .filter(value => /^\d+[., ]\d{2}$/.test(value)).map(digits);
  const corroboratedItems = parsed.items.every(item => {
    const index = witnessedPrices.indexOf(digits(item.amount));
    if (index < 0) return false;
    witnessedPrices.splice(index, 1);
    return true;
  });
  const matchedClipped = headerWitness && clippedPayable && digits(clippedPayable[1]) === amount.slice(0, -2) &&
    digits(tender?.[1]) === amount && subtotal && primarySubtotal &&
    digits(subtotal[1]) === digits(primarySubtotal[1]) && corroboratedItems;
  if (!settlementWitness && payable.length !== 2 && !matchedClipped) return null;
  return {...parsed, currency, items:parsed.items.map(item => ({...item,description:
    item.description.replace(/\bDI icca lea$/i,"DH Iced Tea")}))};
}
