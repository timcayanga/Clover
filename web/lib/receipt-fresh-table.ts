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
        Number(i.confidence_score) >= 70 &&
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
