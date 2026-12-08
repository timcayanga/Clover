import { receiptBoilerplate } from "../../shared/split-bill-experience";
import { receiptEditDistance } from "./receipt-paired-header";
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
export function printedBusinessHeader(
  a: string,
  b: string,
  current: string,
): string | undefined {
  const l = lines(a)
      .filter((s) => /\p{L}/u.test(s))
      .slice(0, 6),
    r = lines(b)
      .filter((s) => /\p{L}/u.test(s))
      .slice(0, 6);
  if (!l.length || !r.length) return;
  // An exact domain can break an O/0 or I/1 tie in a printed logo.
  // Never derive a new spelling from a URL alone.
  const opticalKey = (s: string) =>
    key(s).replace(/0/g, "o").replace(/1/g, "i");
  if (
    key(current).length >= 4 &&
    [l[0], r[0]].every(
      (row) =>
        /^[a-z0-9 &'-]{4,48}$/i.test(row) &&
        opticalKey(row) === opticalKey(current),
    )
  ) {
    const domains = lines(a + "\n" + b).flatMap(
      (row) =>
        /^(?:https?:\/\/)?(?:www\.)?([a-z0-9]+)\.(?:com|net|org)\/?$/i
          .exec(row)
          ?.slice(1)
          .map(key) ?? [],
    );
    const names = [
      ...new Set([l[0], r[0]].filter((row) => domains.includes(key(row)))),
    ];
    if (names.length === 1 && key(names[0]) !== key(current)) return names[0];
  }
  const promo = /^scan with (.{3,32}) app to (?:save|view) receipts/i.exec(
    current,
  );
  if (promo) {
    const name = l.find((row) => key(row) === key(promo[1]));
    if (name && r.some((row) => key(row) === key(name))) return name;
  }
  const greetings = [l[1], r[1], current].map(
    (s) => /^[wnd]elcome to +([a-z][a-z &'-]{3,45})$/i.exec(s ?? "")?.[1],
  );
  if (
    greetings.every((s) => s && key(s) === key(greetings[0]!)) &&
    [l, r].every((rows) => rows.slice(2, 4).some((s) => /^\d+[: ]/.test(s)))
  )
    return greetings[0];
  if (
    receiptBoilerplate(current) &&
    key(l[0]) === key(r[0]) &&
    /^[A-Z][A-Z &'*.-]{3,48}$/i.test(l[0]) &&
    !receiptBoilerplate(l[0]) &&
    !/\b(?:receipt|table|order|guest|copy|invoice|total|payment|thank|welcome|server|check|cashier|customer)\b/i.test(
      l[0],
    ) &&
    (l.slice(1, 4).some((s) => /^\d+[\s_]/.test(s)) ||
      [l[1], r[1]].every((s) => s && key(s) === key(current)))
  )
    return l[0];
  // A stylized word may be missing above the business descriptor in
  // one read. Require its exact spelling in the printed website.
  for (const [full, short, text] of [
    [l, r, b],
    [r, l, a],
  ] as const) {
    if (
      !/^[A-Z]{3,24}$/i.test(full[0]) ||
      full[1] !== short[0] ||
      key(short[0]) !== key(current)
    )
      continue;
    const kind = /\b(cafe|restaurant|bakery|grill|bistro|bar|kitchen)\b/i.exec(
      current,
    );
    if (!kind) continue;
    const domain = key(full[0] + kind[1]);
    if (
      lines(text).some(
        (s) =>
          /^(?:https?:\/\/)?(?:www\.)?([a-z]+)\.(?:com|net|org)\/?$/i
            .exec(s)?.[1]
            .toLowerCase() === domain,
      )
    )
      return full[0] + " " + short[0];
  }
  // A three-line Italian business heading ends with the company suffix.
  // Use the street spelling as a third witness when the two names differ.
  if (
    l[1] === current &&
    l.length >= 5 &&
    r.length >= 5 &&
    /^(?:BAR|CAFFE|RISTORANTE|TRATTORIA|PIZZERIA|HOTEL|GELATERIA)(?: [A-Z]+){0,3}$/i.test(
      l[0],
    ) &&
    key(l[0]) === key(r[0]) &&
    /^[A-Z ]{5,48}$/.test(current) &&
    r[1].length <= 64 &&
    receiptEditDistance(key(current), key(r[1])) <=
      Math.min(3, Math.ceil(key(current).length / 8)) &&
    /\b\d{11}\b/.test(l[4]) &&
    l[4].replace(/\D/g, "") === r[4].replace(/\D/g, "") &&
    /^PARTITA I/i.test(l[4]) &&
    /^PARTITA I/i.test(r[4])
  ) {
    const company = /^([A-Z ]{4,40}) +S\.? *R\.? *L\.*$/i;
    const one = company.exec(l[2]),
      two = company.exec(r[2]);
    if (one && two && receiptEditDistance(key(one[1]), key(two[1])) <= 1) {
      const supported = [...new Set([one[1], two[1]])].filter((name) => {
        const word = name.split(" ").at(-1)!;
        return (
          word.length >= 5 &&
          [l[3], r[3]].some((s) => s.split(/\W+/).includes(word))
        );
      });
      if (supported.length === 1)
        return [l[0], current, supported[0], "S.R.L."].join(" ");
    }
  }
}
