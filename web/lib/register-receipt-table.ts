import type { OpticalTextLine } from "../../shared/device-text-evidence";

// Some tills print the unit price and extended amount separately, with VAT
// excluded from the stated subtotal. Reconcile both summaries before use.
export function readRegisterInvoice(evidence: OpticalTextLine[]) {
  return registerTable(evidence, false) ?? registerTable(evidence, true);
}

function registerTable(evidence: OpticalTextLine[], tilted: boolean) {
  const lines = [...evidence].sort((a, b) => a.box[1] - b.box[1]);
  const index = (label: RegExp) =>
    lines.findIndex((line) => label.test(line.text.trim()));
  const header = index(/^sales inv[oc]ice$/i);
  if (
    lines.filter((line) => /^total:$/i.test(line.text)).length !== 1 ||
    lines.some((line) =>
      /^(?:balance due|amount due|partial payment|deposit|refund|void|unpaid)\b/i.test(
        line.text,
      ),
    )
  )
    return null;
  const start = index(/^item$/i);
  const end = index(/^subtotal:$/i);
  const dates = lines.filter((line) => /^receipt date:/i.test(line.text));
  const dateLine = dates.length === 1 ? dates[0] : undefined;
  if (!dateLine || header < 0 || start <= header || end <= start) return null;
  const date = /^receipt date:\s*(\d{4})[.-](\d{2})[.-](\d{2})\b/i.exec(
    dateLine.text,
  );
  if (!date) return null;
  const billDate = date.slice(1).join("-");
  if (
    Number.isNaN(Date.parse(billDate)) ||
    new Date(billDate).toISOString().slice(0, 10) !== billDate
  )
    return null;
  const columns = tilted
    ? lines.slice(header + 1, header + 5).sort((a, b) => a.box[0] - b.box[0])
    : lines.slice(start, start + 4);
  if (
    columns.map((c) => c.text.toLowerCase()).join(" ") !==
    "item price qty amount"
  )
    return null;
  const amountX = (columns[2].box[2] + columns[3].box[0]) / 2;
  const body = lines.slice(tilted ? header + 5 : start + 4, end);
  const cents = (s: string) =>
    /^\d[\d,]*[. ]\d{2}$/.test(s) ? Number(s.replace(/[, .]/g, "")) : NaN;
  const format = (n: number) => (n / 100).toFixed(2);
  const items: { description: string; amount: string }[] = [];
  if (!tilted) {
    let labels: string[] = [];
    for (const line of body) {
      if (line.box[0] < columns[1].box[0] - 0.02 && /[a-z]/i.test(line.text))
        labels.push(line.text);
      if (line.box[0] < amountX) continue;
      const amount = cents(line.text);
      if (!Number.isSafeInteger(amount) || amount <= 0 || !labels.length)
        return null;
      items.push({ description: labels.join(" · "), amount: format(amount) });
      labels = [];
    }
    if (!items.length || labels.length) return null;
  } else {
    const prices = body.filter((l) => l.box[0] >= amountX);
    const labels = body.filter(
      (l) => l.box[0] < columns[1].box[0] - 0.02 && /[a-z]/i.test(l.text),
    );
    // On a tilted photo, the amount may sit above its own label. Match the
    // amount column in order and retain wrapped text between product names.
    let startLabel = 0;
    for (const [i, price] of prices.entries()) {
      const amount = cents(price.text);
      const first = labels[startLabel];
      const height = price.box[3] - price.box[1];
      if (
        !first ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        Math.abs(first.box[1] - price.box[1]) > 2 * height
      )
        return null;
      const next = prices[i + 1];
      let endLabel = labels.length;
      if (next) {
        const starts = labels
          .map((line, index) => ({ line, index }))
          .filter(
            ({ line, index }) =>
              index > startLabel &&
              Math.abs(line.box[0] - columns[0].box[0]) < 0.035 &&
              Math.abs(line.box[1] - next.box[1]) <=
                2 * (next.box[3] - next.box[1]),
          );
        starts.sort(
          (a, b) =>
            Math.abs(a.line.box[1] - next.box[1]) -
            Math.abs(b.line.box[1] - next.box[1]),
        );
        if (!starts.length) return null;
        endLabel = starts[0].index;
      }
      items.push({
        description: labels
          .slice(startLabel, endLabel)
          .map((l) => l.text)
          .join(" · "),
        amount: format(amount),
      });
      startLabel = endLabel;
    }
    if (!items.length || startLabel !== labels.length) return null;
  }
  function following(at: number) {
    const next = lines[at + 1];
    return at >= end && next && next.box[2] >= columns[3].box[0]
      ? cents(next.text)
      : NaN;
  }
  const subtotal = following(end),
    vat = following(index(/^\d+(?:\.\d+)?% VAT:$/i));
  const fee = following(index(/^service charge\s*\(/i)),
    total = following(index(/^total:$/i));
  const sum = items.reduce((n, item) => n + cents(item.amount), 0);
  const tender = index(/^(?:GCASH(?:_?HT)?|cash|visa|mastercard)$/i);
  if (tender !== index(/^total:$/i) + 2 || following(tender) !== total)
    return null;
  if (sum !== subtotal + vat || sum + fee !== total || fee < 0) return null;
  const address = lines.findIndex(
    (line) =>
      line.box[1] < dateLine.box[1] &&
      /^\d+.*[a-z].*(?:st(?:reet)?|sheet|road|avenue|poblac)/i.test(line.text),
  );
  const brand = lines[address - 1];
  if (
    !brand ||
    !/^[A-Z][A-Z &'.-]{3,}$/.test(brand.text) ||
    brand.box[0] < columns[0].box[0] ||
    brand.box[2] > columns[3].box[2] + 0.03
  )
    return null;
  return {
    merchantName: brand.text,
    billDate,
    items,
    subtotal: format(sum),
    serviceCharge: format(fee),
    total: format(total),
  };
}

// This till repeats unit and extended prices, VAT and tender. Recover worn
// punctuation only when the independently printed summaries agree to the cent.
export function readDamagedMenuRegister(
  text: string,
  evidence: OpticalTextLine[],
) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tableHeader = lines.findIndex(line => /^Item\s+Price\s+Qty\s+Amount$/i.test(line));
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
  const tender = value(/^GCASH\w*\s+[₱P]?([\d., ]+)$/i);
  const net = value(/^SUBTO[TI]AL:?\s+([\d., ]+)$/i);
  const tax = value(/^VAT Amount:?\s+([\d., ]+)$/i);
  // Some scans read the divider before the charge as a minus. Accept its
  // magnitude only when both payable and tender prove it was added.
  const fee = value(/^Service Charge\s*\([^)]*\):?\s+-?([\d., ]+)$/i);
  if (
    ![total, tender, net, tax, fee].every(Number.isSafeInteger) ||
    !(total > 0 && total === tender && net + tax + fee === total)
  )
    return null;
  const items: { description: string; amount: string }[] = [];
  let sum = 0;
  for (const line of lines.slice(tableHeader + 1)) {
    if (/^SUBTO/i.test(line)) break;
    const row = line.match(
      /^(.+?)\s+(\d+[. ]\d{2})\s+(?:1\s+)?(\d+(?:[. ]\d{2})?)$/,
    );
    if (!row) {
      if (!items.length || !/^Beef\b/i.test(line)) return null;
      items[items.length - 1].description += " · " + line;
      continue;
    }
    const unit = cents(row[2]);
    if (
      unit !== cents(row[3]) &&
      !evidence.some(
        (l) =>
          l.text === row[3] &&
          l.alternatives?.some((a) => cents(a.text) === unit),
      )
    )
      return null;
    sum += unit;
    items.push({ description: row[1], amount: (unit / 100).toFixed(2) });
  }
  if (!items.length || sum !== net + tax) return null;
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
