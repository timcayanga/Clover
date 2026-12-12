import assert from "node:assert/strict";
import { parseReceiptPhotoText } from "../lib/split-bill";
import { encodeLocalReceiptOcr } from "../lib/local-receipt-ocr-envelope";
import { recoverBalancedSequence as recover } from "../lib/receipt-balanced-sequence";
import { printedCountLabel } from "../../shared/receipt-product";
const base = (text: string) => ({
  ...parseReceiptPhotoText("", "USD"),
  merchantName: "Check out our offers",
  currency: "USD",
  currencyWarning: null,
  receiptText: encodeLocalReceiptOcr({ text }),
  requiresReview: true,
  items: [],
  total: null,
});
const ticket =
  "Corner Kitchen\n42 Oak Street\n2 x Tea 4.00\nCake 3.00\nCake 3.00\nSubtotal (4 items) 10.00\nSales tax 0.50\nService charge 1.00\nGrand Total 11.50";
const p = base(ticket),
  q = recover(p);
assert.equal(q.merchantName, "Corner Kitchen");
assert.equal(q.total, "11.50");
assert.deepEqual(
  q.items.map((i) => i.description),
  ["2 x Tea", "Cake", "Cake"],
);
assert.equal(q.receiptText, p.receiptText);
assert.ok(q.requiresReview && q.itemAmountsNeedReview);
for (const bad of [
  ticket.replace("4 items", "3 items"),
  ticket.replace("10.00", "9.99"),
  ticket + "\nTotal 11.51",
  ticket + "\nRefund",
  ticket.replace("Cake", "Cash"),
  ticket + "\nDiscount 1.00",
])
  assert.equal(recover(base(bad)).total, null);
assert.equal(
  recover({ ...p, requiresReview: false }).merchantName,
  p.merchantName,
);
assert.equal(recover({ ...p, total: "12.00" }).total, "12.00");
assert.equal(recover({ ...p, disputedSaleDate: true }).total, null);
const slip =
  "Diner\n14 Maple Road\nApproval: 987\nAmount: 18.25\n+ Tip: 1.o0\n= Total: 19.25";
assert.equal(recover(base(slip)).tip, "1.00");
assert.equal(recover(base(slip.replace("19.25", "20.00"))).total, null);
assert.equal(recover(base(slip + "\nService Charge 2.00")).total, null);
const pack =
  "Stationery\nBlue paper\n2.00 BOX * 3.2500 6.50 TX\nItem Count: 1 Item Qty: 2.00\nSub Total 6.50\nTax 0.52\nRounding 0.03\nRounded Total 7.05";
assert.equal(recover(base(pack)).items[0].quantity, 2);
for (const bad of [
  pack.replace("3.2500", "3.2600"),
  pack.replace("2.00 BOX", "3.00 BOX"),
  pack.replace("0.03", "0.04"),
])
  assert.equal(recover(base(bad)).total, null);
const count = { description: "Herbal - tea", amount: "6.00", quantity: 2 };
assert.equal(printedCountLabel(count, "2 Herbal- tea $6.00"), "2 Herbal - tea");
for (const raw of [
  "3 Herbal - tea $6.00",
  "2 Herbal - tea $3.00",
  "2 Herbal - tea $6.00\n2 Herbal - tea $6.00",
])
  assert.equal(printedCountLabel(count, raw), count.description);
assert.equal(recover(base(ticket + "\nAdjustment 2.00-")).total, null);
assert.equal(
  recover(base("1 Soup 6.25\nTax\nTotal 0.56\nCredit 6.81\n6.81")).total,
  null,
);
assert.equal(
  recover(
    base(
      ticket
        .replace("Grand Total 11.50", "Amount S11.50")
        .replace("Cake 3.00", "Cake $3.00"),
    ),
  ).total,
  "11.50",
);
console.log(
  "Receipt sequence, conflicting evidence, quantity and repeated charge checks passed",
);

import { checkedLayout } from "../lib/receipt-checked-layout";
const wrapped =
  "Cafe\nTea on a 3.50\nTray\n25cl Juice (2 @2.00) 4.00\nTotal 7.50\nOptional Service 10% 0.75\nTotal 8.25\nBalance Due £ 8.25";
const result = checkedLayout(base(wrapped));
assert.equal(result.total, "8.25");
assert.equal(result.items[0].description, "Tea on a Tray");
assert.equal(result.serviceCharge, "0.75");
assert.equal(result.checkedLayout, "suggestion");
for (const bad of [
  wrapped.replace("2 @", "3 @"),
  wrapped.replace("10%", "20%"),
  wrapped + "\nTotal 7.50",
  wrapped.replace("£ 8.25", "£ 7.50"),
])
  assert.equal(checkedLayout(base(bad)).total, null);
