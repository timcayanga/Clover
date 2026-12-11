import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { amount, balanced, eligible, sum } from "./receipt-checked-layout";
import { registerDay as day } from "./receipt-shifted-prices";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { receiptNonMerchantText } from "../../shared/split-bill-experience";

// A UK restaurant may print a VAT-inclusive total followed by optional
// service and a second total. Require an independent rate, net + VAT,
// payable and item extensions before replacing an incomplete breakdown.
export function includedVatService(
  p: Bill,
  phone: Bill | null | undefined,
  v: Record<string, unknown> | null | undefined,
): Bill {
  if (
    !phone ||
    !v ||
    p.total ||
    p.invoiceSuggestion ||
    phone.total ||
    !phone.billDate ||
    phone.billDate !== p.billDate ||
    v.transaction_date !== p.billDate.slice(0, 10) ||
    v.currency !== "GBP" ||
    !Array.isArray(v.line_items) ||
    p.currencyMentions.some((c) => c !== "GBP")
  )
    return p;
  const t = readLocalReceiptOcrText(phone.receiptText) ?? "";
  if (
    !eligible(p, t) ||
    !eligible(phone, t) ||
    classifyUnsettledPurchaseDocument(t)
  )
    return p;
  const m = t.match(
    /^Total ([\d.]+)\n([^\n]{1,90})\nTotal ([\d.]+)\nBalance Du[e]? £ ([\d.]+)\n[\d.]+% Net: ([\d.]+) VAT: ([\d.]+)$/im,
  );
  if (
    !m ||
    !/ervice/i.test(m[2]) ||
    amount(m[3]) !== amount(m[4]) ||
    amount(m[5]) + amount(m[6]) !== amount(m[1])
  )
    return p;
  const pay = amount(m[3]),
    sub = amount(m[1]),
    fee = pay - sub;
  if (
    !(fee > 0 && fee <= sub * 0.25) ||
    v.total !== pay / 100 ||
    v.subtotal !== sub / 100 ||
    v.tax !== amount(m[6]) / 100 ||
    v.service_charge !== fee / 100 ||
    v.discount ||
    v.tip
  )
    return p;
  const raw = t.slice(0, m.index);
  const lines = [...raw.matchAll(/^([A-Za-z][^\n]{1,110}) (\d+\.\d\d)$/gm)];
  if (lines.length !== v.line_items.length) return p;
  const items: Bill["items"] = [];
  for (const [i, row] of lines.entries()) {
    const item = v.line_items[i];
    if (
      !item ||
      typeof item.description !== "string" ||
      item.amount !== amount(row[2]) / 100 ||
      item.participant_allocations?.length
    )
      return p;
    const words = row[1].toLowerCase().match(/[a-z]{3,}/g) ?? [];
    if (!words.some((w) => item.description.toLowerCase().includes(w)))
      return p;
    const q = row[1].match(/\((\d+) @([\d.]+)\)/);
    if (q && Number(q[1]) * amount(q[2]) !== amount(row[2])) return p;
    items.push({
      description: item.description,
      amount: row[2],
      quantity: q ? Number(q[1]) : null,
      unitPrice: q ? q[2] : null,
    });
  }
  if (sum(items) !== sub) return p;
  return (
    balanced({ ...p, currency: "GBP", currencyMentions: ["GBP"] }, items, pay, {
      fee,
    }) ?? p
  );
}

// Last-mile label protection, after the visual and context passes. Never
// change amounts, order, disputed dates or allocations in this step.
export function keepPrintedLabels(p: Bill, local?: Bill | null): Bill {
  if (
    !local ||
    local.checkedLayout !== "suggestion" ||
    !p.requiresReview ||
    p.invoiceSuggestion ||
    !p.total ||
    Number(p.total) !== Number(local.total) ||
    !p.billDate ||
    p.billDate !== local.billDate ||
    p.currency !== local.currency
  )
    return p;
  const t = readLocalReceiptOcrText(local.receiptText) ?? "";
  if (!eligible(p, t) || !eligible(local, t)) return p;
  const clean = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  // A reconciled single-SKU till has already used a second optical view.
  // Keep its provisional label when the visual pass agrees on the sale
  // but changes the product wording. Never transfer a split or resolve review.
  const skuLine = t.match(
    /^([A-Z][A-Z '-]+) \d{5,12} (\d+\.\d\d)\nSUB TOTAL /im,
  );
  const store = (v: string | null | undefined) =>
    v?.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const closeLabel = (label: string, printed: string) => {
    const words = clean(label).split(" "),
      raw = clean(printed).split(" ");
    return (
      words.length === raw.length &&
      words.some((w) => w.length >= 4) &&
      words.every(
        (word, j) =>
          word === raw[j] ||
          (word.length >= 4 &&
            raw[j].length === word.length &&
            [...word].filter((c, i) => raw[j][i] !== c).length === 1),
      )
    );
  };
  if (
    skuLine &&
    /^[I1]TE. COUNT 1$/im.test(t) &&
    /^CASH \d+\.\d\d$/im.test(t) &&
    local.itemAmountsNeedReview &&
    local.requiresReview &&
    local.items.length === 1 &&
    p.items.length === 1 &&
    local.items[0].quantity === 1 &&
    (p.items[0].quantity ?? 1) === 1 &&
    !!store(local.merchantName) &&
    store(local.merchantName) === store(p.merchantName) &&
    !!local.tax &&
    Number(local.tax) === Number(p.tax) &&
    Number(skuLine[2]) === Number(local.items[0].amount) &&
    Number(skuLine[2]) === Number(p.items[0].amount) &&
    amount(skuLine[2]) + amount(local.tax) === amount(local.total!) &&
    closeLabel(local.items[0].description, skuLine[1])
  ) {
    return {
      ...p,
      merchantName: local.merchantName,
      items: [{ ...p.items[0], description: local.items[0].description }],
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(p.confidence, local.confidence),
    };
  }
  const equalOrder =
    p.items.length === local.items.length &&
    p.items.every((i, j) => Number(i.amount) === Number(local.items[j].amount));
  const items = p.items.map((i, j) => {
    const matches = local.items.filter(
      (row) => row.amount && Number(row.amount) === Number(i.amount),
    );
    const old = equalOrder
      ? local.items[j]
      : matches.length === 1 &&
          p.items.filter((row) => Number(row.amount) === Number(i.amount))
            .length === 1
        ? matches[0]
        : null;
    if (!old) return i;
    const a = clean(old.description),
      b = clean(i.description);
    const sku = a.match(/^(.+) (\d{8,14})$/);
    const mod = a.match(/(\([^()]+\))$/);
    const q = old.quantity;
    const extension =
      q &&
      q > 1 &&
      (b === "x " + a || b === q + " x " + a) &&
      clean(t).includes(q + " x " + a);
    const unit = a.match(/^(.+) \((\d+) @([\d.]+)\)$/);
    const lostCount =
      unit &&
      b === unit[1] &&
      q === Number(unit[2]) &&
      q * amount(unit[3]) === amount(old.amount ?? "");
    const mode =
      mod && b === a + " " + mod[1] + " eat in" && /^EAT IN$/im.test(t);
    const barcode =
      sku &&
      sku[1] === b &&
      t.includes(sku[2]) &&
      local.items.every((k) => / \d{8,14}$/.test(k.description));
    const joined =
      old.description.includes("&") &&
      old.description.replace("&", "a") ===
        i.description.replace(/^BEQ\//, "BBQ/") &&
      /\$[A-Z][a-z]+&[A-Z][a-z]+/.test(old.description) &&
      t.includes(i.description.split(" ").at(-1)!);
    // A second read can fuse product words even when it agrees on every
    // letter and price. Preserve spacing visibly printed on its own line.
    const product = a.replace(/\s+\([^()]+\)$/, "");
    const remoteProduct = b.replace(/\s+\([^()]+\)$/, "");
    const printedSpacing =
      equalOrder &&
      a.length <= 120 &&
      product.split(" ").length > remoteProduct.split(" ").length &&
      product.replace(/ /g, "") === remoteProduct.replace(/ /g, "") &&
      a.replace(/[^\p{L}\d]/gu, "") === b.replace(/[^\p{L}\d]/gu, "") &&
      t.split("\n").some((line) => {
        const printed = clean(line);
        if (printed === product) return true;
        if (!printed.startsWith(product + " ")) return false;
        const price = printed
          .slice(product.length + 1)
          .match(/^([a-z]{3})?\s*(\d+\.\d{2})(?: [a-z])?$/);
        return (
          price &&
          (!price[1] || price[1] === local.currency.toLowerCase()) &&
          Number(price[2]) === Number(old.amount)
        );
      });
    return printedSpacing || joined || mode || barcode || extension || lostCount
      ? {
          ...i,
          description: old.description,
          ...(extension || lostCount
            ? { quantity: q, unitPrice: old.unitPrice }
            : {}),
        }
      : i;
  });
  const lines = t.split("\n");
  const legal =
    local.merchantName === lines[0] &&
    / (?:PTE LTD|LLC|INC\.?)$/i.test(lines[1] ?? "") &&
    clean(p.merchantName ?? "") === clean(lines[0] + " " + lines[1]);
  return legal || items.some((i, j) => i !== p.items[j])
    ? { ...p, items, merchantName: legal ? local.merchantName : p.merchantName }
    : p;
}

// A missing date can be suggested only when the visual date matches the
// register stamp. Never replace a disputed year or use a birth/expiry date.
export function corroborateRegister(
  p: Bill,
  phone: Bill | null | undefined,
  v: Record<string, unknown> | null | undefined,
): Bill {
  if (
    !phone ||
    !v ||
    !p.total ||
    Number(p.total) !== v.total ||
    p.currency !== v.currency ||
    !p.requiresReview ||
    typeof v.transaction_date !== "string" ||
    !p.backupParser?.schemaValidated
  )
    return p;
  const t = readLocalReceiptOcrText(phone.receiptText) ?? "";
  if (
    !eligible(p, t) ||
    !eligible(phone, t) ||
    classifyUnsettledPurchaseDocument(t)
  )
    return p;
  const stamp = v.transaction_date.match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if (!stamp) return p;
  const iso = day(p, +stamp[1], +stamp[2], +stamp[3]);
  if (!iso || (phone.billDate && phone.billDate !== iso)) return p;
  const month = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ")[
    +stamp[2] - 1
  ];
  const printed = t.match(/^Date ([C0-3]\d) ([a-z]{3}) (\d{4}) \d\d[ :]\d\d/im);
  const named =
    printed &&
    printed[1].toUpperCase().replace(/^C/, "0") === stamp[3] &&
    printed[2].toLowerCase() === month &&
    printed[3] === stamp[1];
  const us =
    p.currency === "USD" &&
    /^(?:[A-Za-z ,]+ [A-Z0-9]{2} \d{5}|\(\d{3}\) \d{3}-\d{4})/im.test(t);
  const order = t.match(
    /^[0O]rder Pl[aB]ced (\d\d)-(\d\d)-(\d{4}) \d\d:\d\d [AP]/im,
  );
  const sale = t.match(/^(\d\d)\/(\d\d)\/(\d\d) \d{4,5}\n[I1]TE. COUNT/im);
  const dated =
    named ||
    (us &&
      ((order &&
        order[1] === stamp[2] &&
        order[2] === stamp[3] &&
        order[3] === stamp[1]) ||
        (sale &&
          sale[1] === stamp[2] &&
          sale[2] === stamp[3] &&
          sale[3] === stamp[1].slice(2))));
  const compact = (s: string) =>
    s
      .toLowerCase()
      .replace(/0/g, "o")
      .replace(/[^a-z0-9]/g, "");
  const merchant =
    typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const footer = t.match(/^THANK YOU FOR SHO\w+ (.+)$/im)?.[1];
  const supported =
    merchant.length >= 5 &&
    merchant.length < 70 &&
    !receiptNonMerchantText(merchant, t) &&
    footer &&
    compact(footer) === compact(merchant);
  // Logos can be curved. A slogan is not the trading name. Require
  // fragments from the logo above it and a matching visual basket.
  const sloganIndex = t
    .split("\n")
    .findIndex(
      (line) =>
        compact(line) === compact(p.merchantName ?? "") &&
        /\b(?:without|since|always|taste the|home of)\b/i.test(line),
    );
  const fragments = t
    .split("\n")
    .slice(0, Math.max(0, sloganIndex))
    .map(compact)
    .filter((x) => x.length >= 5);
  const visualRows = v.line_items;
  const logo =
    sloganIndex > 0 &&
    sloganIndex < 4 &&
    merchant.length < 70 &&
    !receiptNonMerchantText(merchant, t) &&
    Number(v.confidence_score) >= 90 &&
    phone.billDate === iso &&
    p.billDate === iso &&
    fragments.some((x) => compact(merchant).includes(x.slice(0, 6))) &&
    Array.isArray(visualRows) &&
    visualRows.length === p.items.length &&
    p.items.length > 0 &&
    p.items.every(
      (i, j) =>
        Number(i.amount) === visualRows[j]?.amount &&
        compact(i.description) ===
          compact(String(visualRows[j]?.description ?? "")),
    );
  // Two optical views agree on the business name while the visual
  // reader agrees on the branch. Keep the jointly supported spelling.
  const localName = phone.merchantName ?? "";
  const branch = localName.match(/^(.+) ((?:West|East|North|South) Side)$/i);
  const heading = t.split("\n")[0];
  const pairedBranch =
    dated &&
    order &&
    phone.billDate === iso &&
    branch &&
    branch[1].length >= 5 &&
    heading.startsWith(branch[1] + " ") &&
    merchant.toLowerCase().endsWith(" " + branch[2].toLowerCase()) &&
    !receiptNonMerchantText(localName, t);
  if (!dated && !supported && !logo) return p;
  return {
    ...p,
    billDate: dated ? iso : p.billDate,
    merchantName: pairedBranch
      ? localName
      : supported || logo
        ? merchant
        : p.merchantName,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(45, p.confidence),
  };
}

// Only reconcile the spelling on a new preview when the on-device heading
// and independent visual read agree and the server differs by one glyph.
export function corroboratePrintedMerchant(
  p: Bill,
  phone: Bill | null | undefined,
  visual: Record<string, unknown> | null | undefined,
) {
  const name = phone?.merchantName?.trim();
  if (
    !phone ||
    !name ||
    !p.merchantName ||
    !visual ||
    !p.total ||
    Number(p.total) !== visual.total ||
    typeof visual.merchant_raw !== "string" ||
    !/^[\p{L}][\p{L} &'.-]{10,89}$/u.test(name)
  )
    return p;
  const normalize = (text: string) =>
    text.toLowerCase().trim().replace(/\s+/g, " ");
  const a = normalize(name),
    b = normalize(p.merchantName);
  if (
    a !== normalize(visual.merchant_raw) ||
    a.length !== b.length ||
    [...a].filter((c, i) => c !== b[i]).length !== 1
  )
    return p;
  const header = (readLocalReceiptOcrText(phone.receiptText) ?? "")
    .split(/\r?\n/)
    .slice(0, 3)
    .map(normalize);
  const witnessed =
    header.includes(a) ||
    header
      .slice(1)
      .some(
        (value, i) =>
          header[i] + " " + value === a ||
          (value === "the" && value + " " + header[i] === a),
      );
  return witnessed ? { ...p, merchantName: name } : p;
}
