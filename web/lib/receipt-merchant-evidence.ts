import { getExplicitEvidenceDates } from "./receipt-date-evidence";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { splitReceiptPromotionalFooter } from "./receipt-promotional-footer";

const seller = /^(?:(?:merchant|seller|supplier|store|business)\s+name|merchant|seller|sold by|trade name|trading as|doing business as|d\.?\s*b\.?\s*a\.?)\s*[:：]\s*(.+)$/iu;
const tradingName = /^(?:trade name|trading as|doing business as|d\.?\s*b\.?\s*a\.?)\b/iu;
const narrativeRole = /^(?<role>owned (?:and operated )?by|operated by|(?:payments? )?(?:processed|powered|facilitated|acquired) by|printed by)\s+(?<name>.+)$/iu;
const role = /^(?<role>branch|store location|location|outlet|(?:pos|payment|card)\s+terminal\s+(?:operator|provider)|terminal\s+(?:operator|provider)|pos\s+(?:operator|provider|vendor|supplier|software)|payment\s+(?:processor|provider|gateway|acquirer)|acquiring\s+bank|bank\s+acquirer|franchisee|franchisor|registered\s+(?:owner|business\s+name)|owned\s+(?:and\s+operated\s+)?by|operated\s+by|(?:payments?\s+)?(?:processed|powered|facilitated|acquired)\s+by|printed\s+by|accredited\s+supplier(?:\s+of\s+(?:crm|pos)[\w /-]*)?)\s*(?::|：|\s+-\s+)\s*(?<name>.*)$/iu;
const roleWithoutValue = /^(?:branch|store location|outlet|terminal operator|terminal provider|pos provider|pos vendor|payment processor|payment provider|payment gateway|franchisee|franchisor|registered owner|owned and operated by|operated by|powered by|processed by|printed by)\s*[:：]?$/iu;
const issuer = /^(?:franchisee|registered (?:owner|business name)|owned (?:and operated )?by|operated by)$/iu;
const provider = /^(?:GCash|Maya|PayMongo|PayMaya|Visa|Mastercard|JCB|American Express|Stripe|PayPal|Adyen|Dragonpay|Xendit|GrabPay)(?:\s+(?:payment|payments|terminal|checkout))?$/iu;
const bodyStart = /^(?:qty\b|quantity\b|item(?:\s+description|\s+name)?\s*(?:$|\s+(?:qty|amount|price)\b)|(?:sub\s*-?\s*total|grand\s+total|amount\s+due|total(?:\s+amount|\s+paid)?)\b(?=\s*[:：]|\s+\d|$)|\d+(?:\.\d+)?\s+[\p{L}].+\d[.,]\d{2}\s*$)/iu;
const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/gu, " ");
const key = (text: string) => normalize(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export const isSettlementFormHeading = (value: string) => /^in settlement of the following\s*[:.]?$/iu.test(value.trim());

const mergedSettlementHeading = /^(in settlement of the following)\s*[:：]?\s+(.+)$/iu;

// On a two-column official receipt the settlement table may be read first.
// A seller heading must have its own address and tax registration above the payer.
function registeredSettlementFormSellers(lines: string[]) {
  if (!lines.slice(0, 4).some(isSettlementFormHeading)) return [];
  const payer = lines.findIndex(line => /^received from\b/iu.test(line));
  if (payer < 0) return [];
  const header = lines.slice(0, payer);
  if (!header.some(line => /^official receipt$/iu.test(line))) return [];
  return header.filter((line, index) => {
    if (!/^[A-Z][A-Z &'.-]+(?:[ ,]+[A-Z][A-Z &'.-]*)+$/u.test(line) ||
        /\b(?:SETTLEMENT|SALES|TOTAL|AMOUNT|PAYMENT|RECEIPT|TAX|VAT|INVOICE|PRINTED|ACCREDITATION)\b/u.test(line)) return false;
    const following = header.slice(index + 1, index + 15);
    const address = /^amount$/iu.test(following[0] ?? "") ? following[1] : following[0];
    return /\b(?:street|st|avenue|ave|brgy|barangay|district)\b/iu.test(address ?? "") &&
      following.some(value => /\bTIN\s*[:#.]?\s*\d{3}-\d{3}-\d{3}\b/iu.test(value));
  });
}

const plausibleName = (value: string) =>
  value.length >= 2 && value.length <= 120 && /\p{L}/u.test(value) &&
  !/^(?:unknown|n\/?a|official receipt|sales receipt|sales invoice|receipt|invoice|merchant copy|see above)$/iu.test(value) &&
  !/^(?:date|time|receipt (?:no|number)|invoice (?:no|number)|merchant (?:id|no)|terminal (?:id|no)|vat reg(?:istration)?)\b\s*[:：#]/iu.test(value) &&
  !/(?:[₱$€£]\s*\d|\d+[.,]\d{2}\s*$|\b(?:TIN|MID|TID)\s*:)/iu.test(value);

export function readReceiptMerchantEvidence(text: string) {
  const { body } = splitReceiptPromotionalFooter(text);
  const lines = body.split(/\r?\n/u).map(normalize).filter(Boolean).flatMap((line, index) => {
    const merged = index < 4 ? line.match(mergedSettlementHeading) : null;
    return merged ? [merged[1], merged[2]] : [line];
  });
  const boundary = lines.findIndex(line => bodyStart.test(line));
  const headerLength = Math.min(boundary === -1 ? lines.length : boundary, 24);
  const explicit = new Map<string, string>();
  const trade = new Map<string, string>();
  const issuers = new Map<string, string>();
  const nonSellers = new Set<string>();
  const ignored = new Set<number>();
  let hasRoles = false;

  for (const [index, line] of lines.entries()) {
    const labeledSeller = index < headerLength ? line.match(seller)?.[1] : undefined;
    if (labeledSeller && plausibleName(labeledSeller)) {
      (tradingName.test(line) ? trade : explicit).set(key(labeledSeller), labeledSeller);
      ignored.add(index);
      hasRoles = true;
      continue;
    }
    const match = line.match(role) ?? line.match(narrativeRole);
    if (!match?.groups && !roleWithoutValue.test(line)) continue;
    const label = match?.groups?.role ?? line.replace(/[:：]$/u, "");
    let name = match?.groups?.name?.trim() ?? "";
    ignored.add(index);
    hasRoles = true;
    if (!name && index + 1 < lines.length && plausibleName(lines[index + 1]) && !seller.test(lines[index + 1]) &&
        !role.test(lines[index + 1]) && !narrativeRole.test(lines[index + 1]) && !bodyStart.test(lines[index + 1])) {
      name = lines[index + 1];
      ignored.add(index + 1);
    }
    if (!plausibleName(name)) continue;
    if (issuer.test(label) && index < headerLength) issuers.set(key(name), name);
    nonSellers.add(key(name));
  }

  if (!explicit.size && !trade.size) {
    for (const name of registeredSettlementFormSellers(lines)) explicit.set(key(name), name);
    if (explicit.size) hasRoles = true;
  }
  const header = lines.slice(0, headerLength).filter((line, index) =>
    plausibleName(line) && !isSettlementFormHeading(line) && !ignored.has(index) && !nonSellers.has(key(line)) && !provider.test(line)
  );
  const candidates = trade.size ? trade : explicit;
  return {
    hasRoles,
    header,
    explicit: candidates.size === 1 ? [...candidates.values()][0] : null,
    ambiguous: candidates.size > 1,
    issuer: issuers.size === 1 ? [...issuers.values()][0] : null,
    isNonSeller: (value: string) => (nonSellers.has(key(value)) || provider.test(value) || isSettlementFormHeading(value)) && !candidates.has(key(value)),
  };
}

// A column label and seller may share an OCR line. Only use the suffix when
// the receipt independently identifies that name as its registered seller.
export function cleanSettlementSeller(name: string | null | undefined, source: string) {
  const merged = name?.match(mergedSettlementHeading);
  if (!merged) return null;
  const evidence = readReceiptMerchantEvidence(readLocalReceiptOcrText(source) ?? source);
  return evidence.explicit && key(merged[2]) === key(evidence.explicit) ? evidence.explicit : null;
}

// Require the operator name and its printed registration in the header.
export function normalizedTollReceiptMerchant(name: string | null | undefined, source: string) {
  const tollName = /^[mh]anila [nh]orth toll[whvu]ays corp\.?$/iu;
  const header = source.split(/\r?\n/u).slice(0, 12);
  return tollName.test(name?.trim() ?? "") &&
    header.some(line => tollName.test(line.trim())) &&
    header.some(line => /^TIN\s*:\s*004-984-946-000\s*$/iu.test(line.trim()))
    ? "Manila North Tollways Corp." : null;
}

function isPrintedGrabRideInvoice(text: string) {
  return /hope you enjoyed\s+your ride/i.test(text) && /booking ID\s*:/i.test(text) &&
    /^Breakdown\b/im.test(text) && /^Total Paid\b/im.test(text) &&
    /^GrabCar\s+\d+-Seater\b/im.test(text) && /\b(?:GCash|Cash)\b/i.test(text);
}

// A cropped scan can misread the pickup year even when the fare is correct.
// Use complete optical evidence only to veto a conflicting automatic save.
export function hasUnverifiedGrabPickupDate(text: string, date: string | null | undefined) {
  if (!date || !isPrintedGrabRideInvoice(text)) return false;
  const pickup = text.match(/^picked up on[ \t]+([^\r\n]+)/im);
  const dates = pickup ? getExplicitEvidenceDates(pickup[1]) : [];
  return dates.length !== 1 || dates[0] !== date;
}

export function isGrabRideSummary(text: string) {
  const settlement = /^Total(?:[ \t]+Paid)?[ \t]*\(?(?:[ \t]+(?:PHP|[P₱])?[ \t]*[\d,]+\.\d{2})?[ \t]*$/im;
  if (isPrintedGrabRideInvoice(text)) return true;
  return /^Grab(?:Taxi|Car)(?:\s|$)/im.test(text) && settlement.test(text) &&
    /\b(?:GCash|Cash)\b/i.test(text) && /^View details\b/im.test(text) &&
    /(?:Booking ID|Report An Issue|improve your Grab experience)/i.test(text);
}

// A cropped reading can drop the app or operator name while retaining the fare.
export function hasConflictingGrabRideSeller(text: string, amount: number | null | undefined, seller: string | null | undefined) {
  if (!amount || !isGrabRideSummary(text) || seller?.trim().toLowerCase() === "grab") return false;
  const totals = [...text.matchAll(/^Total(?: Paid)?[ \t(]*$[^\S\n]*\n(?:View details[^\n]*\n)?[ \t]*(?:PHP|₱|P)[ \t]*([\d,]+\.\d{2})[ \t]*$/gimu)];
  return totals.length === 1 && Number(totals[0][1].replace(/,/g, "")) === amount;
}

export function hasStarbucksCardTender(text: string) {
  return /^\s*Total[ \t]+Php(?:[ \t]+[\d,.]+)?[ \t]*\r?\n[ \t]*Starbucks Card(?:[ \t]+-?[\d,.]+)?[ \t]*$/im.test(text);
}

// Accept only the paired seller headings above the body of a printed receipt.
export function pairedReceiptSeller(text: string) {
  const header = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 6).join("\n");
  if (/^Starbucks Coffee$/im.test(header) && hasStarbucksCardTender(text)) return "Starbucks";
  if (/^PERI[ -]PERI\nCHARCOAL CHICKEN AND SAUCE BAR\nWOW BRAND HOLDINGS INC\.?$/im.test(header)) return "PERI PERI";
  if (/^REDFIELDS ONE CORPORATION\nOperated by:\s*Redfields One Corp\.?$/im.test(header)) return "Redfields One Corporation";
  return null;
}

// A ride summary identifies Grab as the operator. Prompts, drivers and map
// destinations are not seller fields. Retail repairs require a second brand signal.
export function normalizedReceiptMerchant(name: string | null | undefined, source: string) {
  const text = readLocalReceiptOcrText(source) ?? source;
  const header = text.split(/\r?\n/).slice(0, 9).join("\n");
  const paired = pairedReceiptSeller(text);
  if (paired) return paired;
  if (isGrabRideSummary(text)) return "Grab";
  if (/^ACE HAR[DO]WARE\b/im.test(header) && /\bacehardware\.ph\b/i.test(text)) return "ACE Hardware";
  if (/^ROBIN.{1,5}['’ ]?S?\s+SUPER.{1,3}ARK\w*\s+CORP/im.test(header) &&
      (/(?:ROBINSON|KOBINSON)S? PLACE/im.test(header) || /^Robinson[\x27’ ]+s? Super/im.test(text)) && /sales [il]nvoice/i.test(text)) return "Robinsons Supermarket";
  return normalizedTollReceiptMerchant(name, text);
}

/** Resolve only disagreements for which the optical document identifies the role. */
export function reconcileReceiptMerchant<T extends {
  merchant_raw?: string | null;
  merchant_clean?: string | null;
}>(details: T, opticalText: string, localMerchant: string | null): T {
  const evidence = readReceiptMerchantEvidence(opticalText);
  const clean = normalizedReceiptMerchant(details.merchant_clean ?? details.merchant_raw, opticalText);
  if (!evidence.hasRoles && clean) return { ...details, merchant_clean: clean };
  if (!evidence.hasRoles) return details;
  const current = details.merchant_raw ?? details.merchant_clean;
  // A legal operator can identify the seller only when the receipt has no
  // competing brand. It must never beat the brand on the same receipt.
  const localMatchesHeader = localMerchant && (evidence.header.some(line => key(line) === key(localMerchant)) ||
    (evidence.issuer && key(evidence.issuer) === key(localMerchant)));
  let replacement = evidence.explicit ?? current;
  if (evidence.ambiguous) {
    replacement = null;
  } else if (!evidence.explicit && (!current || evidence.isNonSeller(current))) {
    replacement = localMatchesHeader ? localMerchant : null;
  }
  if (replacement === current) return details;
  return { ...details, merchant_raw: replacement, merchant_clean: replacement };
}
