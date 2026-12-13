const cents = (amount: string) => Math.round(Number(amount) * 100);
const money = "(\\d{1,6}\\.\\d{2})";
function charge(line: string, label: string) {
  return new RegExp("^" + label + " *:? *\\$?" + money + "$", "i").exec(
    line,
  )?.[1];
}

// A long produce barcode can look like a price. Check pounds times
// unit cost, every scanned product, the discount and the cash change.
export function weightedBasket(text: string) {
  if (
    !/discount given/i.test(text) ||
    /\b(?:void|refund|return|deposit|coupon)\b/i.test(text)
  )
    return null;
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim().replace(/ +/g, " "));
  const i = rows.findIndex((s) => /^discount given /i.test(s));
  if (i < 2 || rows.filter((s) => /^(?:sub)?total\b/i.test(s)).length !== 2)
    return null;
  const discount = charge(rows[i], "Discount Given"),
    subtotal = charge(rows[i + 1] ?? "", "Subtotal\\.?"),
    total = charge(rows[i + 2] ?? "", "Total"),
    cash = charge(rows[i + 3] ?? "", "Cash Tend"),
    change = charge(rows[i + 4] ?? "", "Change Due");
  const count = /^# Items Sold (\d+)$/i.exec(rows[i + 5] ?? "");
  if (
    !count ||
    !discount ||
    !total ||
    subtotal !== total ||
    !cash ||
    !change ||
    cents(cash) - cents(change) !== cents(total)
  )
    return null;
  const items = [];
  let weighted = false,
    j = i;
  while (items.length < Number(count[1]) && j > 0) {
    const line = rows[--j];
    const weight =
      /^(\d{1,3}\.\d{1,3}) [l1|]b [1@] 1? *[l1|]b \/(\d+\.\d\d) (\d+\.\d\d) N$/i.exec(
        line,
      );
    if (weight) {
      const product = /^(.{2,64}?) (\d{8,14})[A-Z]{0,2}$/.exec(rows[--j] ?? "");
      if (
        !product ||
        Math.round(Number(weight[1]) * cents(weight[2])) !== cents(weight[3])
      )
        return null;
      items.unshift({
        description: product[1] + " (" + weight[1] + " lb @" + weight[2] + ")",
        amount: weight[3],
        code: product[2],
      });
      weighted = true;
    } else {
      const product = /^(.{2,64}?) (\d{8,14}) [A-Z] (\d+\.\d\d) N$/.exec(line);
      if (!product) return null;
      items.unshift({
        description: product[1],
        amount: product[3],
        code: product[2],
      });
    }
  }
  if (
    !weighted ||
    items.length !== Number(count[1]) ||
    items.some((x) => !/[a-z]/i.test(x.description) || !cents(x.amount)) ||
    items.reduce((s, x) => s + cents(x.amount), 0) - cents(discount) !==
      cents(total)
  )
    return null;
  return { items, total, discount };
}
