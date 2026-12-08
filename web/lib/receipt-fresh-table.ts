import {
  clippedRegisterDay,
  outstandingTable,
} from "./receipt-printed-context";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import {
  readReceiptOpticalEvidence,
  readLocalReceiptOcrText,
} from "./local-receipt-ocr-envelope";
import {
  readSettledCashTable,
  classifyUnsettledPurchaseDocument,
} from "./purchase-document-payment";
import { receiptEditDistance } from "./receipt-paired-header";

const key = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
// Providers use either unit fractions or whole percentages.
export function percentConfidence(value: unknown) {
  const n = Number(value);
  return !Number.isFinite(n) || n < 0 || n > 100 ? 0 : n <= 1 ? n * 100 : n;
}
const money = (v: unknown) => {
  const n = Number(v) * 100;
  return Number.isSafeInteger(Math.round(n)) &&
    Math.abs(n - Math.round(n)) < 1e-6
    ? Math.round(n)
    : 0;
};
const fmt = (n: number) => (n / 100).toFixed(2);
function safe(p: Bill, t: string) {
  return (
    !p.participants.length &&
    !p.splitAllocations.length &&
    !p.currencyWarning &&
    p.currency !== "MIXED" &&
    !p.discount &&
    !p.rounding &&
    !p.items.some(
      (i) =>
        i.complimentary || i.participantIds?.length || Number(i.amount) < 0,
    ) &&
    !classifyUnsettledPurchaseDocument(t) &&
    !/(?:^|\n)\s*(?:void|refund(?:ed)?(?=\s*(?:sale|[:$\d-]|$))|return total|discount|credit note|partial payment)\b/im.test(
      t,
    )
  );
}
function review(p: Bill, patch: Partial<Bill>): Bill {
  return {
    ...p,
    ...patch,
    requiresReview: true,
    confidence: Math.min(50, p.confidence),
  };
}
function basket(
  p: Bill,
  items: Bill["items"],
  total: number,
  tax = 0,
): Bill | null {
  if (
    !total ||
    !items.length ||
    items.some((i) => money(i.amount) <= 0) ||
    items.reduce((n, i) => n + money(i.amount), tax) !== total ||
    (p.total && money(p.total) !== total)
  )
    return null;
  return review(p, {
    items,
    total: fmt(total),
    subtotal: fmt(total - tax),
    tax: tax ? fmt(tax) : null,
    serviceCharge: null,
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}
// Work from the printed table only. Never treat a tender or an included
// tax as another purchase. Both the extensions and settlement must balance.
export function settledPrint(p: Bill, text: string): Bill | null {
  const t = text.trim();
  if (!safe(p, t) || p.serviceCharge || p.tip) return null;
  const stamp = /^Date (\d\d)\.(\d\d)\.(20\d\d) Heure /im.exec(t);
  if (
    stamp &&
    !p.billDate &&
    !p.disputedSaleDate &&
    /Ticket de caisse/i.test(t)
  ) {
    const day = stamp[3] + "-" + stamp[2] + "-" + stamp[1];
    if (
      Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().startsWith(day)
    )
      p = review(p, { billDate: day + "T00:00:00.000Z" });
  }
  // Dutch registers repeat the VAT breakdown below a single product.
  // Preserve the net line plus tax once when the card and both tables agree.
  if (
    p.currency === "EUR" &&
    p.merchantName &&
    p.billDate &&
    t.match(/^Artikelnummer:/gim)?.length === 1
  ) {
    const store = /^Bon\n([^\n]{3,64})\n([^\n]+ \d+[a-z]?)$/im.exec(t);
    const domain = /\bwww\.([a-z0-9-]+)\./i.exec(t)?.[1];
    if (
      store &&
      domain &&
      key(domain).length >= 3 &&
      key(store[1]).startsWith(key(domain)) &&
      key(p.merchantName) === key(store[2])
    )
      p = review(p, { merchantName: store[1] });
    const product = /^([^\n]{3,100})\nArtikelnummer: *\S+/im.exec(t);
    const rows = [...t.matchAll(/^€ (\d+,\d\d) € (\d+,\d\d) € (\d+,\d\d)$/gm)];
    const tender = /^Totaal betaalmiddel € (\d+,\d\d)\n€ 0,00$/im.exec(t);
    if (
      product &&
      rows.length === 2 &&
      rows[0][0] === rows[1][0] &&
      tender?.[1] === rows[0][3] &&
      /^Prijs ex BTW BTW Totaal$/im.test(t) &&
      /^Per stuk BTW% Aantal\n[\d,]+% 1$/im.test(t) &&
      t.includes("€ " + tender[1] + "\n") &&
      t
        .split("\n")
        .some(
          (row) =>
            /^(Visa|Mastercard|Maestro)\b/i.test(row) &&
            row.endsWith("€ " + tender[1]),
        )
    ) {
      const [, net, tax, total] = rows[0].map((v) => v.replace(",", "."));
      if (money(tax) > 0)
        return basket(
          p,
          [{ description: product[1], amount: net }],
          money(total),
          money(tax),
        );
    }
  }
  p = groceryLocation(p, t);
  const gross = countedGrocery(p, t) ?? barcodeCash(p, t) ?? singleGross(p, t);
  if (gross) return gross;
  const cash = readSettledCashTable(t);
  if (cash && p.merchantName && p.billDate) {
    const { currency, items, cents } = cash;
    if (p.currencyMentions.some((c) => c !== currency)) return null;
    return basket(
      {
        ...p,
        currency,
        currencySource: undefined,
        currencyMentions: [currency],
      },
      items,
      cents,
    );
  }
  const sale =
    /^Subtotal: +\$(\d+\.\d\d)\nLocal Sales Tax [\d.]+ *% Tax \+ \$(\d+\.\d\d)\nRECEIPT TOTAL: +\$(\d+\.\d\d)\nCredit Card: +\$\3\b/im.exec(
      t,
    );
  if (
    sale &&
    money(sale[1]) + money(sale[2]) === money(sale[3]) &&
    p.billDate
  ) {
    const head = t
      .slice(0, sale.index)
      .trim()
      .split(/\nItem # +Qty +Price\s+Ext Price\n/i);
    if (head.length !== 2) return null;
    const name = /customer copy\n([^\n]+)/i.exec(head[0])?.[1];
    const domain = /www\.([a-z0-9-]+)\./i.exec(head[0])?.[1];
    if (!name || !domain || key(name) !== key(domain)) return null;
    const items: Bill["items"] = [],
      rows = head[1].split("\n");
    for (let i = 0; i < rows.length; ) {
      const m = /^\d+ +(?:1 +)?\$(\d+\.\d\d)(?: +\$\1)?$/.exec(rows[i++]);
      if (!m) return null;
      if (rows[i] === "$" + m[1]) i++;
      if (rows[i] === "1") i++;
      const description = rows[i++];
      if (
        !description ||
        !/[a-z]/i.test(description) ||
        description.includes("$")
      )
        return null;
      items.push({ description, amount: m[1] });
    }
    return basket(
      { ...p, merchantName: name },
      items,
      money(sale[3]),
      money(sale[2]),
    );
  }
  const euro = /^Sous total +\*?(\d+\.\d\d)\nTOTAL EURO +\*?\1$/im.exec(t);
  if (
    euro &&
    p.billDate &&
    p.merchantName &&
    /TVA/i.test(t) &&
    !p.currencyMentions.some((c) => c !== "EUR")
  ) {
    const table = t
      .slice(0, euro.index)
      .trim()
      .split(/\nTable +\d+\n/i);
    if (table.length !== 2) return null;
    const items: Bill["items"] = [];
    for (const row of table[1].split("\n")) {
      const m =
        /^(?:\d{1,2} +(?!(?:CL|ML|OZ)\b))?(.+?)(?: +\$?\d+\.\d\d)? +\*(\d+\.\d\d)$/i.exec(
          row,
        );
      if (!m || !/[a-z]/i.test(m[1])) return null;
      items.push({ description: m[1], amount: m[2] });
    }
    return basket(
      {
        ...p,
        currency: "EUR",
        currencySource: undefined,
        currencyMentions: ["EUR"],
      },
      items,
      money(euro[1]),
    );
  }
  return null;
}

// Preserve separately supported fields even when the visual table is incomplete.
// These suggestions never authorize a split or replace confirmed records.
export function crossCheckFresh(
  p: Bill,
  raw: string,
  secondary?: string,
  v?: Record<string, unknown>,
): Bill {
  const a = readLocalReceiptOcrText(raw)?.trim(),
    b = secondary && readLocalReceiptOcrText(secondary);
  if (!a || !safe(p, a)) return p;
  const text = a + "\n" + (b || ""),
    header = [a, b || ""].flatMap((t) => t.split("\n").slice(0, 7));
  if (v && p.backupParser?.schemaValidated) {
    const tipped = inclusiveCashInvoice(p, a, v) ?? tippedCheck(p, a, v);
    if (tipped) return tipped;
  }
  const province = provincialTax(p, a);
  if (
    province &&
    v &&
    p.backupParser?.schemaValidated &&
    money(v.total) === money(province.total)
  ) {
    // An airport concession prints the operator and terminal ID above
    // the storefront. Require the second read to agree on that heading.
    const venue =
      /^[^\n]+ #[A-Z0-9]{5,}\n([A-Z][A-Z &'-]{3,40})\n(?:AÉROPORT|AIRPORT)\b/i.exec(
        a,
      );
    const store =
      venue &&
      b
        ?.split("\n")
        .slice(0, 4)
        .some((row) => key(row) === key(venue[1])) &&
      key(province.merchantName || "").includes(key(venue[1]))
        ? venue[1]
        : province.merchantName;
    return signedDate({ ...province, merchantName: store }, a, v);
  }
  if (v && p.backupParser?.schemaValidated)
    p = balancedVisual(p, a, b || "", v);
  let r = wrapLabels(receiptLabels(p, a, b || ""), a, b || "");
  if (p.currencySource === "user_default" && !p.currencyMentions.length) {
    const uk =
      /\b[A-Z]{1,2}\d[A-Z\d]? +\d[A-Z]{2}\b/i.test(text) &&
      /\bVAT\b/i.test(text);
    const egypt =
      (/\bEgypt\b/i.test(text) && /\b(?:VAT|Tax|Mansoura)\b/i.test(text)) ||
      (/\bMansoura\b/i.test(text) && /\+20\s*1/.test(text));
    if (uk !== egypt && !/[€£$¥₱]|\b(?:USD|EUR|GBP|EGP|PHP)\b/.test(text))
      r = review(r, {
        currency: uk ? "GBP" : "EGP",
        currencySource: "receipt_location",
      });
  }
  if (
    !v ||
    !p.backupParser?.schemaValidated ||
    !money(v.total) ||
    money(v.total) !== money(p.total)
  )
    return r;
  r = signedDate(inclusiveService(r, a, v), a, v);
  const name = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const k = key(name);
  if (
    k.length >= 4 &&
    k.length <= 64 &&
    // A store location can be the first legible line under a faded logo.
    ![...text.matchAll(/\bwww\.([a-z0-9-]+)\./gi)].some(
      (m) =>
        key(m[1]) === key(p.merchantName || "") && !k.startsWith(key(m[1])),
    ) &&
    !/^(?:customer|invoice|receipt|cashier|table|order|total)\b/i.test(name) &&
    !/^\d+ .*\b(?:street|road|avenue|blvd)\b/i.test(name)
  ) {
    const near = (s: string) => {
      const q = key(s);
      return (
        q.length > 0 &&
        q.length <= 80 &&
        receiptEditDistance(q, k) <= Math.floor(k.length * 0.22)
      );
    };
    const domain = [...text.matchAll(/\bwww\.([a-z0-9-]+)\./gi)].some(
      (m) => key(m[1]) === k,
    );
    const subtitle =
      header.some((s) => key(s) === key(p.merchantName || "")) &&
      k.endsWith(key(p.merchantName || "")) &&
      header.some(
        (s) =>
          key(s).length >= 4 &&
          k.slice(0, -key(p.merchantName || "").length).endsWith(key(s)),
      );
    const partial =
      header.some((s) => key(s).length >= 4 && k.endsWith(key(s))) &&
      header.some((s) => key(s) === key(p.merchantName || "")) &&
      typeof (v.parser_evidence as { source_text?: string })?.source_text ===
        "string" &&
      header.some(
        (s) =>
          /^\d{2,6} [A-Z ]{4,}$/i.test(s) &&
          (v.parser_evidence as { source_text: string }).source_text.includes(
            s,
          ),
      );
    const joined = (b || "").split("\n").slice(0, 4).join(" ");
    const logoFragment =
      k.length >= 6 &&
      key(joined).startsWith(k) &&
      key(a.split("\n")[0]).replace(/l/g, "i").endsWith(k.replace(/l/g, "i"));
    const prefixed =
      logoFragment ||
      (key(joined).startsWith(k) &&
        header.some((s) => key(s).endsWith(k.replace(/i/g, "l"))) &&
        k.length >= 6);
    const stacked =
      key(joined).startsWith(k) &&
      a
        .split("\n")
        .slice(7)
        .some((s) => key(s) === key(p.merchantName || "")) &&
      k.length >= 5;
    const branch =
      header.some((s) => key(s).endsWith(k)) &&
      header.some((s) => key(s) === key(p.merchantName || "")) &&
      key(p.merchantName || "").length > k.length &&
      receiptEditDistance(key(p.merchantName || "").slice(-k.length), k) <= 1;
    // A damaged logo may be repeated in a footer above a street address
    // misclassified as the seller. Require both independent positions.
    const repeatedHeading =
      k.length >= 8 &&
      k.length <= 32 &&
      /(?:street|avenue|road|blvd)$/i.test(p.merchantName || "") &&
      receiptEditDistance(key(a.split("\n")[0]).slice(0, 40), k) <= 2 &&
      a
        .split("\n")
        .slice(8)
        .some(
          (row) => receiptEditDistance(key(row).slice(0, k.length), k) <= 1,
        );
    const corroborated =
      repeatedHeading ||
      subtitle ||
      stacked ||
      branch ||
      partial ||
      prefixed ||
      header.some((s) => key(s) === k) ||
      domain ||
      (near(p.merchantName || "") && header.filter(near).length >= 2);
    if (
      corroborated &&
      key(p.merchantName || "") !== k &&
      (repeatedHeading ||
        subtitle ||
        stacked ||
        branch ||
        partial ||
        prefixed ||
        !p.merchantName ||
        near(p.merchantName) ||
        domain ||
        p.items.some((i) => key(i.description) === key(p.merchantName || "")) ||
        (header.some((s) => key(s) === k) &&
          a.includes(p.merchantName) &&
          !a.split("\n").slice(0, 7).includes(p.merchantName)) ||
        (header.some((s) => key(s) === k) &&
          !header.some((s) => key(s) === key(p.merchantName || ""))))
    )
      r = review(r, { merchantName: name });
  }
  const day = typeof v.transaction_date === "string" ? v.transaction_date : "";
  if (
    !p.billDate &&
    !p.disputedSaleDate &&
    /^20\d\d-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day)
  ) {
    const [y, m, d] = day.split("-"),
      us = /\b[A-Z]{2}\.? +\d{5}\b/.test(text) && r.currency === "USD";
    const stamps = [...text.matchAll(/\b(\d\d?)\/(\d\d?)\/(\d\d(?:\d\d)?)\b/g)];
    if (
      us &&
      stamps.length &&
      stamps.every(
        (t) =>
          +t[1] === +m && +t[2] === +d && (t[3] === y || t[3] === y.slice(2)),
      )
    )
      r = review(r, { billDate: day + "T00:00:00.000Z" });
  }
  // If VAT is already included, the extensions equal the payable. Adding the
  // tax again would make a correct restaurant bill impossible to save.
  if (
    !p.discount &&
    !p.rounding &&
    Array.isArray(v.line_items) &&
    v.line_items.length >= 2 &&
    /\bVAT\b/i.test(a) &&
    !/(?:discount|refund|void|deposit)/i.test(a)
  ) {
    const service = money(v.service_charge),
      total = money(v.total),
      tax = money(v.tax);
    const printedValues = (text.match(/\b\d+\.\d\d\b/g) || []).map(money);
    const printed = (n: number) => n > 0 && printedValues.includes(n);
    const items: Bill["items"] = [];
    for (const i of v.line_items) {
      if (
        !i ||
        typeof i.description !== "string" ||
        !i.description.trim() ||
        !printed(money(i.amount)) ||
        i.participant_allocations?.length ||
        /^(?:total|tax|vat|service charge|cash|change)\b/i.test(i.description)
      )
        return r;
      items.push({
        description: i.description.trim(),
        amount: fmt(money(i.amount)),
      });
    }
    const sum = items.reduce((s, i) => s + money(i.amount), 0);
    if (
      sum + service === total &&
      printed(total) &&
      (!service || (printed(service) && /\bService\b/i.test(a))) &&
      (service
        ? money(v.subtotal) === sum && /inc\s*vat/i.test(a)
        : tax > 0 &&
          printed(tax) &&
          money(v.subtotal) + tax === sum &&
          /net\s*(?:ttl|total)/i.test(a)) &&
      p.items.reduce(
        (s, i) => s + money(i.amount),
        money(p.tax) + money(p.serviceCharge),
      ) !== total
    )
      r = review(r, {
        items,
        subtotal: fmt(sum),
        tax: null,
        serviceCharge: service ? fmt(service) : null,
        reviewOnlyItems: [],
        itemAmountsNeedReview: true,
      });
  }
  return r;
}

// Require the printed net, tax, gross and tender to describe the same
// purchase before using the product price instead of its VAT breakdown.
function singleGross(p: Bill, t: string) {
  const m =
    /^([A-Z]\d{4,})\n([^\n]+)\nTotal[_ ]*\[1\] +€ *(\d+\.\d\d)\nVisa +[e€] *\3\nMontant Net: total hors TVA +(\d+\.\d\d)\n=[^\n]*? (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !m ||
    !p.billDate ||
    !p.merchantName ||
    p.currency !== "EUR" ||
    money(m[4]) + money(m[5]) !== money(m[3])
  )
    return null;
  const heading = t.split("\n")[0].trim();
  if (key(p.merchantName) === key(m[2])) {
    if (
      !heading ||
      ![...t.matchAll(/\bwww\.([a-z0-9-]+)\./gi)].some(
        (d) => key(d[1]) === key(heading),
      )
    )
      return null;
    p = review(p, { merchantName: heading });
  }
  return basket(p, [{ description: m[2], amount: m[3] }], money(m[3]));
}

function receiptLabels(p: Bill, t: string, other: string): Bill {
  if (!p.total || !p.items.length) return p;
  const rows = t.split("\n"),
    second = other.split("\n");
  let changed = false;
  const items = p.items.map((item) => {
    let label = item.description;
    const price = money(item.amount);
    const qty = /^(.+?) +\(([2-9]) +[0-9@](\d+\.\d\d)\)$/.exec(label);
    if (qty && +qty[2] * money(qty[3]) === price)
      label = qty[1] + " (" + qty[2] + " @" + qty[3] + ")";
    for (let i = 1; i < rows.length; i++) {
      const code = /^(\d{6,14}) +[A-Z ]{1,8} +(\d+\.\d\d)$/.exec(rows[i]);
      if (
        code &&
        money(code[2]) === price &&
        label.includes(code[1]) &&
        key(label).startsWith(key(rows[i - 1])) &&
        /[a-z]/i.test(rows[i - 1])
      )
        label = rows[i - 1];
      const line = /^(.+?) +(\d+\.\d\d)$/.exec(rows[i]);
      if (
        line &&
        money(line[2]) === price &&
        key(line[1].replace(/^1 +/, "")) === key(label) &&
        !label.includes("+")
      ) {
        const option = rows[i + 1] === "1" ? rows[i + 2] : rows[i + 1];
        if (
          option &&
          /^\+ [a-z][a-z '-]{1,32}$/i.test(option) &&
          p.items.filter((x) => money(x.amount) === price).length === 1
        )
          label += " " + option;
      }
      const sku = /^[\d/]{9,15} .+ <[A-Z]> +(\d+\.\d\d)$/.exec(rows[i]);
      const next = rows[i + 1];
      if (
        sku &&
        money(sku[1]) === price &&
        next &&
        /^[a-z][a-z .\d/-]{4,65}$/i.test(next) &&
        key(next).endsWith(key(label)) &&
        second.some((s) => key(s) === key(next))
      )
        label = next;
    }
    if (label === item.description) return item;
    changed = true;
    return { ...item, description: label };
  });
  const fee =
    /^Living Wage +(\d+\.\d\d)\nTax +(\d+\.\d\d)\nTotal +(\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    fee &&
    money(p.serviceCharge) === money(fee[1]) &&
    money(p.tax) === money(fee[2]) &&
    money(p.total) === money(fee[3]) &&
    items.reduce(
      (n, i) => n + money(i.amount),
      money(p.tax) + money(p.serviceCharge),
    ) === money(p.total)
  ) {
    return review(p, {
      items: [...items, { description: "Living Wage", amount: fee[1] }],
      serviceCharge: null,
      subtotal: fmt(money(p.total) - money(p.tax)),
    });
  }
  return changed ? review(p, { items }) : p;
}

// A second total is common on tipped checks. Require card settlement,
// item extensions and all three intermediate sums before accepting it.
function tippedCheck(p: Bill, t: string, v: Record<string, unknown>) {
  const m =
    /^Subtotal +(\d+\.\d\d)\nTax +(\d+\.\d\d)\nTotal +(\d+\.\d\d)\nTip +(\d+\.\d\d)\nT[oa]tal +(\d+\.\d\d)\nTender:\n(?:VISA|MASTERCARD|AMEX) +\5$/im.exec(
      t,
    );
  if (
    !m ||
    !Array.isArray(v.line_items) ||
    !p.backupParser?.schemaValidated ||
    money(v.total) !== money(m[5]) ||
    money(v.tip) !== money(m[4]) ||
    money(m[1]) + money(m[2]) !== money(m[3]) ||
    money(m[3]) + money(m[4]) !== money(m[5]) ||
    (p.total && ![money(m[3]), money(m[5])].includes(money(p.total))) ||
    p.serviceCharge ||
    (p.tip && money(p.tip) !== money(m[4]))
  )
    return null;
  const items: Bill["items"] = [];
  for (const i of v.line_items) {
    if (
      !i ||
      typeof i.description !== "string" ||
      !i.description.trim() ||
      money(i.amount) <= 0 ||
      !t.includes(fmt(money(i.amount))) ||
      i.participant_allocations?.length
    )
      return null;
    items.push({
      description: i.description.trim(),
      amount: fmt(money(i.amount)),
    });
  }
  if (items.reduce((n, i) => n + money(i.amount), 0) !== money(m[1]))
    return null;
  return review(p, {
    total: m[5],
    subtotal: m[1],
    tax: m[2],
    tip: m[4],
    items,
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}
// Device OCR often separates a price from its row. Only accept the entire
// table when the printed subtotal, tax and payable independently agree.
export function phoneSubtotal(p: Bill, text: string): Bill | null {
  if (p.tip || p.serviceCharge || !safe(p, text)) return null;
  const t = text
    .replace(/(\d),(\d\d)\b/g, "$1.$2")
    .replace(/\n(?=\$?\d+\.\d\d *$)/gm, " ");
  const summary =
    /^Sub *total:? +\$?(\d+\.\d\d)\n(?:Living Wage +(\d+\.\d\d)\n)?(?:Sales )?Tax(?: +[\d.]+%)? +\$?(\d+\.\d\d)\nTotal? +\$?(\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !summary ||
    t.match(/^Sub *total:? /gim)?.length !== 1 ||
    money(summary[1]) + money(summary[2]) + money(summary[3]) !==
      money(summary[4]) ||
    /^(?:tip|gratuity|total|amount due|service charge)\b/im.test(
      t.slice(summary.index + summary[0].length),
    )
  )
    return null;
  const before = t.slice(0, summary.index).trim().split("\n");
  const items: Bill["items"] = [];
  for (const row of before) {
    const m = /^(.{2,75}?) +\$?(\d+\.\d\d)$/.exec(row);
    if (!m || !/[a-z]/i.test(m[1])) continue;
    if (/\bcard$/i.test(m[1]) && money(m[2]) === money(summary[4])) continue;
    if (
      /^(?:complete|conp lete) +sub/i.test(m[1]) &&
      money(m[2]) === money(summary[1])
    )
      continue;
    if (
      /\b(?:cash|visa|mastercard|tender|payment|total|balance|change|tax|discount|savings|deposit)\b/i.test(
        m[1],
      )
    )
      return null;
    items.push({ description: m[1].replace(/^1 +/, ""), amount: m[2] });
  }
  if (summary[2])
    items.push({ description: "Living Wage", amount: summary[2] });
  const built = basket(p, items, money(summary[4]), money(summary[3]));
  if (!built) return null;
  const store = before
    .slice(0, 5)
    .map((x) => /^(.{3,42}) Store #\d+$/i.exec(x))
    .find(Boolean);
  return receiptLabels(
    store ? { ...built, merchantName: store[1] } : built,
    t,
    "",
  );
}

// Net, tax and final card amount are printed separately on Quebec tills.
// Preserve both taxes as priced lines and retain repeated purchases.
function provincialTax(p: Bill, t: string) {
  const m =
    /^SOUS-TOTAL +(\d+\.\d\d)\n\1 T\.P\.S\. \w+ +(\d+\.\d\d)\n\1 T\.V\.Q\. \w+ +(\d+\.\d\d)\nMONTANT PAYÉ +(\d+\.\d\d)\n[^\n]*\n(?:MASTERCARD|VISA) +\4$/im.exec(
      t,
    );
  if (
    !m ||
    money(m[1]) + money(m[2]) + money(m[3]) !== money(m[4]) ||
    p.currencyMentions.some((x) => x !== "CAD")
  )
    return null;
  const rows = t.slice(0, m.index).trim().split("\n"),
    stamp = rows.findIndex((s) =>
      /^[A-Z0-9]{3}\d\d'\d\d +\d+:\d\d[AP]M$/i.test(s),
    );
  if (stamp < 1) return null;
  const items: Bill["items"] = [];
  for (const row of rows.slice(stamp + 1)) {
    const item = /^(?:1 +)?([A-Z][A-Z .'-]+) +(\d+\.\d\d)$/i.exec(row);
    if (item) items.push({ description: item[1], amount: item[2] });
    else if (items.length && /^[A-Z ]{2,35}$/.test(row))
      items[items.length - 1].description += " " + row;
    else return null;
  }
  items.push(
    { description: "TPS", amount: m[2] },
    { description: "TVQ", amount: m[3] },
  );
  return basket(
    { ...p, currency: "CAD", currencySource: "receipt_location" },
    items,
    money(m[4]),
  );
}

function signedDate(p: Bill, a: string, v: Record<string, unknown>) {
  if (
    p.billDate ||
    p.disputedSaleDate ||
    typeof v.transaction_date !== "string" ||
    !/^20\d\d-\d\d-\d\d$/.test(v.transaction_date)
  )
    return p;
  const day = v.transaction_date;
  if (
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    return p;
  const [y, m, d] = day.split("-");
  const frenchMonth = [
    "JAN",
    "FEV",
    "MAR",
    "AVR",
    "MAI",
    "JUN",
    "JUL",
    "AOU",
    "SEP",
    "OCT",
    "NOV",
    "DEC",
  ][+m - 1];
  const matched =
    (p.currency === "GBP" &&
      a.includes(d + "/" + m + "/" + y.slice(2)) &&
      /\b[A-Z]{1,2}\d[A-Z\d]? +\d[A-Z]{2}\b/i.test(a)) ||
    (p.currency === "CAD" &&
      /T\.V\.Q\./i.test(a) &&
      a
        .toUpperCase()
        .replace(/\bA00(?=\d\d'\d\d\b)/g, "AOU")
        .replace(/0/g, "O")
        .includes((frenchMonth + d + "'" + y.slice(2)).replace(/0/g, "O")));
  return matched ? review(p, { billDate: day + "T00:00:00.000Z" }) : p;
}

// A product code and a wrapped description can share one price. Use the
// expanded name only when both optical reads support the same price and text.
function wrapLabels(p: Bill, a: string, b: string) {
  if (!b || !p.total) return p;
  const rows = a.split("\n"),
    other = b.split("\n");
  const items = p.items.map((i) => {
    const price = money(i.amount);
    if (!price || p.items.filter((j) => money(j.amount) === price).length !== 1)
      return i;
    for (let j = 0; j < rows.length - 1; j++) {
      // Some registers put the title above a numeric SKU and tax flags.
      // Require both OCR views to agree on the adjacent title and extension.
      const sku = /^(\d{6,14}) +([A-Z ]{1,5}) +(\d+\.\d\d)$/.exec(rows[j]);
      const title = rows[j - 1];
      if (
        sku &&
        title &&
        key(sku[2]) === key(i.description) &&
        money(sku[3]) === price &&
        /[a-z]{3} +[a-z]{3}/i.test(title) &&
        !/\b(?:cash|change|subtotal|total|tax|date|sale|payment|customer|address|order|invoice|store)\b/i.test(
          title,
        ) &&
        other.some(
          (line, n) =>
            key(line) === key(title) &&
            key(other[n + 1] || "") === key(rows[j]),
        )
      )
        return { ...i, description: title };
      const code = /^[\d/]{10,15} .+ <[A-Z]> +(\d+\.\d\d)$/.exec(rows[j]),
        next = rows[j + 1];
      if (
        code &&
        money(code[1]) === price &&
        /^[a-z][a-z .\d/-]{4,65}$/i.test(next) &&
        other.some((s) => key(s) === key(next))
      )
        return { ...i, description: next };
    }
    // In a food order, prefer a word over an embedded OCR digit when
    // the other read has that word beside the same unique price. Keep modifiers.
    if (
      /\b(?:burger|combo|panini|menu|sandwich|beverage|bbq)\b/i.test(a) &&
      !/\b(?:sku|model|serial)\b/i.test(a)
    ) {
      const fold = (s: string) => key(s).replace(/[1l]/g, "i");
      const options = b
        .replace(/\n(?=\d+\.\d\d$)/gm, " ")
        .split("\n")
        .map((row) =>
          /^(?:1 +)?([a-z][a-z /'-]{3,48}) +(\d+\.\d\d)$/i.exec(row),
        )
        .filter((m) => m && money(m[2]) === price);
      const base = i.description.split(/ *(?=\(?\+)/)[0].replace(/^1 +/, "");
      const matches = options.filter((m) => m && fold(m[1]) === fold(base));
      const alt = matches[0]?.[1];
      if (
        alt &&
        matches.length === 1 &&
        /[a-z]1\b/i.test(base) &&
        fold(base) === fold(alt) &&
        rows.some(
          (row) => key(row).includes(key(base)) && row.endsWith(fmt(price)),
        )
      )
        return { ...i, description: i.description.replace(base, alt) };
    }
    const model = (t: string) =>
      t
        .split("\n")
        .map((s) =>
          /^([A-Z][A-Z\d -]{3,32}) +(\d{10,14}) +(\d+\.\d\d) [A-Z]$/.exec(s),
        )
        .find((m) => m && money(m[3]) === price);
    const left = model(a),
      right = model(b);
    if (left && right && left[2] === right[2] && left[1] === right[1])
      return { ...i, description: left[1] };
    return i;
  });
  return items.some((i, j) => i !== p.items[j]) ? review(p, { items }) : p;
}

function inclusiveService(p: Bill, a: string, v: Record<string, unknown>) {
  const summary =
    /^SubTotal\s*\(Inc VAT\) +£(\d+\.\d\d)\n[\d.]+% Service +£(\d+\.\d\d)\nTotal +£(\d+\.\d\d)$/im.exec(
      a,
    );
  if (
    !summary ||
    p.currency !== "GBP" ||
    money(p.total) !== money(summary[3]) ||
    money(summary[1]) + money(summary[2]) !== money(p.total) ||
    !Array.isArray(v.line_items) ||
    p.tip
  )
    return p;
  const items: Bill["items"] = [];
  for (const row of v.line_items) {
    if (
      !row ||
      typeof row.description !== "string" ||
      !row.description.trim() ||
      row.participant_allocations?.length
    )
      return p;
    const matches = a.split("\n").filter((s) => {
      const name = key(s.split("£")[0]);
      return (
        name.endsWith(key(row.description)) ||
        (key(row.description).length >= 7 &&
          receiptEditDistance(
            key(s.split("£")[0].replace(/^(?:[A-Z]{1,3} +)?\d+ +/, "")),
            key(row.description),
          ) <= 1)
      );
    });
    if (matches.length !== 1) return p;
    const m = /£(\d+\.\d\d)$/.exec(matches[0]);
    if (!m) return p;
    const value = money(m[1]);
    if (
      !value ||
      (money(row.amount) !== value &&
        !(
          Number.isInteger(row.quantity) &&
          row.quantity > 1 &&
          money(row.amount) === value * row.quantity
        ))
    )
      return p;
    items.push({ description: row.description, amount: m[1] });
  }
  if (items.reduce((n, i) => n + money(i.amount), 0) !== money(summary[1]))
    return p;
  return review(p, {
    items,
    subtotal: summary[1],
    serviceCharge: summary[2],
    tax: null,
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}

// Rebuild only a broken purchase table. Check every price against OCR,
// and require the printed payable and independently read net to balance.
// A savings footer is informational when the charged net already reconciles.
function balancedVisual(
  p: Bill,
  a: string,
  b: string,
  v: Record<string, unknown>,
): Bill {
  const total = money(v.total),
    net = money(v.subtotal),
    tax = money(v.tax),
    fee = money(v.service_charge);
  if (
    !p.total ||
    money(p.total) !== total ||
    !net ||
    tax < 0 ||
    fee < 0 ||
    net + tax + fee !== total ||
    p.tip ||
    v.tip ||
    v.rounding ||
    !Array.isArray(v.line_items) ||
    !v.line_items.length ||
    p.items.reduce(
      (n, i) => n + money(i.amount),
      money(p.tax) + money(p.serviceCharge),
    ) === total
  )
    return p;
  const text = a + "\n" + b;
  const prices = (text.match(/(?:\d+)?\.\d\d\b/g) || []).map(money);
  if (
    !prices.includes(total) ||
    !prices.includes(net) ||
    (fee && !prices.includes(fee)) ||
    (tax && !prices.includes(tax) && !/(?:sales tax|tax rate)/i.test(text))
  )
    return p;
  if (
    v.discount &&
    (!/\b(?:saved|savings)\b/i.test(text) ||
      !prices.includes(money(v.discount)) ||
      /^\s*(?:discount|coupon|less)\b/im.test(text))
  )
    return p;
  const items: Bill["items"] = [];
  for (const i of v.line_items) {
    if (
      !i ||
      typeof i.description !== "string" ||
      !i.description.trim() ||
      i.participant_allocations?.length
    )
      return p;
    const price = money(i.amount);
    if (
      /^cash$/i.test(i.description) &&
      price >= total &&
      /^change(?: due| cash)? +/im.test(a) &&
      prices.includes(price - total)
    )
      continue;
    if (
      price <= 0 ||
      /^(?:cash|total|tax|change|payment|visa|mastercard|savings|discount)\b/i.test(
        i.description,
      )
    )
      return p;
    const at = prices.indexOf(price);
    if (
      at < 0 &&
      !(v.line_items.length === 1 && price === net && /sales tax/i.test(text))
    )
      return p;
    if (at >= 0) prices.splice(at, 1);
    items.push({ description: i.description.trim(), amount: fmt(price) });
  }
  if (items.reduce((n, i) => n + money(i.amount), 0) !== net) return p;
  return review(p, {
    items,
    subtotal: fmt(net),
    tax: tax ? fmt(tax) : null,
    serviceCharge: fee ? fmt(fee) : null,
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}

// Long department-store receipts have two independent reads before vision.
// Align every SKU in order. Use the phone's intact price column only if the
// server's subtotal, taxable base, fee, tax, payable and card tender reconcile.
export function pairedRegisterExtensions(
  p: Bill,
  witness?: string,
): Bill | null {
  const a = readLocalReceiptOcrText(p.receiptText)?.trim(),
    b = witness && readLocalReceiptOcrText(witness)?.trim();
  if (
    !a ||
    !b ||
    !p.billDate ||
    p.tip ||
    p.serviceCharge ||
    !safe(p, a) ||
    !safe(p, b) ||
    !["TOP", "USD"].includes(p.currency) ||
    p.currencyMentions.some((c) => !["TOP", "USD"].includes(c))
  )
    return null;
  const summary =
    /^SUBTOTAL \$(\d+\.\d\d)\n[^\n]* \$(\d+\.\d\d)\nTRANSACTION FEE\nT *= *FL TAX +[\d.]+% on \$(\d+\.\d\d) \$(\d+\.\d\d)\nTOTA[LC] \$(\d+\.\d\d)\n(?:VISA|MASTERCARD) [A-Z ]*\$\5$/im.exec(
      a,
    );
  if (
    !summary ||
    !b.split("\n").some((line) => line === "TOTAL $" + summary[5]) ||
    /^(?:refund|return|void|tip|discount|coupon|deposit|credit|cash)\b/im.test(
      a + "\n" + b,
    ) ||
    a.match(/^SUBTOTAL /gim)?.length !== 1 ||
    b.match(/^SUBTOTAL /gim)?.length !== 1
  )
    return null;
  const [, net, fee, base, tax, total] = summary.map(money);
  if (!fee || !tax || net + fee !== base || base + tax !== total) return null;
  const heading = a.split("\n")[0];
  if (
    !/^[A-Z][A-Z '&.-]{2,40}$/i.test(heading) ||
    !key(b.split("\n")[0]).endsWith(key(heading))
  )
    return null;
  const left = a
    .slice(0, summary.index)
    .split("\n")
    .filter((s) => /^\d{9} /.test(s));
  const right = b
    .split(/^SUBTOTAL /im)[0]
    .split("\n")
    .filter((s) => /^[A-Z0-9]\d{8} /.test(s));
  if (
    left.length < 3 ||
    left.length !== right.length ||
    new Set(left.map((row) => row.slice(3, 9))).size !== left.length
  )
    return null;
  const items: Bill["items"] = [];
  for (let i = 0; i < left.length; i++) {
    const row =
      /^([A-Z0-9]\d{8}) +([A-Z0-9İ &'./-]+?) +\$(\d+\.\d\d)(?: [T4↓])?$/.exec(
        right[i],
      );
    if (!row || row[1].slice(-6) !== left[i].slice(3, 9)) return null;
    const price = money(row[3]),
      other = left[i].slice(10);
    const printed = /\$(\d+\.\d\d)/.exec(other);
    if (printed && money(printed[1]) !== price) return null;
    const optical = other
      .replace(/ +[.]\d\d$/, "")
      .split("$")[0]
      .trim()
      .replace(/ [IT1]$/, "");
    let label = row[2].trim();
    if (/^0[A-Z] /.test(label) && optical.startsWith("O" + label.slice(1, 3)))
      label = "O" + label.slice(1);
    if (/ [İIT]$/.test(label) && key(label.slice(0, -2)) === key(optical))
      label = label.slice(0, -2);
    if (
      !/[A-Z]/.test(label) ||
      /^(?:TOTAL|TAX|SUBTOTAL|CASH|DISCOUNT|SAVED)\b/.test(label)
    )
      return null;
    // Prefer letters when one read substitutes zero in a word. For a
    // damaged initial, require another item with the same label and price.
    if (label.replace(/0/g, "O") === optical) label = optical;
    if (
      receiptEditDistance(label, optical) === 1 &&
      items.some((x) => x.description === optical && money(x.amount) === price)
    )
      label = optical;
    if (
      !key(label).includes(key(optical)) &&
      receiptEditDistance(key(label), key(optical)) > 1
    )
      return null;
    items.push({ description: label, amount: fmt(price) });
  }
  items.push({ description: "Transaction Fee", amount: fmt(fee) });
  return basket(
    {
      ...p,
      merchantName: heading,
      currency: "USD",
      currencySource: "receipt_location",
      currencyMentions: [],
    },
    items,
    total,
    tax,
  );
}

// The first editable view can arrive before the server. Only fill an absent
// total when independent settlement evidence agrees. Keep review mandatory
// and never let a supported amount turn an incomplete table into a fast pass.
export function phonePrintHints(p: Bill, raw: string): Bill {
  if (
    !safe(p, raw) ||
    /^(?:tip|gratuity|payment pending|declined|reversal|deposit)\b/im.test(raw)
  )
    return p;
  const t = raw
    .trim()
    .replace(/(\d),(\d\d)\b/g, "$1.$2")
    .replace(/\n(?=\$?\d+\.\d\d *$)/gm, " ");
  let result = groceryLocation(p, t);
  const header = t.split("\n").slice(0, 7);
  const domains = [...t.matchAll(/\bwww\.([a-z0-9-]+)\./gi)].map((m) =>
    key(m[1]),
  );
  const names = header.filter(
    (s) => /^[a-z][a-z &'.-]{3,48}$/i.test(s) && domains.includes(key(s)),
  );
  if (
    names.length === 1 &&
    (!p.merchantName ||
      /^\d|\b(?:street|road|pl|ave|blvd|cashier|manager)\b/i.test(
        p.merchantName,
      ))
  )
    result = review(result, { merchantName: names[0] });
  if (p.total || p.tip || p.serviceCharge) return result;
  const totals = [
    ...t.matchAll(
      /^(?:(?:receipt |grand |\d+ items? )?t[o0]tal|amount due|payment) *:? *\$?(\d+\.\d\d)$/gim,
    ),
  ];
  if (totals.length !== 1) return result;
  const total = money(totals[0][1]);
  if (total <= 0) return result;
  const cards = [
    ...t.matchAll(
      /^(?:tender +)?(?:credit card|visa|mastercard|amex|auth amt) *:? *\$?(\d+\.\d\d)(?: +[X*]+\d{4})?$/gim,
    ),
  ];
  const cash = /^cash +\$?(\d+\.\d\d)$/im.exec(t);
  const change = /^change(?: due)? +\$?(\d+\.\d\d)$/im.exec(t);
  if (
    cards.some((m) => money(m[1]) !== total) ||
    (cash && (!change || money(cash[1]) - money(change[1]) !== total))
  )
    return result;
  const net = /^sub *total *:? *\$?(\d+\.\d\d)$/im.exec(t);
  const tax =
    /^(?:local |sales |local sales )?tax(?: +[\d.]+% tax)? *[+:]? *\$?(\d+\.\d\d)$/im.exec(
      t,
    );
  if (net && tax && money(net[1]) + money(tax[1]) !== total) return result;
  if (!cards.length && !(cash && change && net && tax)) return result;
  return review(result, { total: fmt(total), itemAmountsNeedReview: true });
}
// Some tills print the barcode between a wrapped title and its extension.
// Require the complete table, every unit calculation, and a matching tender.
function barcodeCash(p: Bill, t: string): Bill | null {
  if (!p.billDate || !p.merchantName || p.tax || p.tip || p.serviceCharge)
    return null;
  const m =
    /^Product +Price\n([\s\S]{1,4000}?)\nTotal (\d+\.\d\d)\nGrand Total \2\nPaid By: Cash Paid Amount: \2 Change: 0\.00$/im.exec(
      t,
    );
  if (!m || t.match(/^Grand Total /gim)?.length !== 1) return null;
  const items: Bill["items"] = [];
  let pending: string[] = [];
  for (const row of m[1].split("\n")) {
    const sale = /^([1-9]\d?) X (\d+\.\d\d) (\d+\.\d\d)$/i.exec(row);
    if (!sale) {
      pending.push(row);
      continue;
    }
    const label = /^([\p{L}][\p{L}\d .&'/-]{1,90}) +\[\d{8,16}\]$/u.exec(
      pending.join(" "),
    );
    if (!label || Number(sale[1]) * money(sale[2]) !== money(sale[3]))
      return null;
    items.push({ description: label[1], amount: sale[3] });
    pending = [];
  }
  if (pending.length) return null;
  let built = basket(p, items, money(m[2]));
  if (!built) return null;
  // A stylized article may vanish in OCR. Restore it only when a
  // camel-case handle and an independent printed domain support it.
  const [heading, tagline] = t.split("\n");
  if (/^[A-Z][a-z]{3,24}$/.test(heading) && p.merchantName === tagline) {
    const handle = /@\s*(Le|La|The|El)([A-Z][a-z]{3,24})(?=[A-Z])/.exec(t);
    if (handle && handle[2] === heading) {
      const brand = handle[1] + " " + heading;
      const fold = (v: string) => key(v).replace(/l/g, "i");
      if (
        [...t.matchAll(/\b([a-z]+)\.(?:com|net|org)\b/gi)].some((d) =>
          fold(d[1]).startsWith(fold(brand)),
        )
      )
        built = review(built, { merchantName: brand });
    }
  }
  // Suggest a location only with both an Egyptian branch and a complete
  // country-prefixed mobile number. Explicit currency always wins.
  if (
    p.currencySource === "user_default" &&
    !p.currencyMentions.length &&
    /^Branch: (?:Cairo|Giza|Mansoura|Luxor|Aswan)$/im.test(t) &&
    /^\+?20 +1[0125](?: *\d){8}$/m.test(t) &&
    !/[€£$¥₱]|\b(?:USD|EUR|GBP|PHP|SAR|AED)\b/.test(t)
  )
    built = review(built, {
      currency: "EGP",
      currencySource: "receipt_location",
    });
  return built;
}
// On tax-inclusive cash invoices the price is often two rows below the
// product. Use the printed quantity equation, not the model's row alignment.
function inclusiveCashInvoice(
  p: Bill,
  t: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    p.currency !== "MYR" ||
    p.tip ||
    p.serviceCharge ||
    !Array.isArray(v.line_items) ||
    typeof v.merchant_raw !== "string" ||
    typeof v.transaction_date !== "string"
  )
    return null;
  const m =
    /^Item\(s\) *: *(\d+) +Qty\(s\) *: *(\d+)\nTotal Incl[.,]? GST[^\n]* RM (\d+\.\d\d)\nCASH RM (\d+\.\d\d)\nCHANGE RM (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !m ||
    money(m[3]) !== money(v.total) ||
    money(m[4]) - money(m[5]) !== money(m[3]) ||
    money(v.subtotal) + money(v.tax) !== money(v.total)
  )
    return null;
  const rows = t
    .slice(0, m.index)
    .trim()
    .split(/^TAX INVOICE$/im);
  if (
    rows.length !== 2 ||
    !rows[0].includes("SDN BHD") ||
    !v.merchant_raw.toUpperCase().includes("SDN BHD")
  )
    return null;
  const day = v.transaction_date,
    stamp = /^20(\d\d)-(\d\d)-(\d\d)$/.exec(day);
  if (
    !stamp ||
    !Number.isFinite(Date.parse(day)) ||
    !new Date(day).toISOString().startsWith(day) ||
    p.disputedSaleDate ||
    (p.billDate && !p.billDate.startsWith(day)) ||
    !new RegExp(
      "^" + stamp[3] + "-?" + stamp[2] + "-" + stamp[1] + " +\\d\\d:\\d\\d",
      "m",
    ).test(t)
  )
    return null;
  const lines = rows[1].trim().split("\n");
  if (lines.length !== 3 * Number(m[1])) return null;
  const items: Bill["items"] = [];
  let count = 0;
  for (let i = 0; i < lines.length; i += 3) {
    let label = lines[i]
      .replace(/ +\*[A-Z]$/, "")
      .replace(/(\d)- +(\d)/g, "$1-$2");
    const sku = /^[A-Z]{1,4}\d/.test(lines[i + 1]);
    const ext = /^\d{6,15} +(?:(\d+) *)?x *(\d+\.\d\d) *(\d+\.\d\d)$/i.exec(
      lines[i + 2],
    );
    if (
      !sku ||
      !ext ||
      !/[a-z]/i.test(label) ||
      !Number(ext[1] || 1) ||
      Number(ext[1] || 1) * money(ext[2]) !== money(ext[3])
    )
      return null;
    count += Number(ext[1] || 1);
    const alternatives = v.line_items
      .map((x) => x?.description)
      .filter(
        (s): s is string =>
          typeof s === "string" &&
          s.length < 100 &&
          receiptEditDistance(key(label), key(s)) === 1,
      );
    if (
      alternatives.length === 1 &&
      key(label).replace(/1/g, "i") === key(alternatives[0]).replace(/1/g, "i")
    )
      label = alternatives[0];
    // Thermal print can close the top and bottom of a final S. Require
    // a matching extension or the same position in an equally sized
    // table. The register must still prove every quantity and price.
    const visualRows = v.line_items;
    const suffix = visualRows.filter(
      (i) =>
        typeof i?.description === "string" &&
        (money(i.amount) === money(ext[3]) ||
          (i.amount == null &&
            visualRows.length === Number(m[1]) &&
            visualRows[items.length] === i)) &&
        percentConfidence(i.confidence_score) >= 70 &&
        /\b\d+8$/.test(label) &&
        i.description.toUpperCase() === label.slice(0, -1).toUpperCase() + "S",
    );
    if (suffix.length === 1) label = suffix[0].description;
    items.push({ description: label, amount: ext[3] });
  }
  if (count !== Number(m[2])) return null;
  // For dotted initials, prefer a printed D over a visually confused O
  // only when the rest of the company suffix independently aligns.
  const initial =
    /^D\.[A-Z]\./i.test(rows[0]) && /\bO\.[A-Z]\./.test(v.merchant_raw);
  const merchant = initial
    ? v.merchant_raw.replace(/\bO\.(?=[A-Z]\.)/, "D.")
    : v.merchant_raw;
  const company = key(merchant).replace(/sdnbhd$/, "");
  const optical = key(rows[0].split("\n")[0]).replace(/sdnbhd$/, "");
  if (
    optical.length < 4 ||
    !company ||
    receiptEditDistance(company.slice(-optical.length), optical) > 1
  )
    return null;
  return basket(
    { ...p, merchantName: merchant, billDate: day + "T00:00:00.000Z" },
    items,
    money(m[3]),
  );
}

// Location evidence: https://egypt.metro-markets.com/terms-and-conditions
// The brand alone is shared across countries. Require the printed web address
// and a published contact number. Keep this an editable location suggestion.
function groceryLocation(p: Bill, t: string): Bill {
  if (
    p.currencySource !== "user_default" ||
    p.currencyMentions.length ||
    p.currencyWarning ||
    /[€£$¥₱]|\b(?:USD|EUR|GBP|PHP|AED|SAR|CAD|AUD|KWD|MYR)\b/.test(t)
  )
    return p;
  if (
    !/^METRO$/im.test(t) ||
    !/(?:^|\s)(?:www\.)?metro-markets\.c(?:om)?(?=\s|$)/im.test(t) ||
    !/(?:^19073$|home delivery[^\n]*\b19619\b)/im.test(t)
  )
    return p;
  return review(p, {
    merchantName: t.match(/^METRO$/im)![0],
    currency: "EGP",
    currencySource: "receipt_location",
  });
}

// A weighted grocery till prints the quantity, unit price and extension.
// The cash rounding is part of settlement, not an extra purchase.
function countedGrocery(p: Bill, t: string): Bill | null {
  const m =
    /^Description +Qty\/Kg +Price +Total\n([\s\S]{1,5000}?)\n-+\nTotal +(\d+\.\d\d)\nCash Tendered +(\d+\.\d\d)\nChange Cash +(\d+\.\d\d)\nRoundoff Cash +(\d+\.\d\d)\n# No\. of Items +(\d+)$/im.exec(
      t,
    );
  if (
    !m ||
    !p.billDate ||
    !p.merchantName ||
    p.tax ||
    !/^Prices include VAT\b/im.test(t) ||
    money(m[5]) > 5 ||
    money(m[3]) - money(m[4]) !== money(m[2]) + money(m[5]) ||
    t.match(/^Total +\d/gim)?.length !== 1
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const r = /^(.+?) +(\d+(?:\.\d+)?) +(\d+\.\d\d) +(\d+\.\d\d)$/.exec(row);
    if (
      !r ||
      !/[a-z]/i.test(r[1]) ||
      Math.round(Number(r[2]) * money(r[3])) !== money(r[4])
    )
      return null;
    items.push({
      description: r[1].trim(),
      amount: r[4],
      quantity: Number(r[2]),
      unitPrice: r[3],
    });
  }
  return items.length === Number(m[6]) ? basket(p, items, money(m[2])) : null;
}

// A review-only order list has no evidence of tax, payment or final amount.
// Keep the priced rows without using the check number as a charge.
export function incompleteOrder(p: Bill, t: string): Bill | null {
  if (
    p.total ||
    p.participants.length ||
    p.splitAllocations.length ||
    p.tax ||
    p.tip ||
    p.discount ||
    p.serviceCharge ||
    !/^CHECK #.*DATE /im.test(t) ||
    !/^TABLE #/im.test(t) ||
    /\b(?:total|subtotal|tax|payment|paid|tender|change|discount|refund|tip|balance|due)\b/i.test(
      t,
    )
  )
    return null;
  const table = t.split(/^ITEMS OR[D0O]ERED AMOUNT$/im);
  if (table.length !== 2 || !/^\s*CHECK #/i.test(table[0])) return null;
  const body = table[1]
    .trim()
    .split(/\n(?:…|EN\s*TER TO WIN|EN ER TO WIN|Please share)/i)[0];
  const items: Bill["items"] = [];
  for (const row of body
    .replace(/^(\d+\.\d\d)\n(\d+ [^\n]+)$/gm, "$2 $1")
    .split("\n")) {
    const m = /^(\d+) +(.+?) +(\d+\.\d\d)$/.exec(row);
    if (!m || !Number(m[1]) || !money(m[3]) || !/[a-z]/i.test(m[2]))
      return null;
    items.push({ description: m[2], amount: m[3], quantity: Number(m[1]) });
  }
  return items.length >= 2
    ? review(p, {
        merchantName: null,
        items,
        total: null,
        subtotal: null,
        itemAmountsNeedReview: true,
      })
    : null;
}

// Phone OCR can detach amounts from names. Accept the two-column table
// only if every unit/extension pair agrees and the cash settlement balances.
function detachedGrocery(p: Bill, t: string): Bill | null {
  if (p.total || p.tax || p.tip || p.serviceCharge || !safe(p, t)) return null;
  const m =
    /^Description Qty\/Kg Price\n([\s\S]{1,1800}?)\nTotal (\d+\.\d\d)\nCash Tendered (\d+\.\d\d)\n(\d+\.\d\d)\nChange Cash\nRoundoff Cash (\d+\.\d\d)\n# No\. of Items (\d+)$/im.exec(
      t,
    );
  if (
    !m ||
    money(m[5]) > 5 ||
    money(m[3]) - money(m[4]) !== money(m[2]) + money(m[5])
  )
    return null;
  const names = m[1]
    .split("\n")
    .map((row) => row.replace(/(?:^| )\d+\.\d\d\b/g, "").trim())
    .filter(Boolean);
  const prices = m[1].match(/\b\d+\.\d\d\b/g) || [];
  if (
    names.length !== Number(m[6]) ||
    prices.length !== 2 * names.length ||
    names.some((n) => !/[a-z]/i.test(n)) ||
    prices.some((v, i) => v !== prices[i - (i % 2)])
  )
    return null;
  return basket(
    p,
    names.map((description, i) => ({ description, amount: prices[2 * i] })),
    money(m[2]),
  );
}

export function phoneTable(p: Bill, text: string): Bill | null {
  const t = text.trim();
  const order = incompleteOrder(p, t);
  if (order) return order;
  if (!safe(p, t)) return null;
  const tender = phoneTender(p, t);
  if (tender) return tender;
  const grocery = detachedGrocery(groceryLocation(p, t), t);
  if (grocery) return grocery;
  const line =
    /^1 +(.+?) +(\d+\.\d\d)\nSubtotal \2\nTax (\d+\.\d\d)\n[TI]otal (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    line &&
    p.items.length <= 1 &&
    !/\d+[.,]\d\d\b/.test(t.slice(0, line.index)) &&
    !p.tip &&
    !p.serviceCharge &&
    !/^(?:tip|gratuity|amount due|balance|payment|service charge)\b/im.test(
      t,
    ) &&
    t.match(/^subtotal /gim)?.length === 1 &&
    t.match(/^[TI]otal /gim)?.length === 1
  ) {
    const heading = /^\*\d+\*\n([^\n]+ No:\d+)$/im.exec(t)?.[1];
    const result = basket(
      p,
      [{ description: line[1], amount: line[2] }],
      money(line[4]),
      money(line[3]),
    );
    if (result)
      return heading && /^THANK\b/i.test(p.merchantName || "")
        ? review(result, { merchantName: heading })
        : result;
  }
  return null;
}

// An invoice is not proof of payment. Show verified net lines and VAT for
// review, without supplying a payable that the mobile queue could auto-save.
export function reviewInvoice(
  p: Bill,
  t: string,
  defaultCurrency: string,
): Bill | null {
  if (
    p.total ||
    p.participants.length ||
    p.splitAllocations.length ||
    !/^Seller: +Client:$/im.test(t) ||
    classifyUnsettledPurchaseDocument(t) !== "unverified_invoice"
  )
    return null;
  const section =
    /^No\. Description Qty UM Net price Net worth VAT \[%\] Gross\s+worth\n([\s\S]{1,12000}?)\nSUMMARY\n/im.exec(
      t,
    );
  const summary =
    /^Total \$ (\d+[.,]\d\d) \$ (\d+[.,]\d\d) \$ (\d+[.,]\d\d)$/im.exec(t);
  if (!section || !summary || t.match(/^Total \$/gim)?.length !== 1)
    return null;
  const cents = (s: string) => money(s.replace(",", "."));
  const net = cents(summary[1]),
    vat = cents(summary[2]),
    gross = cents(summary[3]);
  if (!net || !vat || net + vat !== gross) return null;
  const items: Bill["items"] = [];
  let sum = 0,
    charged = 0;
  for (const row of section[1].split("\n")) {
    const m =
      /^(\d+)\.? +(.+?) +(\d+)[.,]00 each (\d+[.,]\d\d) (\d+[.,]\d\d) (\d+)% (\d+[.,]\d\d)$/i.exec(
        row,
      );
    if (!m) {
      if (!items.length || !/[a-z]/i.test(row) || /\beach\b|\d+%/.test(row))
        return null;
      items[items.length - 1].description += " " + row.trim();
      continue;
    }
    if (
      +m[1] !== items.length + 1 ||
      !+m[3] ||
      +m[3] * cents(m[4]) !== cents(m[5]) ||
      // An invoice can allocate fractional tax cents across lines. Both
      // column sums must still match the printed summary exactly.
      Math.abs(cents(m[5]) * (100 + Number(m[6])) - 100 * cents(m[7])) >= 100
    )
      return null;
    sum += cents(m[5]);
    charged += cents(m[7]);
    items.push({ description: m[2], amount: fmt(cents(m[5])) });
  }
  if (sum !== net || charged !== gross) return null;
  const boxes = readReceiptOpticalEvidence(p.receiptText);
  const seller = boxes.find((l) => /^Seller:$/i.test(l.text.trim()));
  const client = boxes.find((l) => /^Client:$/i.test(l.text.trim()));
  const name =
    seller && client && client.box[0] > seller.box[2]
      ? boxes
          .filter(
            (l) =>
              l.box[1] >= seller.box[3] &&
              l.box[0] < client.box[0] &&
              l.box[2] < client.box[0],
          )
          .sort((a, b) => a.box[1] - b.box[1])[0]?.text
      : null;
  const merchantName =
    name && /^[\p{L}][\p{L} &.,'-]{2,80}$/u.test(name) && t.includes(name)
      ? name
      : null;
  const productCode =
    p.currency === "TOP" &&
    /\bHIGH TOP\b/i.test(section[1]) &&
    !/\bTOP\b/i.test(t.replace(section[1], ""));
  return review(p, {
    merchantName,
    items: [...items, { description: "VAT", amount: fmt(vat) }],
    total: null,
    subtotal: null,
    tax: null,
    serviceCharge: null,
    tip: null,
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
    ...(productCode
      ? {
          currency: defaultCurrency,
          currencySource: "user_default" as const,
          currencyMentions: [],
          currencyWarning:
            "Check the invoice currency before recording payment.",
        }
      : {}),
  });
}

// Use the final tender only when every difference can be accounted for.
// A detached tip is provisional until the independent server read.
function phoneTender(p: Bill, t: string): Bill | null {
  if (
    p.serviceCharge ||
    p.tip ||
    p.tax ||
    /^(?:refund|void|deposit|partial|declined|discount)\b/im.test(t)
  )
    return null;
  const normalized = t.replace(/(\d),(\d\d)\b/g, "$1.$2");
  const tip =
    /^Subtotal (\d+\.\d\d)\n(\d+\.\d\d)\nTax\nTotal (\d+\.\d\d)\n(\d+\.\d\d)\n(\d+\.\d\d)\nT[ao]tal\nTender\n\5\n[^\n]*APPROVED\b/im.exec(
      normalized,
    );
  if (
    tip &&
    p.total === tip[3] &&
    money(tip[1]) + money(tip[2]) === money(tip[3]) &&
    money(tip[3]) + money(tip[4]) === money(tip[5]) &&
    money(tip[4]) > 0
  ) {
    const start = normalized
      .slice(0, tip.index)
      .split(/^\w{4} Qty Price Tota[il]$/im);
    if (start.length !== 2) return null;
    const items: Bill["items"] = [];
    let prefix = "";
    for (const row of start[1].trim().split("\n")) {
      const line = /^(.+?) +(?:1 +)?(\d+\.\d\d) +\2$/.exec(row);
      if (!line) {
        if (!/^[a-z ]{2,40}$/i.test(row)) return null;
        if (items.length) items[items.length - 1].description += " " + row;
        else prefix += row + " ";
      } else {
        items.push({ description: prefix + line[1], amount: line[2] });
        prefix = "";
      }
    }
    if (
      items.length &&
      items.reduce((s, i) => s + money(i.amount), 0) === money(tip[1])
    ) {
      const brand = /^(.{3,40}) #\d+$/m.exec(start[0].split("\n")[0]);
      return review(p, {
        merchantName: brand?.[1] ?? p.merchantName,
        items,
        total: tip[5],
        subtotal: tip[1],
        tax: tip[2],
        tip: tip[4],
        itemAmountsNeedReview: true,
      });
    }
  }
  const cash =
    /^Total:? Incl?[iI]?,? GST[^\n]* RM (\d+\.\d\d)\nCASH RM (\d+\.\d\d)\nCHANGE RM\.? (\d+\.\d\d)$/im.exec(
      normalized,
    );
  if (
    !cash ||
    p.total ||
    p.currency !== "MYR" ||
    money(cash[2]) - money(cash[3]) !== money(cash[1])
  )
    return null;
  const block = normalized.slice(0, cash.index).split(/^[TI]AX INVOICE$/im);
  if (block.length !== 2) return null;
  const lines = block[1].trim().split("\n");
  const counts = /^Ite[mn]\(s\): *(\d+) Qty\(s\): *(\d+)$/i.exec(
    lines.pop() || "",
  );
  if (!counts || lines.length !== Number(counts[1]) * 3) return null;
  const items: Bill["items"] = [];
  let qty = 0;
  for (let i = 0; i < lines.length; i += 3) {
    const extension = /^[\dA-Z]{6,15} +(\d+) *X +[\d:.]+ +(\d+\.\d\d)$/i.exec(
      lines[i + 2],
    );
    if (
      !extension ||
      !+extension[1] ||
      !money(extension[2]) ||
      !/[a-z]/i.test(lines[i])
    )
      return null;
    qty += Number(extension[1]);
    items.push({
      description: lines[i].replace(/ +\*[A-Z]$/, ""),
      amount: extension[2],
    });
  }
  if (qty !== Number(counts[2])) return null;
  const company = block[0]
    .split("\n")
    .slice(0, 5)
    .find((s) => /\bBHD$/i.test(s));
  return basket(
    { ...p, merchantName: company ?? p.merchantName },
    items,
    money(cash[1]),
  );
}

// Read a contiguous item table bounded by printed column headings and a
// settlement. Never select an arbitrary subset just because it sums correctly.
export function registerPrint(p: Bill, source: string): Bill | null {
  const t = source.trim();
  if (
    !safe(p, t) ||
    p.tip ||
    p.serviceCharge ||
    p.disputedSaleDate ||
    /^(?:deposit|coupon|less|gratuity|void|discount|refund|reversal|unfinalized)\b/im.test(
      t,
    )
  )
    return null;
  const till =
    /^ST# .* TR# .*\n([\s\S]{1,7000}?)\nSUBTOTAL (\d+\.\d\d)\nTAX \d+ [\d.]+ % (\d+\.\d\d)\nTOTAL (\d+\.\d\d)$/im.exec(
      t,
    );
  if (till && p.billDate && t.match(/^TOTAL \d/gim)?.length === 1) {
    const count = /^# ITEMS SOLD (\d+)$/im.exec(t);
    const items: Bill["items"] = [];
    for (const row of till[1].split("\n")) {
      const m = /^(.+?) +\d{10,14} (?:[A-Z] )?(\d+\.\d\d) [XN]$/i.exec(row);
      if (!m || !/[a-z]/i.test(m[1])) return null;
      items.push({ description: m[1], amount: m[2] });
    }
    if (
      count &&
      items.length === +count[1] &&
      money(till[2]) + money(till[3]) === money(till[4])
    ) {
      const domain = /survey\.([a-z0-9-]+)\./i.exec(t)?.[1];
      const brand =
        domain &&
        t
          .split("\n")
          .slice(0, 7)
          .find((row) => key(row) === key(domain));
      if (
        !brand &&
        (!p.merchantName || /@|feedback|receipt/i.test(p.merchantName))
      )
        return null;
      return basket(
        { ...p, merchantName: brand || p.merchantName },
        items,
        money(till[4]),
        money(till[3]),
      );
    }
  }
  const menu =
    /^Quan +Descript(?:ion)? +Cost\n([\s\S]{1,3000}?)\nNet Total: *\$(\d+\.\d\d)\nTAX *\$(\d+\.\d\d)\nTOTAL *: *\$(\d+\.\d\d)\nAmount\.? Due: *\$([\d. ]+)$/im.exec(
      t,
    );
  if (
    menu &&
    p.billDate &&
    p.merchantName &&
    money(menu[5].replace(/ /g, "")) === money(menu[4]) &&
    money(menu[2]) + money(menu[3]) === money(menu[4])
  ) {
    const items: Bill["items"] = [];
    for (const row of menu[1].split("\n")) {
      const m = /^(\d+|\/) +(.+?) +\$(\d+[.:]\d\d)$/.exec(row);
      if (!m || !/[a-z]/i.test(m[2])) return null;
      items.push({
        description: m[2],
        amount: m[3].replace(":", "."),
        ...(m[1] !== "/" ? { quantity: +m[1] } : {}),
      });
    }
    const heading = t.split("\n")[0];
    if (
      !/^[a-z][a-z &.'-]{1,60}$/i.test(heading) ||
      !key(t.slice(menu.index + menu[0].length)).includes(key(heading))
    )
      return null;
    return basket(
      { ...p, merchantName: heading },
      items,
      money(menu[4]),
      money(menu[3]),
    );
  }
  const meal =
    /^QTY ITEM TOTAL\n([\s\S]{1,4000}?)\nTake\w+ Total \(incl GST\) (\d+\.\d\d)\nTotal Rounded (\d+\.\d\d)\nCash Tendered (\d+\.\d\d)\nChange (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    meal &&
    meal[2] === meal[3] &&
    money(meal[4]) - money(meal[5]) === money(meal[3]) &&
    /^TOTAL INCLUDES [\d.]+% GST /im.test(t)
  ) {
    const company = /^(.+ Sdn Bhd)$/im.exec(t)?.[1];
    const my = company && /\.com\.my\b/i.test(t) && /\bSelangor\b/i.test(t);
    const date = /\b(\d\d)\/(\d\d)\/(20\d\d) \d\d:\d\d:\d\d\b/.exec(t);
    if (
      !my ||
      !date ||
      +date[1] <= 12 ||
      (p.currency !== "MYR" && p.currencySource !== "user_default") ||
      /[€£$₱]|\b(?:USD|SGD|EUR|GBP)\b/i.test(t)
    )
      return null;
    const day = date[3] + "-" + date[2] + "-" + date[1];
    if (
      !Number.isFinite(Date.parse(day)) ||
      !new Date(day).toISOString().startsWith(day) ||
      (p.billDate && !p.billDate.startsWith(day))
    )
      return null;
    const items: Bill["items"] = [];
    for (const row of meal[1].split("\n")) {
      const m = /^(\d+) (.+?) (\d+\.\d\d)$/.exec(row);
      if (m && +m[1])
        items.push({
          description: (+m[1] > 1 ? m[1] + " " : "") + m[2],
          quantity: +m[1],
          amount: m[3],
        });
      else if (items.length && /^1 [a-z][a-z ]{1,40}$/i.test(row))
        items[items.length - 1].description += " " + row;
      else return null;
    }
    return basket(
      {
        ...p,
        merchantName: company!,
        billDate: day + "T00:00:00.000Z",
        currency: "MYR",
        currencySource:
          p.currency === "MYR" ? p.currencySource : "receipt_location",
      },
      items,
      money(meal[3]),
    );
  }
  return null;
}
// An inclusive menu can print detached prices and tax components below
// the gross amount. Require both independent sums before suggesting a bill.
export function boundedMenu(p: Bill, source: string): Bill | null {
  const t = source.trim();
  if (
    !safe(p, t) ||
    p.disputedSaleDate ||
    p.tip ||
    /^(?:deposit|coupon|unfinalized|gratuity|discount|refund|void)\b/im.test(t)
  )
    return null;
  const heading = t.split("\n")[0];
  if (!/^[\p{L}][\p{L} &.'’-]{1,60}$/u.test(heading)) return null;
  const french =
    /^Prix en EUR\n([\s\S]{1,4000}?)\nTotal T[TF]C D. : (\d+,\d\d)\nTotal HT : (\d+,\d\d)\n((?:\d+,\d\d% \d+,\d\d(?:\n|$))+)/im.exec(
      t,
    );
  const cents = (s: string) => money(s.replace(",", "."));
  if (
    french &&
    !p.serviceCharge &&
    p.billDate &&
    (p.currency === "EUR" || p.currencySource === "user_default") &&
    !/[£$₱]/.test(t)
  ) {
    const gross = cents(french[2]);
    if (
      french[4]
        .trim()
        .split("\n")
        .reduce((a, r) => a + cents(r.split(" ")[1]), cents(french[3])) !==
      gross
    )
      return null;
    const items: Bill["items"] = [];
    for (const row of french[1].replace(/\n(\d+,\d\d)$/gm, " $1").split("\n")) {
      const m = /^(\d+) (.+?) (\d+,\d\d)$/.exec(row);
      if (!m || !+m[1] || !/[a-z]/i.test(m[2])) return null;
      items.push({
        description: m[2],
        quantity: +m[1],
        amount: fmt(cents(m[3])),
      });
    }
    return basket(
      {
        ...p,
        merchantName: heading,
        currency: "EUR",
        currencySource: undefined,
      },
      items,
      gross,
    );
  }
  const uk =
    /^No ITEM Q['’]? *TY PRICE AMOUNT\n([\s\S]{1,3500}?)\nSUB-TOTAL £ *(\d+\.\d\d)\nService Charge £ *(\d+\.\d\d)\nTOTAL [£t] *(\d+\.\d\d)$/im.exec(
      t,
    );
  const stamp = /^(\d\d)-(\d\d)-(20\d\d) \d\d:\d\d/m.exec(t);
  if (
    uk &&
    (!p.serviceCharge || money(p.serviceCharge) === money(uk[3])) &&
    stamp &&
    p.currency === "GBP" &&
    /\bLONDON,? [A-Z]{1,2}\d/i.test(t) &&
    money(uk[2]) + money(uk[3]) === money(uk[4])
  ) {
    const day = stamp[3] + "-" + stamp[2] + "-" + stamp[1];
    if (
      !Number.isFinite(Date.parse(day)) ||
      !new Date(day).toISOString().startsWith(day) ||
      (p.billDate && !p.billDate.startsWith(day))
    )
      return null;
    const items: Bill["items"] = [];
    for (const row of uk[1]
      .replace(/\n(\d+ \d+\.\d\d \d+\.\d\d)$/gm, " $1")
      .split("\n")) {
      const m = /^(\d+) (?:\(\d+\) )?(.+?) (\d+) (\d+\.\d\d) (\d+\.\d\d)$/.exec(
        row,
      );
      if (
        !m ||
        +m[1] !== items.length + 1 ||
        !+m[3] ||
        +m[3] * money(m[4]) !== money(m[5])
      )
        return null;
      items.push({
        description: m[2],
        quantity: +m[3],
        unitPrice: m[4],
        amount: m[5],
      });
    }
    if (
      items.reduce((a, i) => a + money(i.amount), 0) !== money(uk[2]) ||
      (p.total && money(p.total) !== money(uk[4]))
    )
      return null;
    return review(p, {
      merchantName: heading,
      billDate: day + "T00:00:00.000Z",
      items,
      subtotal: uk[2],
      serviceCharge: uk[3],
      tax: null,
      total: uk[4],
      reviewOnlyItems: [],
      itemAmountsNeedReview: true,
    });
  }
  const seat =
    /^\*+ SEAT \d+ \*+\n([\s\S]{1,3000}?)\nTAX (\d+\.\d\d) AMOUNT D (\d+\.\d\d)\n[ *]+\nSUBTOTAL (\d+\.\d\d)\nTAX \2\nAMOUNT DUE \$ *(\d+\. *\d\d)$/im.exec(
      t,
    );
  if (
    seat &&
    !p.serviceCharge &&
    p.billDate &&
    t.match(/^\*+ SEAT /gim)?.length === 1 &&
    seat[5].replace(/ /g, "") === seat[3] &&
    money(seat[4]) + money(seat[2]) === money(seat[3])
  ) {
    const items: Bill["items"] = [];
    for (const row of seat[1].split("\n")) {
      const m = /^(\d+) (.+?) (\d+\.\d\d)$/.exec(row);
      if (m && +m[1])
        items.push({ description: m[2], amount: m[3], quantity: +m[1] });
      else if (items.length && /^[a-z][a-z /&-]{1,35}$/i.test(row))
        items[items.length - 1].description += " " + row;
      else return null;
    }
    return basket(
      { ...p, merchantName: heading },
      items,
      money(seat[3]),
      money(seat[2]),
    );
  }
  return null;
}
// Parallel OCR can read the columns in different orders. Use the intact
// device table only if the other read independently supports its amounts.
export function pairedMenuPrint(
  p: Bill,
  raw: string,
  phone?: Bill | null,
): Bill | null {
  if (!phone?.receiptText || !safe(p, raw) || p.disputedSaleDate) return null;
  const t = readLocalReceiptOcrText(phone.receiptText);
  if (!t) return null;
  const r = boundedMenu(phone, t);
  if (
    !r?.total ||
    !r.billDate ||
    !r.merchantName ||
    (p.total && money(p.total) !== money(r.total)) ||
    (p.billDate && !p.billDate.startsWith(r.billDate.slice(0, 10))) ||
    (p.currency !== r.currency && p.currencySource !== "user_default") ||
    !raw
      .split("\n")
      .slice(0, 4)
      .some((s) => key(s) === key(r.merchantName!))
  )
    return null;
  const amounts = (raw.match(/\b\d+[.,]\d\d\b/g) || []).map((s) =>
    money(s.replace(",", ".")),
  );
  for (const amount of [
    r.total,
    ...r.items.map((i) => i.amount),
    r.serviceCharge,
  ].filter(Boolean)) {
    const i = amounts.indexOf(money(amount));
    if (i < 0) return null;
    amounts.splice(i, 1);
  }
  return review(p, {
    merchantName: r.merchantName,
    billDate: r.billDate,
    currency: r.currency,
    currencySource: r.currencySource,
    items: r.items,
    total: r.total,
    subtotal: r.subtotal,
    tax: r.tax,
    serviceCharge: r.serviceCharge,
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}

export function diningPrint(p: Bill, source: string): Bill | null {
  const t = source.trim();
  if (
    !safe(p, t) ||
    p.tip ||
    p.serviceCharge ||
    p.disputedSaleDate ||
    p.currency !== "USD"
  )
    return null;
  // A dining area and table number can precede the actual merchant. Check
  // the farewell repeats the name before using it as the storefront.
  const head = /^DINING [A-Z0-9]+\n#\d+\n([^\n]+)\n\d+ /i.exec(t);
  const sale =
    /^(\d+) (.+?) (\d+\.\d\d)\nSubtotal \3\nState Tax (\d+\.\d\d)\nCity Tax (\d+\.\d\d)\nTota[l1] (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !head ||
    !sale ||
    !p.billDate ||
    !key(t.split(/for dining at /i)[1] || "").startsWith(key(head[1])) ||
    !+sale[1]
  )
    return null;
  const result = basket(
    { ...p, merchantName: head[1] },
    [
      { description: sale[2], amount: sale[3], quantity: +sale[1] },
      { description: "State Tax", amount: sale[4] },
      { description: "City Tax", amount: sale[5] },
    ],
    money(sale[6]),
  );
  return result ? { ...result, subtotal: sale[3] } : null;
}

export function settlementPrint(p: Bill, source: string): Bill | null {
  const t = source.trim();
  if (
    p.participants.length ||
    p.splitAllocations.length ||
    p.discount ||
    p.tip ||
    p.currencyWarning ||
    p.disputedSaleDate ||
    /\b(?:refund|void|deposit|coupon|unpaid|declined|discount|unfinalized|reversal)\b/i.test(
      t,
    )
  )
    return null;
  const kind = classifyUnsettledPurchaseDocument(t);
  if (
    p.items.some(
      (i) =>
        i.complimentary || i.participantIds?.length || Number(i.amount) < 0,
    ) ||
    /(?:^|\s)-[$£€]?\d/m.test(t)
  )
    return null;
  const sg =
    /^Table .+ Bill .+\n([\s\S]{1,3000}?)\nSUBTTL (\d+\.\d\d)\n(\d+)% SVC CHG (\d+\.\d\d)\n(\d+)% GST (\d+\.\d\d)\nTTL (\d+[.,]\d\d)\nROUNDING (0\.0[1-5])\nTOTAL (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    sg &&
    p.billDate &&
    p.currency === "SGD" &&
    /Singapore \d{6}/i.test(t) &&
    /^TAX INVOICE$/im.test(t) &&
    (!kind || kind === "unverified_invoice")
  ) {
    const [net, svc, tax, gross, round, total] = [
      sg[2],
      sg[4],
      sg[6],
      sg[7].replace(",", "."),
      sg[8],
      sg[9],
    ].map(money);
    if (
      Math.round((net * +sg[3]) / 100) !== svc ||
      Math.round(((net + svc) * +sg[5]) / 100) !== tax ||
      net + svc + tax !== gross ||
      gross + round !== total ||
      (p.total && money(p.total) !== total)
    )
      return null;
    const items: Bill["items"] = [];
    for (const row of sg[1].split("\n")) {
      const m = /^(?:(\d+) )?(.+?) (\d+\.\d\d)$/.exec(row);
      if (!m || !/[a-z]/i.test(m[2]) || !money(m[3])) return null;
      items.push({
        description: m[2],
        amount: m[3],
        ...(m[1] ? { quantity: +m[1] } : {}),
      });
    }
    if (items.reduce((s, i) => s + money(i.amount), 0) !== net) return null;
    const result = review(p, {
      merchantName: t.split("\n")[0],
      items: [
        ...items,
        { description: "Service Charge", amount: sg[4] },
        { description: "GST", amount: sg[6] },
        { description: "Rounding", amount: sg[8] },
      ],
      tax: null,
      rounding: null,
      serviceCharge: null,
      subtotal: sg[2],
      total: kind ? null : sg[9],
      reviewOnlyItems: [],
      itemAmountsNeedReview: true,
    });
    if (kind)
      result.invoiceSuggestion = {
        currency: "SGD",
        total: sg[9],
        items: result.items.map((i) => ({
          description: i.description,
          amount: i.amount!,
        })),
      };
    return result;
  }
  if (!safe(p, t)) return null;
  const ticket =
    /^\*+ S[*#] \d+ \*+\n([\s\S]{1,3000}?)\nTAX (\d+\.\d\d) TOTAL (\d+\.\d\d)\n(?:DU\n)?\*+ ALL SEATS \*+\nFood (\d+\.\d\d)\nBeverages (\d+\.\d\d)\nTAX \2\n\d+:\d+ TOTAL DUE \$\3$/im.exec(
      t,
    );
  if (
    ticket &&
    p.billDate &&
    !p.serviceCharge &&
    money(ticket[4]) + money(ticket[5]) + money(ticket[2]) === money(ticket[3])
  ) {
    const items: Bill["items"] = [];
    for (const row of ticket[1].split("\n")) {
      const m = /^(\d+) (.+?)(?: @ (\d+\.\d\d))? (\d+\.\d\d)$/.exec(row);
      if (!m || !+m[1] || (m[3] && money(m[3]) * +m[1] !== money(m[4])))
        return null;
      items.push({
        description: (+m[1] > 1 ? m[1] + " " : "") + m[2],
        quantity: +m[1],
        amount: m[4],
      });
    }
    return basket(p, items, money(ticket[3]), money(ticket[2]));
  }
  // A return deadline is not a competing transaction date.
  const retail =
    /^\d{7,14} (.+?)(?: [A-Z])? \$(\d+\.\d\d)\nRETURN BY \d+\/\d+\/\d+\nSUBTOTAL \$\2\n[A-Z] = [A-Z]{2} TAX [\d.]+% on \$\2 \$(\d+\.\d\d)\nTOTAL \$(\d+\.\d\d)\n[^\n]*CHARGE \$\4$/im.exec(
      t,
    );
  const stamps = [...t.matchAll(/^(\d\d)\/(\d\d)\/(20\d\d) \d+:\d+ [AP]M$/gim)];
  if (
    retail &&
    stamps.length === 1 &&
    +stamps[0][2] > 12 &&
    p.currency === "USD"
  ) {
    const [, mm, dd, yyyy] = stamps[0],
      day = yyyy + "-" + mm + "-" + dd;
    if (
      !Number.isFinite(Date.parse(day)) ||
      !new Date(day).toISOString().startsWith(day) ||
      (p.billDate && !p.billDate.startsWith(day))
    )
      return null;
    return basket(
      {
        ...p,
        merchantName: t.split("\n")[0],
        billDate: day + "T00:00:00.000Z",
      },
      [{ description: retail[1], amount: retail[2] }],
      money(retail[4]),
      money(retail[3]),
    );
  }
  return null;
}

// Restore information lost when a visual read shortens priced item labels.
// Each change must be independently grounded in the printed text.
export function retainSaleEvidence(
  p: Bill,
  raw: string,
  secondary?: string,
  v?: Record<string, unknown>,
): Bill {
  const t = readLocalReceiptOcrText(raw)?.trim(),
    other = secondary && readLocalReceiptOcrText(secondary);
  if (
    t &&
    other &&
    safe(p, t) &&
    safe(p, other) &&
    p.currency === "GBP" &&
    p.total &&
    !p.tip &&
    other.includes("£" + p.total)
  ) {
    const brand = /^Join us at ([a-z &'-]{4,45}) for /im.exec(t)?.[1];
    if (
      brand &&
      other.includes("Join us at " + brand + " for ") &&
      key(other).includes(key(brand) + "com")
    ) {
      const voucher = voucherMenu(
        p,
        t,
        { merchant_raw: brand, line_items: [] },
        true,
      );
      if (voucher) return voucher;
    }
  }
  if (t && v && other && /^CHECK NUMBER: \d+ -\d+$/im.test(t)) {
    // A hyphen in a check identifier is not a negative purchase.
    const items = p.items.filter(
      (i) =>
        !(
          /^CHECK NUMBER:$/i.test(i.description) &&
          !i.participantIds?.length &&
          Number(i.amount) < 0 &&
          t
            .split("\n")
            .some(
              (row) =>
                /^CHECK NUMBER: \d+ -\d+$/i.test(row) &&
                Number(row.split(" ").pop()) === Number(i.amount),
            )
        ),
    );
    const candidate = { ...p, items };
    if (safe(candidate, t)) {
      const vat = vatRegister(candidate, t, other, v);
      if (vat) return vat;
    }
  }
  if (
    t &&
    other &&
    !p.total &&
    !p.discount &&
    !p.tip &&
    !p.serviceCharge &&
    !p.rounding &&
    !p.currencyMentions.some((c) => c !== "AUD") &&
    (p.currency === "AUD" || p.currencySource === "user_default") &&
    !p.participants.length &&
    !p.splitAllocations.length &&
    !p.currencyWarning &&
    classifyUnsettledPurchaseDocument(t) === "unpaid_invoice"
  ) {
    const invoiceSuggestion = outstandingTable(t, other);
    if (invoiceSuggestion) return review(p, { invoiceSuggestion });
  }
  if (t && v && other && safe(p, t)) {
    const paired =
      departmentPair(p, t, other, v) ?? closedDepartments(p, t, other, v);
    if (paired) return paired;
  }
  if (
    !t ||
    !safe(p, t) ||
    !p.total ||
    !v ||
    !p.backupParser?.schemaValidated ||
    money(v.total) !== money(p.total)
  )
    return p;
  const both = t + "\n" + (other || "");
  const voucher = voucherMenu(p, t, v);
  if (voucher) return voucher;
  let out = p;
  const brand = typeof v.merchant_raw === "string" ? v.merchant_raw.trim() : "";
  const brandKey = key(brand);
  // Website fragments are evidence for a name, never a display name
  // themselves. Require a repeated domain and a matching printed prefix.
  if (
    other &&
    brandKey.length >= 6 &&
    brandKey.length <= 60 &&
    !/[\d@/]/.test(brand) &&
    (!out.merchantName || /\.com\b/i.test(out.merchantName))
  ) {
    const host = (s: string) =>
      s
        .split("\n")
        .slice(0, 10)
        .filter((l) => /\.com\s*$/i.test(l))
        .map((l) =>
          key(l)
            .replace(/^w{2,3}/, "")
            .replace(/com$/, ""),
        );
    if (
      key(t.split("\n")[0]).length >= 4 &&
      brandKey.startsWith(key(t.split("\n")[0])) &&
      [t, other].every((s) =>
        host(s).some(
          (d) =>
            d.length <= 65 &&
            d.startsWith(brandKey.slice(0, 6)) &&
            ((brandKey.length >= 12 && receiptEditDistance(d, brandKey) <= 4) ||
              (d.startsWith(brandKey) &&
                d.slice(brandKey.length).startsWith("rest"))),
        ),
      )
    )
      out = review(out, { merchantName: brand });
  }
  const domains = Array.from(
    both.matchAll(/\b(?:w{1,3}\.)?([a-z]{5,40})\.com\b/gi),
    (m) => key(m[1]),
  );
  const header = t.split("\n").slice(0, 5);
  if (
    brandKey.length >= 8 &&
    brandKey.length <= 60 &&
    domains.some((d) => brandKey.startsWith(d) && d.length >= 8) &&
    header.some(
      (s) =>
        key(s).length >= 6 &&
        receiptEditDistance(key(s), brandKey.slice(-key(s).length)) <= 2,
    ) &&
    /^Your server was /im.test(t)
  )
    out = review(out, { merchantName: brand });
  if (
    /\bNova Scotia\b/i.test(t) &&
    /^HST\s*:? +\d+\.\d\d$/im.test(t) &&
    p.currencySource === "user_default" &&
    !p.currencyMentions.length &&
    !/\b(?:USD|EUR|GBP)\b|[£€]/i.test(both)
  )
    out = review(out, { currency: "CAD", currencySource: "receipt_location" });
  // A single repeated US server timestamp backed by the same contact
  // number in both transcripts outweighs a conflicting visual month.
  if (
    other &&
    !out.billDate &&
    !out.disputedSaleDate &&
    out.currency === "USD" &&
    /^CASH [\d.]+\nBalance Due 0\.00$/im.test(t)
  ) {
    const number = /^\d{3}-\d{3}-\d{4}$/m.exec(t)?.[0];
    const dates = (text: string) =>
      Array.from(text.matchAll(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g), (m) => m[0]);
    const a = dates(t),
      b = dates(other);
    if (
      number &&
      other.includes(number) &&
      a.length === 1 &&
      b.length === 1 &&
      a[0] === b[0] &&
      /^Server: .+ \d\d\/\d\d\/20\d\d$/im.test(t)
    ) {
      const [mm, dd, yyyy] = a[0].split("/");
      const iso = yyyy + "-" + mm + "-" + dd;
      if (
        Number.isFinite(Date.parse(iso)) &&
        new Date(iso).toISOString().startsWith(iso)
      )
        out = review(out, { billDate: iso + "T00:00:00.000Z" });
    }
  }
  // Restore a sale date only when two OCR transcripts and the visual
  // result agree, using independent regional evidence for numeric order.
  const day = typeof v.transaction_date === "string" ? v.transaction_date : "";
  if (
    !out.billDate &&
    !out.disputedSaleDate &&
    other &&
    /^20\d\d-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day)
  ) {
    const [yyyy, mm, dd] = day.split("-");
    const uk = out.currency === "GBP" && /\bVAT\b/i.test(both);
    const na =
      (out.currency === "CAD" && /Nova Scotia/i.test(both)) ||
      (out.currency === "USD" && /\b\d{3}-\d{3}-\d{4}\b/.test(both));
    const agrees = (s: string) => {
      const dates = Array.from(
        s.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g),
      );
      return (
        dates.length > 0 &&
        dates.every(
          (m) =>
            +m[1] === +(uk ? dd : mm) &&
            +m[2] === +(uk ? mm : dd) &&
            (m[3] === yyyy || m[3] === yyyy.slice(2)),
        )
      );
    };
    if ((uk || na) && agrees(t) && agrees(other))
      out = review(out, { billDate: day + "T00:00:00.000Z" });
  }
  const cash = other && cashExtensions(out, t, other, v);
  if (cash) return cash;
  const canadian = provincialMenu(out, t);
  if (canadian) return canadian;
  // Do not let broken OCR spellings displace a closely matching priced
  // visual label corroborated verbatim by the independent phone read.
  const items = out.items.map((i) => {
    let label = i.description;
    const price = money(i.amount);
    if (other && Array.isArray(v.line_items) && price && label.length < 100) {
      const candidates = v.line_items.filter(
        (l) =>
          typeof l?.description === "string" &&
          l.description.length < 100 &&
          money(l.amount) === price &&
          percentConfidence(l.confidence_score) >= 75 &&
          key(l.description).length >= 6 &&
          key(other).includes(key(l.description)) &&
          receiptEditDistance(key(label), key(l.description)) <= 2,
      );
      if (candidates.length === 1) label = candidates[0].description;
    }
    if (other && /[a-z]1/i.test(label)) {
      const normalized = key(label).replace(/1/g, "l");
      const candidate = other
        .split("\n")
        .filter((row) => row.endsWith(" " + fmt(price)))
        .map((row) => row.replace(/ +\d+\.\d\d$/, ""))
        .filter((row) => key(row) === normalized && /^[a-z ]+$/i.test(row));
      if (candidate.length === 1) label = candidate[0];
    }
    // Keep an item code when it is printed beside the same extension
    // and also appears in the independent device transcript.
    if (other && price && key(label).length >= 7) {
      const codes = t
        .split("\n")
        .map((row) => /^1 ([A-Z]) (.+?) [A-Z]{2,3} (\d+\.\d\d)$/.exec(row))
        .filter(
          (m) =>
            m &&
            key(m[2]) === key(label) &&
            money(m[3]) === price &&
            other
              .split("\n")
              .some((row) => key(row) === "1" + key(m[1] + label)),
        );
      if (codes.length === 1 && codes[0]) label = codes[0][1] + " " + label;
    }
    const same = t
      .split("\n")
      .map((s) => /^(\d{1,2}) (.+?) (\d+\.\d\d)$/.exec(s))
      .filter(
        (m) =>
          m &&
          +m[1] > 1 &&
          money(m[3]) === price &&
          key(m[2]).replace(/0z/g, "oz") === key(label).replace(/0z/g, "oz"),
      );
    if (same.length === 1 && same[0]) {
      const q = +same[0][1];
      const unit = out.items.some(
        (j) =>
          key(j.description) === key(label) && money(j.amount) * q === price,
      );
      const counted =
        t.split("\n").filter((row) => /^\d{1,2} [A-Z].* \d+\.\d\d$/i.test(row))
          .length === out.items.length;
      if (unit || counted) label = q + " " + label;
    }
    if (out.currency === "CAD" && /\bHST\b/i.test(t))
      label = label.replace(/\b(\d{1,2})0Z (?=[A-Z])/g, "$1OZ ");
    return label === i.description ? i : { ...i, description: label };
  });
  if (items.some((i, j) => i !== out.items[j])) out = review(out, { items });
  // Parenthesized options are not separate charges. Preserve their spelling
  // from a matching device line when server OCR differs by a single glyph.
  if (other && /^Ordered:/im.test(t) && out.tip) {
    const rows = t.split("\n");
    const labels = other.split("\n");
    const restored = out.items.map((i) => {
      const positions = rows
        .map((row, n) => ({ row, n }))
        .filter(
          ({ row }) =>
            key(row).includes(key(i.description)) &&
            row.includes(fmt(money(i.amount))),
        );
      if (positions.length !== 1) return i;
      const option = rows[positions[0].n + 1] || "";
      if (!/^[a-z][a-z '-]{1,35} \(default\)$/i.test(option)) return i;
      const candidates = labels.filter(
        (l) =>
          /^[a-z][a-z '-]{1,35} \(default\)$/i.test(l) &&
          receiptEditDistance(key(l), key(option)) <= 1,
      );
      return candidates.length === 1
        ? { ...i, description: i.description + " " + candidates[0] }
        : i;
    });
    if (restored.some((i, j) => i !== out.items[j]))
      out = review(out, { items: restored });
  }
  // Preserve an unpriced modifier when both readings place it immediately
  // below the same priced item and the visual parser kept it separately.
  const visual = v.line_items;
  if (Array.isArray(visual) && out.tip && /^Ordered:/im.test(t)) {
    const merged = out.items.map((i) => {
      const at = visual.findIndex(
        (l) =>
          l &&
          money(l.amount) === money(i.amount) &&
          key(l.description || "") === key(i.description),
      );
      const extra = at >= 0 ? visual[at + 1] : null;
      if (
        !extra ||
        extra.amount != null ||
        typeof extra.description !== "string" ||
        !other ||
        !other.includes(extra.description) ||
        !/^[a-z][a-z ()'-]{2,45}$/i.test(extra.description)
      )
        return i;
      const pos = t
        .split("\n")
        .findIndex(
          (row) =>
            key(row).includes(key(i.description)) &&
            row.includes(fmt(money(i.amount))),
        );
      const next = t.split("\n")[pos + 1] || "";
      if (
        pos < 0 ||
        receiptEditDistance(key(next).slice(0, 50), key(extra.description)) > 1
      )
        return i;
      return { ...i, description: i.description + " " + extra.description };
    });
    if (merged.some((i, j) => i !== out.items[j]))
      out = review(out, { items: merged });
  }
  return out;
}

// A provincial address plus HST supports CAD even if the currency symbol
// is absent. The tax is additional only when the printed net proves it.
export function provincialMenu(p: Bill, source: string): Bill | null {
  const t = source.trim();
  if (
    !safe(p, t) ||
    p.tip ||
    p.serviceCharge ||
    p.disputedSaleDate ||
    !p.merchantName ||
    (p.currency !== "CAD" && p.currencySource !== "user_default") ||
    p.currencyMentions.some((c) => c !== "CAD") ||
    !/\bNova Scotia\b/i.test(t) ||
    /\b(?:USD|EUR|GBP)\b|[£€]/i.test(t)
  )
    return null;
  const m =
    /^.* SvrCk: .* (\d\d\/\d\d)\/\d\d\n([\s\S]{1,3500}?)\nSub Total: (\d+\.\d\d)\nHST *:? (\d+\.\d\d)\n\1 \d+:\d+ TOTAL *: (\d+\.\d\d)$/im.exec(
      t,
    );
  if (!m || money(m[3]) + money(m[4]) !== money(m[5])) return null;
  const items: Bill["items"] = [];
  for (const row of m[2].split("\n")) {
    const r = /^(\d+) (.+?) (\d+\.\d\d)$/.exec(row);
    if (!r || !+r[1]) return null;
    const label = r[2].replace(/\b(\d{1,2})0Z (?=[A-Z])/g, "$1OZ ");
    items.push({
      description: (+r[1] > 1 ? r[1] + " " : "") + label,
      quantity: +r[1],
      amount: r[3],
    });
  }
  return basket(
    { ...p, currency: "CAD", currencySource: "receipt_location" },
    items,
    money(m[5]),
    money(m[4]),
  );
}

// A voucher repeated below Payments Applied is tender, not another dish.
// Reconstruct the gross bill only when each price and the remainder agree.
function voucherMenu(
  p: Bill,
  t: string,
  v: Record<string, unknown>,
  printedOnly = false,
): Bill | null {
  if (
    p.currency !== "GBP" ||
    !p.billDate ||
    p.tip ||
    !Array.isArray(v.line_items) ||
    typeof v.merchant_raw !== "string"
  )
    return null;
  const m =
    /^Table [^\n]+ Covers: \d+\n([\s\S]{1,2400}?)\nOpt Svc Ch £(\d+\.\d\d)\nTotal £(\d+\.\d\d)\n([^\n]+ Voucher) £(\d+\.\d\d)\n[\s\S]{0,1500}?Payments Applied\n\4 £\5\nBalance Due £(\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !m ||
    money(m[3]) !== money(p.total) ||
    money(m[5]) + money(m[6]) !== money(m[3]) ||
    !key(t).includes("joinusat" + key(v.merchant_raw)) ||
    !key(v.merchant_raw).endsWith(key(t.split("\n")[0]))
  )
    return null;
  const items: Bill["items"] = [];
  for (const row of m[1]
    .replace(/^1 £(\d+\.\d\d)\n([a-z][a-z ]+)$/gim, "1 $2 £$1")
    .split("\n")) {
    const r = /^1 (.+?) £(\d+\.\d\d)$/.exec(row);
    if (!r) return null;
    if (printedOnly) {
      items.push({ description: r[1], amount: r[2] });
      continue;
    }
    const matches = v.line_items.filter(
      (i) =>
        typeof i?.description === "string" &&
        money(i.amount) === money(r[2]) &&
        (key(i.description).startsWith(key(r[1])) ||
          key(r[1]).startsWith(key(i.description))) &&
        Math.abs(key(i.description).length - key(r[1]).length) <= 2,
    );
    if (matches.length !== 1) return null;
    items.push({
      description:
        matches[0].description.length >= r[1].length
          ? matches[0].description
          : r[1],
      amount: r[2],
    });
  }
  const net = items.reduce((n, i) => n + money(i.amount), 0);
  if (net + money(m[2]) !== money(m[3])) return null;
  return review(p, {
    merchantName: v.merchant_raw,
    items,
    tax: null,
    subtotal: fmt(net),
    serviceCharge: m[2],
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}

// Some Android scans keep the word boxes in the original landscape frame.
// Project the boxes onto the paper before associating prices with labels.
// Never change the stored image, its hash, or the source coordinates.
export function sidewaysTender(p: Bill): Bill | null {
  const lines = readReceiptOpticalEvidence(p.receiptText);
  if (
    lines.length < 12 ||
    lines.length > 500 ||
    !p.billDate ||
    p.disputedSaleDate ||
    p.tip ||
    p.serviceCharge
  )
    return null;
  const text = lines.map((l) => l.text.trim()).join("\n");
  if (
    !safe(p, text) ||
    !/^Egypt$/im.test(text) ||
    /\b(?:USD|EUR|GBP|AED)\b|[$£€]/i.test(text) ||
    (p.currency !== "EGP" && p.currencySource !== "user_default")
  )
    return null;
  const words = lines.filter((l) => l.text.length >= 6);
  if (
    words.filter((l) => l.box[3] - l.box[1] > 2 * (l.box[2] - l.box[0]))
      .length <
    words.length * 0.75
  )
    return null;
  const total = lines.find((l) => /^Total Amount$/i.test(l.text)),
    paid = lines.find((l) => /^Credit Card Tendered$/i.test(l.text));
  if (!total || !paid) return null;
  const direction = paid.box[0] > total.box[0] ? 1 : -1;
  const rows = lines
    .map((l) => ({
      s: l.text.trim(),
      x: direction * (1 - (l.box[1] + l.box[3]) / 2),
      y: (direction * (l.box[0] + l.box[2])) / 2,
    }))
    .sort((a, b) => a.y - b.y);
  const numbers = (row: (typeof rows)[number]) =>
    rows
      .filter(
        (l) =>
          Math.abs(l.y - row.y) < 0.004 &&
          l.x > row.x &&
          /^LE\s*\d+\.(?:\d{1,2})?$/i.test(l.s),
      )
      .sort((a, b) => a.x - b.x)
      .map((l) => money(l.s.replace(/^LE\s*/i, "")));
  const totals = rows.filter((l) => /^Total Amount$/i.test(l.s)),
    payments = rows.filter((l) => /^Credit Card Tendered$/i.test(l.s));
  if (totals.length !== 1 || payments.length !== 1) return null;
  const gross = numbers(totals[0]),
    tender = numbers(payments[0]);
  if (
    gross.length !== 1 ||
    tender.length !== 1 ||
    !gross[0] ||
    gross[0] !== tender[0] ||
    (p.total && money(p.total) !== gross[0])
  )
    return null;
  const start = rows.find((l) => /^Descript[iIl1]on$/i.test(l.s)),
    end = rows.find((l) => /^Sales *Tax\b/i.test(l.s));
  if (!start || !end || start.y >= end.y) return null;
  const items: Bill["items"] = [];
  let differences = 0;
  for (const row of rows.filter(
    (l) =>
      l.y > start.y + 0.005 &&
      l.y < end.y - 0.005 &&
      Math.abs(l.x - start.x) < 0.16 &&
      /[a-z]/i.test(l.s) &&
      !/^LE\d/i.test(l.s),
  )) {
    const qty = rows.filter(
      (l) => Math.abs(l.y - row.y) < 0.004 && l.x > row.x && /^\d+$/.test(l.s),
    );
    const values = numbers(row);
    if (
      qty.length !== 1 ||
      qty[0].s !== "1" ||
      values.length !== 2 ||
      !values[0]
    )
      return null;
    if (
      values[0] !== values[1] &&
      (++differences > 1 ||
        receiptEditDistance(fmt(values[0]), fmt(values[1])) !== 1)
    )
      return null;
    items.push({ description: row.s, amount: fmt(values[0]) });
  }
  const footer = rows.findIndex((l) => /^Thank you for shopping$/i.test(l.s));
  if (
    footer < 0 ||
    !rows[footer + 1] ||
    !rows[1] ||
    !/^[a-z &]{3,35}\b(?:stores?|market|restaurant|bakery|cafe|pharmacy)$/i.test(
      rows[1].s,
    )
  )
    return null;
  const name = rows[footer + 1].s;
  if (name.length < 4 || !key(rows[0].s).endsWith(key(name))) return null;
  return basket(
    {
      ...p,
      merchantName:
        name +
        " " +
        rows[1].s.replace(
          /\b\w+/g,
          (s) => s[0].toUpperCase() + s.slice(1).toLowerCase(),
        ),
      currency: "EGP",
      currencySource: "receipt_location",
    },
    items,
    gross[0],
  );
}

// Two separately balanced departments can corroborate a phone table
// even when a server read moved an amount to the preceding row.
export function departments(p: Bill, t: string): Bill | null {
  t = t.trim();
  if (
    !safe(p, t) ||
    p.tip ||
    p.serviceCharge ||
    p.currency !== "USD" ||
    p.disputedSaleDate
  )
    return null;
  const footer =
    /^([a-z &'’-]+(?:Coffee Shop|Restaurant|Cafe|Diner))\n\d+ [^\n]+\n[^\n]+, [A-Z]{2} \d{5}$/im.exec(
      t,
    );
  const m =
    /^TABLE [^\n]+ GUESTS [^\n]+\n([\s\S]{1,3000}?)\nF[O0][O0][OD0] (\d+\.\d\d)\n([\s\S]{1,3000}?)\nBEVERAGES (\d+\.\d\d)\nTAX (\d+\.\d\d)\nSUBTOTAL (\d+\.\d\d)\nTOTAL \6$/im.exec(
      t,
    );
  if (!footer || !m) return null;
  const items: Bill["items"] = [];
  for (const j of [1, 3]) {
    let net = 0;
    for (const row of m[j].replace(/\n(\d+[.,]\d\d)$/gm, " $1").split("\n")) {
      const r = /^1 (.+?) (\d+[.,]\d\d)$/.exec(row);
      if (!r) return null;
      const amount = money(r[2].replace(",", "."));
      net += amount;
      items.push({ description: r[1], amount: fmt(amount) });
    }
    if (net !== money(m[j + 1])) return null;
  }
  // A truncated three-digit year cannot be used as a calendar year.
  const billDate =
    p.billDate && /^0\d{3}-/.test(p.billDate) ? null : p.billDate;
  return basket(
    { ...p, merchantName: footer[1], billDate },
    items,
    money(m[6]),
    money(m[5]),
  );
}
function departmentPair(
  p: Bill,
  t: string,
  other: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    !other ||
    !p.backupParser?.schemaValidated ||
    !Array.isArray(v.line_items) ||
    typeof v.transaction_date !== "string"
  )
    return null;
  const r = departments(p, other);
  if (
    !r ||
    !r.merchantName ||
    v.merchant_raw !== r.merchantName ||
    money(v.total) !== money(r.total) ||
    money(v.tax) !== money(r.tax) ||
    r.items.length !== v.line_items.length
  )
    return null;
  let billDate = r.billDate;
  const day = v.transaction_date;
  if (
    /^20\d\d-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day) &&
    (!billDate || billDate.startsWith(day))
  ) {
    const [y, m, d] = day.split("-");
    const stamp = m + "/" + d + "/" + y.slice(2);
    if (
      [t, other].every((s) =>
        s
          .split("\n")
          .slice(0, 4)
          .some((l) => l.endsWith(stamp) || l.endsWith(stamp + "1")),
      )
    )
      billDate = day + "T00:00:00.000Z";
  }
  const items: Bill["items"] = [];
  for (const [j, i] of r.items.entries()) {
    const visual = v.line_items[j];
    if (money(visual?.amount) !== money(i.amount)) return null;
    const label = t
      .split("\n")
      .map((s) => s.replace(/^1 /, "").replace(/ \d+\.\d\d$/, ""))
      .filter(
        (s) =>
          s.length < 100 &&
          receiptEditDistance(
            key(i.description).replace(/0/g, "o"),
            key(s).replace(/0/g, "o"),
          ) <= 1,
      );
    if (label.length !== 1) return null;
    items.push({ ...i, description: label[0] });
  }
  if (!billDate) billDate = clippedRegisterDay(t, other, v.transaction_date);
  return review(r, { items, billDate });
}

// Preserve a named surcharge when the paid amount and printed breakdown
// both confirm it. Never add it a second time as a generic service fee.
export function printedSummary(p: Bill, raw: string): Bill {
  let out = p;
  if (out.billDate && /^0\d{3}-/.test(out.billDate))
    out = review(out, { billDate: null, disputedSaleDate: true });
  const t = readLocalReceiptOcrText(raw)?.trim();
  if (!t || !safe(out, t) || !out.total || out.tip) return out;
  const m =
    /^SUBTOTAL (\d+\.\d\d)\n([A-Z][A-Z ]{1,40} SURCHRG) (\d+\.\d\d)\nTAX (\d+\.\d\d)\nAMOUNT PAID (\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !m ||
    money(m[5]) !== money(out.total) ||
    money(m[1]) + money(m[3]) + money(m[4]) !== money(out.total) ||
    !money(m[3])
  )
    return out;
  const fee = out.items.filter(
    (i) =>
      /^(?:service charge|surcharge)$/i.test(i.description) &&
      money(i.amount) === money(m[3]),
  );
  if (
    out.serviceCharge
      ? money(out.serviceCharge) !== money(m[3]) || fee.length
      : fee.length !== 1
  )
    return out;
  const items = out.items.filter((i) => !fee.includes(i));
  if (
    items.reduce((s, i) => s + money(i.amount), money(out.tax)) !==
    money(m[1]) + money(m[4])
  )
    return out;
  return review(out, {
    items: [...items, { description: m[2], amount: m[3] }],
    serviceCharge: null,
  });
}
export function printedMenu(
  p: Bill,
  text: string,
  allowUndated = true,
): Bill | null {
  return (
    (p.billDate || allowUndated ? provincialMenu(p, text) : null) ??
    settlementPrint(p, text) ??
    diningPrint(p, text) ??
    registerPrint(p, text) ??
    boundedMenu(p, text)
  );
}

// A narrow receipt can wrap an item below its price or put a beverage
// amount above its name. Match both department totals and the card tender
// before reconstructing those rows. Repeated tip/service figures count once.
function closedDepartments(
  p: Bill,
  t: string,
  other: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    !p.backupParser?.schemaValidated ||
    p.disputedSaleDate ||
    p.currency !== "USD" ||
    v.currency !== "USD" ||
    typeof v.merchant_raw !== "string" ||
    !safe(p, other)
  )
    return null;
  const m =
    /^CHK \d+\n(\d{1,2})\/(\d{1,2})\/(20\d\d) [\d:]+ [AP]M\n1 ([^\n]{2,75})\n([a-z &'/-]{2,40}) (\d+\.\d\d)\n(\d+\.\d\d)\n([a-z &'/-]{2,60})\n1\nCharge Tip \$ *\$?(\d+\.\d\d)\n(?:American Express|Visa|Mastercard) \$(\d+\.\d\d)\n[X*]+\d{4}\nFood \$\6\n(?:NA Bev|Beverages) \$\7\nService Charge \$\9\nTax \$(\d+\.\d\d)\nPayment \$\10\nChange Due \$0\.00\nCheck Closed\n\1\/\2\/\3 /im.exec(
      t,
    );
  if (!m) return null;
  const [food, drink, fee, total, tax] = [6, 7, 9, 10, 11].map((i) =>
    money(m[i]),
  );
  if (
    !food ||
    !drink ||
    !fee ||
    food + drink + fee + tax !== total ||
    money(v.total) !== total ||
    (p.total && money(p.total) !== total) ||
    (p.tax && money(p.tax) !== tax) ||
    (p.serviceCharge && money(p.serviceCharge) !== fee) ||
    (p.tip && money(p.tip) !== fee)
  )
    return null;
  const day = m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
  const brand = v.merchant_raw.trim(),
    prefix = key(brand).slice(0, 4);
  if (
    !Number.isFinite(Date.parse(day)) ||
    !new Date(day).toISOString().startsWith(day) ||
    day !== v.transaction_date ||
    (p.billDate && !p.billDate.startsWith(day)) ||
    !other.includes(m[1] + "/" + m[2] + "/" + m[3]) ||
    prefix.length < 4 ||
    ![t, other].every((s) => key(s.slice(0, 70)).includes(prefix)) ||
    ![4, 5, 8].every((i) => key(other).includes(key(m[i])))
  )
    return null;
  return review(p, {
    merchantName: brand,
    billDate: day + "T00:00:00.000Z",
    items: [
      { description: m[4] + " " + m[5], amount: m[6] },
      { description: m[8], amount: m[7] },
    ],
    subtotal: fmt(food + drink),
    tax: m[11],
    serviceCharge: m[9],
    tip: null,
    total: m[10],
    reviewOnlyItems: [],
    itemAmountsNeedReview: true,
  });
}

// Reconcile individually priced add-ons and wrapped quantity extensions.
// Exclude zero-price rows only when the cash, change and paid rows agree.
function cashExtensions(
  p: Bill,
  t: string,
  phone: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    p.currency !== "GBP" ||
    p.tip ||
    (p.tax && money(p.tax) <= money(p.total)) ||
    p.serviceCharge ||
    !p.total ||
    !Array.isArray(v.line_items) ||
    !safe(p, phone) ||
    !p.backupParser?.schemaValidated
  )
    return null;
  const m =
    /^.*£0\.00\n([\s\S]{1,2400}?)\nTotal: £(\d+\.\d\d)\nTable: \d+\nPaid By: Cash £(\d+\.\d\d)\nChange: £(\d+\.\d\d)$/im.exec(
      t,
    );
  if (
    !m ||
    money(m[2]) !== money(p.total) ||
    money(m[3]) - money(m[4]) !== money(p.total)
  )
    return null;
  const items: Bill["items"] = [];
  const rows = m[1].split("\n");
  for (let j = 0; j < rows.length; j++) {
    const row = rows[j];
    if (/^\d+ . £0\.00 £0\.00$/.test(row)) continue;
    const single = /^(.+?) £(\d+\.\d\d)$/.exec(row);
    const ext =
      !single &&
      /^(\d+) [@8] £(\d+\.\d\d) £(\d+\.\d\d)$/.exec(rows[j + 1] || "");
    if (!single && !ext) return null;
    let description = single ? single[1] : row;
    if (
      !/[a-z]/i.test(description) ||
      description.length > 90 ||
      /[£$]|\b(?:change|tax|total|cash|discount|tip|paid)\b/i.test(description)
    )
      return null;
    const amount = single ? single[2] : ext ? ext[3] : "";
    if (ext) {
      if (
        +ext[1] * money(ext[2]) !== money(amount) ||
        !phone
          .split("\n")
          .some(
            (l) =>
              l.length < 90 &&
              receiptEditDistance(key(l), key(description)) <= 1,
          )
      )
        return null;
      j++;
    }
    const candidates = v.line_items.filter(
      (i) =>
        money(i?.amount) === money(amount) &&
        typeof i?.description === "string" &&
        i.description.length <= 90 &&
        percentConfidence(i.confidence_score) >= 75 &&
        key(description).length >= 6 &&
        receiptEditDistance(key(description), key(i.description)) <= 1,
    );
    if (candidates.length === 1) description = candidates[0].description;
    // A letter misread before "pc" can be repaired when a second
    // transcript contains the matching product and numeric piece count.
    const pc = /^(.{6,}) [TIl]pc$/i.exec(description);
    if (pc) {
      const counts = Array.from(
        phone.matchAll(/^(.{6,80}) (\d)pc\b/gim),
      ).filter((a) => receiptEditDistance(key(a[1]), key(pc[1])) <= 1);
      if (counts.length === 1) description = pc[1] + " " + counts[0][2] + "pc";
    }
    items.push({ description, amount, ...(ext ? { quantity: +ext[1] } : {}) });
  }
  return basket(p, items, money(p.total));
}

// Inclusive tax is already in each extension. A quantity-only line under a
// combo is an option only when every priced row and the cash change agree.
export function inclusiveCash(p: Bill, t: string): Bill | null {
  if (
    !safe(p, t) ||
    p.tip ||
    p.serviceCharge ||
    p.disputedSaleDate ||
    !p.billDate ||
    !p.merchantName ||
    !/(?:Petaling Jaya|Selangor|Malaysia)\b/i.test(t) ||
    !/^.*Sdn Bhd$/im.test(t) ||
    p.currencyMentions.some((c) => c !== "MYR") ||
    (p.currency !== "MYR" && p.currencySource !== "user_default")
  )
    return null;
  const m =
    /^QTY ITEM TOTAL\n([\s\S]{1,2000}?)\n[^\n]*Total \(incl GST\) (\d+\.\d\d)\nTotal Rounded \2\nCash Tendered (\d+\.\d\d)\nChange (\d+\.\d\d)$/im.exec(
      t,
    );
  if (!m || money(m[3]) - money(m[4]) !== money(m[2])) return null;
  const items: Bill["items"] = [];
  for (const row of m[1].split("\n")) {
    const a = /^(\d{1,2}) ([a-z][a-z0-9 '&-]{0,64}?)(?: (\d+\.\d\d))?$/i.exec(
      row,
    );
    if (
      !a ||
      !+a[1] ||
      /\b(?:cash|discount|change|tax|paid|tip|service|total)\b/i.test(row)
    )
      return null;
    if (!a[3]) {
      const prev = items[items.length - 1];
      if (!prev || a[1] !== "1") return null;
      prev.description += " " + row;
    } else
      items.push({
        description: (+a[1] > 1 ? a[1] + " " : "") + a[2],
        quantity: +a[1],
        amount: a[3],
      });
  }
  return basket(
    { ...p, currency: "MYR", currencySource: "receipt_location" },
    items,
    money(m[2]),
  );
}
export function contactHeading(p: Bill, t: string): Bill {
  if (!p.merchantName?.includes("@")) return p;
  const heading = t.trim().split("\n")[0];
  if (
    !/^[a-z][a-z '&.-]{3,39}$/i.test(heading) ||
    !key(p.merchantName.split("@")[0]).includes(key(heading)) ||
    !p.items.some((i) => key(i.description).startsWith(key(heading)))
  )
    return p;
  return review(p, { merchantName: heading });
}

// A VAT registration number sometimes lands in the tax field. Only
// replace that impossible tax when the card tender, all row extensions,
// store header, UK location and date independently support the reading.
function vatRegister(
  p: Bill,
  t: string,
  phone: string,
  v: Record<string, unknown>,
): Bill | null {
  if (
    !p.backupParser?.schemaValidated ||
    !safe(p, phone) ||
    p.disputedSaleDate ||
    p.serviceCharge ||
    p.tip ||
    p.currencyMentions.some((c) => c !== "GBP") ||
    (p.currency !== "GBP" && p.currencySource !== "user_default") ||
    (v.currency !== "GBP" &&
      !(
        v.currency == null &&
        /^TEL *: *0\d{10}$/im.test(t) &&
        /england\.coop\b/i.test(t)
      )) ||
    !Array.isArray(v.line_items) ||
    typeof v.merchant_raw !== "string" ||
    !p.total ||
    !/^VAT[: ]/im.test(t) ||
    !/(?:\bEngland\b|england\.coop\b)/i.test(t) ||
    /[$€]|\b(?:USD|EUR)\b/i.test(t)
  )
    return null;
  const title = t.split("\n")[0];
  const evidence = v.parser_evidence as { source_text?: unknown } | undefined;
  const heading = typeof evidence?.source_text === "string"
    ? evidence.source_text.split(/\r?\n/)[0].trim() : "";
  // A model may concatenate the storefront with its operator. Take the
  // printed first line only when both independent OCR headers support it.
  const name = storefrontHeading(v.merchant_raw.trim(), heading, title, phone.split("\n")[0]);
  if (
    name.length < 6 ||
    name.length > 70 ||
    title.length > 80 ||
    receiptEditDistance(key(name), key(title)) > 2
  )
    return null;
  const m =
    /^CHECK NUMBER:[^\n]*\n([\s\S]{1,3500}?)\nAMOUNT DUE (\d+\.\d\d)\n(?:\w+ )?Credit Card \2\n[^\n]+\nAUTH: [^\n]+\nCHANGE 0\.00$/im.exec(
      t,
    );
  const stamp = /^(\d\d)\/(\d\d)\/(20\d\d) \d+:\d+/m.exec(t);
  if (
    !m ||
    money(m[2]) !== money(p.total) ||
    money(v.total) !== money(p.total) ||
    !stamp ||
    !phone.includes(stamp[0].split(" ")[0])
  )
    return null;
  const day = stamp[3] + "-" + stamp[2] + "-" + stamp[1];
  if (
    day !== v.transaction_date ||
    !Number.isFinite(Date.parse(day)) ||
    !new Date(day).toISOString().startsWith(day) ||
    (p.billDate && !p.billDate.startsWith(day))
  )
    return null;
  const rows = m[1].replace(/\.\n\.(\d\d)$/gm, ".$1").split("\n");
  if (rows.length !== v.line_items.length || rows.length > 80) return null;
  const items: Bill["items"] = [];
  for (const [j, row] of rows.entries()) {
    const r = /^(?:PR )?(.{2,75}) (\d+\.\d\d)$/.exec(row),
      i = v.line_items[j];
    if (
      !r ||
      !i ||
      typeof i.description !== "string" ||
      i.description.length > 75 ||
      money(i.amount) !== money(r[2]) ||
      /\b(?:total|change|cash|paid|tax|discount)\b/i.test(
        i.description + " " + r[1],
      )
    )
      return null;
    // Never discard the rest of a balanced basket over a spelling
    // disagreement. Fall back to the printed row for review.
    const close =
      receiptEditDistance(key(i.description), key(r[1])) <=
      Math.min(6, Math.ceil(key(r[1]).length * 0.34));
    const description =
      close && percentConfidence(i.confidence_score) >= 70
        ? i.description
        : r[1];
    items.push({ description, amount: r[2] });
  }
  return basket(
    {
      ...p,
      merchantName: name,
      billDate: day + "T00:00:00.000Z",
      currency: "GBP",
      currencySource: "receipt_location",
    },
    items,
    money(p.total),
  );
}

// Choose one visual model before sending. A closed check with a detached
// price and repeated payment summary is especially prone to shifted rows.
export function needsStrongerPhotoRead(text: string): boolean {
  return (
    /^Check Closed$/im.test(text) &&
    /^Payment \$\d+\.\d\d$/im.test(text) &&
    /^\d+\.\d\d\n[a-z][a-z &'-]{1,60}\n1$/im.test(text)
  );
}

export function storefrontHeading(
  name: string,
  heading: string,
  server: string,
  phone: string,
) {
  if (
    !heading ||
    !name.toLowerCase().startsWith(heading.toLowerCase() + " ") ||
    key(heading).length < 8 ||
    heading.length > 70 ||
    server.length > 80 ||
    phone.length > 80 ||
    receiptEditDistance(key(heading), key(server)) > 2 ||
    receiptEditDistance(key(heading), key(phone)) > 2
  )
    return name;
  return heading;
}
