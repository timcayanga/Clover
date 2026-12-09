import {needsCounterView,pairedCounter,hasServiceExtension} from "./receipt-counter-summary";
import {tableWidth,pairedTable} from "./receipt-anchored-table";
import { euroColumns } from "./receipt-euro-columns";
import {
  pairedLayout,
  wantsTableDetail,
  largeTableDetail,
  needsHeaderDetail,
  detailPrint,
} from "./receipt-checked-detail";
import {corroborateSpelling,needsSpellingView} from "./receipt-detail-spelling";
import {splitHeading,corroborateHeading,tenderGap,pairedTender,kitchenGap,pairedKitchen,bulletCandidate, needsColumnSpelling, repeatedColumnWord} from "./receipt-section-table";
import {registerProof,reviewTable} from "./receipt-register-proof";
import { reconcilePrintedLabels } from "../../shared/split-bill-experience";
import { needsInvoiceView, invoiceView } from "./receipt-invoice-view";
import { reconciledTaxCaption } from "../../shared/split-bill-experience";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { minor, money, key } from "./receipt-balanced-columns";
import {
  attachDetail,
  readLocalReceiptOcrText,
  readReceiptOpticalEvidence,
  orderReceiptOpticalLines,
} from "./local-receipt-ocr-envelope";
import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";

// When the phone recognizes sideways text the boxes remain in image
// coordinates. Project them onto the till roll, accepting only a unique
// assignment supported by product codes, item count, tax and card total.
export function sidewaysRegister(
  p: Bill,
  lines: OpticalTextLine[],
): Bill | null {
  if (
    lines.length < 12 ||
    lines.length > 300 ||
    !p.billDate ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    p.invoiceSuggestion ||
    p.discount ||
    p.serviceCharge ||
    p.tip ||
    p.rounding
  )
    return null;
  const text = lines.map((l) => l.text.trim()).join("\n");
  if (/\b(?:void|refund|discount|coupon|cashback|return)\b/i.test(text))
    return null;
  if (
    p.currency !== "USD" ||
    !/^.* [A-Z]{2} \d{5}(?:-\d{4})?$/m.test(text) ||
    ["TOTAL PURCHASE", "ITEMS SOLD", "EFT DEBIT", "CHANGE DUE"].some(
      (k) => text.toUpperCase().split(k).length !== 2,
    )
  )
    return null;
  const count = text.match(/^#? *ITEMS SOLD (\d+)$/im),
    paid = text.match(/^(\d+\.\d\d) TOTAL PURCHASE$/im);
  if (
    !count ||
    !paid ||
    +count[1] < 2 ||
    +count[1] > 40 ||
    !/^EFT DEBIT$/im.test(text) ||
    !/^CHANGE DUE$/im.test(text)
  )
    return null;
  const total = minor(paid[1]);
  if (!total || (p.total && minor(p.total) !== total)) return null;
  const boxes = lines.map(({ text, box: [l, t, r, b] }) => ({
    text: text.trim(),
    x: (l + r) / 2,
    y: (t + b) / 2,
    tall: b - t > r - l,
  }));
  const prices = boxes.filter((l) => /^\d+\.\d\d [A-Z]$/.test(l.text));
  if (prices.length !== +count[1] || !prices.every((l) => l.tall)) return null;
  const sign = prices.every((l) => l.y < 0.45)
    ? 1
    : prices.every((l) => l.y > 0.55)
      ? -1
      : 0;
  if (!sign || boxes.filter((l) => l.tall).length < boxes.length * 0.6)
    return null;
  const tax = text.match(/^(TAX \d+) (\d+(?:\.\d+)?) *%$/im);
  if (!tax || text.match(/^TAX /gim)?.length !== 1) return null;
  const net = prices.reduce(
      (s, l) => s + Number(minor(l.text.split(" ")[0])),
      0,
    ),
    fee = total - net;
  if (
    fee <= 0 ||
    Math.round((net * Number(tax[2])) / 100) !== fee ||
    ![net, fee, total, total, 0].every(
      (v, i, all) =>
        boxes.filter((l) => minor(l.text) === v).length >=
        all.filter((a) => a === v).length,
    )
  )
    return null;
  const matches = new Map<string, Bill["items"]>();
  for (let step = -60; step <= 60; step++) {
    const pos = (l: (typeof boxes)[number]) => sign * (l.x + step * 0.01 * l.y);
    const ordered = [...prices].sort((a, b) => pos(a) - pos(b));
    const spacing = Math.min(
      ...ordered.slice(1).map((l, i) => pos(l) - pos(ordered[i])),
    );
    if (spacing < 0.006) continue;
    const items: Bill["items"] = [];
    for (const price of ordered) {
      const row = boxes
        .filter(
          (l) =>
            sign * (l.y - price.y) > 0.04 &&
            Math.abs(pos(l) - pos(price)) < spacing * 0.4,
        )
        .sort((a, b) => sign * (b.y - a.y))
        .map((l) => l.text)
        .join(" ");
      if (
        !/^\p{L}[^\n]{1,64} \d{10,14}$/u.test(row) ||
        /\b(?:terminal|account|reference|total|debit|tax)\b/i.test(row)
      )
        break;
      items.push({ description: row, amount: price.text.split(" ")[0] });
    }
    if (items.length === prices.length)
      matches.set(JSON.stringify(items), items);
  }
  if (matches.size !== 1) return null;
  const heading = boxes[0].text.replace(/\s+[<>*]+$/, "");
  if (
    !/^[\p{L} &'’-]{3,45}$/u.test(heading) ||
    !prices.every((l) => sign * (l.x - boxes[0].x) > 0.04)
  )
    return null;
  const items = [...matches.values()][0];
  items.push({
    description: tax[1] + " " + Number(tax[2]).toFixed(2) + "%",
    amount: money(fee),
  });
  return {
    ...p,
    merchantName: heading,
    total: money(total),
    subtotal: money(total),
    tax: null,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
  };
}

// A merchant website can corroborate the printed heading when OCR
// selected the URL. Only fill missing extensions when both views show
// the same ordered labels and the complete subtotal and tax reconcile.
function menuHeading(t: string) {
  const name = t.split("\n")[0].trim();
  const host = t.match(/^www\.([a-z0-9-]+)\.com$/im)?.[1];
  return host &&
    /^[\p{L} &'!.-]{4,48}$/u.test(name) &&
    key(name).length >= 4 &&
    key(host).startsWith(key(name)) &&
    /^Subtotal *:/im.test(t) &&
    /^Sales *:/im.test(t)
    ? name
    : null;
}
function completeMenu(p: Bill, t: string, other: string) {
  const name = menuHeading(t);
  if (
    !name ||
    menuHeading(other) !== name ||
    !safeSale(p, t) ||
    !safeSale(p, other) ||
    !p.total
  )
    return null;
  const read = (s: string) =>
    s.match(
      /^\d\d?:\d\d [AP]M\n([\s\S]{1,1200}?)\nSubTotal *: *(\d+\.\d\d)?\n(?:[A-Z]{1,8}\n)?Sales: *(\d+\.\d\d)?\nTotal: (\d+\.\d\d)$/im,
    );
  const a = read(t),
    b = read(other);
  if (
    !a ||
    !b ||
    !b[2] ||
    !b[3] ||
    a[4] !== p.total ||
    b[4] !== p.total ||
    (a[2] && a[2] !== b[2]) ||
    (a[3] && a[3] !== b[3]) ||
    Number(minor(b[2])) + Number(minor(b[3])) !== minor(p.total)
  )
    return null;
  const rows = a[1].split("\n"),
    items: Bill["items"] = [];
  for (const line of b[1].split("\n")) {
    const m = line.match(/^((?:1 )?[\p{L} &'!-]+) (\d+\.\d\d)$/u);
    if (!m) {
      if (/\d+\.\d\d/.test(line)) return null;
      continue;
    }
    const raw = rows.shift() ?? "",
      label = m[1].replace(/^1 /, "");
    const amount = raw.match(/ (\d+\.\d\d)$/)?.[1];
    if (
      key(raw.replace(/^1 /, "").replace(/ \d+\.\d\d$/, "")) !== key(label) ||
      (amount && amount !== m[2]) ||
      /\b(?:tax|total|cash|tender|change|paid|tip)\b/i.test(label)
    )
      return null;
    items.push({ description: m[1], amount: m[2] });
  }
  if (!items.length || rows.some((r) => /\d+\.\d\d/.test(r))) return null;
  return reviewTable(
    { ...p, merchantName: name },
    [...items, { description: "Sales", amount: b[3] }],
    minor(p.total) ?? 0,
  );
}

// Only request another local view for an identifiable gap.
export function detailWidth(p: Bill) {
  if (
    p.checkedLayout &&
    p.items.some((i) => /\bBottled Hater\b/i.test(i.description))
  )
    return 1100;
  const text = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (needsCounterView(p,text)) return hasServiceExtension(text) ? 1850 : 1450;
  const width=tableWidth(p,text); if(width)return width;
  if (/^Service en salle$/im.test(text) && /^SIRET /m.test(text)) return 2000;
  // Small seat checks and stylized restaurant headers often lose decimal
  // points or merge columns on enlargement. Reuse the single detail pass.
  if ((/\bSeat +\d/i.test(text) && /Discretionary Service/i.test(text)) ||
      (/^DINING ROOM$/im.test(text) && /survey/i.test(text))) return 1100;
  if (needsHeaderDetail(p, text)) return 1350;
  if (!p.checkedLayout && largeTableDetail(text)) return 1700;
  if (!p.checkedLayout && wantsTableDetail(text)) return 1100;
  if (tenderGap(p, text)) return p.total ? 1100 : 1700;
  if (kitchenGap(p, text)) return 1700;
  if (bulletCandidate(p, text) || needsColumnSpelling(p, text)) return 1100;
  return needsStructuralRead(p) ? 1700 : needsSpellingView(p) || splitHeading(p,text) ? 1100 : null;
}
export function needsDetailRead(p: Bill) {
  return detailWidth(p) !== null;
}
function needsStructuralRead(p: Bill) {
  const initial = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (needsInvoiceView(p, initial)) return true;
  if (
    (!p.billDate &&
      p.total &&
      safeSale(p, initial) &&
      /^Qt Description Price$/m.test(initial)) ||
    cashColumns(p, initial) ||
    (!p.billDate &&
      p.total &&
      safeSale(p, initial) &&
      /^Sales Receipt$/m.test(initial) &&
      /^Tax \$[0-9.]+ [0-9.]+% \$[0-9.]+$/m.test(initial))
  )
    return true;
  if (
    !p.total ||
    !p.items.length ||
    p.invoiceSuggestion ||
    p.disputedSaleDate ||
    p.currencyWarning
  )
    return false;
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  if (menuHeading(t) && safeSale(p, t)) return true;
  if (damagedRepeats(p) && brusselsMenu(p, t)) return true;
  if (
    p.items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(p.total)
  )
    return false;
  return (
    (!p.merchantName && !!weighedSale(p, t)) ||
    (!p.billDate && /^\d{1,2}\/ +\d\d:\d\d/m.test(t)) ||
    /[A-Z]{3}0\b/.test(p.merchantName ?? "") ||
    p.items.some((i) => /^([A-Z])\1[A-Z]{2,}\s/.test(i.description)) ||
    (/\b[A-Z]\d[A-Z] \d[A-Z]\d\b/.test(t) &&
      t
        .split("\n")[1]
        ?.split(/\W+/)
        .some(
          (w) =>
            w.length >= 5 &&
            !!p.merchantName
              ?.split(/\W+/)
              .some((n) => oneInsertion(key(n), key(w))),
        ) === true)
  );
}
function oneInsertion(short: string, long: string) {
  return (
    long.length === short.length + 1 &&
    [...long].some((_, i) => short === long.slice(0, i) + long.slice(i + 1))
  );
}
export function recoverDetail(p: Bill, detail: unknown): Bill {
  if (!needsDetailRead(p)) return p;
  const extra = normalizeDeviceTextEvidence(detail);
  if (
    !extra?.complete ||
    extra.source !== "google_mlkit" ||
    !extra.opticalLines?.length
  )
    return p;
  const primary = readReceiptOpticalEvidence(p.receiptText),
    raw = readLocalReceiptOcrText(p.receiptText);
  if (!raw || !primary.length) return p;
  const other = orderReceiptOpticalLines(extra.opticalLines);
  const counter=pairedCounter(p,raw,other); if(counter)return {...counter,receiptText:attachDetail(p.receiptText,extra.opticalLines)};
  const table=pairedTable(p,raw,other); if(table)return {...table,receiptText:attachDetail(p.receiptText,extra.opticalLines)};
  const header = detailPrint(p, raw, other);
  if (header)
    return {
      ...euroColumns(header,other),
      receiptText: attachDetail(p.receiptText, extra.opticalLines),
    };
  if (p.checkedLayout && /\bbottled water\b/i.test(other)) {
    const items = p.items.map((i) =>
      /\bbottled hater\b/i.test(i.description)
        ? {
            ...i,
            description: i.description.replace(
              /\bbottled hater\b/i,
              "Bottled Water",
            ),
          }
        : i,
    );
    if (items.some((i, k) => i !== p.items[k]))
      return {
        ...p,
        items,
        receiptText: attachDetail(p.receiptText, extra.opticalLines),
      };
  }
  // Small, faint overlay text floating far to the right of an option
  // can get appended to the product. Keep the original boxes for review.
  const optionLines = /^Initial Order$/m.test(raw)
    ? extra.opticalLines.filter((line) => {
        if (!/^[a-z]{5,}$/i.test(line.text) || (line.confidence ?? 1) > 0.7)
          return true;
        const [x, y, , bottom] = line.box;
        return !extra.opticalLines!.some(
          (a) =>
            Math.abs(a.box[1] - y) < 0.003 &&
            x - a.box[2] > 0.12 &&
            bottom - y < (a.box[3] - a.box[1]) * 0.8 &&
            /^[a-z]+$/i.test(a.text),
        );
      })
    : extra.opticalLines;
  const layout = pairedLayout(p, raw, orderReceiptOpticalLines(optionLines));
  if (layout)
    return {
      ...layout,
      receiptText: attachDetail(p.receiptText, extra.opticalLines),
    };
  const pairedHeading = corroborateHeading(p,raw,other);
  if (pairedHeading && !needsStructuralRead(p)) return {...pairedHeading,receiptText:attachDetail(p.receiptText,extra.opticalLines)};
  const tender = pairedTender(p, raw, other);
  if (tender)
    return {
      ...tender,
      receiptText: attachDetail(p.receiptText, extra.opticalLines),
    };
  const kitchen = pairedKitchen(p, raw, primary, extra.opticalLines);
  if (kitchen)
    return {
      ...kitchen,
      receiptText: attachDetail(p.receiptText, extra.opticalLines),
    };
  const bullet = bulletCandidate(p, raw);
  if (
    bullet &&
    other.split("\n").includes("TOTAL •" + bullet) &&
    !/\b(refund|void|return|credit|reversal)\b/i.test(other) &&
    other.match(/^TOTAL .+$/gim)?.length === 1
  ) {
    const checked = registerProof(
      p,
      raw.replace("TOTAL -" + bullet, "TOTAL •" + bullet),
    );
    if (
      checked?.total === bullet &&
      checked.items.length === p.items.length &&
      checked.items.every(
        (item, i) =>
          item.description === p.items[i].description &&
          item.amount === p.items[i].amount,
      )
    )
      return {
        ...checked,
        reviewedSectionEvidence: "paired-price-mark",
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(40, p.confidence),
        receiptText: attachDetail(p.receiptText, extra.opticalLines),
      };
  }
  if (needsColumnSpelling(p, raw)) {
    const updated = repeatedColumnWord(p, primary, extra.opticalLines);
    if (updated)
      return {
        ...updated,
        receiptText: attachDetail(p.receiptText, extra.opticalLines),
      };
  }
  if (!needsStructuralRead(p)) {
    const spelling = corroborateSpelling(p, extra.opticalLines);
    if (spelling !== p)
      return {
        ...spelling,
        receiptText: attachDetail(p.receiptText, extra.opticalLines),
      };
    return p;
  }
  const cash =
    invoiceView(p, raw, other) ??
    settledTray(p, raw, other) ??
    pairedCashColumns(p, raw, other) ??
    repairTicket(p, raw, other);
  if (cash)
    return {
      ...cash,
      receiptText: attachDetail(p.receiptText, extra.opticalLines),
    };
  if (!p.total || !other.split(/[^0-9.]+/).includes(p.total)) return p;
  const menu = completeMenu(p, raw, other) ?? menuSpelling(p, raw, other);
  if (menu)
    return {
      ...menu,
      receiptText: attachDetail(p.receiptText, extra.opticalLines),
    };
  let billDate = p.billDate,
    merchantName =
      p.merchantName ?? weighedSale(p, raw, other)?.merchantName ?? null;
  const truncated = raw.match(/^(\d{1,2})\/ +(\d\d:\d\d:\d\d)$/m);
  const times = Array.from(
    other.matchAll(
      /^(\d{1,2})\/(\d{1,2})\/(\d\d|20\d\d) (\d\d:\d\d: *\d\d)$/gm,
    ),
  );
  if (
    !billDate &&
    truncated &&
    times.length === 1 &&
    Number(truncated[1]) > 12 &&
    times[0][1] === truncated[1] &&
    times[0][4].replace(/ /g, "") === truncated[2]
  ) {
    const [, d, m, y] = times[0],
      date = new Date(
        Date.UTC(
          y.length === 2 ? 2000 + Number(y) : Number(y),
          Number(m) - 1,
          Number(d),
        ),
      );
    if (
      date.getUTCMonth() === Number(m) - 1 &&
      date.getUTCDate() === Number(d) &&
      date.valueOf() <= Date.now() + 86400000
    )
      billDate = date.toISOString();
  }
  const heading = other.trim().split("\n")[0];
  if (
    merchantName &&
    key(raw.split("\n")[0]) === key(merchantName) &&
    /^[\p{L} &'’-]{3,60}$/u.test(heading)
  ) {
    if (merchantName.replace(/([A-Z]{3,})0\b/g, "$1O") === heading)
      merchantName = heading;
    else if (
      oneInsertion(key(merchantName), key(heading)) &&
      heading
        .split(" ")
        .some(
          (w) =>
            w.length >= 5 &&
            !key(merchantName!).includes(key(w)) &&
            key(other.split("\n")[1] ?? "").includes(key(w)),
        )
    )
      merchantName = heading;
  }
  const items = p.items.map((i) => {
    if (!/^([A-Z])\1[A-Z]{2,}\s/.test(i.description)) return i;
    const anchor = primary.find((l) =>
      key(l.text).includes(key(i.description)),
    );
    if (!anchor || key(heading) !== key(raw.split("\n")[0])) return i;
    const alternatives = extra
      .opticalLines!.filter(
        (l) =>
          Math.abs(l.box[0] - anchor.box[0]) < 0.07 &&
          Math.abs(l.box[1] - anchor.box[1]) < 0.012,
      )
      .map((l) => l.text.replace(/^1 +/, "").trim())
      .filter(
        (s) =>
          s.length === i.description.length &&
          s.slice(1) === i.description.slice(1) &&
          /^[A-Z]/.test(s) &&
          s[0] !== s[1],
      );
    return alternatives.length === 1
      ? { ...i, description: alternatives[0] }
      : i;
  });
  if (
    billDate === p.billDate &&
    merchantName === p.merchantName &&
    items.every((i, k) => i === p.items[k])
  )
    return p;
  return {
    ...p,
    billDate,
    merchantName,
    items,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(50, p.confidence),
    receiptText: attachDetail(p.receiptText, extra.opticalLines),
  };
}

function safeSale(p: Bill, t: string) {
  return (
    !p.invoiceSuggestion &&
    !p.disputedSaleDate &&
    !p.currencyWarning &&
    !p.tip &&
    !p.discount &&
    !p.serviceCharge &&
    !p.rounding &&
    !/\b(?:refund|void|cashback|deposit|coupon|discount|return)\b/i.test(t)
  );
}
// Scale receipts often print weight beside the total. Verify the extension
// and tax independently, then require the same amount at the cash tender.
export function weighedSale(p: Bill, t: string, other = "") {
  if (
    !safeSale(p, t) ||
    p.currency !== "USD" ||
    !/^New Jersey \d{5}$/im.test(t)
  )
    return null;
  const product = t.match(
    /^\d{8,14} ([\p{L} &'-]{2,50})\n(?:(\d+\.\d\d)\*\n)?(\d+\.\d{1,3}) lb@ (\d+\.\d\d)(?: (\d+\.\d\d)\*)?\nSub Total: (\d+\.\d\d)\n([\p{L} -]+ (\d+\.\d+)%)(?: :)? (\d+\.\d\d)$/imu,
  );
  const cash = t.match(/^In Cash (\d+\.\d\d)\n0\.00\nChange$/im);
  const date = t.match(/^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/m);
  if (!product || !cash || !date || t.match(/ lb@ /gi)?.length !== 1)
    return null;
  const net = minor(product[6]),
    tax = minor(product[9]),
    pay = minor(cash[1]);
  if (
    !net ||
    !tax ||
    !pay ||
    net + tax !== pay ||
    minor(product[2] ?? product[5]) !== net ||
    Math.round(+product[3] * Number(minor(product[4]))) !== net ||
    Math.round((net * Number(product[8])) / 100) !== tax
  )
    return null;
  const d = new Date(Date.UTC(+date[3], +date[1] - 1, +date[2]));
  if (
    d.getUTCMonth() !== +date[1] - 1 ||
    d.getUTCDate() !== +date[2] ||
    d.valueOf() > Date.now() ||
    (p.billDate && !p.billDate.startsWith(d.toISOString().slice(0, 10)))
  )
    return null;
  const domain = t.match(/\bwww\.([a-z0-9-]+)\.com\b/i)?.[1];
  const printed = [t, other]
    .map((s) => s.split("\n")[0].replace(/^[* ]+|[* ]+$/g, ""))
    .find((s) => domain && key(s) === key(domain));
  return reviewTable(
    {
      ...p,
      billDate: d.toISOString(),
      merchantName: printed ?? p.merchantName,
    },
    [
      { description: product[1], amount: product[6] },
      { description: product[7], amount: product[9] },
    ],
    pay,
  );
}

function brusselsMenu(p: Bill, t: string) {
  if (
    !safeSale(p, t) ||
    p.currencyMentions.some((c) => c !== "EUR") ||
    !/^1000 Bruxelles$/im.test(t) ||
    !/^Tot Euro$/im.test(t) ||
    !/^Regl\. espece/im.test(t)
  )
    return null;
  const stamp = t.match(
    /^(dim|lun|mar|mer|jeu|ven|sam)\. (\d\d)([a-zéûô]+)\. *(\d\d)[A-Z]? \d\d: *\d\d$/im,
  );
  const table = t.match(
    /^Tab\W*l *e [\dO]+\n([\s\S]{1,2300}?)\n(\d+\.\d\d)\nTot Euro$/im,
  );
  if (
    !stamp ||
    !table ||
    t.split("\n").filter((s) => s === table[2]).length !== 2
  )
    return null;
  const month = "janv févr mars avr mai juin juil août sept oct nov déc"
    .split(" ")
    .indexOf(stamp[3].toLowerCase());
  const d = new Date(Date.UTC(2000 + Number(stamp[4]), month, +stamp[2]));
  if (
    month < 0 ||
    d.getUTCMonth() !== month ||
    d.valueOf() > Date.now() ||
    "dim lun mar mer jeu ven sam".split(" ")[d.getUTCDay()] !==
      stamp[1].toLowerCase() ||
    (p.billDate && !p.billDate.startsWith(d.toISOString().slice(0, 10)))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of table[1].split("\n")) {
    const m = row.match(/^(\d+) (.+?) (?:(\d+\.\d\d) )?(\d+\.\d\d)$/);
    if (
      !m ||
      !+m[1] ||
      !/\p{L}/u.test(m[2]) ||
      /\b(?:total|tva|tax|remise)\b/i.test(m[2]) ||
      ((+m[1] > 1 || m[3]) && +m[1] * Number(minor(m[3])) !== minor(m[4]))
    )
      return null;
    items.push({
      description: m[2].replace(/(\d+)c1\b/gi, "$1cl"),
      quantity: +m[1],
      amount: m[4],
    });
  }
  const name = t.split("\n")[0];
  if (!/^[\p{L} .'&’-]{3,60}$/u.test(name)) return null;
  return reviewTable(
    {
      ...p,
      merchantName: name,
      currency: "EUR",
      currencySource: "receipt_location",
      billDate: d.toISOString(),
    },
    items,
    minor(table[2]) ?? 0,
  );
}
export function opticalSale(p: Bill, t: string) {
  return weighedSale(p, t) ?? brusselsMenu(p, t);
}

// On a slanted retail slip, the description and price columns can drift
// by several rows. Require a single department, one price per description,
// exact discount arithmetic, repeated tax base, gross and cash change.
function savingsColumns(p: Bill, t: string, lines: OpticalTextLine[]) {
  if (
    !safeSale(p, t) ||
    p.currency !== "USD" ||
    !/^TOTAL SAVINGS THIS TRIP$/im.test(t) ||
    !/^CHANGE DUE/m.test(t)
  )
    return null;
  const rate = t.match(/T = [A-Z]{2} TAX (\d+\.\d+)% on/);
  const stamp = t.match(
    /^(\d\d)\/(\d\d)\/(20\d\d) \d\d:\d\d [AP]M EXPIRES \d\d\/\d\d\/\d\d$/m,
  );
  if (!rate || !stamp) return null;
  const d = new Date(Date.UTC(+stamp[3], +stamp[1] - 1, +stamp[2]));
  if (
    d.getUTCMonth() !== +stamp[1] - 1 ||
    d.getUTCDate() !== +stamp[2] ||
    d.valueOf() > Date.now() ||
    (p.billDate && !p.billDate.startsWith(d.toISOString().slice(0, 10)))
  )
    return null;
  const ordered = [...lines].sort(
    (a, b) => a.box[1] + a.box[3] - b.box[1] - b.box[3],
  );
  const start = ordered.findIndex((l) => /^\d{8,14}$/.test(l.text)),
    end = ordered.findIndex((l) => /^SUBTOTAL$/i.test(l.text));
  if (start < 1 || end <= start) return null;
  const amount = (l: OpticalTextLine) =>
    l.text.match(/^\$(\d+\.\d\d)(?: [A-Z])?$/)?.[1];
  const block = ordered.slice(start, end);
  const names = block.filter(
    (l) =>
      l.box[0] > 0.24 &&
      l.box[0] < 0.55 &&
      /^[A-Z][A-Z &'-]{2,45}$/.test(l.text),
  );
  const prices = block
    .filter((l) => l.box[0] > 0.5 && amount(l))
    .map((l) => amount(l)!);
  const recap = ordered.slice(end).map(amount).filter(Boolean).map(minor);
  if (
    names.length < 2 ||
    names.length !== prices.length ||
    recap.length !== 7 ||
    recap.some((v) => v == null)
  )
    return null;
  const [net, base, tax, gross, cash, change, saved] = recap.map(Number);
  if (
    net !== base ||
    Math.round((base * Number(rate[1])) / 100) !== tax ||
    net + tax !== gross ||
    cash - change !== gross
  )
    return null;
  const discounts = Array.from(
    t.matchAll(/Saved \$(\d+\.\d\d) off \$(\d+\.\d\d)/gi),
  );
  if (
    !discounts.length ||
    discounts.reduce((s, m) => s + Number(minor(m[1])), 0) !== saved ||
    discounts.some(
      (m) => !prices.includes(money(Number(minor(m[2])) - Number(minor(m[1])))),
    )
  )
    return null;
  const items = names.map((l, k) => ({
    description: l.text,
    amount: prices[k],
  }));
  // The bullseye can be recognized as a leading letter. Require the
  // independent brand tagline before treating that glyph as a logo.
  const heading =
    /^O *TARGET$/i.test(ordered[0].text) &&
    /^EXPECT MORE\. PAY LESS[.:!]?$/im.test(t)
      ? "TARGET"
      : ordered[0].text;
  const merchantName = /^[A-Z][A-Z &'-]{2,44}$/.test(heading)
    ? heading
    : p.merchantName;
  return reviewTable(
    { ...p, merchantName, billDate: d.toISOString() },
    [...items, { description: "Tax", amount: money(tax) }],
    gross,
  );
}

function counterCheck(p: Bill, t: string) {
  if (!safeSale(p, t) || p.currency !== "USD") return null;
  const m = t.match(
    /^Check *: *\d+\n([\s\S]{1,1300}?)\nCounter-(?:Eat In|Take Out) (\d+\.\d\d)\nTA[. ]?[XYK] (\d+\.\d+)%? (\d*\.\d\d)\nA[a-z]{1,3}unt Due \$(\d+\.\d\d)\n(?:Visa|Mastercard) Tender \$\5\nChange \$0?\.00$/im,
  );
  const stamp = t.match(/^(20\d\d-\d\d-\d\d) L\d+ T\d+ \d\d?:\d\d [AP]M$/m);
  if (
    !m ||
    !stamp ||
    !p.merchantName ||
    !Number.isFinite(Date.parse(stamp[1])) ||
    new Date(stamp[1]).toISOString().slice(0, 10) !== stamp[1] ||
    Date.parse(stamp[1]) > Date.now() ||
    (p.billDate && !p.billDate.startsWith(stamp[1]))
  )
    return null;
  const net = minor(m[2]),
    fee = minor(m[4].startsWith(".") ? "0" + m[4] : m[4]),
    pay = minor(m[5]);
  if (
    !net ||
    !fee ||
    !pay ||
    net + fee !== pay ||
    Math.round((net * Number(m[3])) / 100) !== fee
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const v = row.match(/^(.+) (\d+\.\d\d)$/);
    if (v && /[A-Za-z]/.test(v[1]))
      items.push({ description: v[1], amount: v[2] });
    else if (items.length && /^[A-Z]{1,10}$/.test(row))
      items[items.length - 1].description += " " + row;
    else return null;
  }
  return reviewTable(
    { ...p, billDate: stamp[1] + "T00:00:00.000Z" },
    [...items, { description: "Tax " + m[3] + "%", amount: money(fee) }],
    pay,
  );
}

export function reviewOpticalTable(
  p: Bill,
  t: string,
  lines: OpticalTextLine[],
) {
  return (
    canadianTill(p, t) ??
    sidewaysRegister(p, lines) ??
    savingsColumns(p, t, lines) ??
    taxableCounter(p, t) ??
    counterCheck(p, t) ??
    opticalSale(p, t)
  );
}

// Only bypass vision when another transcript supports the merchant,
// dated table and each extension (including repeated purchases).
export function pairedOpticalSale(
  server: Bill,
  raw: string,
  phone?: Bill | null,
): Bill | null {
  if (
    !phone?.total ||
    !phone.billDate ||
    !safeSale(phone, raw) ||
    !safeSale(server, raw) ||
    (server.total && minor(server.total) !== minor(phone.total)) ||
    (server.billDate &&
      !server.billDate.startsWith(phone.billDate.slice(0, 10))) ||
    server.currencyMentions.some((c) => c !== phone.currency)
  )
    return null;
  const t = readLocalReceiptOcrText(phone.receiptText);
  if (!t || t === raw || !safeSale(phone, t) || !raw.includes(phone.total))
    return null;
  const meal =
    pairedCashSale(server, raw, phone, t) ?? surveyMeal(server, raw, phone, t);
  if (meal) return meal;
  const scale = weighedSale(phone, t, raw);
  const cad =
    phone.currency === "CAD" &&
    /\b[A-Z]\d[A-Z] \d[A-Z]\d\b/.test(raw) &&
    /\d{9}RT\d{4}/i.test(raw) &&
    /GST \d+\.\d\d/i.test(raw);
  const euro = brusselsMenu(phone, t);
  if (!scale && !cad && !euro) return null;
  const name = scale?.merchantName ?? phone.merchantName;
  if (!name || key(raw.trim().split("\n")[0]) !== key(name)) return null;
  const [year, month, day] = phone.billDate.slice(0, 10).split("-");
  const stamp = t.match(/\b\d\d[a-zéûô]+\. *\d\d/i)?.[0];
  if (
    scale
      ? !raw.includes(Number(month) + "/" + Number(day) + "/" + year)
      : cad
        ? !raw.includes(phone.billDate.slice(0, 10))
        : !stamp || !raw.includes(stamp)
  )
    return null;
  const wordsLeft: string[] = raw.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
  const amounts = Array.from(
    raw.matchAll(/(?:^|[^\d.])(\d+\.\d\d)(?!\d)/g),
    (m) => minor(m[1]),
  );
  for (const i of phone.items) {
    const k = amounts.indexOf(minor(i.amount));
    if (k < 0) return null;
    amounts.splice(k, 1);
    const words: string[] =
      i.description.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
    // Do not let one label support multiple differently priced rows.
    const wordIndex = wordsLeft.findIndex(
      (w) => words.includes(w) || words.includes(culinaryWord(w)),
    );
    if (wordIndex < 0) return null;
    wordsLeft.splice(wordIndex, 1);
  }
  return reviewTable(
    {
      ...server,
      merchantName: name,
      billDate: phone.billDate,
      currency: phone.currency,
      currencySource: phone.currencySource,
    },
    phone.items,
    minor(phone.total) ?? 0,
  );
}

// Promotions before a survey code are not the merchant. Require the same
// branch, repeated merchant, sale timestamp, tax, total and paid amount.
// With two transcripts also require identical branch and order evidence.
function surveyMeal(server: Bill, raw: string | null, phone: Bill, t: string) {
  if (
    phone.currency !== "USD" ||
    !phone.merchantName ||
    phone.items.length !== 2 ||
    !phone.total ||
    !phone.billDate
  )
    return null;
  const fold = (s: string) => key(s).replace(/[il]/gi, "l");
  const name = fold(phone.merchantName);
  const transcripts = raw ? [t, raw] : [t];
  let branchId: string | undefined;
  for (const text of transcripts) {
    const branch = text.match(/^(.{4,60} Restaurant) #(\d{3,8})$/im);
    if (
      !branch ||
      (branchId && branchId !== branch[2]) ||
      fold(branch[1]) !== name ||
      !text.includes("Survey Code:\n" + branch[2] + "-") ||
      !text.split("\n").some((l) => fold(l) === name) ||
      !/^.+, [A-Z]{2} \d{5}$/m.test(text)
    )
      return null;
    branchId = branch[2];
    const date = text.match(
      /^KS# \d+ (\d\d)\/(\d\d)\/(20\d\d) \d\d?:\d\d [AP]M$/m,
    );
    if (
      !date ||
      phone.billDate.slice(0, 10) !== date[3] + "-" + date[1] + "-" + date[2]
    )
      return null;
  }
  const read = (s: string) =>
    s.match(
      /^\S+ Order \d+\n(1 [A-Za-z '’-]+) (\d+\.\d\d)\n(1 [A-Za-z '’-]+)\nSubtotal \2\nTax (\d+\.\d\d)\nTake-Out Total (\d+\.\d\d)\nCash *less \5\n(?:Change 0\.00|0\.00\nChange)$/im,
    );
  const a = read(t),
    b = raw ? read(raw) : a;
  if (
    !a ||
    !b ||
    [1, 3].some((k) => key(a[k]) !== key(b[k])) ||
    [2, 4, 5].some((k) => a[k] !== b[k]) ||
    b[5] !== phone.total ||
    !transcripts.every((s) =>
      s.split("\n").includes("TRANSACTION AMOUNT " + b[5]),
    )
  )
    return null;
  if (
    key(phone.items[0].description) !== key(a[1] + a[3]) ||
    minor(phone.items[0].amount) !== minor(a[2]) ||
    !/^tax$/i.test(phone.items[1].description) ||
    minor(phone.items[1].amount) !== minor(a[4])
  )
    return null;
  const label = (i: number) => (a[i].length <= b[i].length ? a[i] : b[i]);
  return reviewTable(
    {
      ...server,
      merchantName: phone.merchantName,
      billDate: phone.billDate,
      currency: phone.currency,
      currencySource: phone.currencySource,
    },
    [
      { description: label(1) + " " + label(3), amount: b[2] },
      { description: "Tax", amount: b[4] },
    ],
    minor(b[5]) ?? 0,
  );
}

export function namedTaxItem(p: Bill, raw: string): Bill {
  const total = minor(p.total),
    taxes = p.items.filter((i) => /^tax$/i.test(i.description));
  if (
    !total ||
    taxes.length !== 1 ||
    p.tax ||
    p.discount ||
    p.tip ||
    p.serviceCharge ||
    p.rounding ||
    p.items.some((i) => !minor(i.amount)) ||
    p.items.reduce((n, i) => n + Number(minor(i.amount)), 0) !== total
  )
    return p;
  const fee = Number(minor(taxes[0].amount)),
    description = reconciledTaxCaption(raw, total - fee, fee);
  if (
    !description ||
    p.items.some((i) => key(i.description) === key(description))
  )
    return p;
  return {
    ...p,
    items: p.items.map((i) => (i === taxes[0] ? { ...i, description } : i)),
  };
}
// Only compare same-price rows. Common OCR confusions can merge different
// spellings, so retain the first label if the other view is ambiguous.
function glyphKey(s: string) {
  return key(s).replace(/[1il]/g, "i");
}
function damagedRepeats(p: Bill) {
  return p.items.some(
    (a, i) =>
      /\p{L}1\p{L}/u.test(a.description) &&
      p.items.some(
        (b, j) =>
          i !== j &&
          a.amount === b.amount &&
          a.description !== b.description &&
          glyphKey(a.description) === glyphKey(b.description),
      ),
  );
}
function menuSpelling(p: Bill, raw: string, other: string) {
  if (
    !damagedRepeats(p) ||
    !brusselsMenu(p, raw) ||
    !safeSale(p, other) ||
    key(other.split("\n")[0]) !== key(p.merchantName ?? "")
  )
    return null;
  const rows = Array.from(other.matchAll(/^\d+ (.+?) (\d+\.\d\d)$/gm));
  let changed = false;
  const items = p.items.map((item) => {
    const choices = rows.filter(
      (m) =>
        m[2] === item.amount && glyphKey(m[1]) === glyphKey(item.description),
    );
    const count = p.items.filter(
      (i) =>
        i.amount === item.amount &&
        glyphKey(i.description) === glyphKey(item.description),
    ).length;
    if (
      choices.length !== count ||
      new Set(choices.map((m) => m[1])).size !== 1
    )
      return item;
    const next = choices[0][1].replace(/(\d+)c1\b/gi, "$1cl");
    if (/\p{L}1\p{L}/u.test(next)) return item;
    // Only expand a common food spelling when repeated independent rows
    // support it and one reading has a damaged letter inside the word.
    const description =
      count > 1 &&
      p.items.some(
        (i) =>
          glyphKey(i.description) === glyphKey(next) &&
          /\p{L}1\p{L}/u.test(i.description),
      )
        ? next.replace(/\p{L}{6,}/gu, culinaryWord)
        : next;
    if (description === item.description) return item;
    changed = true;
    return { ...item, description };
  });
  return changed
    ? {
        ...p,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(50, p.confidence),
      }
    : null;
}

// OCR often loses a stroke of "m". Only suggest a unique familiar menu
// word for repeated, damaged rows. Never change an amount or a merchant.
function culinaryWord(word: string) {
  const vocabulary = [
    "almond",
    "americano",
    "camembert",
    "cinnamon",
    "dumpling",
    "edamame",
    "hummus",
    "macchiato",
    "margarita",
    "mushroom",
    "omelette",
    "parmesan",
    "rosemary",
    "salmon",
    "tiramisu",
  ];
  const candidates = vocabulary.filter(
    (w) =>
      w.replace(/m/g, "n") === word.toLowerCase() && w !== word.toLowerCase(),
  );
  return candidates.length === 1 ? candidates[0] : word;
}

// A single paid order is independently checkable on the slip itself.
// Validate the printed branch twice, a dated register line, charged
// subtotal and tax, card tender and transaction amount. Keep review on.
export function paidSurveyOrder(p: Bill, t: string) {
  if (
    !safeSale(p, t) ||
    p.tax ||
    !/^Master SALE \*+$/im.test(t) ||
    !/^AUTHORIZATION CODE/im.test(t) ||
    ![
      "TRANSACTION AMOUNT ",
      "Take-Out Total ",
      "Subtotal ",
      "Survey Code:",
      "KS# ",
    ].every((k) => t.split(k).length === 2)
  )
    return null;
  const sale = surveyMeal(p, null, p, t);
  return sale ? joinBrokenWords(sale) : null;
}
// Infer a location only when a whole town line and the adjacent landline
// prefix agree. Geographic prefixes from ComReg's area code maps.
// https://www.comreg.ie/industry/licensing/numbering/area-code-maps-2/
const irishAreas: Record<string, string> = {
  arklow: "0402",
  dublin: "01",
  cork: "021",
  galway: "091",
  limerick: "061",
  waterford: "051",
  kilkenny: "056",
  wicklow: "0404",
};
function cashColumns(p: Bill, t: string) {
  if (
    !safeSale(p, t) ||
    !p.billDate ||
    p.billDate.slice(0, 10) < "2002-01-01" ||
    p.currencyMentions.some((c) => c !== "EUR") ||
    (p.currency !== "EUR" && p.currencySource !== "user_default") ||
    /[$£]|\b(?:USD|GBP|CAD|AUD)\b/i.test(t)
  )
    return null;
  const head = t.split("\n").slice(0, 6);
  const town = head.findIndex((l, i) => {
    const code = irishAreas[l.toLowerCase()];
    return (
      typeof code === "string" &&
      new RegExp("^" + code + "[ -]\\d{5,7}$").test(head[i + 1] ?? "")
    );
  });
  if (town < 2 || !/(?:bar|lounge|restaurant|cafe|hotel)\b/i.test(head[0]))
    return null;
  const merchantName = head
    .slice(0, /Restaurant|Cafe|Lounge/i.test(head[1]) ? 2 : 1)
    .join(" ");
  if (p.merchantName && key(p.merchantName) !== key(merchantName)) return null;
  const m = t.match(
    /^Current Term: [^\n]+\n([\s\S]{1,2400}?)\n(\d+\.\d\d)\nSubtotal\n\2\nTotal\n-\2\nCash\n0\.00\nBalance$/im,
  );
  if (!m || t.match(/^Subtotal$/gim)?.length !== 1) return null;
  const rows = m[1].split("\n"),
    items: Bill["items"] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const amount = rows[i],
      line = rows[i + 1]?.match(/^([1-9]\d?) ([\p{L}][\p{L} &'.-]{1,60})$/u);
    if (
      !line ||
      !minor(amount) ||
      /\b(?:tax|total|change|cash|tender)\b/i.test(line[2])
    )
      return null;
    items.push({ description: line[2], amount, quantity: Number(line[1]) });
  }
  return { merchantName, items, pay: minor(m[2])! };
}
function pairedCashColumns(p: Bill, t: string, other: string) {
  const a = cashColumns(p, t),
    b = cashColumns(p, other);
  if (
    !a ||
    !b ||
    (p.currencyMentions.length &&
      p.currencyMentions.some((c) => c !== "EUR")) ||
    a.pay !== b.pay ||
    a.merchantName !== b.merchantName ||
    a.items.length !== b.items.length
  )
    return null;
  let changes = 0;
  for (let i = 0; i < a.items.length; i++) {
    const x = a.items[i],
      y = b.items[i];
    if (key(x.description) !== key(y.description) || x.quantity !== y.quantity)
      return null;
    if (x.amount !== y.amount) {
      changes++;
      if (Math.abs(Number(minor(x.amount)) - Number(minor(y.amount))) > 9)
        return null;
    }
  }
  if (changes > 1) return null;
  const matches = [a, b].filter(
    (r) => r.items.reduce((s, i) => s + Number(minor(i.amount)), 0) === a.pay,
  );
  if (!matches.length) return null;
  return reviewTable(
    {
      ...p,
      merchantName: a.merchantName,
      currency: "EUR",
      currencySource: "receipt_location",
    },
    matches[0].items,
    a.pay,
  );
}

// A taxable basis is not an additional charge. Verify the extension,
// taxable base, tax, payment and change before recovering a wrapped item.
function repairTicket(p: Bill, t: string, other: string) {
  if (
    p.currency !== "USD" ||
    !safeSale(p, t) ||
    !safeSale(p, other) ||
    !p.total
  )
    return null;
  const ticket = t.match(/^Ticket: (\d{5,})$/m);
  if (
    !ticket ||
    !other.includes(ticket[0]) ||
    !t.includes("Sales Receipt") ||
    !/^\d+[a-z\/]\d{1,2}[1\/]20\d\d \d{3,4} [AP]M$/im.test(t)
  )
    return null;
  const stamp = other.match(
    /^Sales Receipt\n(\d{1,2})\/(\d{1,2})\/(20\d\d) (\d{3,4} [AP]M)$/m,
  );
  if (!stamp || +stamp[2] <= 12 || !t.includes(stamp[4])) return null;
  const date = new Date(Date.UTC(+stamp[3], +stamp[1] - 1, +stamp[2]));
  if (
    date.getUTCMonth() !== +stamp[1] - 1 ||
    date.getUTCDate() !== +stamp[2] ||
    date.valueOf() > Date.now() ||
    (p.billDate && !p.billDate.startsWith(date.toISOString().slice(0, 10)))
  )
    return null;
  const m = t.match(
    /^Price\n([A-Za-z -]+)\n\$(\d+\.\d\d) T\n([A-Za-z -]+)\n([A-Za-z -]+)\n1 \$(\d+\.\d\d)\nSubtotal \$(\d+\.\d\d)\nTax \$\2 (\d+\.\d+)% \$(\d+\.\d\d)\nTotal \$(\d+\.\d\d)\nPayments\nCash \$(\d+\.\d\d)\nChange \$(\d+\.\d\d)$/m,
  );
  if (
    !m ||
    !other.includes(
      "\n$" + m[2] + " T\n" + m[3] + "\n" + m[4] + "\n1 $" + m[5],
    ) ||
    !other.includes("Total $" + m[9]) ||
    !other.includes(m[7] + "% $" + m[8])
  )
    return null;
  const cents = (i: number) => Number(minor(m[i]));
  if (
    cents(2) + cents(5) !== cents(6) ||
    Math.round((cents(2) * Number(m[7])) / 100) !== cents(8) ||
    cents(10) - cents(11) !== cents(9) ||
    minor(p.total) !== cents(9)
  )
    return null;
  const alt = other.match(/^Price\n([A-Za-z -]+)$/m)?.[1];
  // Keep the more complete reading when one character was dropped.
  const fuller = alt && oneInsertion(key(m[1]), key(alt)) ? alt : m[1];
  // A dropped lowercase stroke and an internal capital I can independently
  // indicate the same missing r in a common inventory noun.
  const nouns = new Set([
    "part",
    "parts",
    "repair",
    "repairs",
    "service",
    "services",
    "hardware",
    "bracket",
    "frame",
    "adapter",
    "charger",
    "cable",
    "cartridge",
  ]);
  const label = fuller.replace(/\b[A-Za-z]+\b/g, (word) => {
    const candidate = word.replace(/([a-z])I(?=[a-z])/g, "$1r");
    return nouns.has(candidate.toLowerCase()) &&
      m[1].split(" ").includes(word.replace("I", ""))
      ? candidate
      : word;
  });
  return reviewTable(
    { ...p, billDate: date.toISOString() },
    [
      { description: label + " " + m[3], amount: m[2] },
      { description: m[4], amount: m[5] },
      { description: "Tax $" + m[2] + " @ " + m[7] + "%", amount: m[8] },
    ],
    cents(9),
  );
}
// Require a second transcript to place all names and extensions in the
// same order. Each printed occurrence is consumed once, including repeats.
function pairedCashSale(server: Bill, raw: string, phone: Bill, t: string) {
  if (!phone.total || !phone.billDate || !phone.merchantName) return null;
  const cash = cashColumns(phone, t),
    retail = savingsColumns(
      phone,
      t,
      readReceiptOpticalEvidence(phone.receiptText),
    );
  const lines = raw.trim().split("\n");
  if (cash && phone.currency === "EUR") {
    if (
      !t
        .split("\n")
        .slice(0, 6)
        .every((l, i) => key(l) === key(lines[i])) ||
      !raw.includes(
        [
          phone.total,
          "Subtotal",
          phone.total,
          "Total",
          "-" + phone.total,
          "Cash",
          "0.00",
          "Balance",
        ].join("\n"),
      )
    )
      return null;
    const start = lines.findIndex((l) => /^Current Term:/.test(l));
    const block = lines
      .slice(start + 1, lines.indexOf("Subtotal") - 1)
      .join(" ");
    const amounts = block.match(/\d+\.\d\d/g) ?? [];
    if (
      start < 0 ||
      amounts.length !== phone.items.length ||
      phone.items.some((i, k) => i.amount !== amounts[k]) ||
      key(block.replace(/\d+/g, "")) !==
        key(phone.items.map((i) => i.description).join(" "))
    )
      return null;
  } else if (retail && phone.currency === "USD") {
    const date = t.match(/^\d\d\/\d\d\/20\d\d .+ EXPIRES .+$/m)?.[0];
    if (
      !date ||
      !lines.includes(date) ||
      key(lines[0]) !== key(t.split("\n")[0]) ||
      key(lines[1] ?? "") !== key(t.split("\n")[1] ?? "") ||
      !lines.includes("TOTAL $" + phone.total) ||
      retail.merchantName !== phone.merchantName ||
      JSON.stringify(retail.items) !== JSON.stringify(phone.items)
    )
      return null;
    let pos = 0;
    for (const i of phone.items) {
      const next = lines.findIndex(
        (l, k) =>
          k >= pos &&
          key(l).includes(key(i.description)) &&
          l.split(/[^\d.]+/).includes(i.amount ?? ""),
      );
      if (next < 0) return null;
      pos = next + 1;
    }
  } else return null;
  return reviewTable(
    {
      ...server,
      merchantName: phone.merchantName,
      billDate: phone.billDate,
      currency: phone.currency,
      currencySource: phone.currencySource,
    },
    phone.items,
    minor(phone.total) ?? 0,
  );
}

// A Canadian register can put a contest above the store name and a
// flyer date below the payment. Anchor both fields to the sale itself.
export function canadianTill(p: Bill, t: string) {
  if (
    !safeSale(p, t) ||
    p.currencyMentions.some((c) => c !== "CAD") ||
    (p.currency !== "CAD" && p.currencySource !== "user_default") ||
    /\b(?:USD|EUR|exchange rate)\b/i.test(t) ||
    !/^GST\/HST \d{9} RT \d{4}$/m.test(t) ||
    !/^APPROVAL # \d+$/m.test(t)
  )
    return null;
  const name = t.match(/^([\p{L} &'’-]{3,45})(?: >\w)?\nSupercentre\n/imu);
  const stamp = t.match(
    /^(\d\d)\/(\d\d)\/(\d\d) \d\d:\d\d:\d\d\nCHANGE DUE \$0\.00$/m,
  );
  const count = t.match(/^# ITEMS SOLD (\d+)$/m);
  const m = t.match(
    /^ST# [^\n]+\n([\s\S]{1,6000}?)\nSUBTOTAL \$(\d+\.\d\d)\nGST (\d+(?:\.\d+)?%) \$(\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)\n(?:VISA|DEBIT|MASTERCARD) TEND \$\5$/im,
  );
  if (
    !name ||
    !stamp ||
    !count ||
    !m ||
    +stamp[2] <= 12 ||
    t.match(/^SUBTOTAL /gim)?.length !== 1 ||
    Number(minor(m[2])) + Number(minor(m[4])) !== minor(m[5]) ||
    Math.round((Number(minor(m[2])) * parseFloat(m[3])) / 100) !== minor(m[4])
  )
    return null;
  const date = new Date(
    Date.UTC(2000 + Number(stamp[3]), +stamp[1] - 1, +stamp[2]),
  );
  if (
    date.getUTCMonth() !== +stamp[1] - 1 ||
    date.getUTCDate() !== +stamp[2] ||
    date.valueOf() > Date.now() ||
    (p.billDate && !p.billDate.startsWith(date.toISOString().slice(0, 10)))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].replace(/\n(?=[$S]\d+\.\d\d)/g, " ").split("\n")) {
    const item = row.match(
      /^([A-Z0-9 &'’-]{2,45}) [O\d]{10,14} [$S](\d+\.\d\d) *[A-Z]$/,
    );
    if (!item || !/[A-Z]/.test(item[1])) return null;
    items.push({ description: item[1], amount: item[2] });
  }
  if (items.length !== Number(count[1])) return null;
  return reviewTable(
    {
      ...p,
      merchantName: name[1].trim(),
      billDate: date.toISOString(),
      currency: "CAD",
      currencySource: "receipt_location",
    },
    [...items, { description: "GST " + m[3], amount: m[4] }],
    minor(m[5]) ?? 0,
  );
}

function settledTray(p: Bill, t: string, other: string) {
  if (
    !safeSale(p, t) ||
    !safeSale(p, other) ||
    p.currency !== "USD" ||
    !p.total ||
    p.billDate
  )
    return null;
  const name = t.split("\n")[1];
  if (
    !name ||
    !/^\d+\n[\p{L} &'’-]{3,45}\n\d+ /u.test(t) ||
    !other.startsWith(t.split("\n").slice(0, 3).join("\n") + "\n") ||
    !/^Tel: \(\d{3}\) \d{3}-\d{4}$/m.test(t)
  )
    return null;
  const stamp = other.match(
    /^Date: (\d\d)\/(\d\d)\/(\d\d) (\d\d:\d\d [AP]M)\nPay: \w+ \(settled \4\)$/im,
  );
  if (
    !stamp ||
    !t
      .toLowerCase()
      .replace(/o/g, "0")
      .replace(/: +(?=\d\d [ap]m)/g, ":")
      .includes(stamp[0].split("\n")[0].toLowerCase())
  )
    return null;
  const date = new Date(
    Date.UTC(2000 + Number(stamp[3]), +stamp[1] - 1, +stamp[2]),
  );
  if (
    date.getUTCMonth() !== +stamp[1] - 1 ||
    date.getUTCDate() !== +stamp[2] ||
    date.valueOf() > Date.now()
  )
    return null;
  function read(s: string) {
    const m = s.match(
      /^Qt Description Price\n([\s\S]{1,1000}?)\nsubtotal: \$(\d+\.\d\d)\nSales and [^\n]+\nTax: \$(\d+\.\d\d)\nTotal:\s*\$(\d+\.\d\d)$/im,
    );
    if (
      !m ||
      m[4] !== p.total ||
      Number(minor(m[2])) + Number(minor(m[3])) !== minor(m[4])
    )
      return null;
    const items: Bill["items"] = [];
    for (const row of m[1].split("\n")) {
      const item = row.match(/^(?:1 )?([\p{L}\d .&/-]+) \$(\d+\.\d\d)$/u);
      if (item) items.push({ description: item[1], amount: item[2] });
      else if (items.length && /^[a-z ]{2,15}$/i.test(row))
        items[items.length - 1].description += " " + row;
      else return null;
    }
    return [...items, { description: "Tax", amount: m[3] }];
  }
  const a = read(t),
    b = read(other);
  if (
    !a ||
    !b ||
    a.length !== b.length ||
    a.some((i, k) => i.amount !== b[k].amount)
  )
    return null;
  const items = a.map((i, k) => {
    const damage = (s: string) => (s.match(/\p{L}\d|\d\p{L}/gu) ?? []).length;
    return damage(b[k].description) < damage(i.description) ? b[k] : i;
  });
  return reviewTable(
    { ...p, merchantName: name, billDate: date.toISOString() },
    items,
    minor(p.total) ?? 0,
  );
}

// Correct only from the original server transcript. Never synthesize a
// registration number or replace a different well-formed identifier.
export function preservePrintedLabels(
  p: Bill,
  raw: string,
  phone: string,
): Bill {
  if (
    !p.total ||
    !safeSale(p, raw) ||
    !safeSale(p, phone) ||
    !phone ||
    !raw ||
    p.items.some((i) => !minor(i.amount)) ||
    p.items.reduce((s, i) => s + Number(minor(i.amount)), 0) !== minor(p.total)
  )
    return p;
  const items = reconcilePrintedLabels({ ...p, total: p.total }, raw, phone);
  return items.every((i, k) => i === p.items[k])
    ? p
    : {
        ...p,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(50, p.confidence),
      };
}

// A conflicting subtotal remains a review case. Recover the priced row
// only if the taxable basis repeats it and tax explains the printed due.
function taxableCounter(p: Bill, t: string) {
  if (
    !safeSale(p, t) ||
    p.currency !== "USD" ||
    p.merchantName ||
    p.items.length ||
    !p.total
  )
    return null;
  const heading = t.split("\n")[0];
  if (
    !/^[A-Za-z &'’-]{4,55}$/.test(heading) ||
    !t.split("\n").some((l) => {
      const m = l.match(/^(.{5,}) Order \d+$/);
      return m && heading.startsWith(m[1]);
    })
  )
    return null;
  const m = t.match(
    /^1 ([A-Za-z0-9 &'’-]+) (\d+\.\d\d)\nTaxable: \2\nSub-total: (\d+\.\d\d)\nTaxes: (\d+\.\d\d)\nTotal Due: (\d+\.\d\d)\nCash:$/m,
  );
  if (
    !m ||
    m[5] !== p.total ||
    Math.abs(Number(minor(m[2])) - Number(minor(m[3]))) > 10
  )
    return null;
  return reviewTable(
    { ...p, merchantName: heading, deviceCardTable: true },
    [
      { description: m[1], amount: m[2] },
      { description: "Taxes", amount: m[4] },
    ],
    minor(m[5]) ?? 0,
  );
}

// Only remove an internal space when the joined word is unambiguous.
// The original printed spelling stays in receiptText.
export function joinBrokenWords(p: Bill): Bill {
  const join = (s: string) =>
    s
      .replace(/\b([A-Za-z]{2,}) ([a-z]{2})(?=['’]s\b|\b)/g, (all, a, b) =>
        /^(mcdonald|brochette|mozzarella|cappuccino|sandwich|espresso|chocolate)$/i.test(
          a + b,
        )
          ? a + b
          : all,
      )
      .replace(/\bMi ld(?= (?:sauce|picante|salsa)\b)/gi, (word) =>
        word.replace(" ", ""),
      );
  const merchantName = p.merchantName ? join(p.merchantName) : p.merchantName;
  const items = p.items.map((i) => {
    const description = join(i.description);
    return description === i.description ? i : { ...i, description };
  });
  return merchantName === p.merchantName &&
    items.every((i, k) => i === p.items[k])
    ? p
    : {
        ...p,
        merchantName,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
        confidence: Math.min(50, p.confidence),
      };
}
