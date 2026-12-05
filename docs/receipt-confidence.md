# Fresh receipt checks

Run `node web/scripts/receipt-confidence.mjs labels.json attempts.json` on private evidence. Run `node web/scripts/receipt-confidence.test.mjs` for the scoring tests and example record shapes. Keep images, identity data, labels and traces outside Git.

Freeze the release, test plan and independent labels before scoring. Reserve unfamiliar merchants and photos outside training, retrieval and development. After tuning on a failure, treat that example as a regression case and use a fresh evaluation set. Keep known photos, generated controls and different encodings of one purchase out of the independent count.

Use separate scenario names for release, physical device, capture path, network and cold or warm start. Include the photo hash in both files. Missing attempts fail. Do not count an interrupted retry as another first read.

Measure from photo acceptance through the first editable screen and through completion of upload, processing, save and visible refresh. Compare the merchant, local date, currency, category, total and every named charge including repeated items and additive fees. Record signed integer minor units in the cents fields. For missing dates label the expected local capture day. Use independently reconciled itemized examples for the full check. Score partially labeled documents separately. Keep ambiguous values editable and check review behavior separately.

Reopen the bill and verify the saved fields. In a separate recovery step on the same case, interrupt the save response after commit, retry, verify one bill with the original ID and preserve a deliberate edit. Record the shared row and details check only after inspecting the matching approved design during sync and after completion. Keep offline capture and reconnect timings separate when connectivity is deliberately absent.

The full check requires all conditions on the same case. Its one-sided exact 95% lower bound must reach 95% per scenario. That needs at least 59 independent passes without a failure. A single phone, repeated images or one network cannot establish a population-wide guarantee. Do not repeatedly inspect the same validation set and stop when a confidence threshold happens to pass.
