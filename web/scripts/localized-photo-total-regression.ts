import assert from "node:assert/strict";
import {
  localizedPhotoTotal,
  contradictsLocalizedTotal,
} from "../lib/localized-photo-total";
import { parseReceiptPhotoText } from "../lib/split-bill";
import {
  singleReadReceiptPreview,
  needsReceiptPhotoBackup,
} from "../lib/device-receipt";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
for (const [text, currency, total] of [
  [
    "CNPJ 123\nValor a pagar R$ 1.203,42\nCartão de crédito 1203,42",
    "BRL",
    "1203.42",
  ],
  ["SUMA PTU 5,00\nSUMA PLN 45,60\nDO ZAPŁATY 45,60", "PLN", "45.60"],
  ["Celkem Kč 81,50", "CZK", "81.50"],
  ["HERAF MOMS\nTOTAL 32,15\nDANKORT DKK 32,15", "DKK", "32.15"],
  ["Totalt 123,40 SEK", "SEK", "123.40"],
  ["MVA\nÅ betale 20,50Kr", "NOK", "20.50"],
]) {
  assert.deepEqual(localizedPhotoTotal(text), { currency, total });
}
for (const text of [
  "SUMA PLN 1,234",
  "SUMA PLN 5,",
  "SUMA PLN 4.5.00",
  "SUMA PLN -3,20",
  "SUMA PLN 2,00\nSUMA PLN 3,00",
  "SUMA PLN 2,00\nCARD 3,00",
  "SUMA PLN 2,00\nEUR 1,00",
  "PENDING\nSUMA PLN 3,00",
  "TOTAL VAT 4,50",
  "VALOR TOTAL 25,00",
  "SUMA PTU 8,00 PLN",
])
  assert.equal(localizedPhotoTotal(text), null, text);
assert.ok(
  contradictsLocalizedTotal("SUMA PLN 25,00\nKARTA 26,00 PLN", "25.00"),
);
const text =
  "ORCHARD SHOP\nPARAGON FISKALNY\n2025-11-20\nBread 3,75\nBread 3,75\nSUMA PLN 7,50\nKARTA 7,50 PLN";
const raw = encodeLocalReceiptOcr({
  engine: "ppocr-v5-local",
  text,
  confidence: 0.96,
  lines: [],
});
for (const p of [
  parseReceiptPhotoText(raw),
  singleReadReceiptPreview(raw, "PHP"),
]) {
  assert.equal(p.receiptText, raw);
  assert.equal(p.total, "7.50");
  assert.equal(p.currency, "PLN");
  assert.ok(
    p.requiresReview &&
      p.itemAmountsNeedReview &&
      p.confidence <= 45 &&
      needsReceiptPhotoBackup(p),
  );
}
console.log("Localized photo checks passed");
