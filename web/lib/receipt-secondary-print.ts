import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, eligible } from "./receipt-checked-layout";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptEditDistance as distance } from "./receipt-paired-header";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const raw = (p: Bill) => readLocalReceiptOcrText(p.receiptText) ?? "";
const register = (s: string) =>
  /^# *ITEMS S/im.test(s) && /^CHANGE/im.test(s) && /^CASH/im.test(s);
const tab = (s: string) =>
  /^Tab #?\d+/im.test(s) && /^Sub-total:/im.test(s) && /^Total Due:/im.test(s);
const dining = (s: string) =>
  /^Server:/im.test(s) &&
  /^Table /im.test(s) &&
  /\b(?:chowder|salad|soup|burger|lobster|chicken)\b/i.test(s);
export function needsSecondaryPrint(p: Bill) {
  const s = raw(p);
  return (
    p.requiresReview &&
    eligible(p, s) &&
    !classifyUnsettledPurchaseDocument(s) &&
    ((!p.total && !p.items.length && register(s)) ||
      (!p.items.length && !!p.total && tab(s)) ||
      (dining(s) &&
        p.items.length >= 3 &&
        p.items.some((i) => /[a-z]1\b|\b1b\b/i.test(i.description))))
  );
}
// A cash extension is useful even when the small product codes remain
// unreadable. Require a complete counted basket and independent change proof.
// Unlabelled adjustments cannot safely be called tax.
function cash(p: Bill, s: string, t: string) {
  const block = t.match(
    /^SUBTOTAL (\d+\.\d\d)\n((?:[^\n]*\d+\.\d\d\n){0,6})TOTAL (\d+\.\d\d)\nCASH TEND (\d+\.\d\d)\nCHANGE DUE (\d+\.\d\d)\n# *ITEMS SOLD (\d+)$/im,
  );
  if (!block || amount(block[4]) - amount(block[5]) !== amount(block[3]))
    return p;
  const rows = t
    .slice(0, block.index)
    .trim()
    .split("\n")
    .slice(-Number(block[6]));
  const items: Bill["items"] = [];
  for (const row of rows) {
    const m = row.match(/^(.+? [A-Z0-9]{9,15}) (\d+\.\d\d) [A-Z]$/i);
    if (!m) return p;
    items.push({ description: m[1], amount: m[2] });
  }
  if (
    !items.length ||
    items.length !== Number(block[6]) ||
    items.reduce((a, i) => a + amount(i.amount!), 0) !== amount(block[1])
  )
    return p;
  for (const row of block[2].trim().split("\n").filter(Boolean)) {
    const m = row.match(/^(?:(TAX [\d. %]+) )?(\d+\.\d\d)$/i);
    if (!m) return p;
    items.push({ description: m[1] ?? "Unidentified charge", amount: m[2] });
  }
  const repeated = s
    .split("\n")
    .filter(
      (line) =>
        /^[A-Z][a-z]{4,24}$/.test(line) &&
        t.split("\n").some((x) => x.replace(/\*$/, "") === line),
    );
  return (
    balanced(p, items, amount(block[3]), {
      merchant: repeated.length === 1 ? repeated[0] : undefined,
    }) ?? p
  );
}
// Restrict spelling suggestions to food and drink contexts. Require support
// in both optical reads. Leave ties, exact words and numeric codes alone.
const words =
  "apple orange cranberry pineapple tomato potato water butter bitter soda juice lemon lime ginger coffee latte espresso tea milk beer wine cider whiskey whisky bourbon jameson guinness stella lager stout almaza coca cola sangria mahi diet regular large small half full strawberry blueberry raspberry salad grilled fried salmon chicken beef pork seafood shrimp lobster live maine ravioli charbroil oysters wild mahi bowl white clam chowder cheese bread rice curry pizza pasta soup fish chips house garden".split(
    " ",
  );
function spell(word: string, other: string) {
  const k = key(word);
  if (
    k.length < 4 ||
    k.length > 24 ||
    words.includes(k) ||
    !/[a-z]/i.test(word)
  )
    return word;
  if (/^mah[ft]$/i.test(word) && /mah[tf]/i.test(other)) return "Mahi";
  const candidates = words.filter(
    (w) =>
      w.length >= 4 &&
      k[0] === w[0] &&
      distance(k, w) <= Math.max(1, Math.floor(w.length / 3)) &&
      other
        .split(/[^a-z0-9]+/i)
        .some(
          (v) =>
            Math.abs(v.length - w.length) <= 1 &&
            distance(key(v), w) <= Math.max(1, Math.floor(w.length / 3)),
        ),
  );
  if (candidates.length !== 1) return word;
  const w = candidates[0];
  return w[0].toUpperCase() + w.slice(1);
}
function drinks(p: Bill, s: string, t: string) {
  const a = s.match(/^Tab #?\d+\n([\s\S]{1,900}?)\nT[a-z]+able: (\d+\.\d\d)/im);
  const b = t.match(/^Tab #?\d+\n([\s\S]{1,900}?)\nT[a-z]+able: (\d+\.\d\d)/im);
  if (
    !a ||
    !b ||
    a[2] !== b[2] ||
    ![s, t].every(
      (x) =>
        x.includes("Sub-total: " + a[2]) && x.includes("Total Due: " + a[2]),
    )
  )
    return p;
  const rows = (v: string) =>
    v
      .replace(/^(\d+[.,]\d\d)\n(1 [^\n]+)$/gm, "$2 $1")
      .split("\n")
      .map((x) => x.match(/^(?:[1T] )?(.+?) (\d+[.,]\d\d)$/));
  const l = rows(a[1]),
    r = rows(b[1]);
  if (l.length !== r.length) return p;
  const items: Bill["items"] = [];
  for (const [i, m] of l.entries()) {
    const n = r[i];
    if (!m || !n || amount(m[2]) !== amount(n[2])) return p;
    let name = m[1].replace(/[a-z]+/gi, (w) => spell(w, n[1]));
    if (
      /^(tomato|apple|orange|pineapple) [dj][ou][it]ce$/i.test(name) &&
      / [dj][ou][it]ce$/i.test(n[1])
    )
      name = name.replace(/ [^ ]+$/, " Juice");
    items.push({ description: name, amount: m[2].replace(",", ".") });
  }
  const head = t
    .split("\n")
    .slice(0, 3)
    .find((x) => /^[A-Za-z][A-Za-z1]+ 0'[A-Za-z]+$/.test(x));
  const merchant =
    head &&
    s
      .split("\n")
      .slice(0, 3)
      .some((x) => distance(key(x), key(head)) <= 1)
      ? head.replace(/11(?=l)/g, "il").replace(" 0'", " O'")
      : undefined;
  return balanced(p, items, amount(a[2]), { merchant }) ?? p;
}
export function secondaryPrint(p: Bill, t: string): Bill {
  if (!t || t.length > 30000 || !p.requiresReview || p.items.length > 100)
    return p;
  const s = raw(p);
  if (
    !eligible(p, s) ||
    classifyUnsettledPurchaseDocument(s) ||
    /\b(?:refund|void|discount|coupon|deposit|reversal)\b/i.test(s + "\n" + t)
  )
    return p;
  if (register(s) && !p.total && !p.items.length) return cash(p, s, t);
  if (tab(s) && !p.items.length && p.total) return drinks(p, s, t);
  if (!dining(s) || p.items.length < 3) return logoFromSite(p, t);
  const a = s.split("\n"),
    b = t.split("\n");
  const two =
    a[0] === b[0] &&
    /^[A-Z ]{3,22}$/.test(a[0]) &&
    /^[A-Z ]{5,30}$/.test(b[1]) &&
    distance(a[1] ?? "", b[1]) === 1 &&
    /^\d+ .+ St\.?$/i.test(a[2] ?? "") &&
    p.merchantName === a[1] &&
    /\b(?:HOUSE|GRILL|CAFE|KITCHEN|RESTAURANT)$/.test(b[1]);
  const items = p.items.map((i) => {
    // Restrict evidence to the matching charged line, including a label immediately
    // below a detached price. Never borrow words from other purchases.
    if (!i.amount || p.items.filter((j) => j.amount === i.amount).length !== 1)
      return i;
    const hits = b.filter(
      (line) => line === i.amount || line.endsWith(" " + i.amount),
    );
    if (hits.length !== 1) return i;
    const witness = hits[0] === i.amount ? b[b.indexOf(hits[0]) + 1] : hits[0];
    if (!witness || witness.length > 150) return i;
    let description = i.description
      .replace(/\bSa lad\b/gi, "Salad")
      .replace(/(\d) 1b\b/g, "$1 lb")
      .replace(/[a-z][a-z1]+/gi, (w) => spell(w, witness));
    // Mixed-case I/l and broken leading strokes are common in dot-matrix
    // type. Only suggest the adjective with a matching food noun and price.
    if (
      /\b[iln]hite (?:clam|fish|wine|rice|bread)\b/i.test(description) &&
      /\b[mnli]hite\b/i.test(witness)
    )
      description = description.replace(/\b[iln]hite\b/i, "White");
    if (
      /^[MN]Ild (?:Mahi|Salmon|Shrimp|Tuna|Cod)\b/.test(description) &&
      /^[NM]Ild /i.test(witness) &&
      witness[0] !== description[0]
    )
      description = description.replace(/^[MN]Ild /, "Wild ");
    return { ...i, description };
  });
  if (
    !p.total ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    p.tax == null ||
    amount(p.total) !==
      items.reduce((a, i) => a + amount(i.amount ?? ""), amount(p.tax)) ||
    !t.includes(p.total)
  )
    return p;
  if (!two && items.every((v, i) => v.description === p.items[i].description))
    return p;
  return {
    ...p,
    checkedLayout: "suggestion",
    itemAmountsNeedReview: true,
    pairedItemLabels: changedLabels(p, items),
    merchantName: two ? b[0] + " " + b[1] : p.merchantName,
    items,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// A two-part logo may omit a short linking word in OCR. Only segment a
// repeated printed web domain if both ends agree independently with the logo.
export function logoFromSite(p: Bill, t: string) {
  if (p.merchantName || p.checkedLayout !== "suggestion") return p;
  const s = raw(p);
  const sites = (v: string) =>
    [...v.matchAll(/\bw[aw]w?\.\s*([a-z]{10,36})\.com\b/gi)].map((m) =>
      m[1].toLowerCase(),
    );
  const domains = new Set(sites(s).filter((k) => sites(t).includes(k)));
  if (domains.size !== 1) return p;
  const domain = [...domains][0];
  const names = new Set<string>();
  for (const line of t.split("\n").slice(0, 6)) {
    const logo = line.match(/^([A-Z]{4,16}) ([A-Z]{4,16})\.?$/);
    if (!logo) continue;
    for (const m of domain.matchAll(/(de|of|and)/g)) {
      const a = domain.slice(0, m.index),
        b = domain.slice(m.index! + m[0].length);
      if (
        distance(a, key(logo[1])) <= 1 &&
        distance(b, key(logo[2])) <= 1 &&
        s
          .split("\n")
          .slice(0, 4)
          .some((h) => distance(key(h), key(line)) <= 2)
      )
        names.add(a.toUpperCase() + " " + m[0] + " " + b.toUpperCase());
    }
  }
  return names.size === 1
    ? { ...p, merchantName: [...names][0], requiresReview: true }
    : p;
}
export function needsBeverageView(p: Bill) {
  return (
    p.checkedLayout === "suggestion" &&
    !!p.serviceCharge &&
    p.items.some((i) => /^\d[a-z]{3} /i.test(i.description)) &&
    p.items.some((i) =>
      /\b(?:cola|apple|coffee|tea|lemon|orange)\b/i.test(i.description),
    ) &&
    /^\d+ *x/im.test(raw(p))
  );
}
export function beverageView(p: Bill, t: string) {
  if (!needsBeverageView(p) || t.length > 4000) return p;
  const rows = t
    .split("\n")
    .map((s) => s.match(/^(\d+)\)? *x *(.+?) [£E]?(\d+[.,]\d\d)$/i))
    .filter(Boolean);
  if (rows.length !== p.items.length) return p;
  const items = p.items.map((item, i) => {
    const m = rows[i]!;
    const price = m[3].replace(",", ".");
    if (
      Number(m[1]) !== item.quantity ||
      !item.amount ||
      !(
        price === item.amount ||
        (/^[68]/.test(price) &&
          price.slice(1) === item.amount &&
          Number(price) > Number(p.total))
      )
    )
      return item;
    let name = item.description;
    if (/^\doda [kw]ater$/i.test(name) && /^sod[ae] [kw]ater$/i.test(m[2]))
      name = "Soda Water";
    else if (
      /^(apple|orange|tomato|pineapple) u[lt]ce( reg)?$/i.test(name) &&
      distance(key(name), key(m[2])) <= 2
    )
      name = name.replace(/ u[lt]ce/i, " Juice");
    else if (
      /^[a-z]{5,16}$/i.test(m[2]) &&
      distance(key(name), key(m[2])) <= 2 &&
      words.includes(key(m[2]))
    )
      name = m[2];
    return { ...item, description: name };
  });
  return {
    ...p,
    pairedItemLabels: changedLabels(p, items),
    items,
    requiresReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Never let a near-spelling from online recognition remove a printed
// quantity or undo a corroborated menu word in the same balanced basket.
export function strongerPrintedLabel(
  local: Bill["items"][number],
  remote: string,
) {
  const a = local.description;
  if (a.length > 120 || remote.length > 120) return false;
  const qty = a.match(/^(\d+) (.+?)(?: @ (\d+\.\d\d))?$/);
  if (
    qty &&
    Number(qty[1]) === local.quantity &&
    Number(local.quantity) > 0 &&
    local.unitPrice &&
    Math.round(Number(local.unitPrice) * 100) * Number(local.quantity) ===
      amount(local.amount ?? "") &&
    (!qty[3] || qty[3] === local.unitPrice)
  ) {
    const base = remote
      .replace(/^\d+ +/, "")
      .replace(/ +(?:a|@)(?: +\d+\.\d\d)?$/i, "");
    if (key(base) === key(qty[2]) && !/^\d+ /.test(remote)) return true;
  }
  return false;
}
function changedLabels(p: Bill, items: Bill["items"]) {
  return items.flatMap((item, i) =>
    item.amount && item.description !== p.items[i].description
      ? [{ description: item.description, amount: item.amount }]
      : [],
  );
}
