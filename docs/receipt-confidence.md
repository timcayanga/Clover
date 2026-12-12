# Fresh receipt checks

Run `node web/scripts/receipt-confidence.mjs labels.json attempts.json` on private evidence. Run `node web/scripts/receipt-confidence.test.mjs` for the scoring tests and example record shapes. Keep images, identity data, labels and traces outside Git.

Freeze the release, test plan and independent labels before scoring. Reserve unfamiliar merchants and photos outside training, retrieval and development. After tuning on a failure, treat that example as a regression case and use a fresh evaluation set. Keep known photos, generated controls and different encodings of one purchase out of the independent count.

Use separate scenario names for release, physical device, capture path, network and cold or warm start. Include the photo hash in both files. Missing attempts fail. Do not count an interrupted retry as another first read.

Measure from photo acceptance through the first editable screen and through completion of upload, processing, save and visible refresh. Compare the merchant, local date, currency, category, total and every named charge including repeated items and additive fees. Record signed integer minor units in the cents fields. For missing dates label the expected local capture day. Use independently reconciled itemized examples for the full check. Score partially labeled documents separately. Keep ambiguous values editable and check review behavior separately.

Reopen the bill and verify the saved fields. In a separate recovery step on the same case, interrupt the save response after commit, retry, verify one bill with the original ID and preserve a deliberate edit. Record the shared row and details check only after inspecting the matching approved design during sync and after completion. Keep offline capture and reconnect timings separate when connectivity is deliberately absent.

The full check requires all conditions on the same case. Its one-sided exact 95% lower bound must reach 95% per scenario. That needs at least 59 independent passes without a failure. A single phone, repeated images or one network cannot establish a population-wide guarantee. Do not repeatedly inspect the same validation set and stop when a confidence threshold happens to pass.

## First-read debugging

Record the provisional device fields separately from the first server response and the saved bill after reload. A correct saved bill can still have shown an incorrect amount or merchant while syncing. Count an unresolved review as incomplete for the automatic completion target. Report time to review separately from successful save latency. Record storage, transport and authentication substitutions in device tests.

When comparing recognition paths, preserve the original photo hash, raw optical evidence, parser route and rejected fields. Check these cases in the cross-read and item-table regression scripts.

- A payment, included tax or savings recap can repeat an amount. Match the printed extensions and payable in minor units before replacing the table. Preserve repeated purchases.
- Match product codes, titles and prices across independent reads. An address, barcode, product name or operator ID can displace the storefront. Check the header and domain before changing it.
- A unit count beside a row can describe an already extended price. Check the full subtotal before multiplying. Keep printed fees and tips separate.
- Test rotated photos with an offset payment column. Never infer a currency solely from an ambiguous product word.
- Keep uncertain repairs editable. Never automatically allocate a disputed receipt. A missing or ambiguous sale date that falls back to upload day cannot count as an exact printed date.

Preserve both the frozen and reviewed scores when a label changes. Record what the image supports and flag inferred values. After tuning, report the last complete run separately from targeted reruns.
