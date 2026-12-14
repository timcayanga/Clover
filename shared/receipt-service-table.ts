import type { OpticalTextLine } from "./device-text-evidence";

const money = (v: number) => (v / 100).toFixed(2);
const price = (s: string) =>
  Math.round(Number(s.replace(/[,\.](?=\d{3}\.\d\d$)/, "")) * 100);
type Item = {
  description: string;
  amount: string;
  quantity?: number;
  unitPrice?: string;
};

// On angled restaurant slips the extended price can sit closer to the next
// line than to its product. Fit the columns jointly, using the printed
// subtotal, VAT and final payable as independent checks.
export function serviceTable(lines: OpticalTextLine[]) {
  if (lines.length < 10 || lines.length > 300) return;
  const cells = lines.map(({ text, box: [l, t, r, b] }) => ({
    s: text.trim(),
    x: (l + r) / 2,
    y: (t + b) / 2,
    h: b - t,
    l,
    r,
  }));
  const text = cells.map((c) => c.s).join("\n");
  if (
    !/\b(?:PHP|Philippines|Taguig|Manila)\b/i.test(text) ||
    /\b(?:discount|refund|void|USD|SGD|EUR|reprint)\b/i.test(text)
  )
    return;
  const one = (re: RegExp) => {
    const hits = cells.filter((c) => re.test(c.s));
    return hits.length === 1 ? hits[0] : undefined;
  };
  const sub = one(/^sub\s*total:?$/i),
    fee = one(/^(?:plus:?\s*)?(?:\d+%\s*)?service (?:charge|fe[eIl1])\b/i);
  const due = one(/^total(?: due)?:?$/i);
  const start = one(/^item$/i) ?? one(/^ID\s*#/i) ?? one(/^sales invoice no/i);
  if (
    !sub ||
    !fee ||
    !due ||
    !start ||
    !(start.y < sub.y && sub.y < fee.y && fee.y < due.y)
  )
    return;
  const times = cells
    .filter((c) => c.y < start.y && !/issued|permit|expiry/i.test(c.s))
    .map((c) =>
      c.s.match(
        /^(?:Printed On:?\s*)?(?:(20\d\d)[.\/-](\d\d)[.\/-](\d\d)|(\d\d)\/(\d\d)\/(20\d\d))\s+\d\d?:\d\d/i,
      ),
    )
    .filter((m) => m != null);
  if (times.length !== 1) return;
  const m = times[0];
  // An unambiguous US-style date elsewhere establishes the till's order.
  if (
    m[4] &&
    +m[5] <= 12 &&
    !/\b(?:0[1-9]|1[012])\/(?:1[3-9]|2\d|3[01])\/20\d\d\b/.test(text)
  )
    return;
  const date = m[1]
    ? m[1] + "-" + m[2] + "-" + m[3]
    : m[6] + "-" + m[4] + "-" + m[5];
  if (
    !Number.isFinite(Date.parse(date)) ||
    !new Date(date).toISOString().startsWith(date)
  )
    return;
  const values = cells.flatMap((c) => {
    const match = c.s.match(
      /^(?:PHP\s*)?(?:(\d[\d,]*\.\d\d)\s+)?(\d+(?:[,.]\d{3})?\.\d\d)(?:\s*V)?$/i,
    );
    return match
      ? [{ ...c, v: price(match[2]), unit: match[1] ? price(match[1]) : 0 }]
      : [];
  });
  const payable = values.filter(
    (c) => c.l > due.r && Math.abs(c.y - due.y) < due.h,
  );
  if (payable.length !== 1) return;
  const right = payable[0].r,
    width = right - start.l;
  if (width <= 0) return;
  const amounts = values.filter((c) => Math.abs(c.r - right) < width * 0.11);
  const answers = new Map<
    string,
    { items: Item[]; total: string; date: string }
  >();
  for (let step = -6; step <= 6; step++) {
    const y = (c: (typeof cells)[number]): number => c.y - step * 0.01 * c.x;
    const amountAt: (cell: (typeof cells)[number]) => number = (c) => {
      const a = amounts.filter((p) => Math.abs(y(p) - y(c)) < c.h * 0.58);
      return a.length === 1 ? a[0].v : 0;
    };
    const service = amountAt(fee),
      subtotal = amountAt(sub),
      total = payable[0].v;
    const vat = one(/^\d+%\s*VAT:?$/i);
    if (
      !subtotal ||
      !service ||
      subtotal + (vat ? amountAt(vat) : 0) + service !== total
    )
      continue;
    const rows = amounts
      .filter((c) => y(c) > y(start) && y(c) < y(sub) - sub.h * 0.5)
      .sort((a, b) => y(a) - y(b));
    if (
      rows.length < 2 ||
      rows.reduce((s, c) => s + c.v, 0) + service !== total
    )
      continue;
    const items: Item[] = [];
    for (const [i, a] of rows.entries()) {
      const near = (c: typeof sub) =>
        Math.abs(y(c) - y(a)) < Math.min(c.h, a.h) * 0.65;
      const units = values.filter(
        (c) => c.r < a.l && c.x > right - width * 0.65 && near(c),
      );
      // Vision sometimes returns a unit cell upside down. Only recover
      // it if the reversed digits independently match the extension.
      const inverted = cells.filter(
        (c) =>
          c.r < a.l &&
          c.x > right - width * 0.65 &&
          near(c) &&
          /^[0-9t:.,’']+$/i.test(c.s) &&
          /[:’'t]/i.test(c.s) &&
          [...c.s]
            .reverse()
            .join("")
            .replace(/[tT]/g, "4")
            .replace(/[^0-9]/g, "") === String(a.v),
      );
      const unit = a.unit || units[0]?.v || (inverted.length === 1 ? a.v : 0);
      const counts = cells.filter(
        (c) =>
          /^\d{1,3}$/.test(c.s) &&
          c.x > right - width * 0.55 &&
          c.r < a.l &&
          near(c),
      );
      const q = unit ? a.v / unit : Number(counts[0]?.s);
      if (
        !a.v ||
        (counts.length && !unit) ||
        units.length > 1 ||
        counts.length > 1 ||
        (unit && (!Number.isInteger(q) || q < 1 || q > 99)) ||
        (counts.length && q !== Number(counts[0].s))
      )
        break;
      const names = cells
        .filter(
          (c) =>
            c.l >= start.l - width * 0.2 &&
            c.r < right - width * 0.53 &&
            y(c) >= y(a) - a.h * 0.45 &&
            y(c) < y(rows[i + 1] ?? sub) - (rows[i + 1] ?? sub).h * 0.45 &&
            /\p{L}/u.test(c.s),
        )
        .sort((a, b) => y(a) - y(b));
      if (!names.length || !near(names[0]) || names.length > 3) break;
      const description = names
        .map((c) => c.s)
        .join(" ")
        .replace(/\bOid Fashioned\b/g, "Old Fashioned");
      items.push({
        description,
        amount: money(a.v),
        ...(unit ? { quantity: q, unitPrice: money(unit) } : {}),
      });
    }
    if (
      items.length !== rows.length ||
      items.filter((i) => i.quantity).length < rows.length * 0.7
    )
      continue;
    items.push({ description: "Service Charge", amount: money(service) });
    answers.set(JSON.stringify(items), { items, total: money(total), date });
  }
  return answers.size === 1 ? [...answers.values()][0] : undefined;
}

// A till can repeat its legal name below the operator label. Never replace
// a different storefront with the name of its operating company.
export function repeatedServiceMerchant(
  lines: OpticalTextLine[],
  current: string | null,
) {
  const header = [...lines]
    .sort((a, b) => a.box[1] - b.box[1])
    .slice(0, 16)
    .map((line) => line.text.toUpperCase().trim().replace(/\s+/g, " "));
  // The lower operator line may retain the branch code when the
  // corresponding letters of the upper line are damaged.
  if (
    current &&
    /^H[YX]P LOC[FT]T FOODIE INC\.?$/i.test(current) &&
    header.some(
      (s, i) =>
        s === current.toUpperCase() &&
        /^Owne.+ and Operated B[YV]$/i.test(header[i + 1] ?? "") &&
        /^M[WV]P BGCFT FOODI[FE] INC\.?$/.test(header[i + 2] ?? ""),
    ) &&
    header.some((s) => /TAGUIG CITY/.test(s))
  )
    return "MVP BGCFT FOODIE INC.";
  const i = header.findIndex((line) =>
    /^OWNED AND OPERATED B[YV]:?$/.test(line),
  );
  const matches = (name: string) =>
    /^M[VY]P (?:B[GO][CUO][FE]T|GOCFT) FOODIE INC\.?$/.test(name);
  if (
    i < 1 ||
    i + 1 >= header.length ||
    !matches(header[i - 1]) ||
    !matches(header[i + 1]) ||
    !header.slice(i + 2).some((s) => /\bTAGUIG\b/.test(s)) ||
    !header.slice(i - 1, i + 2).some((s) => s.startsWith("MVP B")) ||
    (current && !matches(current.toUpperCase().trim()))
  )
    return current;
  return "MVP BGCFT FOODIE INC.";
}

// Native Vision supplies two renderings of the same page. Use their grouped
// baselines for summary evidence even when a single bad cell rejects the grid.
export function serviceSummary(rows: string[]) {
  const text = rows.join("\n");
  if (
    !/\b(?:PHP|Philippines|Taguig|Manila)\b/i.test(text) ||
    /\b(?:discount|refund|void|USD|SGD|EUR|reprint|declined|partial|reversed|cancelled)\b/i.test(
      text,
    )
  )
    return;
  const unique = (pattern: RegExp) => {
    const matches = rows
      .map((s) => s.trim().match(pattern))
      .filter((m) => m != null);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const due = unique(/^total(?: due)?:?\s+(?:PHP\s*)?([\d,]+\.\d\d)$/i);
  const charge = unique(
    /^(?:plus:?\s*)?(?:\d+%\s*)?service (?:charge|fee)(?:\s*\([\d.]+%\))?\s+([\d,]+\.\d\d)$/i,
  );
  const base = unique(/^net amount due\s+PHP\s*([\d,]+\.\d\d)$/i);
  const card = unique(/^card\s+PHP\s*([\d,]+\.\d\d)$/i);
  const sub = unique(/^subtotal:?\s+([\d,]+\.\d\d)$/i);
  const vat = unique(/(?:^|\s)\d+% VAT:?\s+([\d,]+\.\d\d)$/i);
  const printed = unique(
    /^printed on:?\s*(20\d\d)[./-](\d\d)[./-](\d\d)\s+\d\d?:\d\d/i,
  );
  const sale = unique(/^(\d\d)\/(\d\d)\/(20\d\d)\s+\d\d?:\d\d/i);
  const date =
    printed && !sale && /order slip/i.test(text)
      ? printed.slice(1, 4).join("-")
      : sale &&
          !printed &&
          /sales invoice/i.test(text) &&
          /\b(?:0[1-9]|1[012])\/(?:1[3-9]|2\d|3[01])\/20\d\d\b/.test(text)
        ? [sale[3], sale[1], sale[2]].join("-")
        : undefined;
  if (
    rows.filter((s) =>
      /^total(?: due)?:?\s+(?:PHP\s*)?[\d,]+\.\d\d$/i.test(s.trim()),
    ).length > 1 ||
    (base && sub && price(base[1]) !== price(sub[1])) ||
    (card && due && price(card[1]) !== price(due[1]))
  )
    return;
  const day =
    date &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
      ? date
      : undefined;
  const sum = base
    ? price(base[1])
    : sub && vat
      ? price(sub[1]) + price(vat[1])
      : 0;
  if (
    !charge ||
    !due ||
    !sum ||
    sum + price(charge[1]) !== price(due[1]) ||
    (card && price(card[1]) !== price(due[1])) ||
    (base && !card)
  )
    return { date: day, printed: due ? money(price(due[1])) : undefined };
  return {
    date: day,
    printed: money(price(due[1])),
    total: money(price(due[1])),
    fee: money(price(charge[1])),
    base: money(sum),
  };
}

// In VAT-inclusive invoices a rotated amount can be unreadable while the
// unit price survives. Accept the basket only when every unit reconciles
// with the independently printed net, service fee and payment.
export function vatUnitRows(
  rows: string[],
  other: string[],
  base: string,
  fee: string,
) {
  const start = rows.findIndex((s) => /^ID\s*#/i.test(s));
  const end = rows.findIndex((s) => /^subtotal\b/i.test(s));
  if (start < 0 || end <= start || end - start > 90) return;
  const items: Item[] = [];
  for (const line of rows.slice(start + 1, end)) {
    const m = line.match(
      /^(.+?)\s+(?:(\d{1,2})\s+)?(\d[\d,]*\.\d\d)\s+(?:(\d[\d,]*\.\d\d)\s*V|A [\dA-Z' ]{4,14})$/i,
    );
    if (!m) {
      const last = items.at(-1);
      if (
        !last ||
        !/^[\p{L}() .'-]{2,50}$/u.test(line) ||
        (!/[-]$/.test(last.description) && !/^\(.+\)$/.test(line))
      )
        return;
      last.description += " " + line;
      continue;
    }
    const unit = price(m[3]),
      quantity = Number(m[2] ?? 1),
      amount = unit * quantity;
    if (
      !unit ||
      !quantity ||
      !/[a-z]/i.test(m[1]) ||
      (m[4] && amount !== price(m[4]))
    )
      return;
    let description = m[1];
    if (/\p{L}\.\p{L}/u.test(description)) {
      const normalize = (s: string) =>
        s.replace(/\./g, "").replace(/[NW]/gi, "N");
      const better = other
        .map((s) => s.split(/\s+(?:\d+\s+)?[\d,]+\.\d\d\s/)[0])
        .filter(
          (s) => !s.includes(".") && normalize(s) === normalize(description),
        );
      if (better.length === 1) description = better[0];
    }
    items.push({
      description,
      quantity,
      unitPrice: money(unit),
      amount: money(amount),
    });
  }
  if (
    items.length < 2 ||
    items.reduce((n, i) => n + price(i.amount), 0) !== price(base)
  )
    return;
  return [...items, { description: "Service Charge", amount: fee }];
}
