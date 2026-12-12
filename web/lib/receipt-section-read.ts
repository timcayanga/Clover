import { printedOrderingMerchant } from "../../shared/receipt-printed-brand";
import { roundedRegisterRecap } from "./receipt-rounded-recap";
import { printedColumnPairs } from "../../shared/receipt-column-pairs";
import type { ReceiptPreviewResult as Bill } from "./split-bill";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { singlePrintedPurchaseDate } from "./receipt-date-evidence";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const price =
  /(?:^|\s)(?:(?:USD|AUD|CAD|NZD|PHP|EGP|L\.?E\.?|RM|Rs\.?)\s*)?[$₱£€₹]?\s*(\d{1,7}[.,]\d{2})\s*\*?$/i;
const cents = (s: string) => Math.round(Number(s.replace(",", ".")) * 100);
const formatted = (v: number) => (v / 100).toFixed(2);
const totalRole =
  /^(?:grand total|total(?: amount| due| payable)?|net amount|amount due)\s*[:.]?$/i;
const tenderRole =
  /^(?:(?:credit|debit) card(?: tendered)?(?:\s*\([^)]{1,26}\))?|cash(?:\s*\([^)]{1,20}\))?(?: tendered| paid)?|total tendered|mastercard|visa(?:\s+visa)?(?:\s+[*\d-]+)?|payment received)$/i;
const changeRole = /^change(?: due| cash(?:\s*\([^)]*\))?)?$/i;
const nonPurchase =
  /^(?:stan\b|rrn\b|txn\b|tid\b|auth code\b|inv[#h]|invoice\s*(?:#|no)|driver (?:no|id)|tax[il] (?:no|reg)|serial\b|rpm\b|case no|merchant id|terminal id|term\s*(?:id|no|#)|time\s*[:#]|ref[#:]|auth[#:]|pickup\b|drop off\b|plate no|transaction (?:no|number)|congratulations\b|thank you\b|tel\b)/i;
const tableHeader =
  /\b(?:descr[i1]pt[i1l]on|item(?: name)?)\b.*(?:price|qty|amount|total)\b/i;
const summaryStart =
  /^(?:sub\s*total|grand total|total\b|net amount|sales\s*tax\b|vat\b|payment\b)/i;
const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
function amountRow(text: string) {
  if (/^change(?: due)?\s*:\s*-\d+[.,]\d{2}$/i.test(text))
    text = text.replace(/-([0-9])/, "$1");
  const m = price.exec(text.replace(/(\d)\s*(L\.?E\.?|EGP|USD)$/i, "$1"));
  if (!m || m.index === 0) return null;
  return {
    name: text
      .slice(0, m.index)
      .trim()
      .replace(/[:.]+$/, "")
      .trim(),
    value: cents(m[1]),
  };
}

// A tax summary can be transcribed as a purchase as well as a recap.
// Remove it only when both the basket and the separate settlement prove
// that its value is already included in the printed product prices.
function grossTaxRecap(p: Bill, rows: string[]): Bill | null {
  if (
    !p.total ||
    p.items.length < 2 ||
    p.reviewOnlyItems?.length ||
    [p.tip, p.serviceCharge, p.rounding, p.discount].some(Number)
  )
    return null;
  const taxLabel = /^(?:gst|vat|sales tax|tax)$/i;
  const charges = p.items.filter((i) => taxLabel.test(i.description.trim()));
  if (charges.length !== 1 || !charges[0].amount) return null;
  const base = p.items.filter((i) => i !== charges[0]);
  const gross = cents(p.total),
    tax = cents(charges[0].amount);
  if (
    !(tax > 0 && gross > tax) ||
    base.some((i) => !i.amount || cents(i.amount) <= 0) ||
    base.reduce((n, i) => n + cents(i.amount!), 0) !== gross
  )
    return null;
  const priced = rows.map(amountRow);
  const starts = priced.flatMap((v, i) =>
    v && /^sub[ -]?total$/i.test(v.name) ? [i] : [],
  );
  if (starts.length !== 1) return null;
  const start = starts[0],
    [net, levy, total, paid] = priced.slice(start, start + 4);
  if (
    !net ||
    !levy ||
    !total ||
    !paid ||
    net.value + tax !== gross ||
    !taxLabel.test(levy.name) ||
    levy.value !== tax ||
    !totalRole.test(total.name) ||
    total.value !== gross ||
    !/^(?:(?:debit|credit) card|card|visa|mastercard)$/i.test(paid.name) ||
    paid.value !== gross ||
    priced.slice(start + 4).some(Boolean)
  )
    return null;
  const merchandise = priced.slice(0, start).filter((v) => v !== null);
  if (
    base.length !== merchandise.length ||
    !base.every(
      (item, i) =>
        key(item.description) === key(merchandise[i].name) &&
        cents(item.amount!) === merchandise[i].value,
    )
  )
    return null;
  const labelled = rows.slice(0, start).flatMap((row) => {
    const m = /^(?:restaurant|merchant|store name)\s*:\s*(.{2,70})$/i.exec(row);
    return m ? [m[1].trim()] : [];
  });
  const merchant =
    labelled.length === 1 &&
    p.merchantName &&
    key(labelled[0]) === key(p.merchantName)
      ? p.merchantName
      : undefined;
  return {
    ...p,
    items: base,
    tax: formatted(tax),
    requiresReview: true,
    ...(merchant
      ? {
          sectionEvidence: {
            currency: p.currency,
            total: p.total,
            merchant,
            items: base.map((i) => ({
              description: i.description,
              amount: i.amount!,
            })),
          },
        }
      : {}),
  };
}

// A meter can print the line extension with a lost decimal point. Accept
// that reading only when every charge sums to both the printed total and
// the separately approved card purchase in the same explicit currency.
function paidMeterCharges(p: Bill, rows: string[]): Bill | null {
  if (p.discount || p.rounding || p.tip || p.serviceCharge) return null;
  if (
    !rows.some((s) => /^pick ?up\b/i.test(s)) ||
    !rows.some((s) => /^drop ?off\b/i.test(s)) ||
    !rows.some((s) => /^approved(?:\s+0+)?$/i.test(s))
  )
    return null;
  const paid = rows.filter((s) => /^purchase\s+/i.test(s));
  const payment =
    paid.length === 1 &&
    /^purchase\s+(AUD|NZD|CAD|USD)\s+\$?(\d+\.\d{2})$/i.exec(paid[0]);
  if (
    !payment ||
    p.currency !== payment[1].toUpperCase() ||
    p.disputedSaleDate ||
    (p.total && cents(p.total) !== cents(payment[2]))
  )
    return null;
  const start = rows.findIndex((s) => /^fare\b/i.test(s));
  const end = rows.findIndex((s, i) => i > start && /^total\s+\$/i.test(s));
  if (start < 0 || end <= start || end - start > 12) return null;
  const amounts = rows
    .slice(start, end + 1)
    .map((s) => /^(.+?)\s+\$(\d+)[. ](\d{2})$/.exec(s));
  const items: Bill["items"] = [];
  for (const r of amounts.slice(0, -1)) {
    if (
      !r ||
      !/^(?:fare(?: inc(?:l)?\.? (?:gst|tax))?|service fee(?: gst)?|toll|tip|levy|extras?)$/i.test(
        r[1],
      )
    )
      return null;
    items.push({ description: r[1], amount: r[2] + "." + r[3] });
  }
  const printed = amounts[amounts.length - 1];
  if (
    !printed ||
    cents(payment[2]) !== cents(printed[2] + "." + printed[3]) ||
    items.reduce((sum, item) => sum + cents(item.amount!), 0) !==
      cents(payment[2])
  )
    return null;
  const thanks = rows
    .slice(0, 5)
    .map((s) => /^thank you for using (.{2,50})$/i.exec(s))
    .filter((m) => m !== null);
  const top = rows.slice(0, 2);
  const merchant =
    thanks.length === 1 &&
    [top[0], top.join(" ")].some((s) => key(s) === key(thanks[0][1]))
      ? thanks[0][1]
      : undefined;
  const dateRows = rows.filter((s) => /^datetime\s+/i.test(s));
  const date =
    dateRows.length === 1 ? singlePrintedPurchaseDate(dateRows[0]) : null;
  return {
    ...p,
    merchantName: merchant ?? p.merchantName,
    items,
    total: payment[2],
    billDate: p.billDate ?? date,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(65, p.confidence),
    sectionEvidence: {
      currency: p.currency,
      merchant,
      total: payment[2],
      date: date && (!p.billDate || p.billDate === date) ? date : undefined,
      items: items.map((i) => ({
        amount: i.amount!,
        description: i.description,
      })),
    },
  };
}

export function readReceiptSections(
  p: Bill,
  lines: OpticalTextLine[],
  optics: OpticalTextLine[] = [],
): Bill {
  if (
    p.invoiceSuggestion ||
    p.currency === "MIXED" ||
    p.participants.length ||
    p.splitAllocations.length ||
    lines.length < 4 ||
    lines.length > 300 ||
    p.currencyWarning ||
    p.checkedLayout
  )
    return p;
  const rows = lines.map((l) => l.text.trim());
  const source = rows.join("\n");
  if (
    classifyUnsettledPurchaseDocument(source) ||
    /\b(?:refund(?:ed)?|void(?:ed)?|declined|balance forward|pre-authorization)\b/i.test(
      source,
    )
  )
    return p;
  const rounded = roundedRegisterRecap(p, rows);
  if (rounded) return rounded;
  const gross = grossTaxRecap(p, rows);
  if (gross?.sectionEvidence?.merchant) return gross;
  p = gross ?? p;
  const meter = paidMeterCharges(p, rows);
  if (meter) return meter;
  const fares = rows.flatMap((s, i) => {
    const match = /^fare\s*:\s*(PHP|₱|P)\s*(\d+[.,]\d{2})$/i.exec(s);
    return match ? [{ amount: formatted(cents(match[2])), index: i }] : [];
  });
  const operator = rows
    .slice(0, 4)
    .filter((s) => /^[\p{L}][\p{L} .&'-]{1,40} (?:taxi|cab[s]?)$/iu.test(s));
  if (
    fares.length === 1 &&
    operator.length === 1 &&
    /^.*(?:official receipt).*$/im.test(source) &&
    /^(?:run time|run tine|distance)\s*:/im.test(source) &&
    /^plate no[ .:]/im.test(source) &&
    !/\b(?:tip|extras?|discount|toll|service fee|surcharge|total)\b/i.test(
      source,
    ) &&
    fares[0].amount !== "0.00" &&
    (!p.total || Number(p.total) === Number(fares[0].amount)) &&
    !p.currencyMentions?.some((c) => c !== "PHP") &&
    (/\b(?:LTFRB|LTPRB|Philippines)\b/i.test(source) ||
      /^(?:PHP|₱)/i.test(rows[fares[0].index].replace(/^fare\s*:\s*/i, "")))
  ) {
    const stamp = rows.filter((s) => /^date\s*:/i.test(s));
    const date =
      stamp.length === 1 && !p.disputedSaleDate
        ? singlePrintedPurchaseDate(
            stamp[0].replace(
              /^(date\s*:\s*)([a-z0]{3})-(\d{1,2})-(20\d{2})$/i,
              (_, lead, month, day, year) =>
                lead + day + " " + month.replace(/0/g, "O") + " " + year,
            ),
          )
        : null;
    const items = [{ description: "Fare", amount: fares[0].amount }];
    return {
      ...p,
      merchantName: operator[0],
      total: fares[0].amount,
      currency: "PHP",
      currencySource: "receipt_location",
      billDate: p.billDate ?? date,
      items,
      requiresReview: true,
      itemAmountsNeedReview: true,
      confidence: Math.min(p.confidence, 65),
      sectionEvidence: {
        merchant: operator[0],
        date: date ?? undefined,
        total: fares[0].amount,
        currency: "PHP",
        items,
      },
    };
  }
  const values = rows.map(amountRow);
  const bodyStart = rows.findIndex(
    (s) => tableHeader.test(s) || /^sales receipt$/i.test(s),
  );
  const masthead = rows.slice(0, bodyStart >= 0 ? Math.min(bodyStart, 8) : 5);
  const signoff = rows.flatMap((s) => {
    const match =
      /^(?:thank you for (?:shopping (?:with|at)|choosing|using)|welcome to) (.{2,64})[!.]?$/i.exec(
        s,
      );
    return match ? [key(match[1])] : [];
  });
  // A second independent brand impression confirms the heading. A person,
  // address or slogan at the top of a ticket is insufficient on its own.
  const brands = masthead.filter(
    (s) =>
      /^[\p{L}][\p{L} '&.-]{1,55}$/u.test(s) &&
      !/receipt|invoice|thank you|welcome|customer copy/i.test(s) &&
      signoff.includes(key(s)),
  );
  let merchant =
    new Set(brands.map(key)).size === 1 ? brands[0] : p.merchantName;
  const start = rows.findIndex((s) => tableHeader.test(s));
  const end = rows.findIndex((s, i) => i > start && summaryStart.test(s));
  const footer = values.slice(Math.max(end, 0));
  const collect = (role: RegExp) =>
    footer.flatMap((r) => (r && role.test(r.name) ? [r.value] : []));
  const totals = collect(totalRole),
    tenders = collect(tenderRole),
    changes = collect(changeRole);
  const total = totals[0];
  // A matching tender or a separate net total supports the payable even if individual rows remain unreadable.
  let supported =
    total > 0 &&
    totals.every((v) => v === total) &&
    changes.length <= 1 &&
    (tenders.length
      ? tenders.every((v) => v - (changes[0] ?? 0) === total)
      : totals.length > 1 &&
        new Set(
          footer
            .filter((r) => r && totalRole.test(r.name))
            .map((r) => key(r!.name)),
        ).size > 1);
  let products: Bill["items"] = [];
  if (start >= 0 && end > start + 1 && end - start <= 101) {
    // Word rows keep the native reading order and positions. Only combine a wrapped label
    // with the following price inside the product table, never across a summary boundary.
    let wrapped = "";
    let priorUnitVerified = false;
    for (let i = start + 1; i < end; i++) {
      const s = rows[i],
        row = values[i];
      // Weighted retail lines may print whole-pound extensions (15 LE)
      // beside decimal quantities and separately priced units (1.000@15.00).
      const weighed =
        /^(.+?)\s+(\d{1,3}(?:\.\d{1,3})?)\s*@\s*(\d+(?:[.,]\s?\d{2})?)\s*(?:L[\s.]*E\.?|EGP)\s+(\d+(?:[.,]\d{1,2})?)\s*(?:L[\s.]*E\.?|EGP)$/i.exec(
          s,
        );
      if (weighed && !wrapped && p.currency === "EGP") {
        const quantity = Number(weighed[2]),
          unit = cents(weighed[3].replace(/\s/g, "")),
          amount = cents(weighed[4]);
        if (
          !quantity ||
          !amount ||
          !/\p{L}/u.test(weighed[1]) ||
          Math.round(quantity * unit) !== amount
        ) {
          products = [];
          break;
        }
        products.push({
          description: weighed[1],
          amount: formatted(amount),
          quantity,
          unitPrice: formatted(unit),
        });
        continue;
      }
      if (/^[-= ]+$/.test(s)) continue;
      // A split decimal from the unit-price column can leave a lone zero.
      // The preceding row must already prove quantity × unit = extension.
      if (s === "0" && priorUnitVerified && !wrapped && i + 1 === end) continue;
      priorUnitVerified = false;
      if (!row && !wrapped && /^[\p{L}][\p{L} '&/-]{1,48}$/u.test(s)) {
        wrapped = s;
        continue;
      }
      if (
        !row ||
        !row.value ||
        nonPurchase.test(row.name) ||
        tenderRole.test(row.name)
      ) {
        products = [];
        break;
      }
      let name = row.name;
      // Some registers put quantity and unit price under the extended price.
      // Only remove a numeric item code when the printed schema and this
      // second row independently describe a complete POS entry.
      const detail =
        /^(\d{1,3})\s*[@×]\s*(?:L\.?E\.?|EGP|USD|PHP|[$₱£€])?\s*(\d+[.,]\d{2})$/i.exec(
          rows[i + 1] ?? "",
        );
      if (detail && i + 1 < end && !wrapped) {
        const quantity = Number(detail[1]);
        if (!quantity || quantity * cents(detail[2]) !== row.value) {
          products = [];
          break;
        }
        const code =
          /^item\s+description\s+amount$/i.test(rows[start]) &&
          /^\d+\s+([\p{L}].+)$/u.exec(name);
        products.push({
          description: code ? code[1] : name,
          quantity,
          unitPrice: formatted(cents(detail[2])),
          amount: formatted(row.value),
        });
        i++;
        continue;
      }
      const weighted =
        /^(.+?)\s+(\d{1,3}(?:[.,]\d{1,3})?)\s*[@×x]\s*(\d+[.,]\d{2})(?:\s*(?:L\.?E\.?|USD|EGP))?$/i.exec(
          name,
        );
      const unit =
        /\s+(?:(?:LE|USD|RM|EGP)\s*)?[$₱£€]?(\d+[.,]\d{1,2})\s+(\d{1,3})$/i.exec(
          name,
        );
      if (weighted) {
        const count = Number(weighted[2].replace(",", "."));
        if (
          !(count > 0) ||
          Math.round(count * cents(weighted[3])) !== row.value
        ) {
          products = [];
          break;
        }
        name = weighted[1];
      } else if (unit) {
        if (+unit[2] < 1 || cents(unit[1]) * Number(unit[2]) !== row.value) {
          products = [];
          break;
        }
        name = name.slice(0, unit.index);
      }
      if (!/\p{L}{2}/u.test(name) || /\d+[.,]\d{2}/.test(name)) {
        products = [];
        break;
      }
      products.push({
        description: [wrapped, name].filter(Boolean).join(" "),
        amount: formatted(row.value),
        ...(weighted
          ? {
              quantity: Number(weighted[2].replace(",", ".")),
              unitPrice: formatted(cents(weighted[3])),
            }
          : unit
            ? {
                quantity: Number(unit[2]),
                unitPrice: formatted(cents(unit[1])),
              }
            : {}),
      });
      priorUnitVerified = Boolean(unit || weighted);
      wrapped = "";
    }
    if (wrapped) products = [];
  }
  // A missing change cell makes the tender arithmetic inconclusive. Use
  // a complete second reading of the item column only if its extensions sum
  // exactly to the printed payable. An explicit disagreement still wins.
  if (
    total > 0 &&
    totals.every((v) => v === total) &&
    (!products.length || !supported) &&
    (!p.total || cents(p.total) === total) &&
    optics.length &&
    (!tenders.length ||
      supported ||
      (!changes.length && tenders.every((v) => v >= total)))
  ) {
    const paired = printedColumnPairs(optics, formatted(total));
    if (paired) {
      products = paired;
      supported = true;
    }
  }
  const reconciled =
    supported &&
    (!p.total || cents(p.total) === total) &&
    products.length > 0 &&
    products.reduce((n, i) => n + cents(i.amount!), 0) === total &&
    !p.discount &&
    !p.serviceCharge &&
    !p.tip &&
    !p.rounding;
  const items = reconciled
    ? products
    : p.items.filter((i) => {
        if (
          !nonPurchase.test(i.description) &&
          !tenderRole.test(i.description.replace(/[:.]$/, "").trim())
        )
          return true;
        // Require the corresponding administrative/payment row in the optical reading.
        return !rows.some(
          (s) =>
            key(s).startsWith(key(i.description)) &&
            (nonPurchase.test(s) || tenderRole.test(amountRow(s)?.name ?? "")),
        );
      });
  const payable =
    supported && (!p.total || cents(p.total) === total)
      ? formatted(total)
      : p.total;
  const proof: NonNullable<Bill["sectionEvidence"]> = { currency: p.currency };
  if (supported && payable === formatted(total)) {
    proof.total = payable;
    proof.printedCurrency =
      p.currencyMentions?.includes(p.currency) ||
      (p.currency === "EGP" &&
        /\bEgypt\b/i.test(source) &&
        rows.filter((s) => /\d\s*L\.?E\.?\s*$/i.test(s)).length >= 2);
  }
  const denom =
    p.currencySource === "user_default" &&
    !p.currencyMentions?.length &&
    proof.total &&
    /\b(?:Cairo|Egypt)\b/i.test(source) &&
    rows.filter((row) => /\d\s*L[.]?E[.]?(?:\s|$)/i.test(row)).length >= 2 &&
    !/\b(?:USD|EUR|GBP|AED|SAR|CAD|AUD|CHF)\b|[$€£₱]\s*\d|\d\s*[$€£₱]/.test(
      source,
    )
      ? "EGP"
      : p.currency;
  if (denom !== p.currency) {
    proof.currency = denom;
    proof.printedCurrency = true;
  }
  // A logo's leading pictogram can be transcribed as a letter. Only trim
  // it when the footer independently spells the complete first word and a
  // separate line directly under the logo is a business descriptor.
  const descriptor = rows[1] ?? "";
  if (
    proof.total &&
    /^(?:(?:food|department|grocery|retail|book) stores?|supermarkets?|restaurants?|pharmacies)$/i.test(
      descriptor,
    )
  ) {
    const farewell = rows.findIndex((row) =>
      /^thank you for shopping(?: at)?[!.]?$/i.test(row),
    );
    const brand =
      farewell >= 0 && /^([\p{L}]{4,})(?:\s|$)/u.exec(rows[farewell + 1] ?? "");
    if (
      brand &&
      (key(rows[0]) === key(brand[1]) ||
        key(rows[0]).slice(1) === key(brand[1]))
    ) {
      merchant = brand[1] + " " + descriptor;
      proof.merchant = merchant;
    }
  }
  const orderMerchant = printedOrderingMerchant(rows);
  if (orderMerchant) {merchant=orderMerchant;proof.merchant=orderMerchant;}
  if (new Set(brands.map(key)).size === 1 && merchant)
    proof.merchant = merchant;
  const dateRows = rows.filter((s) =>
    /^(?:sale date|purchase date|date)\s*:/i.test(s),
  );
  if (
    !p.disputedSaleDate &&
    p.billDate &&
    dateRows.length === 1 &&
    !/\/\s*(?:19|20)\b/.test(dateRows[0]) &&
    singlePrintedPurchaseDate(dateRows[0]) === p.billDate
  )
    proof.date = p.billDate;
  // Some print splits one month digit off the timestamp column. Only join
  // two digits when the day fixes the date order, the full year is visible
  // and the same row explicitly labels the transaction clock.
  const splitMonth =
    dateRows.length === 1 &&
    /^date:\s*(1[3-9]|2\d|3[01])\/([01])\s+([0-9])\/(20\d{2})\s+time\s*:/i.exec(
      dateRows[0],
    );
  if (splitMonth && !p.disputedSaleDate && !p.billDate) {
    const date = singlePrintedPurchaseDate(
      splitMonth[1] + "/" + splitMonth[2] + splitMonth[3] + "/" + splitMonth[4],
    );
    if (date) proof.date = date;
  }
  if (
    !proof.merchant &&
    rows.some((s) => /^(?:cashier|transaction)\s*[:#]/i.test(s))
  ) {
    // A printed web address supplies an independent spelling witness for the
    // shop name. Require a unique exact match in the address block, excluding
    // generic address words and free email providers.
    const sites = new Set(
      [...rows, ...optics.map((l) => l.text)].flatMap((s) => {
        const match =
          /^(?:www\.|https?:\/\/(?:www\.)?)([a-z][a-z0-9-]{3,40})\.(?:com|net|org|[a-z]{2})(?:\.[a-z]{2})?\/?$/i.exec(
            s,
          );
        return match &&
          !/^(?:gmail|google|facebook|instagram|outlook|yahoo|hotmail)$/i.test(
            match[1],
          )
          ? [key(match[1])]
          : [];
      }),
    );
    for (const row of [...rows, ...optics.map((l) => l.text)]) {
      const handles =
        /^facebook\s+@?([a-z0-9_]{4,40})\s*[-·|]\s*instagram\s+@?([a-z0-9_]{4,40})$/i.exec(
          row,
        );
      if (handles && key(handles[1]) === key(handles[2]))
        sites.add(key(handles[1]));
    }
    const addressBlock = rows.slice(0, 15);
    const named = addressBlock
      .filter(
        (s, i) =>
          /^address\s*[.:]/i.test(s) ||
          (s.includes(",") &&
            [addressBlock[i - 1], addressBlock[i + 1]].some(
              (k) => k && /^address\s*[:.]?$/i.test(k),
            )),
      )
      .flatMap((s) =>
        s
          .replace(/^address\s*:/i, "")
          .split(",")
          .map((v) => v.trim()),
      )
      .filter(
        (s) => /^[\p{L}][\p{L} '&.-]{2,50}$/u.test(s) && sites.has(key(s)),
      );
    if (new Set(named.map(key)).size === 1) {
      merchant = named[0];
      proof.merchant = merchant;
    }
  }
  // A register logo can occur just once above the smaller branch/address
  // block. Require a closed paid basket, the same optical name selected by
  // the device parser, and a substantially larger printed heading.
  if (
    reconciled &&
    proof.total &&
    !proof.merchant &&
    p.merchantName &&
    /^sales receipt$/i.test(rows[bodyStart] ?? "") &&
    bodyStart >= 3 &&
    p.currencySource !== "user_default" &&
    key(rows[0]) === key(p.merchantName) &&
    /^[\p{L}][\p{L} '&.-]{2,48}$/u.test(rows[0]) &&
    !/\b(?:invoice|receipt|welcome|thank|copy|address|branch|store no)\b/i.test(
      rows[0],
    ) &&
    /^transaction\s*#/im.test(source) &&
    /^cashier\s*:/im.test(source)
  ) {
    const height = (line: OpticalTextLine) => line.box[3] - line.box[1];
    if (
      height(lines[0]) >
      1.8 * Math.max(...lines.slice(1, bodyStart).map(height))
    )
      proof.merchant = p.merchantName;
  }
  if (reconciled && proof.total)
    proof.items = products.map((i) => ({
      description: i.description,
      amount: i.amount!,
    }));
  if (
    !proof.total &&
    !proof.merchant &&
    items.length === p.items.length &&
    payable === p.total &&
    merchant === p.merchantName
  )
    return p;
  return {
    ...p,
    merchantName: merchant,
    items,
    total: payable,
    billDate: p.billDate ?? proof.date ?? null,
    currency: denom,
    ...(denom !== p.currency
      ? { currencySource: "receipt_location" as const }
      : {}),
    sectionEvidence: proof,
    requiresReview: true,
    itemAmountsNeedReview: true,
    confidence: Math.min(p.confidence, 65),
  };
}

export function receiptReviewFocus(p: Bill, lines: OpticalTextLine[] = []) {
  const completeRows =
    !!p.total &&
    p.items.length > 0 &&
    !p.itemAmountsNeedReview &&
    p.items.every((i) => i.amount && cents(i.amount) > 0) &&
    p.items.reduce((n, i) => n + cents(i.amount!), 0) === cents(p.total);
  const fields: string[] = [];
  if (!p.merchantName || (!p.sectionEvidence?.merchant && p.requiresReview))
    fields.push("merchant in the storefront heading");
  if (
    !p.billDate ||
    p.disputedSaleDate ||
    (p.sectionEvidence?.items && !p.sectionEvidence.date)
  )
    fields.push("purchase date in the transaction timestamp");
  if (p.currencyWarning || p.currencySource === "user_default")
    fields.push("currency in the printed payable and tender");
  if (!p.total || (!p.sectionEvidence?.total && p.itemAmountsNeedReview))
    fields.push("final payable in the summary");
  if (!completeRows && !p.sectionEvidence?.items)
    fields.push(
      "printed names, quantities and extended prices inside the item table",
    );
  // Provide region coordinates only when a unique upright table header and
  // its summary delimit the rows. The full photo remains available for context.
  if (fields.some((f) => f.includes("item table"))) {
    const headers = lines.filter(
      (l) =>
        tableHeader.test(l.text) && l.box[2] - l.box[0] > l.box[3] - l.box[1],
    );
    if (headers.length === 1) {
      const top = headers[0].box[1];
      const ends = lines.filter(
        (l) => summaryStart.test(l.text) && l.box[1] > headers[0].box[3],
      );
      const bottom = Math.min(...ends.map((l) => l.box[3]));
      if (bottom > top + 0.04 && bottom <= 1)
        fields.push(
          "inspect the item table between " +
            Math.floor(top * 100) +
            "% and " +
            Math.ceil(bottom * 100) +
            "% of the image height",
        );
    }
  }
  return fields.join("; ");
}
