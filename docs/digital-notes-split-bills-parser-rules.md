# Digital Notes And Split-Bill Rules

- Detect worksheets with item rows, a total column, and people as columns as `split_bill_note`, never as a bank statement.
- Create one expense transaction for the verified bill total; never create one transaction per participant.
- Use Cash only when the funding account is absent. Never use a filename, date, or worksheet label as an account identity.
- Preserve items, participant totals, and per-item allocations separately from the transaction.
- Create a linked Split Bills record and group when at least two participant totals reconcile to the bill total within rounding tolerance.
- A participant share is an amount charged/owed, not evidence that the participant paid. Do not create payment or settlement records without an explicit payer/payment signal.
- If merchant, currency, payer, or date is absent, retain the raw worksheet, use a review state, and label the inferred field clearly.
- Source re-imports must be idempotent and must reject the legacy pattern of multiple `Shared bill: <name> share` transactions.
- Once transaction rows and raw source payloads are durably persisted, publish the usable transactions before Data QA and enrichment finish.
- Keep low-confidence fields review-required. Post-visible cleanup must never overwrite confirmed, edited, rejected, or otherwise user-controlled values.

### Receipt footer notices

A “No VAT / discounts / service charges” footer is administrative text, not a modifier of the last purchased item. Preserve the final item and reconcile the item subtotal against the printed total.

For core-only image receipts, the initial transcript intentionally omits item details. When no line items or allocations exist, refine from the original image after the core transaction becomes visible; absence of item keywords in that sparse transcript must not suppress refinement. Preserve confirmed transaction core values.

Once item quantity and price/amount columns are separated, preserve numeric product-name suffixes (for example Test snack 01). A number remaining in the product name is not another price token to discard.

A leading merchant header may end in a three-digit (or longer) branch/name suffix. If followed by dated receipt metadata and lacking a decimal/currency price or leading quantity, preserve that number in the merchant identity and exclude the full merchant header from item candidates. “Not valid for payment” notices are administrative text, including when other words in the notice have OCR errors. Never turn a merchant suffix into an item amount.

The integer-only unknown-currency reader must recognize decimal `Total Amount` and `Bill Amount` summaries and defer them to the existing decimal reader. Do not turn a decimal receipt into a blank integer preview because an earlier `Total Qty` OCR fragment was mistaken for the financial total. Missing currency evidence still requires review.

When a recognizer returns a separate column of standalone prices, use positioned rows only when the printed settlement independently reconciles. Preserve the original transcript and keep conflicting totals under review. Interpret a leading number as a purchased quantity when the table identifies its quantity column. Preserve numeric product names otherwise.

On printed quantity tables with a unit-price heading, separate the unit price from the description when quantity times unit price equals the extended amount. A digital receipt with one intact page, a reconciled purchase table and a matching payable can use its native PDF text directly. Ambiguous day/month dates remain open for review unless independent printed evidence resolves them.

A standalone numeric sale date or labeled reference identifier ends a pending purchase description. Exclude those rows from the item subtotal while keeping the raw transcript. Preserve merchandise names such as “Date Cake” and “Reference Book”. A separated currency marker beside a line price belongs with the price.

Keep printed Unicode letters and combining marks at the edges of purchase descriptions. Retain numbers in merchandise names when a separate currency and line price delimit the name. On photo receipts, only valid calendar dates can establish whether month and day are ambiguous. A damaged price such as 4.90.00 supplies no date evidence.

A till can label the payable Bill Amount. With the identity or purchase date missing, an editable local preview may use that amount when the contiguous purchases reconcile to a separately printed subtotal or gross amount and the one legible payable matches. Check any printed unit count and withhold the shortcut for conflicting totals and additional adjustments.

For item tables followed by a service fee and tax recap, validate every purchased line against the printed subtotal, then validate subtotal plus fee against the final payable. When both calculations agree, a weaker alternate OCR spelling of the total may flag the editable receipt for review while preserving the proven amount and lines. Exclude header identifiers and recap rows from purchases.

Camera recompression can preserve the individual digits while dropping a decimal in the unit-price or amount column. Use both columns and the reconciled subtotal, fee and payable to support a reviewable price. An alternate reading of cents alone cannot establish the bill total. Keep the optical alternatives and require review for disputed amounts. A clear trading name in the heading and footer can identify the merchant even when the purchase table is unreadable.

For a faded camera receipt, a subtotal and one item may both contain digit errors. Offer an editable correction only when the printed payable and fee, row geometry, and one uniquely correctable price support it. Keep the original optical readings. A separately boxed clock can help resolve a faded year when two local recognizers independently support the same alternate date. Keep that suggestion in the reviewable bill.

### Cross-checking difficult photos

Keep the optical text intact. Exclude payment references, contact details and register timestamps from suggested purchases when their labels identify them. Preserve user edits on every sync. A slogan or payment instruction is insufficient merchant evidence. Prefer a matching printed heading, branch and postal city, or an independently printed website that resolves a spelling disagreement.

Carry printed multi-unit quantities into the saved description when the storage format has no quantity column. Check the extension in cents. Keep separately priced sides and discounts distinct. Recover wrapped names only when both reads support the row boundaries. Never change a real service charge to a tip to match an annotation.

A scale barcode can resemble a price. Verify weight times unit price, the item count, discount, subtotal, tender and change. A fully reconciled independent pair may skip backup while remaining editable for review. Keep disputed charges and uncertain dates in review. A footer policy date must not override a corroborated sale timestamp.

Score each image once against frozen references. Record missing evidence, contradictory labels and failed saves separately. Preserve real provider timing separately from replay timing. A successful readback alone cannot establish complete accuracy.

Use alternate spellings from the same image only with corroboration. Keep character substitutions specific to that page. Preserve a printed serving count when both readers attach it to the same priced item. Carry supported spelling corrections through fallback reconciliation without chaining corrections or changing prices.

When table and guest metadata runs into the first dish, consider skipping backup only if both independent transcripts yield the same complete purchase sequence, subtotal, tax and payable. Keep uncertain fields editable and require review before splitting. If a labeled US register date conflicts with one phone digit, a clear optical reading corroborated by the visual transcript can supply a review suggestion. Preserve the conflicting evidence and any existing date.

### Reconciling two readings of one photo

- Keep the original heading and both readings. A repeated business heading supported by its contact domain can replace a generic dining section for review.
- Preserve repeated purchases and modifiers. When prices wrap away from meal names, compare the ordered labels and amounts separately. Only take the shorter route when the subtotal, tax, printed total and tender agree. Keep ambiguous splits editable.
- Recover a clipped register total only with matching ordered prices, item labels, discounts, subtotal and tax, plus a complete optical alternative corroborated by the other reading. Keep the result under review. Never infer a missing merchant or date from a matching total.
- Skip redundant script recognition only on recurring, high-confidence register prices. Keep uncertain digits eligible for verification.
- For grocery receipts with a final TAX and BAL, distinguish tare weights and produce identifiers from charged items. Require matching prices, weight extensions, coupons and final arithmetic across both readings. Keep the reconstructed bill under review.
- A clipped second reading may end exactly at tax. In that case the first reading still needs an explicit optical alternative for the full payable and matching item, discount and tax evidence. A contradictory second total blocks recovery.

### Paired receipt readings and register items

- Keep both original readings. Shorten a known chain heading only with agreement on the printed branch. Preserve an initial-based brand above a generic venue label when both headings agree.
- Treat gift activation as evidence of the sale only when amount, cash less change, merchant and repeated sale timestamps agree. Never count activation as another purchase.
- For shifted warehouse columns and GST-inclusive registers, match signed prices, discounts and the printed settlement. Keep gift-card tender separate. Never add included GST again.
- Keep unpriced meal choices with the priced meal. Count service once when separating it from printed levies. Require review for uncertain reconstructed names or amounts.
- On dense Latin receipts, repeated clear standalone tax flags may skip contrast recognition. Skip contrast on a tagged price only with at least 99% character confidence, no disputed digits, a matching signed subtotal and matching tax-inclusive total. Keep contrast for summaries, uncertain prices and dates. Preserve the script fallback. A skipped crop adds no confidence.

### Corroborating receipt readings

- Compare evidence already available from the same upload. A repeated check operator ID, a dish below its price, or a product in a thank-you message can masquerade as the merchant. Leave an unsupported name editable. Prefer a heading corroborated by the address or merchant contact details.
- Match menu spelling within a uniquely priced block. Keep repeated purchases, modifiers, quantities and the printed extended amount. A named percentage credit must agree with its signed quantity and unit price. Keep tips separate from service charges.
- Two complete, matching restaurant tables can avoid backup when local evidence also reconciles the settlement and currency. Canadian GST checks require a matching province, telephone, purchase date and amounts. For Mumbai registers a repeated open-food detail needs matching charges, regional evidence, service tax and rounding. Keep uncertain wording visible for review.
- Use local numbering metadata for geographic evidence. An ambiguous US date suggestion needs matching sale timestamps, contact evidence and an agreeing validated backup amount and date. Conflicting damaged years cannot justify a third guessed year. Keep these suggestions unconfirmed and preserve the underlying reads.
- Score a receipt only after saving and reading it back. Keep missing references, review blocks and earlier attempts visible. Separate provider replay timing from live network measurements.
- On dense register photos compare region coverage before recognizing text. Defer redundant second-alphabet work on clear register cells and restore it on Korean script evidence. Never combine adjacent copies or count a repeated price as another purchase.
- Exclude postal codes, till IDs, barcode amounts and savings messages from charges. Keep recoverable priced rows on incomplete registers, flag missing purchases and leave disputed tax unresolved. A printed total alone cannot validate the basket.
- Apply merchant exclusions again when merging the phone suggestion. An earlier OCR guess can be just as invalid as a rejected server name. Preserve manual edits.

### Printed discounts, register spelling and named fees

- For quantity, unit price and extended price tables, keep the charged extension. Count a printed discount once. Preserve the quantity and discount annotation. Avoid a gross unit price that would inflate the saved amount on recalculation.
- Skip the remote read for this layout only when the two OCR tables reconcile each extension, discount, tender and total, with a shared merchant heading, explicit currency and unambiguous matching date. Keep the result editable and flagged for review. Conflicting evidence stays on the usual escalation path.
- For tilted registers, check column order, printed item count, subtotal and tax before restoring a missing letter supported by both optical reads. Preserve prices, repeated purchases and raw OCR. A balancing total alone cannot prove item alignment.
- Preserve a unique named fee between subtotal and total when it explains the exact adjustment and no competing service or tip label is present.

### Sideways photos and printed order detail

- Short price boxes can be nearly square on rotated photos. Require a consistent price band opposite aligned subtotal, tax and payment labels before using this orientation signal. Rotate the working image once and preserve the original upload.
- For settled department checks, reconcile merchandise against the department subtotals and add the printed tax once. A numbered tax label is not a price. Preserve corroborated meal modifiers. Never infer a purchase date from a cropped edge.
- For French till receipts, keep included VAT inside the printed total. A matching day-first register stamp and an independently read date may supply an editable date after the tax summary reconciles. Keep uncertain beverage spellings under review.
- A paired pickup order can skip backup only with matching merchant, date, cash, change, subtotal, taxes, quantities and extended prices. Preserve price tiers and modifiers. Any material disagreement falls through to normal routing.

### Paired venue headers and register evidence

- When both independent reads mistakenly select a generic venue type on the second line, combine it with the matching distinctive first line only when the order number, unambiguous sale date, currency, amounts, ordered items, modifiers and fee arithmetic agree. Preserve both reads and keep the suggestion editable for review. Conflicts stay on the normal recovery path.
- On dense GST registers, a clear single-unit quantity and matching positive unit and extended prices on the same row can avoid redundant contrast inference for the quantity and unit price. Still examine the extended price for a faint credit sign. Never count a skipped read as corroboration.
- When a damaged checkout timestamp yields a plausible date fragment and the other read has a corrupted longer year at the same time, leave the sale date unresolved. Keep the original evidence. A fallback display date cannot count as a correctly extracted sale date.
- For side-by-side register copies, skip redundant recognition only on matching, aligned, high-confidence labels. Preserve both copies, amounts and conflicting timestamps.

### Saving and retry lookup

Apply the PostgreSQL expression index migration for direct-entry attempts before rolling out the lookup. It builds concurrently and must run outside a transaction block. Both save and mobile recovery use the same literal JSON key so PostgreSQL can use the index. Keep the user lock and verify the workspace on retries. Test by dropping a committed response, fetching by attempt in the correct and wrong workspace, and retrying the same save. Expect the original ID, no disclosure in the wrong workspace, and one persisted bill.

When the server explicitly marks a disputed sale date, mobile sync must preserve manual edits and otherwise use the capture-day fallback. Never reintroduce the disputed OCR fragment as a confirmed date.

### Timestamped totals and branded products

- A clock before Total can make a checkout total look like a purchase. Skip the backup only when the two distinct reads agree on the named shop, ticket, sale date, currency, item sequence, quantities, tax and final arithmetic. Keep printed free items. Require an explicit unit marker on at least one read before treating a misread marker as a unit price. Keep the result reviewable.
- For a draft drink, retain the tap selection when both reads place the same unpriced selection between the matching purchase and the next priced item. A detached price still has to agree to the cent.
- A visual reader may corroborate the first letter of a product brand only when the shop heading, both product rows and unique price also support the correction. Keep the remaining printed label intact. Never expand a truncated name from the answer key.

When a legal operator precedes a storefront, suggest the storefront for review only when the visual heading agrees with the printed shop and street address, currency and total agree, and dates do not conflict. Keep the original text.

For a cropped restaurant check with a single complimentary dish, keep the full purchases and apply one named credit. Both reads must agree on the gross subtotal, named reversal and net subtotal. Require explicit zero tax, agreement with visual quantities and prices, and no conflicting charges or allocations. A calculated net remains editable and requires review before splitting. Preserve the original receipt and never describe this amount as a verified printed total.

On long GST registers, a G price suffix can identify a tax flag. Defer the second alphabet for clear price boxes only when the register structure supports it. Retain uncertain labels, dates and the mixed-script fallback. Never infer an obscured SKU digit from the expected label.

When both reads show a quantity/item/amount header, remove a leaked staff or column prefix only with an exact visual item and price match and nearby printed support. A matching standalone storefront heading can replace a URL suggestion. Keep payment status and disputed totals unchanged. Preserve literal backslash characters inside a register label when both optical records show the same printed token.

### Reconciling damaged receipt print

- Treat a document heading such as “Customer Receipt” as missing merchant evidence when deciding whether to route a photo for further review. Keep the ordinary consent, budget and unsettled-document checks.
- A narrow red end-of-roll stripe can hide punctuation in the amount column. Use a red-channel copy only for recognition when the stripe geometry matches. Retain the original bytes for storage, retry identity and any authorized visual read.
- For displaced totals, require independent balance evidence, ordered item alignment, item count and exact cent arithmetic. Keep modifiers attached and repeated purchases distinct. Restore a displaced merchant only when both numbered headings and the visual transcription agree. Preserve uncertainty for review.
- Preserve a separately priced side as its own row when both reads show the same parent and extension. Keep meaningful modifiers inside item names. Keep unpriced bundle components together when only a single bundle price is printed.
- On a reversed register timestamp, check both separator strokes and corroborate the crop against the checkout time, identifiers and printed year. Leave conflicting dates unresolved. A recovered date stays editable.
- If two reads show an additive tax and the printed intermediate total proves it, keep the tax visible even when the final gratuity calculation differs by one cent. Preserve the printed payable and require review before splitting. Never manufacture a balancing line.
- Report saved, reloaded matches separately from partial previews. Distinguish local replay, recorded provider output and live provider timing. Never train against an expected label that contradicts the paper.
- Retain trailing-minus credits when both optical tables agree on the negative extension, tax and subtotal. A close visual spelling may be suggested for a damaged first-line shop name only with matching checkout evidence. Keep the suggestion under review.
- Missing visual quantity alone need not discard a printed extension if the ordered rows, printed item count, tax and two balance readings reconcile. Leave quantity unspecified. A conflicting explicit quantity still blocks this recovery.
- A numbered counter order can skip the paid fallback when both reads agree on the store and branch, ordered labels, calendar day and balance, the optical date has strong support, and the printed quantities or item count, subtotal, tax and total reconcile. Keep it reviewable. A competing plausible year blocks that shortcut. Red ink suppression compensates for excess red above the paper tint before recognition.

### Damaged headings and register evidence

- For tiny portrait photos with a missing heading above the phone number, include a magnified heading beside the full receipt in the same fallback request. Skip the inset when it contains a detected price. Keep the original file.
- Prefer a numbered storefront over street text only when independent readings agree on the branch and the footer supports the brand. Conflicting register years require review.
- On inclusive South African VAT slips, reconcile both bands, weighed prices, item count, tender and total. Do not add inclusive VAT again.
- Keep a corroborated closed-order card total editable even if an item price is damaged. Preserve missing prices for review and group free modifiers with their parent. Never allocate a residual across uncertain lines. Preserve genuine void and refund warnings.

### Storefronts, tilted registers and mixed tax

- A missing logo above a street address can be enlarged in the existing image request. Keep the whole receipt. A matching website can corroborate a high-confidence visual storefront when the total agrees. Never invent a name from a URL.
- Use the local grocery route only when independent optical readings support the register timestamp, encoded date, purchase count, line prices and recap. Keep unit price and quantity as source evidence separately from editable allocations.
- For slanted receipts, check the order and spacing of product, barcode and price columns separately. Require the printed count, subtotal, taxable sum, tender and total to reconcile. Keep repeated purchases. Fall through on disagreement.
- Exclude prices on adjacent paper using the printed price column. Require another optical reading and an independently reconciled discount, tax, tip and final total before suggesting the handwritten payable.
- When only starred items include tax, preserve the full printed tax in receipt evidence and allocate just the additional tax for review. Never add the entire tax twice. Do not invent balancing items or remove modifiers to match an incomplete label.

### Printed item descriptions and product names

Keep the full printed description for allocation, editing and payment requests.
On a fresh, unedited mobile import, a product name may be stored separately
when quantity and unit arithmetic agree or a preparation choice is identifiable.
Keep the original on ambiguous collisions, mismatched prices and manual edits.
A numbered menu code belongs to the product. Preserve the count alongside it.
A complimentary item can produce two valid subtotals. Require both optical
reads to support the gross, single credit, net and item prices before recovering
a suggestion. Leave it in review. Never infer a missing multi-unit price.

## Cross-checking item tables

- Preserve the raw optical transcripts and full item descriptions. Keep counts, unit prices, included choices and preparation notes with their purchase. Never charge twice for an extended price, included gratuity or tender.
- Skip the online backup for the paired menu and tax-table layouts only when the independent readings support the ordered names, prices and printed arithmetic. Keep suggestions editable and subject to review. Do not use stored answers or reference labels to choose a route.
- A bare dollar sign is ambiguous. A missing provider currency can be resolved from corroborated location and settlement evidence. An explicit conflicting currency still needs review.
- Prefer a supported storefront over an airport location or cashier. Preserve uncertainty when the date order or printed spelling conflicts. Do not expand menu abbreviations or change a compulsory charge into a tip to match an annotation.
- For device benchmarks keep the original reference set fixed. Record unsuccessful attempts, exclude recorded provider responses from live timing, and distinguish save and reload over USB from production camera timing.

### Paired receipt readings and review

- Counter and single-seat checks can skip a paid fallback when two distinct optical transcripts agree on the ordered purchases and the printed arithmetic reconciles. Keep the result editable and review-required. Reject conflicting charges and existing allocations. Never treat suggested tips as purchases.
- Match repeated prices by position and corroborate nearby item wording before attaching preparation notes. Retain both transcripts. A truncated visual answer can support a missing suffix only when the optical tables support the remaining names and prices and exactly one basket reconciles.
- Preserve a printed gratuity or separate local taxes only when the printed intermediate amounts and final payable reconcile. Consume any summary charge moved into the item list exactly once.
- A labeled numeric date on a US-style guest check is a suggestion when month and day can be reversed. Require matching printed dates and local context. Preserve disputes and user edits.
- Keep the original benchmark separate from photo transcription reviews. Report saved metadata separately when the displayed item omits quantities or options. Include failed saves and distinguish local transport timings from production camera performance.

For narrow thermal product labels, Clover may widen up to four existing crops beside stock codes and compare local character readings. Keep the original transcript. A suggested I/T or ounce-unit correction must match one unique label and its price. Keep the correction reviewable, leave identifiers and amounts untouched, and skip this step for ordinary receipts without a stock column.

## Reconciling photographed registers

Keep the original image and optical transcript separate from editable suggestions.
Compare the phone and server reads before requesting a visual fallback. A matched
discount ledger can use printed net extensions when quantity, savings, tax, date
and payable reconcile. Do not subtract those discounts again.

When a visual read is available, check individual prices as well as the sum.
Preserve repeated products and distinguish wrapped preparation notes, store
numbers, tender, tax and service charges. Count each charge once. Leave assigned
items and confident complete previews alone. A computed total from a cropped slip
or a suspected repeated digit error needs explicit review before allocation.
Keep conflicting printed evidence available in the raw transcript. Never use a
reference label, image identity or previous saved bill as extraction evidence.

Run the cross-read regression script for arithmetic and negative cases. For device
benchmarks freeze references before intake, retain failed saves in the denominator,
and report first scans, full reruns and targeted retries separately. Inspect label
disputes against the original and record them separately from the frozen score.

### First-read reconciliation for photographed registers

- Keep the device transcript, server optical evidence, visual suggestion and saved result distinct. Record the route and compare the saved result with the original photo. Never use benchmark labels, image identities or previously corrected bills as extraction inputs.
- A long sloping register can separate a product name from its price. Reconstruct local row bands, keep repeated products, and check the printed count, subtotal, tax, tender and payable in cents. Fall back to ordinary recognition when the evidence conflicts.
- A second transcript may resolve shifted columns or wrapped menu names. Skip online vision only on supported layouts with independent agreement and balanced prices. Keep reconstructed rows editable and require review before allocating. An authorization printed beside an invoice number does not establish settlement.
- A visual confidence cutoff can discard a correct counted basket. Moderate confidence may supply review suggestions only when both transcripts support the heading and total, each priced row has optical support, and the item count and arithmetic agree. Keep existing stricter thresholds outside that case.
- A damaged timestamp can justify a small local crop check. Preserve the original date, require agreement on an unambiguous alternative, and retain disputed dates for review. Never resolve ambiguous numeric date order by choosing the benchmark answer.
- Evaluate one cold input per image on one revision. Count missing saves, extra lines and timeouts. Report any label corrections separately, retain the original denominator, and distinguish persisted reload timing on an isolated API from production camera and screen timing.

### Supplemental optical evidence

- On Android, request a resized local view only for a specific gap in an uncertain reading. Bound the wait to 1.4 seconds. Keep the original file identity and optical evidence, discard the temporary image, and retain the first reading if the extra view fails.
- Match repeated products separately. Require the printed count, amount and tender checks for register shortcuts. Keep uncertain spellings editable. Never manufacture a tax registration number from its expected format.
- Keep an unpaid invoice or open tab behind approval even when its printed total and items agree. An empty item list is appropriate when only the face value can be verified.
- Run `web/scripts/receipt-optical-recovery-regression.ts` alongside the receipt regressions. Include negative cases for conflicting dates, tenders, currency, duplicate labels and invoice approval.

### First preview and register evidence

- Measure the first editable fields before any network correction. Score the saved bill again after reload. A review hold, missing line, extra line or incorrect price fails the complete receipt check. Report unresolved saves separately in latency summaries.
- Keep the reference snapshot and image hashes fixed for every retest. Record questionable labels separately. A retest on known examples cannot establish unfamiliar receipt accuracy.
- The shared register reader checks integer cents, repeated tender, quantities, item counts and printed tax or fee evidence as available. Repeated products remain separate. A percentage, old promotional price, kitchen note or department total is not another charge.
- The server may skip further image recognition only for a supported tender layout that it can reconstruct from the matching image evidence. Keep review flags. Never use this shortcut to authorize a split.
- When weak spelling has another plausible reading on the page, Android may use a bounded local detail view. Keep the original image identity. Require the same printed position and stronger evidence. Preserve uncertainty and user edits on sync.
- Run `web/scripts/receipt-register-proof-regression.ts` with the existing receipt regressions. Include negative cases for conflicting totals, changes in quantity, ambiguous columns, conflicting countries and weaker spelling evidence.

### Preserving the first read through sync

- Reconstruct supported receipt sections from the image-bound optical evidence on the server. Never trust a client flag claiming that the arithmetic passed. Keep the source transcript and any alternate optical view separate from the suggested items.
- A health-purchase copy can show only eligible items. Its scoped total must match those items plus tax. A reimbursement summary is not an additional purchase. Keep the result reviewable.
- For tilted quantity columns, use the printed count, column positions and total together. For dining checks with kitchen instructions, require both optical views to agree on the price column. Do not charge unpriced instructions, repeated parenthesized prices or suggested tips.
- Use a bounded extra local view for specific ambiguities. A minus-like mark needs explicit bullet evidence in the other view, repeated bullet prices and reconciled department counts and subtotals. Keep review required before splitting. Never infer missing purchases from a cash difference.
- A matched merchant domain can correct a payment banner or a damaged name. Conflicting dates remain disputed. Preserve the independently read server date when the phone proposes a different invoice date.
- Measure first editable fields and persisted readback separately. Preserve the original reference scores when correcting labels from the photographs. Record any quantity representation differences separately.

## First photo read and reconciliation

- Score the first editable fields separately from the saved bill. A corrected server response cannot earn a first-read pass. Count a held or timed-out receipt as incomplete. Keep the original score and separately document any disputed labels.
- For unfamiliar item tables, keep repeated purchases, distinguish unit and extended prices, and check arithmetic in minor units. An inclusive tax recap, a tender and a return deadline are not additional purchases or sale dates.
- The Android reader may request one bounded local view when a specific layout has missing evidence. Preserve both optical readings. Require independent price or settlement evidence before promoting a reconstructed table for editable review.
- Rebuild the result server-side from image-hash-matched evidence. A checked layout can save an extra recognition call. It remains a suggestion and cannot authorize an automatic group split. Keep conflicting amounts, dates and currencies reviewable. Never silently change confirmed records.
- A Dubai local telephone prefix together with a JLT cluster address is a location hint. An explicit payment currency takes precedence. See [DMCC](https://dmcc.ae/about) and the [UAE numbering plan](https://tdra.gov.ae/-/media/About/regulations-and-ruling/EN/National-Number-Plan-pdf.ashx).
- Run the checked-layout regression with `web/node_modules/.bin/tsx web/scripts/receipt-checked-layout-regression.ts` from the repository root, plus the mobile upload checks. Use unseen images to measure generalization after tuning.

### Faint restaurant tables and conflicting years

- Keep the original optical readings. On narrow seat checks, try a smaller image in the existing local detail pass. Start below the seat heading, preserve repeated prices and wrapped modifiers, and check the subtotal and service charge separately.
- For euro quantity tables, consider the printed extension and quantity times unit price. Suggest a breakdown only when exactly one sequence matches the printed payable. Verify separately added tax against the printed base and rate. Never add included VAT twice or create a balancing item.
- A checked but uncertain table can go straight to the consent-gated visual reader. Keep phone prices. Use a visual spelling suggestion only with matching merchant, currency context, total, row price and compatible text. Keep ambiguity visible for review.
- When two years disagree, preserve the disagreement. A matching visual date, merchant and complete monetary breakdown can supply an editable candidate. It cannot authorize an automatic split.

### First preview and independent reconciliation

- Treat a receipt as correct only when its first editable fields and its saved fields both match the independently reviewed merchant, date, currency, total and full item list. Preserve multiplicity. Count blocked saves and timeouts in the denominator. Keep blind results, subsequent attempts and corrected reference labels separately.
- Read quantity, unit price and charged extension separately. Match the full table against the payable in integer minor units. Use printed tax and fee evidence, including whether VAT is already included. A tender is an independent check. Never invent an item or change a price just to balance.
- Keep the original image and OCR evidence intact. For supported damaged tables, use at most one bounded Android detail view. Keep uncertain reconstructions editable and require review before splitting. Reject unresolved invoice settlement, conflicting amounts and ambiguous currencies from this recovery path.
- Keep the backup response structured even for short rows. Separate the label, extension and source quote so a leading quantity or decimal comma cannot invalidate a whole response during string splitting. Use full quantity and unit fields for complex tables. Keep the existing permission and usage checks.
- Preserve independently assignable repetitions when a visual response merges them. Require corroboration before replacing a storefront with another name. Ignore shopping-centre unit ranges in date parsing and distinguish an OCR-damaged opening timestamp from a currency amount.
- Run the anchored table checks with `web/node_modules/.bin/tsx web/scripts/receipt-anchored-table-regression.ts`. Check the device path and the stored readback separately. A corrected result after sync still counts as a first-preview miss.

### First preview and reconciliation

- Select targeted local image regions only when the document layout supports them. Separate quantity gutters, product codes and description columns. Keep repeated purchases distinct.
- Resolve competing printed prices only when the supported row candidates yield one allocation in cents. Leave ambiguous rows editable for review. Keep original optical evidence and preserve supported spelling through sync.
- Check fees, taxes and extended prices against the printed total. An impossible charge needs review or eligible fallback. Reconciliation alone cannot establish that an invoice was paid.
- Exercise the first preview with `web/scripts/receipt-first-read-recovery-regression.ts`. Check saved fields separately and preserve the untouched first-run score when correcting reference transcriptions.

### Printed counter receipts

For uncertain point-of-sale layouts, keep the original OCR envelope and recover charged rows from the printed column structure. Keep repeated purchases separate. Distinguish extended amounts from unit prices, tenders and summaries. Do not add inclusive tax twice. Check the printed subtotal, adjustments and payable in minor units before treating arithmetic as reconciled. Arithmetic alone cannot verify a merchant, date or product spelling.

Use a bounded detail crop only when the original stock table has ambiguous lettering and matching product identifiers can anchor the correction. Preserve uncertainty through online reconciliation. Keep unpaid invoices and contradictory evidence in review. The regression examples live in `web/scripts/receipt-counter-summary-regression.ts`.

### When the second optical view disagrees

Keep the original evidence and the edited bill separate. For uncertain register and menu layouts, a bounded local detail view can recover text missed on the full image. Treat spelling repairs as suggestions. During online reconciliation, match the date, currency, total, ordered amounts and a unique line price before retaining a paired label. Leave conflicts editable. Never assume the same price identifies a repeated item.

For dense registers with missing item text, include an enlarged region beside the original in the same permitted visual request. Keep unidentified charges visible for review. Only restore printed tax labels when the independent rates and amounts reconcile. Repeated invoice totals alone do not prove payment. Test with `web/scripts/receipt-secondary-print-regression.ts`.

### Register photos with shifted columns

Keep the original image and optical boxes. On a tilted receipt, test a consistent vertical displacement between the description and price columns using the printed total as an anchor. Require a unique matching basket in integer minor units. Keep repeated purchases separate. Exclude addresses, register numbers, payment tenders, change and tax summaries from purchases. Check quantity extensions, explicitly added charges and tax already included in the price separately.

For uncertain supported layouts the phone can request one bounded alternate optical view. The server reconstructs the suggestion from matched evidence. An alternate view of the same photo is correlated evidence. A recovered basket stays editable and requires review. Never clear an invoice, date dispute, participant assignment or currency conflict to make the arithmetic pass. Keep the existing consent and allowance checks for visual fallback. A missing purchase date needs a dated sale stamp. A customer ID birth date is ineligible.

Check both the first editable fields and the persisted readback. Compare the complete item multiset including repeated prices. When the visual pass strips a printed SKU or quantity extension, restore it only with matching purchase evidence. Keep blind measurements separate from development reruns, and retain failed and slow attempts. Run `web/scripts/receipt-shifted-prices-regression.ts` with the receipt regression suite.

### Damaged register print and sync

For a narrow single-item US ticket with detached tender labels, try one bounded alternate view with compressed height and mild rotation. Check the date in both views, the item and modifiers, the repeated subtotal and payable, subtotal plus tax, and cash less change. Keep the original optical evidence. A conflicting item price still needs review.

On older single-item registers, a long product code between the description and price can look like a quantity. Require a one-item sale, corroborated price and tax, printed payable and matching cash less change before suggesting one unit. Keep disputed subtotals provisional. Resolve two-digit years only with matching register dates and a unique supported century. Preserve the provisional product spelling through visual cleanup only for a matching single-item sale with supporting optical text.

Food terms and product spelling repairs are provisional vocabulary suggestions. Keep them editable. Never infer financial values from a brand or menu. A partial Mexican Grill logo needs independent slogan, menu and register context. An [unrelated receipt](https://www.fec.gov/files/legal/murs/7089/17044422539.pdf#page=135) documents the slogan. [Contemporary reporting](https://www.deseret.com/1997/7/18/19324220/move-over-elmo-nano-baby-has-come-to-town/) supports the toy vocabulary but does not verify a particular purchase or SKU.

Keep the original blind score, reviewed transcription aliases and subsequent development scores separate. A corrected match after tuning cannot establish accuracy on unfamiliar photos.

## First-scan acceptance

Freeze reference fields, accepted aliases, image hashes and eligibility before opening results. Separate merchants and register layouts across development and evaluation where possible. Keep duplicate photos and recaptures in the same partition. Pin the manifest digest independently, record client and server revisions, and pass phone logs in capture order.

```sh
python3 web/scripts/receipt-first-scan-audit-test.py
python3 web/scripts/receipt-first-scan-audit.py manifest.json "$PINNED_SHA256" first.ndjson later.ndjson
```

The manifest maps receipt IDs to sha256, merchant, date, currency, cents and items (label and integer cents pairs). A vertical bar separates preapproved label alternatives. Phone records carry n, evidence, firstAt, firstFields, block and reload. The audit keeps the first record even if a later retry succeeds. Missing or blocked receipts stay in the denominator. It checks normalized merchant, date, currency, total and every labeled charge including multiplicity. Category, separate quantity metadata and pixel rendering need additional checks. A pass requires 95% correct at both first display callback and readback within 10 seconds, with every receipt completing under 10 seconds. Report timing boundaries and missing evidence explicitly. A lab callback excludes physical capture and rendering.

Count raw price occurrences before changing OCR. Matching numbers alone cannot establish which row they belong to. Compare optical boxes, reconstructed rows, selected preview and readback separately. Preserve the original scan, user edits and review for uncertain suggestions. Never fit a receipt ID, expected answer or digest into recognition. After inspecting any failure, move that set to development for future comparisons. Keep its original score and record disputed labels separately. Replays test regressions only.

## Training and evaluating receipt layout

From web, run `node_modules/.bin/tsx scripts/train-receipt-layout.ts reviewed.ndjson --cross-validate > candidate.ts`. Keep private examples outside Git. Each record contains r (sha256, merchant and items as label and integer cents pairs), e (matching sha256 and primary.opticalLines from the phone), and optional review (boxesSha256 over JSON.stringify of the ordered boxes and links as zero-based label and price indices). Verify source hashes and labels against the photos before training. Review candidate weights and regressions before replacing lib/receipt-layout-weights.ts.

The model ranks merchant rows, priced rows and label-to-price links. Its features describe appearance in OCR text and geometry. It cannot recover characters missing from all candidates. Merchant-group cross-validation measures ranking. Measure complete receipts separately on unseen photos with references frozen before scanning.

Keep repeated purchases distinct. Respect conflicting totals, discounts, inclusive tax, tender and user edits. A balanced suggestion can skip redundant optical work when the route's other consent and evidence checks pass. Review uncertain values before splitting. Preserve raw evidence and confirmed records.

Run scripts/receipt-layout-regression.ts with tsx. Use scripts/receipt-first-scan-audit.py with a pinned manifest digest and chronological device logs. Count held, lost and late results. Report first display, processed preview and saved readback separately. Review reference disputes against photos in a sidecar and freeze corrections for future evaluations. Keep all development replays separate from unseen accuracy.
