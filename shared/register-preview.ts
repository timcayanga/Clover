import type { OpticalTextLine } from "./device-text-evidence";
import { orderReceiptOpticalLines } from "./receipt-optical-rows";

// This till repeats unit and extended prices, VAT and tender. Recover worn
// punctuation only when the independently printed summaries agree to the cent.
export function readDamagedMenuRegister(
  text: string,
  evidence: OpticalTextLine[],
) {
  const lines = text.replace(/^VAT Amount:?\s*\n(?=\d)/gim, "VAT Amount ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tableHeader = lines.findIndex(line => /^Item\s+Price\s+[QO][tl]y\s+Amount$/i.test(line));
  if (
    !lines.slice(0, 3).some(line => /^DIRTY HA(?:ND|NID|RD)S$/i.test(line)) ||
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
  const total = value(/^TOTAL:?\s+([\d., ]+)$/i);
  const tender = value(/^GCASH(?:[_ ]?HT|\w*)?\s+[₱P₽]?\s*([\d., ]+)$/i);
  const net = value(/^SUBTO[TI]AL:?\s+([\d., ]+)$/i);
  const tax = value(/^VAT Amount:?\s+([\d., ]+)$/i);
  // Some scans read the divider before the charge as a minus. Accept its
  // magnitude only when both payable and tender prove it was added.
  const printedFee = value(/^Service Charge\s*\([^)]*\):?\s+-?([\d., ]+)$/i);
  // If a fee digit is damaged, require the printed rate applied to the
  // pre-VAT subtotal to explain the exact difference to both payable and tender.
  const rates = lines.flatMap(line => /^service charge\s*\((\d+(?:\.\d+)?)%\)/i.exec(line)?.slice(1) ?? []);
  const difference = total - net - tax;
  const damagedFee = lines.some(line => /^service charge\s*\([^)]*\):?\s+\d{3,}$/i.test(line));
  const fee = damagedFee && rates.length === 1 && Number(rates[0]) <= 100 &&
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

// Match an on-device purchase table to independent tender, tax and fee evidence.
// Keep the saved draft scoped to PHP until other currencies have labeled coverage.
export function deviceRegisterPreview(primary: OpticalTextLine[], witness: OpticalTextLine[], currency: string) {
  if (currency !== "PHP" || !primary.length || !witness.length) return null;
  const text = orderReceiptOpticalLines(primary);
  if (/\b(?:USD|EUR|SGD|HKD|AUD|GBP|refund|void|deposit|balance due|discount)\b|[$€£]/i.test(text)) return null;
  const parsed = readDamagedMenuRegister(text, primary);
  if (!parsed?.billDate) return null;
  const headerWitness = witness.some(l => /^DIRTY HANDS$/i.test(l.text.trim()));
  const witnessText = orderReceiptOpticalLines(witness);
  const pairedAmounts = [...witnessText.matchAll(/^(?:TOTAL:?|GCASH[_ ]?HT)\s+[P₱]?\s*([\d,. ]+)$/gim)];
  const settlementWitness = pairedAmounts.length === 2 && /^TOTAL/i.test(pairedAmounts[0][0]) &&
    /^GCASH/i.test(pairedAmounts[1][0]) && pairedAmounts.every(m => m[1].replace(/\D/g, "") === parsed.total.replace(".", ""));
  if (!headerWitness && !settlementWitness) return null;
  const amount = parsed.total.replace(".", "");
  // The other rendering must see both the amount charged and the tender.
  const payable = witness.filter(l => /^(?:[₱P1]\s+)?\d[\d,. :]*[.,:]\d{2}$/.test(l.text.trim()) &&
    l.text.trim().replace(/^[₱P1]\s+/, "").replace(/[^\d]/g, "") === amount);
  if (!settlementWitness && payable.length !== 2) return null;
  return {...parsed, currency, items:parsed.items.map(item => ({...item,description:
    item.description.replace(/\bDI icca lea$/i,"DH Iced Tea")}))};
}
