import {receiptEditDistance} from "./receipt-paired-header";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";

const key = (s: string) => s.toUpperCase().replace(/\s+/g, " ").trim();
const money = (s: string) => Math.round(Number(s) * 100);

// Tilt can associate the label with a neighbouring barcode in flattened
// text. Check barcode and price order independently. Only restore a dropped
// letter if both reads independently contain the same isolated label.
export function restoreRegisterSpelling(
  p: Bill,
  raw: string,
  other?: string,
): Bill {
  if (
    !other ||
    !p.total ||
    !p.subtotal ||
    p.items.length < 2 ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.currencyWarning ||
    [p.discount, p.tip, p.serviceCharge, p.rounding].some(Number)
  )
    return p;
  const a = readLocalReceiptOcrText(raw),
    b = readLocalReceiptOcrText(other);
  if (!a || !b || a === b) return p;
  for (const t of [a, b]) {
    const counts = [...t.matchAll(/^#? *ITEMS SOLD +(\d+) *\r?$/gim)];
    if (
      counts.length !== 1 ||
      Number(counts[0][1]) !== p.items.length ||
      /\b(?:void|refund|discount|return)\b/i.test(t)
    )
      return p;
  }
  const sum = p.items.reduce((s, i) => s + money(i.amount || ""), 0);
  if (sum !== money(p.subtotal) || sum + money(p.tax || "0") !== money(p.total))
    return p;
  const blocks = readReceiptOpticalEvidence(raw).sort(
    (x, y) => x.box[1] - y.box[1],
  );
  const codes = blocks.filter((o) => /^\d{12} *[A-Z]?$/i.test(o.text.trim()));
  const prices = blocks.filter((o) =>
    /^\d+\.\d\d +[A-Z0-9]$/i.test(o.text.trim()),
  );
  if (
    codes.length !== p.items.length ||
    prices.length !== codes.length ||
    prices.some(
      (o, i) =>
        codes[i].box[2] > o.box[0] ||
        money(o.text.trim().split(/ +/)[0]) !== money(p.items[i].amount || ""),
    )
  )
    return p;
  const labels = readReceiptOpticalEvidence(other).map((o) => key(o.text));
  // Use the left edges because a long name can touch the SKU column.
  const left = Math.min(...codes.map((o) => o.box[0]));
  const pitch = (codes.at(-1)!.box[1] - codes[0].box[1]) / (codes.length - 1);
  if (pitch <= 0) return p;
  const names = blocks.filter(
    (o) =>
      o.box[0] < left - 0.015 &&
      o.box[1] >= codes[0].box[1] - pitch * 1.25 &&
      o.box[1] <= codes.at(-1)!.box[1] + pitch * 0.5,
  );
  if (
    names.length !== codes.length ||
    names.some((o, i) => Math.abs(o.box[1] - codes[i].box[1]) > pitch * 1.25)
  )
    return p;
  let changed = false;
  const items = p.items.map((item, i) => {
    const old = key(item.description),
      label = key(names[i].text);
    if (
      old.length < 6 ||
      label.length !== old.length + 1 ||
      !Array.from(label).some(
        (c, j) =>
          /[A-Z]/.test(c) && label.slice(0, j) + label.slice(j + 1) === old,
      )
    )
      return item;
    if (
      labels.includes(old) ||
      labels.filter((l) => l === label).length !== 1 ||
      names.some((o) => key(o.text) === old) ||
      names.filter((o) => key(o.text) === label).length !== 1
    )
      return item;
    changed = true;
    return { ...item, description: names[i].text.trim() };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(p.confidence, 65),
      }
    : p;
}

// A final digit in a beverage packaging abbreviation is a common OCR
// substitution. Keep the scan unchanged and suggest the spelling for review.
export function reviewBottleUnit(p: Bill, raw: string): Bill {
  const text = readLocalReceiptOcrText(raw);
  if (
    !text ||
    !p.total ||
    !p.subtotal ||
    p.items.some((i) => !i.amount) ||
    p.items.reduce((s, i) => s + money(i.amount!), 0) !== money(p.subtotal)
  )
    return p;
  let changed = false;
  const items = p.items.map((i) => {
    if (
      !/\b(?:soda|cola|coke|water|beer|wine|juice|lager|cider) bt1$/i.test(
        i.description,
      ) ||
      !text.toLowerCase().includes(i.description.toLowerCase() + " " + i.amount)
    )
      return i;
    changed = true;
    return { ...i, description: i.description.slice(0, -1) + "l" };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        confidence: Math.min(55, p.confidence),
      }
    : p;
}

// A location below a concession name and a cashier below the change line
// are common false merchants. Keep the original header as evidence.
export function reviewMerchantPosition(
  p: Bill,
  raw: string,
  other?: string,
  v?: Record<string, unknown>,
): Bill {
  const a = readLocalReceiptOcrText(raw)?.trim(),
    b = other && readLocalReceiptOcrText(other)?.trim();
  if (
    !a ||
    !b ||
    a === b ||
    !p.merchantName ||
    p.participants.length ||
    p.splitAllocations.length
  )
    return p;
  const head = a.split("\n"),
    second = b.split("\n");
  const visual =
    p.backupParser?.schemaValidated && typeof v?.merchant_raw === "string"
      ? key(v.merchant_raw)
      : "";
  let name = "";
  const airport = head
    .slice(1, 5)
    .findIndex(
      (l) =>
        /\b(?:intl|international) airport$/i.test(l) &&
        key(l) === key(p.merchantName!),
    );
  if (airport >= 0 && /\bairport\b/i.test(second.slice(0, 5).join(" "))) {
    const shop = head[airport].trim();
    if (
      /^[\p{L} &'’.-]{3,65} (?:grill[e]?|cafe|restaurant|kitchen|coffee|bar|market|bistro|bakery)$/iu.test(
        shop,
      ) &&
      (visual.includes(key(shop)) ||
        (second[airport]?.split(" ").at(-1)?.toLowerCase() ===
          shop.split(" ").at(-1)?.toLowerCase() &&
          key(second[0]) === key(head[0]) &&
          airport > 0 &&
          /^(?:intl|international) airport$/i.test(
            second[airport + 1] ?? "",
          )) ||
        second.slice(0, 5).some((l) => key(l) === key(shop)))
    )
      name = shop;
  }
  const branch =
    /^([a-z][a-z'’&.-]{3,40}) +([a-z][a-z &'-]{2,45}) +#(\d{2,10})$/i;
  const x = branch.exec(head[0]),
    y = branch.exec(second[0]);
  const staff = (t: string) => key(t).replace(/8/g, "B");
  const footer = (t: string) =>
    t
      .split(/^CHNG +\d*\.\d\d$/im)[1]
      ?.split("\n")
      .some((l) => staff(l) === staff(p.merchantName!));
  if (
    x &&
    y &&
    x[3] === y[3] &&
    key(x[1]) === key(y[1]) &&
    key(x[2]) !== key(y[2]) &&
    /^\d+ +[a-z]/i.test(head[1]) &&
    key(head[1]) === key(second[1]) &&
    ((footer(a) && footer(b)) ||
      // A single damaged descriptor following the same possessive brand
      // can itself be selected as the merchant. Preserve both raw readings.
      ([x[0], y[0], x[1] + " " + x[2], y[1] + " " + y[2]].some(
        (t) => key(t) === key(p.merchantName!),
      ) &&
        /^[a-z]{5,}$/i.test(x[2]) &&
        /^[a-z]{5,}$/i.test(y[2]) &&
        receiptEditDistance(key(x[2]), key(y[2])) === 1))
  ) {
    // Use only the agreed trade name if it stands on its own. Never take
    // a generic leading word from a longer business name.
    if (/['’]s$/i.test(x[1])) name = x[1];
  }
  return name
    ? {
        ...p,
        merchantName: name,
        requiresReview: true,
        confidence: Math.min(40, p.confidence),
      }
    : p;
}
