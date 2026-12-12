// Order confirmations often print the seller twice, alongside the order
// number and again in an acknowledgement. Require independent agreement
// with the storefront heading or its own printed website.
export function printedOrderingMerchant(lines: string[]): string | null {
  const head = lines.slice(0, 12);
  const acknowledgements = lines.flatMap(row => {
    const match = /^thank you for ordering from ([\p{L}][\p{L} &'-]{2,48})[.!]?$/iu.exec(row);
    return match ? [match[1].trim()] : [];
  });
  if (acknowledgements.length !== 1) return null;

  const key = (text: string) => text.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  const name = key(acknowledgements[0]);
  const matchesHeading = (row: string) => key(row) === name || key(row.replace(/^\S\s+/, "")) === name;
  const site = lines.some(row => {
    const host = /^(?:https?:\/\/)?www\.([\w-]{3,60})\.(?:com|net|[a-z]{2})(?:\.[a-z]{2})?\/?$/i.exec(row);
    return host && key(host[1]) === name;
  });
  // An exact agreement between heading, acknowledgement and storefront
  // domain survives a damaged order-number or table-heading label.
  if (site && head.slice(0, 4).some(matchesHeading)) return acknowledgements[0];

  const order = head.findIndex(row => /^order (?:number|no\.?)\s*[:#]?\s*#?\s*\d/i.test(row));
  if (order < 1 || !lines.some(row => /^(?:item|product)\s+.{0,18}price\s+total$/i.test(row))) return null;
  return site || head.slice(0, order).some(matchesHeading) ? acknowledgements[0] : null;
}

// A branch heading with a phone number can precede the two-line trading name.
// Accept the short name only when printed again in a longer branch heading.
export function repeatedReceiptBrand(
  current: string | null,
  lines: string[],
): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  // A restaurant can print its name over a separate cuisine subtitle.
  // Require the subtitle itself to be the proposed merchant, plus both a
  // street address and a contact number immediately below the masthead.
  const masthead = lines[0]?.trim();
  if (masthead && current && key(lines[1] ?? "") === key(current) &&
      /^(?:[\p{L}]+[ -]){1,3}cuisin[eo]$/iu.test(current) &&
      /^[\p{L}][\p{L}\p{N} &’'.-]{1,48}$/u.test(masthead) &&
      !/\b(?:receipt|invoice|welcome|thank|cashier|customer|table|server|station|order|bill|copy|cuisine)\b/i.test(masthead) &&
      lines.slice(2,6).some(row => /^\d+\s*\p{L}/u.test(row) && /\b(?:st|street|ave|avenue|rd|road|blvd|drive|lane)\b/i.test(row)) &&
      lines.slice(2,7).some(row => /^(?:tel(?:ephone)?|phone)\s*[:.]?\s*\(?\d{2,4}\)?[ .-]*\d{3}[ .-]*\d{4}\b/i.test(row))) return masthead;
  const store = printedOrderingMerchant(lines);
  if (store) return store;
  // Email subjects describe the ride. Use the operator only when the same
  // brand appears on the receipt and in its printed acknowledgement.
  const greeting = /^(?:thanks for tipping|we hope you enjoyed your (?:ride|trip))\b/i;
  if (greeting.test(current ?? "") && lines.some(row => /^trip fare$/i.test(row.trim()))) {
    const wallets = new Set(lines.flatMap(row => {
      const wallet = /^([\p{L}][\p{L} &'-]{1,38}) cash$/iu.exec(row.trim());
      return wallet ? [key(wallet[1])] : [];
    }));
    const heading = lines.slice(0, 4).filter(row => wallets.has(key(row)));
    if (wallets.size === 1 && heading.length === 1) return heading[0].trim();
  }
  const subject = lines.slice(0, 6).find(row => key(row) === key(current ?? ""));
  const ride = /^your (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) (?:morning|afternoon|evening|night) trip with ([\p{L}][\p{L} '&.-]{1,42})$/iu.exec(subject ?? "");
  if (ride) {
    const operator = key(ride[1]);
    if (lines.some(row => key(row) === operator) && lines.some(row => {
      const thanks = /^thanks for choosing ([^,!]{2,44})(?:[,!]|$)/i.exec(row);
      return thanks && key(thanks[1]) === operator;
    })) return ride[1].trim();
  }
  // A storefront logo can be unreadable while its spelling remains printed
  // in the till address and the store's own domain. Only use the address
  // attached to the till's default customer, never a named customer's address.
  const receipt = lines.findIndex((line) => /^sales receipt$/i.test(line));
  if (
    receipt >= 0 &&
    key(current ?? "") !== key(lines[0] ?? "") &&
    lines
      .slice(receipt + 1, receipt + 5)
      .some((line) => /^customer name:\s*default$/i.test(line))
  ) {
    const address = lines
      .slice(receipt + 1, receipt + 7)
      .join(" ")
      .match(
        /\baddress:\s*default,\s*([\p{L}][\p{L} &'-]{2,40}),\s*[\p{L} -]+,\s*[\p{L} -]+/iu,
      );
    if (address) {
      const sites = lines.flatMap((line) => {
        const host =
          /^(?:www|[nm]w)\.\s*([a-z][a-z -]{1,45})\.com\s*\/?$/i.exec(
            line.trim(),
          );
        return host ? [key(host[1])] : [];
      });
      if (sites.length === 1 && sites[0] === key(address[1]))
        return address[1].trim();
    }
  }
  // The display name may include a branch and its telephone number in the
  // same OCR line. Require a street address below and a register transaction.
  const branch =
    /^([\p{L}][\p{L}\p{M} '&.-]{1,58}?)\s*#\s*\d{2,8}(?:-\d+)?\s+(?:phone|tel)\s*:?\s*\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}$/iu.exec(
      lines[0] ?? "",
    );
  if (
    branch &&
    key(current ?? "") === key(lines[0]) &&
    /^\d+\s+\p{L}/u.test(lines[1] ?? "") &&
    lines
      .slice(1, 12)
      .some((line) =>
        /\b(?:trans#|order number|check number)\s*:?\s*\d/i.test(line),
      )
  )
    return branch[1].trim();
  const first = (lines[0] ?? "").trim();
  // Register receipts can start with a survey. Identify the storefront in
  // the header immediately above the register and corroborate its logo.
  const register = lines.findIndex((line) =>
    /\bST#\s*\d+.*\bOP#\s*\d+/i.test(line),
  );
  if (register >= 1 && register < 32) {
    const header = lines.slice(Math.max(0, register - 8), register);
    for (const [index, line] of header.entries()) {
      const logo = /^([\p{L}][\p{L} '&.-]{2,38}?)\s*[*✳]+$/u.exec(line.trim());
      if (!logo) continue;
      const brand = logo[1].trim();
      const printedDomain = lines
        .slice(0, register)
        .some((row) =>
          (row.match(/[a-z0-9-]+(?=\.(?:com|net|org)\b)/gi) ?? []).some(
            (domain) => key(domain) === key(brand),
          ),
        );
      const contact = header
        .slice(index + 1)
        .some((row) => /\(?\s*\d{3}\s*\)?[ .-]+\d{3}[ .-]+\d{4}/.test(row));
      if (
        printedDomain ||
        key(current ?? "") === key(brand) ||
        (contact &&
          header
            .slice(index + 1)
            .some((row) => key(row) === key(current ?? "")))
      )
        return brand;
    }
  }
  const shortBranch = /^([\p{L}][\p{L} '&.-]{1,55}?)\s+#\d{2,8}$/u.exec(first);
  if (
    shortBranch &&
    lines.slice(1, 4).includes(current ?? "") &&
    /^\d+\s+\p{L}/u.test(lines[1] ?? "") &&
    /,\s*[A-Z]{2}\b/.test(current ?? "") &&
    lines.slice(2, 9).some((s) => /^CHK\s+\d+$/i.test(s))
  )
    return shortBranch[1].trim();
  // Manager and cashier names precede a store/operator/transaction number
  // in retail headers. They are evidence for the store heading above them.
  if (
    current &&
    /^(?:[MH]anager|cashier)\s+\p{L}/iu.test(current) &&
    lines.slice(1, 5).includes(current) &&
    /^[\p{L}][\p{L} &'-]{2,50}\s*[*✳]$/u.test(first) &&
    lines.slice(2, 9).some((s) => /\bST#\s*\d+.*\bTR#\s*\d+/i.test(s))
  )
    return first.slice(0, -1).trim();
  // The store number and street anchor a trading name repeated on a
  // separately printed payment slip. Exclude branches with different numbers.
  const numbered = /^(.+?)\s+#\s*(\d{1,4})$/.exec(lines[0] ?? "");
  if (
    numbered &&
    /^[\p{L}\d][\p{L}\d '&.-]{2,65}$/u.test(numbered[1]) &&
    (current === lines[0] ||
      /\b(?:customer services?|for inquiries|thank you)\b/i.test(
        current ?? "",
      )) &&
    /^\d+\s+\p{L}/u.test(lines[1] ?? "") &&
    lines.slice(5).some((b, i) => {
      const repeat = /^(.+?)\s*#\s*(\d{1,4})$/.exec(b);
      return (
        repeat &&
        repeat[2] === numbered[2] &&
        key(repeat[1]) === key(numbered[1]) &&
        key(lines[i + 6] ?? "") === key(lines[1])
      );
    })
  )
    return numbered[1];
  if (
    !current ||
    !lines.slice(0, 3).some((s) => /\(\d{3}\)\s*\d{3}-\d{4}/.test(s))
  )
    return null;
  const upper = (s: string) =>
    s.length >= 3 &&
    s.length <= 55 &&
    s === s.toUpperCase() &&
    /^[\p{L}][\p{L}\p{M} &+'’.-]*$/u.test(s) &&
    !/\b(?:check|phone|server|receipt|invoice|table|order|station|customer)\b/i.test(
      s,
    );
  for (let i = 0; i + 2 < Math.min(lines.length, 12); i++) {
    const a = lines[i],
      b = lines[i + 1],
      branch = lines[i + 2];
    if (!upper(a) || !upper(b)) continue;
    const brand = key(a + b);
    if (
      brand.length < 6 ||
      !key(current).startsWith(brand) ||
      !(current === branch || /\(\d{3}\)\s*\d{3}-\d{4}/.test(current))
    )
      continue;
    const words = branch.trim().split(/\s+/);
    for (let j = 1; j < words.length; j++) {
      const printed = words.slice(0, j).join(" ");
      if (key(printed) === brand) return printed;
    }
  }
  return null;
}
