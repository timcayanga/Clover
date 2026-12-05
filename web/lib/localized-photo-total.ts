// Photo suggestions only. Never reinterpret grouping in stored financial values.
const amount = /^(?:\d{1,8}|\d{1,3}(?:\.\d{3})+|\d{1,3}(?: \d{3})+)[,.]\d{2}$/u;
const unit = /^(?:R\$|RS|R|BRL|PLN|ZŁ|CZK|KČ|RON|LEI|DKK|NOK|SEK|KR\.?)\s*/iu;
const label =
  /^(valor a pagar|valor total|do zap[łl]aty|suma|celkem|totalt [aå] betale|[aå] betale|total lei|totalt|grand total|amount due|total|sum)(?=\s|:|$)/iu;
function cents(raw: string) {
  const value = raw
    .replace(/^[:=]\s*/u, "")
    .replace(unit, "")
    .replace(/\s*(?:PLN|CZK|DKK|NOK|SEK|KR\.?)$/iu, "")
    .trim();
  if (!amount.test(value) || /^\d{1,3}\.\d{3}\./u.test(value)) return null;
  const n = Number(value.replace(/[., ]/gu, ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
export function localizedPhotoTotal(text: string) {
  const s = text.normalize("NFKC").toUpperCase();
  if (
    /\b(?:REFUND|VOID|CANCELLED|PENDING|ESTIMATE|DRAFT|UNPAID|ANULOWANO|CANCELAD[AO]|ESTORNO|DEVOLUÇÃO|ZWROT|STORNO|RETUR)\b|[€£₱¥]|\b(?:PHP|USD|EUR|GBP|JPY)\b/u.test(
      s,
    )
  )
    return null;
  const regions = [
    ["BRL", /\bVALOR (?:TOTAL|A PAGAR)\b/u, /R\$|\b(?:CNPJ|BRL)\b/u],
    ["PLN", /\b(?:SUMA|DO ZAP[ŁL]ATY)\b/u, /\bPLN\b/u],
    ["CZK", /\bCELKEM\b/u, /\bCZK\b|KČ/u],
    ["RON", /\bTOTAL LEI\b/u, /\bBON FISCAL\b/u],
    ["DKK", /\b(?:DANKORT|HERAF MOMS|KVITTERING|KORT)\b/u, /\bDKK\b/u],
    ["SEK", /\bTOTALT\b/u, /\bSEK\b/u],
    ["NOK", /(?:^|\s)[AÅ] BETALE\b/u, /\bNOK\b|\bMVA\b/u],
  ] as const;
  const matches = regions.filter(
    ([, cue, marker]) => cue.test(s) && marker.test(s),
  );
  if (matches.length !== 1) return null;
  const currency = matches[0][0];
  if (
    [...s.matchAll(/\b(?:BRL|PLN|CZK|RON|DKK|NOK|SEK)\b/gu)].some(
      (m) => m[0] !== currency,
    )
  )
    return null;
  const lines = s
    .split(/\r?\n/u)
    .map((l) => l.trim().replace(/\s+/gu, " "))
    .filter(Boolean);
  const values = new Set<number>();
  for (const [i, line] of lines.entries()) {
    if (/^(?:SUMA (?:PTU|VAT)|TOTAL (?:TVA|VAT|TAX|ITEMS?|QTY))\b/u.test(line))
      continue;
    const m = line.match(label);
    if (!m) continue;
    if (currency === "SEK" && /^TOTALT \d+ VAROR$/u.test(line)) continue;
    const rest = line.slice(m[0].length).trim();
    const bare = rest
      .replace(/^[:=]\s*/u, "")
      .replace(unit, "")
      .trim();
    const value = cents(bare ? rest : (lines[i + 1] ?? ""));
    // A Brazilian tax receipt may separate the payment column from its
    // heading. A bare heading is usable only with a second matching amount.
    if (
      value === null &&
      currency === "BRL" &&
      !bare &&
      /^(?:VALOR PAGO|FORMA DE PAGAMENTO)/u.test(lines[i + 1] ?? "")
    )
      continue;
    if (value === null) return null;
    values.add(value);
  }
  if (values.size !== 1) return null;
  const n = [...values][0];
  if (
    currency === "BRL" &&
    !/R\$|\bBRL\b/u.test(s) &&
    lines.filter((l) => cents(l.split(" ").at(-1) ?? "") === n).length < 2
  )
    return null;
  // A mismatched explicit card payment cannot corroborate a payable.
  for (const line of lines) {
    const payment = line.match(
      /^(?:CART[AÃ]O (?:DE )?CR[EÉ]DITO|KARTA(?: KREDYTOWA| DEBETOWA)?|KORT|CARD|VALOR PAGO)\s+(.+)$/u,
    );
    if (payment) {
      const paid = cents(payment[1]);
      if (paid !== null && paid !== n) return null;
    }
  }
  return { currency, total: (n / 100).toFixed(2) };
}

// Linear OCR and reconstructed rows are two arrangements of the same evidence.
// Neither can resolve a contradictory printed amount from the other.
export function contradictsLocalizedTotal(text: string, proposed: string) {
  const expected = Math.round(Number(proposed) * 100);
  const lines = text
    .normalize("NFKC")
    .toUpperCase()
    .split(/\r?\n/u)
    .map((l) => l.trim().replace(/\s+/gu, " "))
    .filter(Boolean);
  if (
    /\b(?:REFUND|VOID|CANCELLED|PENDING|UNPAID|ESTORNO|ZWROT|STORNO|RETUR)\b/u.test(
      text.toUpperCase(),
    )
  )
    return true;
  for (const [i, line] of lines.entries()) {
    if (
      /^(?:SUMA (?:PTU|VAT)|TOTAL (?:TVA|VAT|TAX|ITEMS?|QTY)|TOTALT \d+ VAROR)\b/u.test(
        line,
      )
    )
      continue;
    const m =
      line.match(label) ??
      line.match(
        /^(?:CART[AÃ]O (?:DE )?CR[EÉ]DITO|KARTA(?: KREDYTOWA| DEBETOWA)?|KORT|CARD|VALOR PAGO)(?=\s|:|$)/u,
      );
    if (!m) continue;
    const tail = line
      .slice(m[0].length)
      .trim()
      .replace(/^[:=]\s*/u, "")
      .replace(unit, "")
      .trim();
    const value = cents(tail || lines[i + 1] || "");
    if (value !== null && value !== expected) return true;
    if (value === null && /^[-+]?\d[\d., ]*$/u.test(tail)) return true;
  }
  return false;
}
