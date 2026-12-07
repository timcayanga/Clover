// Only reconcile unconfirmed register suggestions. The original OCR and
// provider response remain separate. Never fill an amount from a remainder.
const money = (s: string) => (/^\d{1,3}(?:[.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN);
function similar(a: string, b: string) {
  const x = a.toLowerCase().replace(/[^a-z]/g, ""),
    y = b.toLowerCase().replace(/[^a-z]/g, "");
  return (
    x === y || (x.length >= 7 && x.length === y.length && [...x].filter((c, i) => c !== y[i]).length === 1)
  );
}
export function crossCheckRegister(
  text: string,
  raw: Record<string, unknown>,
): Record<string, unknown> | null {
  if (
    text.length > 16000 ||
    !Array.isArray(raw.line_items) ||
    raw.line_items.length < 2 ||
    raw.line_items.length > 60 ||
    raw.line_items.some(
      (item) => !item || typeof item !== "object" || (item.currency && item.currency !== "IDR"),
    ) ||
    !(Number(raw.confidence_score) >= 70 && Number(raw.confidence_score) <= 100) ||
    raw.tip ||
    raw.rounding ||
    /\b(?:void|refund|cancelled|unpaid|deposit|tip|rounding)\b/i.test(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const items = raw.line_items;
  const due = Number(raw.total);
  if (!Number.isSafeInteger(due) || due <= 0) return null;

  const departments = departmentTotals(rows, raw, items, due);
  if (departments) return departments;
  if (items.some((item) => !(item.amount > 0))) return null;

  // Restaurant tax can be misclassified as a discount. Accept the sign
  // only when the rate, all purchases and both settlement readings agree.
  if (
    raw.discount &&
    !raw.tax &&
    !raw.service_charge &&
    Number(raw.confidence_score) >= 85 &&
    !/\b(?:discount|disc|promo|potongan)\b/i.test(text)
  ) {
    const footer =
      /^sub *total +([\d.,]+)\s+(?:p\.?rest|pb1|tax|ppn) +(\d{1,2}) *% +([\d.,]+)\s+(?:total\s+([\d.,]+)|([\d.,]+)\s+total)\s+cash +([\d.,]+)$/i.exec(
        rows.slice(items.length).join("\n"),
      );
    if (footer) {
      const base = money(footer[1]),
        tax = money(footer[3]);
      if (
        base === Number(raw.subtotal) &&
        tax === Number(raw.discount) &&
        tax > 0 &&
        Math.round((base * Number(footer[2])) / 100) === tax &&
        base + tax === due &&
        money(footer[4] ?? footer[5]) === due &&
        money(footer[6]) === due &&
        items.every((item, i) => {
          const row = /^(.+?) +([\d.,]+)$/.exec(rows[i]);
          return row && row[1] === item.description && money(row[2]) === Number(item.amount);
        }) &&
        items.reduce((sum, item) => sum + Number(item.amount), 0) === base
      )
        return { ...raw, discount: null, tax };
    }
  }

  // Stock code, whole quantity printed with three decimal places, unit and
  // extension. A damaged grouping separator needs independent cash proof.
  const cash = /^total +([\d.,]+)\ncash +([\d.,]+)\nchange +([\d.,]+)$/i.exec(rows.slice(-3).join("\n"));
  if (
    cash &&
    rows.length === items.length * 2 + 3 &&
    !raw.discount &&
    !raw.tax &&
    !raw.service_charge &&
    (!raw.subtotal || Number(raw.subtotal) === due) &&
    money(cash[2]) - money(cash[3]) === due &&
    /^\d+(?:[.,]\d+)*[.,]\d{3}$/.test(cash[1]) &&
    Number(cash[1].replace(/[.,]/g, "")) === due
  ) {
    const purchases: Array<{ description: string; unit_price: number; amount: number }> = [];
    let sum = 0,
      confirmed = 0;
    for (const [i, item] of items.entries()) {
      const label = rows[2 * i],
        visual = String(item?.description ?? "");
      const m = /^(\d{6,14}) +(\d{1,2})\.000x +(\d{3,8}) +([\d.,]+)$/i.exec(rows[2 * i + 1]);
      if (
        !m ||
        !/^[a-z][a-z '-]{2,70}$/i.test(label) ||
        /\b(?:cash|tax|total|change|discount|payment)\b/i.test(label) ||
        Number(m[2]) < 1 ||
        Number(m[2]) !== Number(item?.quantity) ||
        Number(m[2]) * Number(m[3]) !== money(m[4])
      )
        return null;
      const code = /^\d{6,14} +\d+\.000x$/i.test(visual);
      if (
        code &&
        (visual.split(/ +/)[0].length !== m[1].length ||
          Number(visual.split(/\s+/)[1].slice(0, -1)) !== Number(m[2]) ||
          [...m[1]].filter((c, j) => c !== visual[j]).length > 1)
      )
        return null;
      if (!code && !similar(label, visual)) return null;
      if (Number(item.amount) === money(m[4])) confirmed++;
      else if (
        !(Number(item.unit_price) * Number(item.quantity) === Number(item.amount)) ||
        Math.abs(Number(item.amount) - money(m[4])) > money(m[4]) * 0.05
      )
        return null;
      sum += money(m[4]);
      purchases.push({
        ...item,
        description: code ? label : visual,
        unit_price: Number(m[3]),
        amount: money(m[4]),
      });
    }
    if (sum !== due || !confirmed) return null;
    const product = (s: unknown) => typeof s === "string" && purchases.some((i) => similar(s, i.description));
    return {
      ...raw,
      subtotal: due,
      line_items: purchases,
      merchant_raw: product(raw.merchant_raw) ? null : raw.merchant_raw,
      merchant_clean: product(raw.merchant_clean) ? null : raw.merchant_clean,
    };
  }

  // A clipped total and misread tax can coexist. Require every purchase,
  // the printed discount and service percentages, a complete card payment,
  // and a tax independently supported by both arithmetic and the tax rate.
  const summary =
    /^subtotal +([\d.,]+)\ndisc(?:ount)? +(\d{1,2})% (?:[a-z]+ +)?\(?([\d.,]+)\)?\nsc +(\d{1,2})% +([\d.,]+)\npb1 +(\d{1,2})% +([\d.,]+)\ntotal +(\d+)\n(?:[a-z]+ +)?card +([\d.,]+)$/i.exec(
      rows.slice(-6).join("\n"),
    );
  if (
    !summary ||
    Number(raw.confidence_score) < 85 ||
    money(summary[9]) !== due ||
    !(String(due) === summary[8] || String(due).slice(1) === summary[8])
  )
    return null;
  const base = money(summary[1]),
    discount = money(summary[3]),
    service = money(summary[5]),
    tax = money(summary[7]);
  if (
    Number(raw.subtotal) !== base ||
    Number(raw.discount) !== discount ||
    Number(raw.service_charge) !== service ||
    Math.round((base * Number(summary[2])) / 100) !== discount ||
    Math.round(((base - discount) * Number(summary[4])) / 100) !== service ||
    Math.round(((base + service) * Number(summary[6])) / 100) !== tax ||
    base - discount + service + tax !== due
  )
    return null;
  const reported = String(raw.tax),
    printed = String(tax);
  if (reported.slice(0, 2) !== printed.slice(0, 2) || !(Math.abs(Number(reported) - tax) <= tax * 0.02))
    return null;
  const body = rows.slice(0, -6).filter((s) => s !== "1");
  if (
    body.length !== items.length ||
    !items.every((item, i) => {
      const m = /^(?:1 +)?(.+?) +([\d.,]+)$/.exec(body[i]);
      return (
        m &&
        item?.quantity === 1 &&
        Number(item.amount) === money(m[2]) &&
        similar(m[1], String(item.description)) &&
        !/\b(?:total|payment|cash|tax|discount)\b/i.test(m[1])
      );
    }) ||
    items.reduce((sum, i) => sum + Number(i.amount), 0) !== base
  )
    return null;
  return { ...raw, tax };
}

// Department totals are checks on the preceding purchases. An unpriced
// modifier stays in the source evidence. Drop it from the payable rows only
// when every department balances independently and the whole bill agrees.
function departmentTotals(
  rows: string[],
  raw: Record<string, unknown>,
  items: Record<string, unknown>[],
  due: number,
) {
  if (Number(raw.confidence_score) < 85 || raw.discount || !rows.some((s) => s.startsWith("**"))) return null;
  const end = rows.findIndex((s) => /^sub(?: *total|ttl) +/i.test(s));
  const footer =
    /^sub(?: *total|ttl) +([\d.,]+)\s+service charge\s+([\d.,]+)\s+tax\s+([\d.,]+)\s+total\s+([\d.,]+)$/i.exec(
      rows.slice(end).join("\n"),
    );
  if (!footer) return null;
  const [, base, service, tax, total] = footer.map(money);
  if (
    total !== due ||
    base !== Number(raw.subtotal) ||
    service !== Number(raw.service_charge) ||
    base + service + tax !== due ||
    !(Number(raw.tax) > 0) ||
    Math.abs(Number(raw.tax) - tax) > tax * 0.02
  )
    return null;
  let group = 0,
    groups = 0,
    index = 0,
    sum = 0;
  const purchases = [];
  for (const row of rows.slice(0, end)) {
    const rollup = /^\*\* +[a-z][a-z &-]* +([\d.,]+)$/i.exec(row);
    if (rollup) {
      if (!group || group !== money(rollup[1])) return null;
      groups++;
      group = 0;
      continue;
    }
    const item = items[index++];
    if (
      !item ||
      typeof item.description !== "string" ||
      !/^1 +/.test(row) ||
      /\b(?:refund|discount|void|change|payment|cash|total)\b/i.test(row) ||
      (item.quantity != null && item.quantity !== 1)
    )
      return null;
    const name = "1 " + item.description;
    if (item.amount == null && row === name && group > 0 && item.unit_price == null) continue;
    const value = money(row.slice(name.length + 1));
    if (
      !row.startsWith(name + " ") ||
      !(value > 0) ||
      value !== Number(item.amount) ||
      !(Number(item.confidence_score) >= 85 && Number(item.confidence_score) <= 100)
    )
      return null;
    group += value;
    sum += value;
    purchases.push(item);
  }
  if (group || groups < 2 || sum !== base || index !== items.length) return null;
  return { ...raw, tax, line_items: purchases };
}

// A zero-change footer followed by a reference number can be mistaken for
// a wrapped purchase. Reject that inferred subtotal only with independent
// printed tax and payment evidence and an internally complete visual read.
export function changeReferenceSubtotal(
  text: string,
  label: string,
  subtotal: string | null,
  raw: Record<string, unknown>,
) {
  if (
    !/^ch[as]nge\s*:\s*0$/i.test(label) ||
    !subtotal ||
    raw.currency !== "IDR" ||
    !(Number(raw.confidence_score) >= 85 && Number(raw.confidence_score) <= 100) ||
    raw.discount ||
    raw.tip ||
    raw.rounding ||
    raw.service_charge ||
    /\b(?:void|refund|cancelled|unpaid|deposit|discount|tip|rounding)\b/i.test(text)
  )
    return false;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  if (
    rows.at(-2) !== label ||
    !/^\d{5,12}$/.test(rows.at(-1) ?? "") ||
    Number(rows.at(-1)) !== Math.round(Number(subtotal) * 100)
  )
    return false;
  const due = Number(raw.total),
    tax = Number(raw.tax),
    base = Number(raw.subtotal);
  const items = raw.line_items;
  if (
    !Number.isSafeInteger(due) ||
    !(tax > 0) ||
    base + tax !== due ||
    !Array.isArray(items) ||
    items.length < 2 ||
    items.length > 60 ||
    !items.every(
      (item) =>
        item &&
        (!item.currency || item.currency === "IDR") &&
        Number(item.amount) > 0 &&
        Number(item.confidence_score) >= 85 &&
        Number(item.confidence_score) <= 100 &&
        typeof item.description === "string" &&
        item.description.length >= 4 &&
        rows.some((row) =>
          row
            .toLowerCase()
            .replace(/\s/g, "")
            .startsWith(item.description.toLowerCase().replace(/\s/g, "").slice(0, 4)),
        ),
    ) ||
    items.reduce((sum, item) => sum + Number(item.amount), 0) !== base
  )
    return false;
  return (
    rows.some((row) => /\bta[xz]\b/i.test(row) && money(row.split(/ +/).at(-1) ?? "") === tax) &&
    rows
      .at(-3)
      ?.split(/ +/)
      .some((token) => money(token) === due) === true
  );
}

// A damaged "ml" suffix can put the package volume into the price column.
// Discard that inferred subtotal only if every local price is a printed size,
// every visual extension is independently visible, and cash less change agrees.
export function packageSizesAsPrices(
  text: string,
  local: readonly { amount: string | null }[],
  subtotal: string | null,
  raw: Record<string, unknown>,
) {
  const items = raw.line_items;
  if (
    !local.length ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > 60 ||
    raw.currency !== "IDR" ||
    !(Number(raw.confidence_score) >= 85 && Number(raw.confidence_score) <= 100) ||
    raw.tax ||
    raw.service_charge ||
    raw.discount ||
    raw.rounding ||
    raw.tip ||
    local.reduce((sum, i) => sum + Number(i.amount), 0) !== Number(subtotal)
  )
    return false;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim());
  if (rows.length !== items.length + 3) return false;
  const [summary, total, payment] = rows.slice(-3);
  const count = /^items *:? *(\d+) +([\d.,]+)$/i.exec(summary);
  const cash = /^(?:pay +)?cash +([\d.,]+) +ch[aà]nge *:? *([\d.,]+)$/i.exec(payment);
  const due = Number(raw.total);
  if (
    !count ||
    !cash ||
    !Number.isSafeInteger(due) ||
    due <= 0 ||
    Number(raw.subtotal) !== due ||
    money(count[2]) !== due ||
    money(cash[1]) - money(cash[2]) !== due ||
    !/^t[a-z.]+ +[\d.,]+$/i.test(total) ||
    money(total.split(/ +/).at(-1) ?? "") !== due
  )
    return false;
  const sizes: number[] = [];
  let sum = 0,
    paid = 0;
  for (const [i, item] of items.entries()) {
    const row = /^(.+) +(\d{1,3}(?:[.,]\d{3})+|0)$/.exec(rows[i]);
    if (
      !row ||
      item?.amount == null ||
      (item.currency && item.currency !== "IDR") ||
      /\b(?:void|refund|tax|discount|change|total|payment)\b/i.test(row[1])
    )
      return false;
    const label = row[1].replace(/(\d+ *)m!$/i, "$1ml").toLowerCase();
    const price = row[2] === "0" ? 0 : money(row[2]);
    if (
      label !==
        String(item.description)
          .replace(/^[-•] +/, "")
          .toLowerCase() ||
      price !== Number(item.amount)
    )
      return false;
    const size = /(\d+) *ml$/.exec(label);
    if (size) sizes.push(Number(size[1]));
    if (price) paid++;
    sum += price;
  }
  return (
    sum === due &&
    paid === Number(count[1]) &&
    sizes.length === local.length &&
    local.every((item) => {
      const i = sizes.indexOf(Number(item.amount));
      if (i < 0) return false;
      sizes.splice(i, 1);
      return true;
    })
  );
}
