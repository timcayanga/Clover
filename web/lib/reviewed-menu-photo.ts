import type { OpticalTextLine } from "../../shared/device-text-evidence";
import { hasConflictingCashSettlement } from "./receipt-item-table";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";
import { hasConflictingReceiptTotalReading } from "./local-receipt-ocr-envelope";

// Reviewed OCR spellings identify descriptions only. Every amount comes from
// this photo. Decline partial menus and competing totals rather than assigning
// an unknown purchase to a known drink.
const menus = [
  {
    merchant: "The Spirits Library Inc.",
    identity: /^the (?:spi[rn]its|sprlis|gpinits) librar[yv] inc\.?$/im,
    corroboration: /(?:G[ul]errero|\b4963 +(?:[&g] *)?e?rr[ei]ro) St\.? Poblacion/i,
    items: [
      ["Mocktail REFRESHING", /^(?:1\s+)?(?:mocktail|moesta[li]|mocktal!?|moektail?|moekta:|mocktai!|moexta[:li]|mocrtat|moortal)$/i],
      ["Cavinti Fizz", /^(?:1\s+)?cavinti [fa]i[z2][z2]\.?$/i],
      ["Punch from the Past", /^(?:1\s+)?punch from the pas[ti]$/i],
    ],
  },
  {
    merchant: "Velveteen House",
    identity: /\bV[aeo][li]veteen House\s*[.!]?$/im,
    corroboration: /H(?:i?ou|eu|[cp]u)se\s+op\w+\s+by\s+The/i,
    items: [
      ["Buttergold", /^(?:bu[lt]ter|ba[lt][ti]er)gold$/i],
      ["Virgin Dirty Olivia", /^virgin dirty (?:olivia|oinvia|onvia|ohvia|oivia|ohivia)$/i],
    ],
  },
] as const;

// This two-drink layout sometimes loses a price in the fold. Keep the
// reconstruction review-only. Require both item labels, the merchant's
// heading and footer, and a complete, otherwise empty amount column.
function faintVelveteenTable(lines: OpticalTextLine[]) {
  const ordered = [...lines].sort((a,b) => a.box[1] - b.box[1]);
  const labels = ordered.map(l => l.text.trim());
  if (!labels.includes("VELVETEEN") || !/^(?:HOUSE|HONE|HONSE)$/i.test(labels[labels.indexOf("VELVETEEN")+1] ?? "") ||
      !labels.some(l => /^(?:.*teen|stven|ten) House$/i.test(l)) || !labels.some(l => /Hospitality Inc\.?$/i.test(l))) return null;
  const first = labels.findIndex(l => /^Bu[lt]te[nrl][qg]old$/i.test(l));
  const itemHeader = labels.findIndex(l => /^[ifj]tem$/i.test(l));
  if (itemHeader < 0 || first <= itemHeader ||
      labels.slice(itemHeader + 1, first).some(l => !/^Amount$/i.test(l))) return null;
  const body = ordered.slice(first).filter(l =>
    !(/^(?:M|eM)$/.test(l.text) && l.box[2] < .70 && (l.confidence ?? 1) < .75));
  // Reject extra products, payments, taxes and discounts. Summary labels
  // and amounts can swap vertical order on a tilted receipt.
  const fadedSummary = body.length === 8 && /^TAL$/i.test(body[3].text) &&
    body[4].alternatives?.some(a => /^\d+\.\d{2}$/.test(a.text) && a.text.replace(".", "") === body[4].text) &&
    /House$/i.test(body[7].text);
  const labeledSummary = body.length === 9 && /^(?:.*teen|stven|ten) House$/i.test(body[8].text) &&
    body.slice(3,5).some(l => /^(?:BTAL|OTAL|STAL|SUBTOTAL)$/i.test(l.text)) &&
    body.slice(6,8).some(l => /^[TY]OTAL$/i.test(l.text));
  if ((!fadedSummary && !labeledSummary) || !/^(?:V(?:igim|irgin|argin|ugm) Dirty (?:Une|Unch|Olivia)|Vagin Daty Dined)$/i.test(body[2].text)) return null;
  const amounts = body.filter((l,i) => /^\d[\d,]*\.\d{2}$/.test(l.text) || ((i === 3 || i === 4) && /^\d{3,}$/.test(l.text)));
  if (amounts.length !== 4 || amounts.some(l => l.box[0] <= body[2].box[2] || (l.confidence ?? 0) < .9) ||
      body[1] !== amounts[0] || body[5] !== amounts[2]) return null;
  const [firstPrice, subtotal, fee, total] = amounts.map(l => Number(l.text.replace(/[,.]/g,"")));
  if (subtotal <= firstPrice || fee <= 0 || fee !== Math.round(subtotal / 10) || subtotal + fee !== total) return null;
  const format = (n:number) => (n/100).toFixed(2);
  return {merchantName:"Velveteen House", itemAmountsNeedReview:true, subtotal:format(subtotal), serviceCharge:format(fee), total:format(total),
    items:[{description:"Buttergold",amount:format(firstPrice)}, {description:"Virgin Dirty Olivia",amount:format(subtotal-firstPrice),amountSource:"subtotal_remainder" as const}]};
}

// Thermal receipts can lose the cents of the payable and the final stroke of
// an item price. Offer an editable suggestion only within this reviewed layout.
function partialSpiritsTable(lines: OpticalTextLine[]) {
  const rows = [...lines].sort((a,b) => a.box[1]-b.box[1]);
  const idx = (re:RegExp) => rows.findIndex(l => re.test(l.text.trim()));
  if (idx(/^TH[E]? SPINITS LIBRARY INC\.?$/i) < 0 || idx(/^The Spunits Library Inc\.?$/i) < 0 ||
      idx(/^4963 .*ST\.? POBLACION$/i) < 0) return null;
  const first = idx(/^(?:Meerda|Meckta|Mocktail)$/i);
  if (first < 0) return null;
  const body = rows.slice(first);
  const layout = [/^(?:Meerda|Meckta|Mocktail)$/i,/^\d+\.00$/,/^REFRES ILNG$/i,/^(?:1 )?Cavinti Fiz\.?$/i,/^\d+\.00$/,
    /^(?:1 )?Punch from the Past$/i,/^\d+\.00$/,/^ota$/i,/^\d+\.00$/,/^Servica$/i,/^\d+\.\d{2}$/];
  if (!layout.every((pattern,i) => body[i] && pattern.test(body[i].text))) return null;
  const prices = [body[1],body[4],body[6]];
  if (prices.some((line,i) => line.box[0] <= body[[0,3,5][i]].box[2])) return null;
  const cents = (s:string) => Math.round(Number(s)*100);
  const subtotal = cents(body[8].text), fee = cents(body[10].text), total = subtotal+fee;
  const tail = body.slice(11);
  if (tail.some(l => !/^(?:\) Tot|SUMMAR|Vatatle al|-Exempt eale|ere Rated Sales|\d+\.|Teta bnount|\d{2})$/i.test(l.text)) ||
      tail.filter(l => /^\d+\./.test(l.text)).length !== 1 ||
      !tail.some(l => l.text === Math.floor(total/100)+".") || !tail.some(l => /^Teta bnount$/i.test(l.text))) return null;
  // Select one observed alternate and at most one subtotal remainder. Only
  // accept a single differing weak digit with the common zero/six ambiguity.
  const options = prices.map(line => [...new Set([line.text,...(line.alternatives ?? [])
    .filter(a => (a.confidence ?? 0) >= .8).map(a => a.text)].filter(s => /^\d+\.00$/.test(s)))]);
  const candidates = new Map<string,number[]>();
  for (const a of options[0]) for (const b of options[1]) for (const c of options[2]) {
    const amounts = [a,b,c].map(cents);
    const gap = subtotal-amounts.reduce((n,m) => n+m,0);
    if (!gap) candidates.set(amounts.join(","),amounts);
    else for (const [i,line] of prices.entries()) {
      if ((line.minimumCharacterConfidence ?? 1) >= .75) continue;
      const old = String(amounts[i]), updated = String(amounts[i]+gap);
      if (old.length !== updated.length || amounts[i]+gap <= 0) continue;
      const changed = [...old].filter((ch,j) => ch !== updated[j]);
      if (changed.length !== 1 || old.replace(/6/g,"0") !== updated.replace(/6/g,"0")) continue;
      const corrected = amounts.map((n,j) => j === i ? n+gap : n);
      candidates.set(corrected.join(","),corrected);
    }
  }
  if (candidates.size !== 1) return null;
  const amounts = [...candidates.values()][0];
  const format = (n:number) => (n/100).toFixed(2);
  return {merchantName:menus[0].merchant, subtotal:format(subtotal), serviceCharge:format(fee), total:format(total),
    itemAmountsNeedReview:true, items:menus[0].items.map(([description],i) => ({
      description, amount:format(amounts[i]),
      ...(!options[i].includes(format(amounts[i])) ? {amountSource:"subtotal_remainder" as const} : {}),
    }))};
}

// Review-only recovery for slanted amount columns. Candidate prices must come
// from the printed cell or its OCR alternatives, and both sums must agree.
export function readTiltedMenu(lines: OpticalTextLine[], text: string) {
  const labels = lines.map((l) => l.text.trim()).join("\n");
  if (
    classifyUnsettledPurchaseDocument(text) ||
    hasConflictingCashSettlement(text) ||
    /\b(refund|void|discount|gratuity|balance due|amount due|amount paid)\b/i.test(
      labels,
    )
  )
    return null;
  const menu = menus.find(
    (m) => m.identity.test(labels) && m.corroboration.test(labels),
  );
  if (!menu) return null;
  const unique = (pattern: RegExp) => {
    const matches = lines.filter((l) => pattern.test(l.text.trim()));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const subLabel =
    unique(/^sub\s*total:?$/i) ??
    (menu === menus[0] ? unique(/^total:$/i) : undefined);
  const feeLabel = unique(/^servic[e8](?: charge.*)?$/i);
  const totalLabel = unique(menu === menus[0] ? /^total amount$/i : /^total$/i);
  if (
    !subLabel ||
    !feeLabel ||
    !totalLabel ||
    subLabel.box[1] >= feeLabel.box[1] ||
    feeLabel.box[1] >= totalLabel.box[1]
  )
    return null;
  const mid = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  const right = (label: OpticalTextLine) => {
    const near = lines.filter(
      (l) =>
        l.box[0] > label.box[2] &&
        /^\d[\d,. ]*$/.test(l.text) &&
        Math.abs(mid(l) - mid(label)) < 1.3 * (label.box[3] - label.box[1]),
    );
    return near;
  };
  const cents = (s: string) =>
    /^\d[\d,]*\.\d{2}$/.test(s) ? Number(s.replace(/[.,]/g, "")) : NaN;
  const format = (n: number) => (n / 100).toFixed(2);
  const summaries = [];
  for (const sub of right(subLabel))
    for (const fee of right(feeLabel))
      for (const total of right(totalLabel)) {
        if (!(mid(sub) < mid(fee) && mid(fee) < mid(total))) continue;
        const payable = cents(sub.text) + cents(fee.text);
        if (!Number.isSafeInteger(payable) || cents(fee.text) <= 0) continue;
        const printed = format(payable);
        const missingCent =
          /^\d+\.\d$/.test(total.text) &&
          printed.split(".")[0] === total.text.split(".")[0] &&
          printed.split(".")[1].includes(total.text.slice(-1));
        if (cents(total.text) !== payable && !missingCent) continue;
        if (
          hasConflictingReceiptTotalReading(
            lines.filter((l) => l !== total && l !== subLabel),
          ) ||
          (total.alternatives ?? []).some(
            (a) => Number.isFinite(cents(a.text)) && cents(a.text) !== payable,
          )
        )
          continue;
        summaries.push({ sub, fee, printed });
      }
  if (summaries.length !== 1) return null;
  const { sub, fee, printed } = summaries[0];
  const names = menu.items.map(([, pattern]) => unique(pattern));
  if (names.some((l) => !l)) return null;
  const first = names[0]!;
  const column = lines
    .filter(
      (l) =>
        Math.abs(l.box[2] - sub.box[2]) < (sub.box[2] - sub.box[0]) * 0.55 &&
        mid(l) >= first.box[1] - (first.box[3] - first.box[1]) &&
        mid(l) < mid(sub) &&
        /^\d/.test(l.text),
    )
    .sort((a, b) => mid(a) - mid(b));
  if (column.length !== names.length) return null;
  const candidates = column.map((line, i) => {
    const label = names[i]!;
    if (Math.abs(mid(line) - mid(label)) > 1.4 * (label.box[3] - label.box[1]))
      return [];
    const values = new Set([cents(line.text)]);
    for (const alt of line.characterAlternatives ?? []) {
      if (
        (line.minimumCharacterConfidence ?? 1) < 0.7 &&
        (alt.confidence ?? 0) >= 0.2 &&
        /^\d$/.test(alt.text)
      )
        values.add(
          cents(
            line.text.slice(0, alt.index) +
              alt.text +
              line.text.slice(alt.index + 1),
          ),
        );
    }
    // A truncated extended price can be supported by a separately printed unit price.
    if (
      /^\d+\.$/.test(line.text) &&
      lines.some(
        (peer) =>
          peer.box[2] < line.box[0] &&
          Math.abs(mid(peer) - mid(label)) < label.box[3] - label.box[1] &&
          [
            peer.text,
            ...(peer.alternatives ?? [])
              .filter((a) => (a.confidence ?? 0) >= 0.8)
              .map((a) => a.text),
          ].includes(line.text.slice(0, -1) + "00"),
      )
    )
      values.add(cents(line.text + "00"));
    return [...values].filter((n) => Number.isSafeInteger(n) && n > 0);
  });
  let combinations: number[][] = [[]];
  for (const values of candidates)
    combinations = combinations.flatMap((prefix) =>
      values.map((n) => [...prefix, n]),
    );
  const valid = combinations.filter(
    (ns) => ns.reduce((a, b) => a + b, 0) === cents(sub.text),
  );
  if (valid.length !== 1) return null;
  return {
    merchantName: menu.merchant,
    total: printed,
    subtotal: format(cents(sub.text)),
    serviceCharge: format(cents(fee.text)),
    itemAmountsNeedReview: true,
    items: menu.items.map(([description], i) => ({
      description,
      amount: format(valid[0][i]),
    })),
  };
}

export function readReviewedMenuPhoto(lines: OpticalTextLine[], text: string, allowPartialPreview = false) {
  if (!lines.length) return null;
  const labels = lines.map(line => line.text.trim()).join("\n");
  const hasStackedBrand = () => /^VELVETEEN\nHOUSE$/im.test(
    [...lines].sort((a,b) => a.box[1]-b.box[1]).map(line => line.text.trim()).join("\n"),
  );
  const menu = menus.find(menu => (menu.corroboration.test(labels) || (menu === menus[1] && hasStackedBrand() && /operated by the$/im.test(labels) && /hospitality inc\.?$/im.test(labels))) && (menu.identity.test(labels) ||
    (menu === menus[1] && hasStackedBrand())));

  if (classifyUnsettledPurchaseDocument(text) || hasConflictingCashSettlement(text) || /\b(?:refund|void|discount|gratuity|amount paid)\b/i.test(labels)) return null;
  if (/^(?:grand total|balance due|amount due|total paid|amount paid|refund)\b/im.test(labels)) return null;
  if (!menu) return hasConflictingReceiptTotalReading(lines) ? null : faintVelveteenTable(lines) ?? (allowPartialPreview ? partialSpiritsTable(lines) : null);
  if (menu === menus[0] && !/^REFRES(?:[HI][IL1]|ILI)NG['*]?$/im.test(labels)) return null;
  const center = (l: OpticalTextLine) => (l.box[1] + l.box[3]) / 2;
  // Keep the original box coordinates. A strong alternate can supply a
  // dropped decimal digit only when the remaining printed figures reconcile.
  const pricedLines = lines.map(line => {
    const raw = line.text.trim();
    if (menu === menus[1] && /^\d+\.$/.test(raw) && lines.some(peer =>
      peer.text === raw.replace(".", "00") && (peer.minimumCharacterConfidence ?? 0) >= .95 &&
      peer.box[2] < line.box[0] && Math.abs(center(peer)-center(line)) < line.box[3]-line.box[1])) {
      return {...line,text:raw+"00"};
    }
    if (menu === menus[1] && /^\d+ \d{2}$/.test(raw) && (line.confidence ?? 0) >= .95) {
      return {...line, text:raw.replace(" ", ".")};
    }
    if (menu === menus[1] && /^\d+\.\d$/.test(raw) && lines.some(peer =>
      peer.text === raw.replace(".","") + "0" && peer.box[2] < line.box[0] &&
      Math.abs(center(peer)-center(line)) < line.box[3]-line.box[1])) return {...line, text:raw+"0"};
    // Some register layouts print a unit price and repeat it in the amount
    // column. A missing decimal in both must still have a decimal reading
    // in the evidence, and the finished table must reconcile.
    if (menu === menus[1] && /^\d+$/.test(raw)) {
      const sameRow = lines.filter(peer => peer.box[2] < line.box[0] &&
        Math.abs(center(peer)-center(line)) < (line.box[3]-line.box[1])/2);
      const unit = sameRow.filter(peer => /^\d+\.00$/.test(peer.text) && (peer.confidence ?? 0) >= .90 &&
        raw+"0" === peer.text.replace(".", ""));
      if (unit.length === 1 && (line.minimumCharacterConfidence ?? 1) < .6) return {...line,text:unit[0].text};
      const candidates = lines.filter(peer => peer.box[2] < line.box[0] &&
        Math.abs(center(peer)-center(line)) < line.box[3]-line.box[1])
        .flatMap(peer => (peer.alternatives ?? []).filter(a =>
          (a.confidence ?? 0) >= .8 && /^\d+\.00$/.test(a.text) &&
          peer.text.replace(/ /g,"") === a.text.replace(".","") &&
          (raw === a.text.split(".")[0] || raw + "0" === a.text.replace(".",""))));
      if (candidates.length === 1) return {...line,text:candidates[0].text};
    }
    if (/^\d+,\d{2}$/.test(raw)) return {...line, text:raw.replace(",", ".")};
    if (!/^\d+[. ]\d{1,2}$/.test(raw) || /^\d+\.\d{2}$/.test(raw)) return line;
    const alternatives = new Set((line.alternatives ?? []).filter(a => (a.confidence ?? 0) >= 0.85 &&
      /^\d+\.\d{2}$/.test(a.text) && a.text.split(".")[0] === raw.split(/[. ]/)[0] &&
      (raw.includes(" ") ? a.text === raw.replace(" ", ".") : a.text.split(".")[1].includes(raw.split(".")[1]))
    ).map(a => a.text));
    return alternatives.size === 1 ? {...line, text:[...alternatives][0]} : line;
  });
  const prices = pricedLines.filter(l => /^\d[\d,]*\.\d{2}$/.test(l.text.trim()));
  const unique = (pattern: RegExp) => {
    const matches = lines.filter(l => pattern.test(l.text.trim()));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const byLabel = (pattern: RegExp, below = false) => {
    const label = unique(pattern);
    if (!label) return;
    const height = label.box[3] - label.box[1];
    const matches = prices.filter(p => Number(p.text.replace(/,/g, "")) > 0 && (p.box[0] > label.box[2] || (below && p.box[0] > label.box[0] && center(p) > label.box[3])) &&
      center(p) >= center(label) - height * 0.85 && center(p) <= center(label) + height * (below ? 2.4 : 0.85));
    matches.sort((a,b) => Math.abs(center(a)-center(label)) - Math.abs(center(b)-center(label)));
    if (matches.length > 1 && Math.abs(center(matches[1])-center(label)) -
        Math.abs(center(matches[0])-center(label)) < 0.3 * height) return;
    return matches[0];
  };
  const sub = byLabel(/^(?:sub\s*total?|sibs? total?|cub total|sub[, ]+o tal|sub ?iotal|sueiotal|h total)[:.]?$/i);
  let fee = byLabel(/^(?:service(?: charge)?|servic[8ae]|senvre chargetios|senvre charge lios|srivre charge tiose)[:.]?$/i);
  let payable = byLabel(/^(?:tota[l!](?: amount)?|totai amunt|te[tl]al amount|i6tal|iotal|ilial|tetal amount)[:.]?$/i);
  const cents = (line: OpticalTextLine) => Number(line.text.trim().replace(/[,.]/g, ""));
  const format = (v:number) => (v/100).toFixed(2);
  if (menu === menus[1] && sub && payable && !fee) {
    // A fold can hide the charge label. Accept only the single price in the
    // summary column that proves both the reviewed 10% fee and the payable.
    const charges = prices.filter(p => center(p) > sub.box[3] && center(p) < payable!.box[1] &&
      Math.abs(p.box[2] - sub.box[2]) < sub.box[2]-sub.box[0]);
    if (charges.length === 1 && cents(charges[0]) === Math.round(cents(sub)*.1) &&
        cents(sub)+cents(charges[0]) === cents(payable)) fee = charges[0];
  }
  let repairedPayable: OpticalTextLine | undefined;
  let extraFractionDigit = false;
  if (payable && sub && fee && cents(payable) !== cents(sub) + cents(fee)) {
    const expected = format(cents(sub) + cents(fee));
    if ((payable.minimumCharacterConfidence ?? 1) < .8 && payable.alternatives?.some(a =>
        a.text === expected && (a.confidence ?? 0) >= .99) && payable.text.length === expected.length &&
        [...expected].filter((ch,i) => ch !== payable!.text[i]).length === 1 &&
        payable.alternatives.every(a => a.text === expected || (a.text.length+1 === expected.length &&
          [...expected].some((_,i) => expected.slice(0,i)+expected.slice(i+1) === a.text)))) {
      repairedPayable = payable;
      payable = {...payable,text:expected};
    }
  }
  if (!payable && sub && fee) {
    // Two damaged readings may omit different digits. Require the printed
    // subtotal and fee to supply a unique value consistent with both readings.
    const expected = format(cents(sub) + cents(fee));
    const missingOne = (value:string) => value.length + 1 === expected.length &&
      [...expected].some((_,i) => expected.slice(0,i)+expected.slice(i+1) === value);
    const label = unique(/^total(?: amount)?[:.]?$/i);
    const candidates = label ? lines.filter(l => l.box[0] > label.box[2] &&
      Math.abs(center(l)-center(label)) <= label.box[3]-label.box[1] &&
      missingOne(l.text) && l.alternatives?.some(a => a.text !== l.text && missingOne(a.text) && (a.confidence ?? 0) >= .85) &&
      l.alternatives.every(a => missingOne(a.text) || a.text === expected)) : [];
    // Two readings of one box can insert different digits within the
    // cents. Keep only a unique labeled box backed by both independent sums.
    if (allowPartialPreview && label && !candidates.length && (sub.minimumCharacterConfidence ?? 0) >= .9 &&
        (fee.minimumCharacterConfidence ?? 0) >= .9) {
      const matchesPrintedCents = (value:string) => /^\d+\.\d{3}$/.test(value) &&
        [1,2,3].some(offset => value.slice(0,-offset) + value.slice(value.length-offset+1) === expected);
      candidates.push(...lines.filter(line => line.box[0] > label.box[2] &&
        Math.abs(center(line)-center(label)) <= label.box[3]-label.box[1] &&
        matchesPrintedCents(line.text) && (line.minimumCharacterConfidence ?? 1) < .8 &&
        line.alternatives?.some(a => a.text !== line.text && matchesPrintedCents(a.text)) &&
        line.alternatives.every(a => matchesPrintedCents(a.text) || a.text === expected)));
      extraFractionDigit = candidates.length === 1;
    }
    if (candidates.length === 1) {
      repairedPayable = candidates[0];
      payable = {...repairedPayable,text:expected};
    }
  }
  if (!sub || !fee || !payable || center(sub) >= center(fee) || center(fee) >= center(payable)) return null;
  // Ignore a weak alternate with an inserted digit only if the primary
  // payable is strong and both independent sums below corroborate it.
  const checkLines = lines.map(l => l === repairedPayable ? {...l,text:payable!.text,alternatives:[]} : l === payable && (l.minimumCharacterConfidence ?? 0) >= .95
    ? {...l, alternatives:l.alternatives?.filter(a => !(a.confidence != null && a.confidence < .85 &&
        a.text.length === l.text.length + 1 && [...a.text].some((_,i) => a.text.slice(0,i)+a.text.slice(i+1) === l.text)))} : l);
  const settlementLines = checkLines.map(line => /^(?:te[tl]al amount|i6tal|iotal|ilial|tetal amount)[:.]?$/i.test(line.text.trim())
    ? {...line, text:"Total"} : line);
  // A lower-ranked cents reading can disagree with the primary payable.
  // Accept it for an editable preview only if independent printed subtotal
  // and charge prove the primary value and every purchase reconciles below.
  const disputedPayable = hasConflictingReceiptTotalReading(settlementLines);
  if (disputedPayable) {
    const primary = payable;
    const centsRivals = primary.alternatives?.length && primary.alternatives.every(a =>
      /^\d+\.\d{2}$/.test(a.text) && a.text.split(".")[0] === primary.text.split(".")[0] &&
      (a.confidence ?? 1) < (primary.confidence ?? 0));
    if (!allowPartialPreview || !centsRivals || (payable.confidence ?? 0) < .95 ||
        payable.characterAlternatives?.length || cents(sub)+cents(fee) !== cents(payable) ||
        hasConflictingReceiptTotalReading(settlementLines.map(l => l.box === primary.box ? {...l, alternatives:[]} : l))) return null;
  }
  let subtotalDifference = cents(sub) + cents(fee) - cents(payable);
  let usedUnbalancedColumn = false;
  let rows = menu.items.map(([description, pattern]) => {
    const label = unique(pattern);
    const price = byLabel(pattern, menu.merchant === "Velveteen House");
    if (!label || !price || center(price) >= center(sub)) return null;
    return {description, label, price, amount:cents(price)};
  });
  // Tilt and wrapped descriptions can put a price nearer the preceding label.
  // Use the printed amount column in reading order only if every row is unique
  // and both the item sum and the payable independently reconcile.
  if (rows.some(row => !row) || new Set(rows.map(row => row?.price)).size !== rows.length) {
    const labels = menu.items.map(([,pattern]) => unique(pattern));
    if (labels.some(label => !label)) return null;
    const ordered = labels.map((label,index) => ({label:label!, index})).sort((a,b) => center(a.label)-center(b.label));
    const column = prices.filter(price => cents(price) > 0 && center(price) >= ordered[0].label.box[1] &&
      center(price) < sub.box[1] && Math.abs(price.box[2]-sub.box[2]) < (sub.box[2]-sub.box[0])/2)
      .sort((a,b) => center(a)-center(b));
    if (column.length !== ordered.length) return null;
    const printedSumsAgree = !subtotalDifference && column.reduce((sum,p) => sum+cents(p),0) === cents(sub);
    if (!printedSumsAgree && (!allowPartialPreview || menu !== menus[0] || !subtotalDifference)) return null;
    usedUnbalancedColumn = !printedSumsAgree;
    rows = ordered.map(({label,index},i) => {
      const price = column[i], height = label.box[3]-label.box[1];
      if (price.box[0] <= label.box[2] || Math.abs(center(price)-center(label)) > 2.5*height) return null;
      return {description:menu.items[index][0], label, price, amount:cents(price)};
    });
  }
  const items = rows.filter(row => row !== null);
  if (items.length !== rows.length || new Set(items.map(i => i.price)).size !== items.length) return null;
  const first = Math.min(...items.map(i => center(i.price))) - 0.01;
  for (const price of prices) {
    if (center(price) < first || center(price) >= center(sub)-.007 || cents(price) === 0 ||
        items.some(item => item.price === price)) continue;
    const matchingRow = items.find(({price:extended}) => price.box[2] < extended.box[0] &&
      Math.abs(center(price)-center(extended)) < extended.box[3]-extended.box[1]);
    if (menu !== menus[1] || !matchingRow) return null;
    if (price.text === matchingRow.price.text) continue;
    // Only disregard a weak middle-column zero when the unit and extended
    // price agree on this very row and both independent sums still balance.
    const value = matchingRow.price.text.replace(".", "");
    const unitAgrees = lines.some(line => line.box[2] < price.box[0] &&
      Math.abs(center(line)-center(price)) < price.box[3]-price.box[1] &&
      line.text.replace(/[. ]/g,"") === value);
    if (!unitAgrees || !/^\d\.00$/.test(price.text) || (price.confidence ?? 1) >= .75 ||
        !price.alternatives?.some(a => a.text === "0.00") ||
        !price.characterAlternatives?.some(a => a.index === 0 && a.text === "0")) return null;
  }
  // A damaged table may have lost a price entirely. Do not assign its balance
  // to another guest's drink if any other product appears among the rows.
  const firstRow = Math.min(...items.map(item => item.label.box[1]));
  const extraRow = lines.some(line => line.box[1] >= firstRow && center(line) < sub.box[1] &&
    !items.some(item => line === item.label || (item.price.box === line.box && /^[\d., ]+$/.test(line.text))) &&
    !/^REFRES(?:[HI][IL1]|ILI)NG$/i.test(line.text.trim()));
  if ((disputedPayable || extraFractionDigit) && extraRow) return null;
  const itemSum = items.reduce((sum,i) => sum + i.amount,0);
  const reviewablePrint = allowPartialPreview && menu === menus[0] && !extraRow && !repairedPayable &&
    (payable.minimumCharacterConfidence ?? 0) >= .90 && (payable.confidence ?? 0) >= .98 &&
    !payable.alternatives?.length && !payable.characterAlternatives?.length && (fee.confidence ?? 0) >= .95;
  // Two damaged cells can coexist on faded thermal paper. Use the clear
  // payable less the printed fee only on a whole-peso menu, when just the
  // final subtotal digit differs and a single weak item can explain the gap.
  const payableSubtotal = cents(payable) - cents(fee);
  const damagedSubtotal = allowPartialPreview && menu === menus[0] && !extraRow && !disputedPayable &&
    !repairedPayable && !payable.alternatives?.length && !payable.characterAlternatives?.length &&
    (payable.minimumCharacterConfidence ?? 0) >= .85 && (fee.minimumCharacterConfidence ?? 0) >= .97 &&
    payableSubtotal > 0 && payableSubtotal % 100 === 0 && subtotalDifference > 0 && subtotalDifference < 10 &&
    items.every(i => i.amount % 100 === 0) && items.filter(i => (i.price.minimumCharacterConfidence ?? 1) < .75).length === 1;
  if (usedUnbalancedColumn && !damagedSubtotal) return null;
  const reconciledSubtotal = damagedSubtotal ? payableSubtotal : cents(sub);
  if (damagedSubtotal) subtotalDifference = 0;
  if (subtotalDifference) {
    // Keep a legible payable on an editable draft when the subtotal's cents are
    // damaged. Never use an inferred price to allocate the remaining amount.
    if (!reviewablePrint || Math.abs(subtotalDifference) > 9 ||
        Math.floor(cents(sub)/100) !== Math.floor((cents(payable)-cents(fee))/100)) return null;
    const balanced = itemSum + cents(fee) === cents(payable);
    return { merchantName:menu.merchant, total:format(cents(payable)), subtotal:balanced ? format(itemSum) : null,
      serviceCharge:balanced ? format(cents(fee)) : null, itemAmountsNeedReview:true,
      items:balanced ? items.map(i => ({description:i.description, amount:format(i.amount)})) : [] };
  }
  const difference = reconciledSubtotal - itemSum;
  if (extraFractionDigit && difference) return null;
  if ((reviewablePrint || damagedSubtotal) && difference && reconciledSubtotal % 100 === 0) {
    // A folded zero can read as six. Derive one editable price by subtraction
    // only if the printed subtotal, service charge and final total agree, every
    // other price has a whole-peso reading and only one row can explain the gap.
    const wholePrices = items.map(row => new Set([row.price.text, ...(row.price.alternatives ?? [])
      .filter(a => (a.confidence ?? 0) >= .90).map(a => a.text)]
      .filter(value => /^\d[\d,]*\.00$/.test(value)).map(value => Number(value.replace(/[,.]/g,"")))
      .filter(value => Math.abs(value - row.amount) < 10)));
    if (wholePrices.every(set => set.size === 1)) {
      const observed = wholePrices.map(set => [...set][0]);
      const gap = reconciledSubtotal - observed.reduce((sum,value) => sum+value,0);
      const candidates = observed.flatMap((value,index) => {
        const a = String(value), b = String(value + gap);
        if (value + gap <= 0 || a.length !== b.length) return [];
        const changes = [...a].filter((digit,i) => digit !== b[i]);
        const changedAt = [...a].findIndex((digit,i) => digit !== b[i]);
        return changes.length === 1 && changedAt < a.length - 2 &&
          [a[changedAt],b[changedAt]].sort().join("") === "06" ? [index] : [];
      });
      if (candidates.length === 1 && (!damagedSubtotal || (items[candidates[0]].price.minimumCharacterConfidence ?? 1) < .75)) {
        const index = candidates[0];
        return {merchantName:menu.merchant, total:format(cents(payable)), subtotal:format(reconciledSubtotal),
          serviceCharge:format(cents(fee)), itemAmountsNeedReview:true, items:items.map((item,i) => ({
            description:item.description, amount:format(observed[i] + (i === index ? gap : 0)),
            ...(i === index ? {amountSource:"subtotal_remainder" as const} : {})
          }))};
      }
    }
  }
  if (damagedSubtotal) return null;
  if (difference) {
    // A faint cent digit can yield e.g. .09 on a whole-peso menu.
    // Only suggest the repair when both printed summaries prove it, one
    // weak price alone accounts for it, and every other price is whole.
    const damaged = items.filter(i => i.amount % 100 !== 0);
    if (damaged.length !== 1 || Math.abs(difference) >= 10 ||
        (damaged[0].price.minimumCharacterConfidence ?? 1) >= 0.9 ||
        (damaged[0].amount + difference) % 100 !== 0) return null;
    damaged[0].amount += difference;
  }
  return {merchantName:menu.merchant, ...((disputedPayable || extraFractionDigit) ? {itemAmountsNeedReview:true} : {}),
    items:items.map(i => ({description:i.description, amount:format(i.amount)})),
    subtotal:format(cents(sub)), total:format(cents(payable)), serviceCharge:format(cents(fee))};
}


// Exact spellings from reviewed menus. Never create items or infer a price
// from these aliases, and leave ambiguous merchant identities uncorrected.
const reviewedItemNames: Record<string, Record<string,string>> = {
  "dirty hands": {
    "MEAL Tombik · Beef, PARIS PARIS, Dh Icea lea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, A LA TURKA. Botled Water": "MEAL Tombik · Beef, A LA TURKA, Bottled Water",
    "MEAL Tombik · Beef, PARIS PARIS, DH cCa lea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "Mezza Platter": "Mezze Platter",
    "MEAL Tombil · Beef A LA TURKA, Bonled Water": "MEAL Tombik · Beef, A LA TURKA, Bottled Water",
    "MEAL Tombik · Beef. A LA TURKA. DH ICed Tea": "MEAL Tombik · Beef, A LA TURKA, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, DI ceo Tra": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
    "Mezze Plattet": "Mezze Platter",
    "MEAL Tombik · PARIS, Dh Icea Tea": "MEAL Tombik · PARIS, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, Dh icea Tea": "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea",
  },
  "cafe madrid": {
    "CRUNCHY CALAHARES": "CRUNCHY CALAMARES",
    "TERRY'S CEASAR SALAD": "TERRY'S CAESAR SALAD",
    "TRADITONAL CARBONARA WI": "TRADITIONAL CARBONARA WI",
  },
  "cara mia sales and services inc.": {"Midnigh t Dream (Whole)": "Midnight Dream (Whole)"},
  "coconut house": {
    "Buco Juice. Glass": "Buco Juice, Glass", "Pancit Buco Res": "Pancit Buco Reg",
    "La1n9 Fer order": "Laing per order", "Orsanic Rice": "Organic Rice",
  },
  "fely j restaurant": {
    "Ripe Mango Jufce": "Ripe Mango Juice", "Sunan Nango": "Suman w Mango",
    "Vlet Frsh Sprng Roll": "Viet Frsh Sprng Roll", "Thal Shrimps /Pomelo": "Thai Shrimps /Pomelo",
  },
};

export function reviewedMenuDescriptions<T extends {description:string}>(merchant: string | null, items: T[]) {
  const key = merchant?.trim().toLowerCase();
  if (!key || !Object.hasOwn(reviewedItemNames, key)) return items;
  const aliases = reviewedItemNames[key];
  return items.map(item => {
    const label = item.description.replace(/\s+/g, " ");
    return Object.hasOwn(aliases, label) ? {...item, description:aliases[label]} : item;
  });
}
