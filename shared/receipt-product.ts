// Keep the printed line intact for display. Only remove a quantity from
// the product name when its independent unit price explains every cent.
type Source = {
  description: string;
  amount: string;
  quantity?: unknown;
  unitPrice?: unknown;
  separateProduct?: boolean;
};
const cents = (s: string) =>
  /^\d{1,12}(?:\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : NaN;
export function pricedProduct(row: Source): string | null {
  const { quantity: q, unitPrice: u, description: d } = row;
  if (
    typeof q !== "number" ||
    !Number.isSafeInteger(q) ||
    q < 1 ||
    q > 9999 ||
    typeof u !== "string" ||
    !(cents(u) > 0) ||
    q * cents(u) !== cents(row.amount)
  )
    return null;
  if (q === 1 && !d.startsWith("1 × ")) return null;
  const suffix =
    /^(.+?)\s*(?:\(\s*(\d+)\s*@\s*\$?(\d+\.\d\d)\s*\)|·\s*(\d+)\s*×\s*(\d+\.\d\d))$/u.exec(
      d,
    );
  let name = "";
  if (
    suffix &&
    Number(suffix[2] ?? suffix[4]) === q &&
    cents(suffix[3] ?? suffix[5]) === cents(u)
  )
    name = suffix[1];
  else if (d.startsWith(q + " × ")) name = d.slice(String(q).length + 3);
  else if (d.endsWith(" × " + q)) name = d.slice(0, -(String(q).length + 3));
  else if (
    d.startsWith(q + " ") &&
    !/^\d+\s+(?:up|oz|ml|kg|lb|pack|piece|pcs|inch|course|wings?|eggs?|slices?)\b/i.test(
      d,
    )
  )
    name = d.slice(String(q).length + 1);
  name = name.trim();
  return /\p{L}/u.test(name) && !/[×@]/.test(name) ? name : null;
}

type Line = {
  id?: string;
  description: string;
  amount: string;
  pricedDescription?: string;
};
// Never return arbitrary raw receipt text to a payer. Only the original
// label whose product, amount and quantity still match can be displayed.
export function receiptLabels(payload: unknown) {
  const receipt = (
    payload as { receipt?: { items?: unknown; text?: unknown } } | null
  )?.receipt;
  const labels = new Map<string, string | null>();
  const text =
    typeof receipt?.text === "string"
      ? receipt.text.split("\n[[OCR_TEXT]]\n").pop()
      : "";
  if (Array.isArray(receipt?.items))
    for (const row of receipt.items) {
      if (
        typeof row?.description !== "string" ||
        typeof row.amount !== "string" ||
        !row.productName ||
        !(cents(row.amount) >= 0) ||
        productParts(row, text)?.productName !== row.productName
      )
        continue;
      const k = JSON.stringify([row.productName, cents(row.amount)]);
      labels.set(
        k,
        labels.has(k) && labels.get(k) !== row.description
          ? null
          : row.description,
      );
    }
  return (description: string, amount: string) =>
    labels.get(JSON.stringify([description, cents(amount)])) ?? undefined;
}

// Preserve canonical names on allocation edits. A changed name or price
// belongs to the user and must never be restored from the scan.
export function receiptGridLine<T extends Line>(
  item: T,
  saved: readonly Line[],
  editing = false,
): T {
  const source = saved.find((s) => s.id && s.id === item.id);
  if (!source?.pricedDescription || cents(source.amount) !== cents(item.amount))
    return item;
  const from = editing ? source.pricedDescription : source.description;
  const to = editing ? source.description : source.pricedDescription;
  return item.description === from ? { ...item, description: to } : item;
}

// Keep preparation instructions and size choices visible on the original
// line. Do not turn them into additional purchases or merge equal dishes.
export function productParts(
  row: Source,
  text = "",
): { productName: string; selection?: string } | null {
  const name = pricedProduct(row) ?? row.description;
  // Leading single counts are ambiguous on their own. Require a repeated
  // count column and a matching unit price. Preserve sizes and pack names.
  if (
    row.quantity === 1 &&
    typeof row.unitPrice === "string" &&
    cents(row.unitPrice) === cents(row.amount) &&
    /^1 \p{L}/u.test(name) &&
    !/^1 (?:oz|ml|kg|lb|pack|piece|inch|course|wing|egg|slice)\b/i.test(name) &&
    (text.match(/^1 [a-z].+ \d+\.\d\d$/gim) ?? []).length >= 3 &&
    text
      .toLowerCase()
      .split(/\r?\n/)
      .some(
        (line, i, lines) =>
          line === name.toLowerCase() + " " + row.amount ||
          (line === name.slice(2).toLowerCase() + " " + row.amount &&
            lines[i + 1] === "1") ||
          (line === "1 " + row.amount &&
            lines[i + 1] === name.slice(2).toLowerCase()),
      )
  )
    return { productName: name.slice(2), selection: "1 ×" };
  const printed = printedProduct(row, text);
  if (printed) return printed;
  // Numbered menus distinguish an order count from the printed dish code.
  const numbered = /^([1-9]\d?) (#\d+ \p{L}.+)$/u.exec(name);
  if (
    numbered &&
    (row.quantity == null || row.quantity === Number(numbered[1])) &&
    /^#\d+\s+\p{L}/mu.test(text) &&
    text.split(/\r?\n/).some((line) => {
      const priced = /^(.+?)\s+\$?(\d+\.\d\d)$/.exec(line.trim());
      return (
        priced && priced[1] === name && cents(priced[2]) === cents(row.amount)
      );
    })
  )
    return { productName: numbered[2], selection: numbered[1] + " ×" };
  const clean = name.replace(/^\?\s+/, "").replace(/ · \(\d+\)\s*/, " · ");
  const split = separateChoice(clean, row.amount, text);
  if (split) return split;
  const size = /^\(([SML])\)\s*(\p{L}.+)$/u.exec(name);
  if (size) return { productName: size[2], selection: "(" + size[1] + ")" };
  const prep =
    /^(.{3,}?) (?:· )?((?:well done|medium rare|medium well|(?:without) [\p{L} ·'-]{2,65}))$/iu.exec(
      name,
    );
  const parts = name.split(" · ");
  const choices =
    parts.length > 1 &&
    parts
      .slice(1)
      .every((s) =>
        /^(?:(?:add|no|extra|without) [\p{L} '-]{2,48}|ground beef|grilled chicken|well done|medium rare|medium well)$/iu.test(
          s,
        ),
      );
  if (choices)
    return { productName: parts[0], selection: parts.slice(1).join(" · ") };
  if (prep) return { productName: prep[1], selection: prep[2] };
  return name !== row.description ? { productName: name } : null;
}

// Recover an explicit count and unit price from the printed purchase row
// when the OCR provider omitted one of its structured fields.
export function printedUnits(row: Source, text: string) {
  if (row.quantity != null && row.unitPrice != null) return row;
  const match = /^(\d{1,3}) × (.+?)(?: · .+)?$/.exec(row.description);
  if (!match || +match[1] < 2) return row;
  const count = +match[1],
    name = match[2];
  if (row.quantity != null && row.quantity !== count) return row;
  const lines = text
    .split(/\r?\n/)
    .filter((s) => s.toLowerCase().startsWith(name.toLowerCase() + " "));
  if (lines.length !== 1) return row;
  const detail =
    /^\s*\((\d+)\s*@\s*[$£€]?(\d+\.\d\d)\)\s+[$£€]?(\d+\.\d\d)$/.exec(
      lines[0].slice(name.length),
    );
  if (
    !detail ||
    (row.unitPrice != null && row.unitPrice !== detail[2]) ||
    +detail[1] !== count ||
    cents(detail[2]) * count !== cents(row.amount) ||
    cents(detail[3]) !== cents(row.amount)
  )
    return row;
  return { ...row, quantity: count, unitPrice: detail[2] };
}

// A kitchen choice on its own line after a priced dish is separate evidence.
// Require the exact price, adjacent choice and one unambiguous occurrence.
function separateChoice(name: string, amount: string, text: string) {
  const choice =
    /^(.+?) (?:· )?((?:medium|mild|hot|spicy|pollo|chicken|beef|pork|tofu|no [\p{L} -]+|reg [\p{L} -]+))$/iu.exec(
      name,
    );
  if (!choice || !text || !(cents(amount) > 0)) return null;
  const lines = text.toLowerCase().split(/\r?\n/);
  const matches = lines.filter((line, i) => {
    const priced =
      /^(.+?)\s+(?:\(\d+\s*@\s*\$?\d+\.\d\d\)\s+)?\$?(\d+\.\d\d)$/.exec(
        line.trim(),
      );
    return (
      priced &&
      cents(priced[2]) === cents(amount) &&
      priced[1].replace(/^(?:\d+|\?)\s+/, "") === choice[1].toLowerCase() &&
      lines[i + 1]?.trim().replace(/^\(\d+\)\s*/, "") ===
        choice[2].toLowerCase()
    );
  });
  return matches.length === 1
    ? { productName: choice[1], selection: choice[2] }
    : null;
}
export function separateProducts(
  raw: readonly Source[],
  reviewed: readonly Line[],
  text: string,
) {
  const candidates = raw.map(({ separateProduct, ...row }, i) => {
    const line = reviewed[i];
    const parts =
      separateProduct &&
      line?.description === row.description &&
      cents(line.amount) === cents(row.amount) &&
      cents(row.amount) >= 0
        ? productParts(row, text)
        : null;
    return { ...row, ...parts };
  });
  return candidates.map(
    (row, i): Source & { productName?: string; selection?: string } => {
      if (
        !row.productName ||
        !reviewed.some(
          (other, j) =>
            i !== j &&
            cents(other.amount) === cents(row.amount) &&
            (other.description === row.productName ||
              candidates[j]?.productName === row.productName),
        )
      )
        return row;
      const { productName, selection, ...original } = row;
      return original;
    },
  );
}

// Preserve the complete line on screen. Separate quantity, included options
// and unit notation only when the same priced row is in the transcript.
function printedProduct(row: Source, text: string) {
  if (!text) return null;
  const q = /^([1-9]\d{0,2}) × (.+?)(?: @ (\d+\.\d\d))?$/.exec(row.description);
  if (
    q &&
    +q[1] > 1 &&
    (q[3] || cents(row.amount) === 0) &&
    (row.quantity == null || row.quantity === +q[1]) &&
    (row.unitPrice == null || row.unitPrice === (q[3] ?? "0.00")) &&
    +q[1] * cents(q[3] ?? "0.00") === cents(row.amount)
  ) {
    const expected =
      q[1] +
      " " +
      q[2] +
      (q[3] ? " @ " + q[3] : "") +
      " " +
      Number(row.amount).toFixed(2);
    if (
      text
        .split(/\r?\n/)
        .filter((l) => l.trim().replace(/\s+/g, " ") === expected).length === 1
    )
      return { productName: q[2], selection: q[1] + " × " + (q[3] ?? "0.00") };
  }
  if (!(cents(row.amount) > 0)) return null;
  const options = text.split(/\r?\n/);
  const followsPrice = (title: string, match: (option: string) => boolean) =>
    options.some((line, i) => {
      const priced = /^(.+?) +\$?(\d+\.\d\d)$/.exec(line);
      return (
        !!priced &&
        title.startsWith(priced[1] + " ") &&
        cents(priced[2]) === cents(row.amount) &&
        match(options[i + 1] ?? "")
      );
    });
  const extra = /^(.+, .+) \(\$(\d+\.\d\d)\)$/.exec(row.description);
  if (
    extra &&
    cents(extra[2]) < cents(row.amount) &&
    followsPrice(
      row.description,
      (option) =>
        row.description.endsWith(" " + option) &&
        option.includes("($" + extra[2] + ")"),
    )
  )
    return { productName: extra[1], selection: "$" + extra[2] };
  const heat = /^(.+\()([^()]+?) ([1-5])(\*{1,5}) ([^()]+\))$/.exec(
    row.description,
  );
  if (
    heat &&
    +heat[3] === heat[4].length &&
    followsPrice(row.description, (option) =>
      option.includes("[" + heat[3] + heat[4] + "]"),
    )
  )
    return {
      productName: heat[1] + heat[2] + " " + heat[5],
      selection: heat[3] + heat[4],
    };
  // Only separate a list of choices following a priced menu heading. Ordinary
  // wrapped descriptions, independent charges and duplicate headings stay intact.
  if (!row.description.includes(" - ")) return null;
  const lines = text.split(/\r?\n/).map((s) => s.trim());
  const found = [];
  for (const [i, l] of lines.entries()) {
    const match = /^(.+ - .+?)\s+\$?(\d+\.\d\d)$/.exec(l);
    if (
      !match ||
      cents(match[2]) !== cents(row.amount) ||
      !row.description.startsWith(match[1] + " ")
    )
      continue;
    const selection = row.description.slice(match[1].length + 1);
    if (
      !/^(?:vegan\b|vegetarian\b|choice of\b)|, .+, /i.test(selection) ||
      /[\d$]/.test(selection)
    )
      continue;
    for (let count = 1; count <= 4 && i + count < lines.length; count++) {
      if (lines.slice(i + 1, i + 1 + count).join(" ") === selection)
        found.push({ productName: match[1], selection });
    }
  }
  return found.length === 1 ? found[0] : null;
}

// The split editor stores labels and extended amounts. Carry a printed
// count into that label only when exactly one optical row proves all three.
export function printedCountLabel(
  item: Pick<Source, "description" | "amount" | "quantity">,
  text: string,
) {
  const q = item.quantity;
  if (
    typeof q !== "number" ||
    !Number.isInteger(q) ||
    q < 2 ||
    q > 99 ||
    !item.description ||
    /^\d+\s*(?:[×x*]|\s)/i.test(item.description) ||
    text.length > 30000
  )
    return item.description;
  const key = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/\s*-\s*/g, "-");
  const matches = text
    .split(/\r?\n/)
    .map((s) =>
      s.match(/^(\d{1,2})\s+(?:[x×*]\s+)?(.+?)\s+[$€£₱]?(\d+[.,]\d\d)$/i),
    )
    .filter(
      (m) =>
        m &&
        key(m[2]) === key(item.description) &&
        cents(m[3].replace(",", ".")) === cents(item.amount),
    );
  return matches.length === 1 && Number(matches[0]?.[1]) === q
    ? q + " " + item.description
    : item.description;
}

// The item count may precede a wrapped name with its price on the middle
// baseline. Keep a count only if the phone, remote amount and printed span agree.
export function printedWrappedCount(
  label: string, value: string, local: readonly {description:string; amount:string | null; quantity?:number | null}[], rows: readonly string[],
) {
  if (!label || /^\d+\s/.test(label) || rows.length>180 || local.length>100) return label;
  const key=(s:string)=>s.trim().toLowerCase().replace(/\s+/g," ");
  const same=local.filter(i=>i.description && Number(i.amount)===Number(value) &&
    i.quantity && i.quantity>=2 && i.quantity<=99 && Number.isInteger(i.quantity) &&
    key(i.description)===key(i.quantity+" "+label));
  if(same.length!==1)return label;
  const expected=key(same[0].description!);
  let matches=0;
  for(let i=0;i<rows.length;i++){
    if(!rows[i].startsWith(same[0].quantity+" ") && rows[i]!==String(same[0].quantity))continue;
    let text=rows[i];
    for(let k=i+1;k<Math.min(rows.length,i+5);k++){
      text+=" "+rows[k];
      const prices=[...text.matchAll(/(?:^|\s)\$(\d+\.\d{2})(?=\s|$)/g)];
      if(prices.length>1)break;
      if(prices.length===1 && Number(prices[0][1])===Number(value) &&
          key(text.replace(prices[0][0]," "))===expected)matches++;
    }
  }
  return matches===1?same[0].description!:label;
}

// Keep a longer local product name only when the printed price and following
// inset lines spell it out and identify one occurrence in the basket.
export function printedIndentedProduct(
  label: string,
  value: string,
  local: readonly { description?: string; amount: string | null }[],
  rows: readonly { text: string; box: readonly number[] }[],
) {
  const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const candidates = local.filter(
    (i) =>
      i.description &&
      Number(i.amount) === Number(value) &&
      key(i.description).startsWith(key(label) + " "),
  );
  if (!label || !(Number(value) > 0) || candidates.length !== 1) return label;
  const headings = rows.flatMap((r, i) => {
    const row = /^(.+?)\s+\$?(\d+\.\d{2})$/.exec(r.text.trim());
    return row && key(row[1]) === key(label) && Number(row[2]) === Number(value)
      ? [i]
      : [];
  });
  if (headings.length !== 1) return label;
  const i = headings[0],
    base = rows[i],
    expected = candidates[0].description!;
  let description = label;
  for (let j = i + 1; j < Math.min(i + 12, rows.length); j++) {
    const r = rows[j],
      height = r.box[3] - r.box[1];
    if (
      !/^[\p{L}][\p{L} '\u2019&-]{1,55}$/u.test(r.text) ||
      height <= 0 ||
      r.box[0] - base.box[0] < 0.012 ||
      base.box[2] - r.box[2] < 0.025 ||
      r.box[1] - rows[j - 1].box[3] > height * 1.35 ||
      r.box[1] < rows[j - 1].box[3] - height * 0.3
    )
      break;
    description += " " + r.text;
  }
  return key(description) === key(expected) ? expected : label;
}

// Show a count in the existing editable name cell. The amount already
// represents the extended price, so never multiply it again.
export function countedDescription(row: Source, showSingle = false) {
  const q = row.quantity;
  if (typeof q !== "number" || !Number.isSafeInteger(q) || q < (showSingle ? 1 : 2) ||
      q > 9999 || typeof row.unitPrice !== "string" || !(cents(row.unitPrice)>0) ||
      q*cents(row.unitPrice)!==cents(row.amount) || pricedProduct(row) ||
      /^\d+\s*[×x*]\s+/i.test(row.description)) return row.description;
  return q+" × "+row.description;
}
