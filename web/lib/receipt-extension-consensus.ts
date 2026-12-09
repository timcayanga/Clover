import type { ReceiptPreviewResult as Bill } from "./split-bill";
import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import { orderReceiptOpticalLines } from "../../shared/receipt-optical-rows";
import { readLocalReceiptOcrText } from "./local-receipt-ocr-envelope";
import { receiptEditDistance as distance } from "./receipt-paired-header";
import { amount, balanced, eligible } from "./receipt-checked-layout";
import { money } from "./receipt-balanced-columns";
import { classifyUnsettledPurchaseDocument } from "./purchase-document-payment";

const header = /^C\. CO[NM]CEPT[O0] PRECIO .+$/im;
const stamp = /(\d\d)\/(\d\d)\/(20\d\d) (\d\d:\d\d)/g;
export function needsExtensions(p: Bill) {
  const t = readLocalReceiptOcrText(p.receiptText) ?? "";
  return (
    p.currency === "EUR" &&
    !!p.total &&
    !p.checkedLayout &&
    eligible(p, t) &&
    !classifyUnsettledPurchaseDocument(t) &&
    header.test(t) &&
    /^Factura /im.test(t) &&
    /^Total: .*€/im.test(t) &&
    /^Base /im.test(t)
  );
}
// Keep alternatives per row, including both printed prices for single
// units. Count all possible allocations in cents, saturating at ambiguity.
export function uniqueExtensions(options: number[][], target: number) {
  let states = new Map<number, number[] | null>([[0, []]]);
  for (const row of options) {
    const next = new Map<number, number[] | null>();
    for (const n of new Set(row))
      for (const [sum, path] of states) {
        if (!Number.isSafeInteger(n) || n <= 0 || sum + n > target) continue;
        next.set(sum + n, next.has(sum + n) || !path ? null : [...path, n]);
        if (next.size > 2048) return null;
      }
    states = next;
  }
  return states.get(target) ?? null;
}
const menu =
  "agua vino cava cerveza zumo naranja limón gaseosa café leche té refresco botella copa blanco tinto rosado casa reserva sopa casera pan mantequilla aceite ajo tomate tortilla ensalada patatas bravas croquetas jamón queso arroz paella pescado pollo carne ternera marisco gambas pasta pizza penne linguini espagueti ravioli lasaña boloñesa carbonara siciliana napolitana marinera negro salsa nata postre helado vainilla chocolate coulant tarta flan fruta"
    .toUpperCase()
    .split(" ");
function words(labels: string[]) {
  const clean = labels.map((s) =>
    s
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toUpperCase()
      .replace(/0/g, "O")
      .split(/ +/)
      .reduce<string[]>((tokens, word) => {
        const last = tokens[tokens.length - 1];
        if (last && menu.includes(last + word)) tokens[tokens.length - 1] += word;
        else tokens.push(word);
        return tokens;
      }, []),
  );
  const base = clean[0];
  if (!clean.every((r) => r.length === base.length)) return labels[0];
  return base
    .map((w, i) => {
      const seen = clean.map((r) => r[i]);
      if (
        seen.every((s) => s === w) &&
        !/\d/.test(w) &&
        !/^(?:CON|SIN) (?:GAS|HIELO|LECHE|AZUCAR)$/.test(base.slice(i + 1).join(" "))
      )
        return w;
      const exact = menu.filter(
        (s) => seen.includes(s) && seen.every((v) => distance(v, s) <= 1),
      );
      if (exact.length === 1) return exact[0];
      const ranked = menu
        .filter((s) => s.length >= 3)
        .map((s) => ({ s, d: seen.map((v) => distance(s, v)) }))
        .filter(
          (x) =>
            Math.min(...x.d) <= 1 &&
            x.d.filter((n) => n <= (x.s.length >= 6 ? 2 : 1)).length >= 2 &&
            Math.max(...x.d) <= Math.ceil(x.s.length / 2),
        )
        .map((x) => ({ s: x.s, score: x.d.reduce((a, b) => a + b, 0) }))
        .sort((a, b) => a.score - b.score);
      return ranked.length &&
        (ranked[0].score !== ranked[1]?.score ||
          (seen.includes(ranked[0].s) && !seen.includes(ranked[1]?.s)))
        ? ranked[0].s
        : w;
    })
    .join(" ");
}
export function reconcileExtensions(p: Bill, views: unknown): Bill {
  if (!needsExtensions(p) || !Array.isArray(views) || views.length !== 2)
    return p;
  const inputs = views.map(normalizeDeviceTextEvidence);
  const texts = inputs.map((v) =>
    v?.complete && v.source === "google_mlkit" && v.opticalLines?.length
      ? orderReceiptOpticalLines(v.opticalLines)
      : "",
  );
  const raw = readLocalReceiptOcrText(p.receiptText)!;
  const dates = [raw, ...texts].map((t) => Array.from(t.matchAll(stamp)));
  if (dates.some((d) => d.length !== 1) || dates[1][0][0] !== dates[2][0][0])
    return p;
  const [, d, m, y, time] = dates[1][0];
  if (
    d !== dates[0][0][1] ||
    m !== dates[0][0][2] ||
    time !== dates[0][0][4] ||
    distance(y, dates[0][0][3]) > 1
  )
    return p;
  const iso = y + "-" + m + "-" + d;
  if (
    !Number.isFinite(Date.parse(iso)) ||
    !new Date(iso).toISOString().startsWith(iso)
  )
    return p;
  const due = amount(p.total!);
  const tables = [raw, ...texts].map((t) => {
    const body = t.split(header)[1]?.trim().split("\n") ?? [];
    const tail = body.findIndex((l) => /^(?:Base|se) /i.test(l));
    if (tail < 2 || tail > 24) return [];
    const recap = body.slice(tail, tail + 3).map((l) =>
      amount(
        l
          .replace(/,\s+/g, ",")
          .match(/\d+[.,]\d\d/g)
          ?.at(-1) ?? "",
      ),
    );
    if (recap[0] + recap[1] !== due || recap[2] !== due) return [];
    return body.slice(0, tail).map((line) => {
      const match = line.match(/^([1-9IL])\s*(.+?) +(\d+[.,]\d\d)(?: +(.+))?$/);
      if (!match) return null;
      const q = Number(match[1]) || 1;
      const values = [amount(match[3]) * q, amount(match[4] ?? "")].filter(
        Number.isFinite,
      );
      return { q, label: match[2], values };
    });
  });
  if (!tables[0].length || tables.some((t) => t.length !== tables[0].length))
    return p;
  const rows: { label: string; q: number; values: number[] }[] = [];
  for (let i = 0; i < tables[0].length; i++) {
    const [a, b, c] = tables.map((t) => t[i]);
    if (
      !a ||
      !b ||
      !c ||
      a.q !== b.q ||
      a.q !== c.q ||
      distance(b.label, c.label) > 4
    )
      return p;
    rows.push({
      label: words([a.label, b.label, c.label]),
      q: a.q,
      values: [...b.values, ...c.values],
    });
  }
  const prices = uniqueExtensions(
    rows.map((r) => r.values),
    due,
  );
  if (!prices) return p;
  const items = rows.map((r, i) => ({
    description: r.label,
    quantity: r.q,
    amount: money(prices[i]),
  }));
  const result = balanced({ ...p, billDate: iso }, items, due);
  return result
    ? {
        ...result,
        alternateOpticalDate: dates[0][0][3] + "-" + m + "-" + d,
        confidence: Math.min(35, result.confidence),
      }
    : p;
}
