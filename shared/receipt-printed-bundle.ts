type PrintedItem = { name: string; fullName: string; cents: number };
const cents = (value: string) => Number(value.replace(/[.,]/, ""));
export function readPrintedBundle(lines: string[]) {
  const start = lines.findIndex((s) => /^qty\s+item\s+total$/i.test(s));
  const end = lines.findIndex((s) =>
    /^(?:(?:take\s?out|dine\s?in|order)\s+)?total\s*\(/i.test(s),
  );
  if (start < 0 || end <= start + 1 || end + 3 >= lines.length) return null;
  const summary = lines
    .slice(end, end + 4)
    .join("\n")
    .match(
      /^(?:(?:take\s?out|dine\s?in|order)\s+)?total\s*\((?:incl?\.?|inci|including)\s+(?:gst|tax|vat)\)\s+(\d+[.,]\d{2})\nTotal Rounded\s+(\d+[.,]\d{2})\nCash Tendered\s+(\d+[.,]\d{2})\nChange\s+(\d+[.,]\d{2})$/i,
    );
  if (!summary) return null;
  const [total, rounded, cash, change] = summary.slice(1).map(cents);
  if (!total || rounded !== total || cash - change !== total) return null;
  const items: PrintedItem[] = [];
  for (const text of lines.slice(start + 1, end)) {
    if (
      !/^[1-9]\d?\s+\p{L}/u.test(text) ||
      /\b(?:discount|refund|void|tender|cash|total|fee|paid|balance|tax|deposit)\b/i.test(
        text,
      )
    )
      return null;
    const m = /^(.+?)\s+(\d+[.,]\d{2})$/.exec(text);
    if (m) items.push({ name: m[1], fullName: m[1], cents: cents(m[2]) });
    else {
      const last = items[items.length - 1];
      if (
        !last ||
        /\d+[.,]\d+/.test(text) ||
        last.fullName.length + text.length > 240
      )
        return null;
      last.fullName += " " + text;
    }
  }
  if (
    items.length < 2 ||
    items.length > 100 ||
    items.some((i) => i.cents <= 0) ||
    items.reduce((sum, item) => sum + item.cents, 0) !== total
  )
    return null;
  return { total, items };
}

export function retainPrintedBundle<
  T extends { description: string; amount: string },
>(items: T[], pay: string, printed: string[]): T[] {
  const table = readPrintedBundle(printed);
  if (
    !table ||
    table.items.length !== items.length ||
    Math.round(Number(pay) * 100) !== table.total
  )
    return items;
  const key = (s: string) =>
    s
      .trim()
      .replace(/^1\s+(?:×\s*)?/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
  if (
    !items.every(
      (item, i) =>
        Math.round(Number(item.amount) * 100) === table.items[i].cents &&
        [table.items[i].name, table.items[i].fullName].some(
          (label) => key(label) === key(item.description),
        ),
    )
  )
    return items;
  return items.map((item, i) =>
    table.items[i].fullName === table.items[i].name
      ? item
      : { ...item, description: table.items[i].fullName },
  );
}
