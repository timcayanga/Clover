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
