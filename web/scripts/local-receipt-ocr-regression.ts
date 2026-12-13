import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  encodeLocalReceiptOcr,
  readLocalReceiptOcrText,
  replaceLocalReceiptOcrText,
  refineReceiptItemWords,
} from "../lib/local-receipt-ocr-envelope";
import { normalizeLocalReceiptOcrText } from "../lib/local-receipt-ocr-normalization";
import {
  parseReceiptText,
  assessReceiptPreviewQuality,
} from "../lib/split-bill";
const require = createRequire(import.meta.url);
const { rows, modelDictionary } = require("../lib/receipt-ocr-worker.cjs");
const wrap = (text: string) =>
  encodeLocalReceiptOcr({
    engine: "ppocr-v5-local",
    text,
    confidence: 0.99,
    lines: [
      {
        text: "audit only 999999",
        confidence: 0.99,
        box: [
          [0, 0],
          [200, 0],
          [200, 10],
          [0, 10],
        ],
      },
    ],
  });
const check = (text: string, total: string | null) => {
  const encoded = wrap(text),
    parsed = parseReceiptText(encoded);
  assert.equal(parsed.total, total, text);
  assert.equal(parsed.receiptText, encoded, "raw optical evidence retained");
  assert.equal(parsed.requiresReview, true);
  assert.equal(assessReceiptPreviewQuality(parsed).reliableForFastPath, false);
  return parsed;
};
assert.equal(readLocalReceiptOcrText(wrap("TL 18,000")), "TL 18,000");
assert.equal(readLocalReceiptOcrText("Total 12,000"), null);
assert.equal(
  readLocalReceiptOcrText("[[CLOVER_LOCAL_RECEIPT_OCR_V1]]\nmalformed"),
  "",
);
check(
  "TOTAL 17,000\nGRAND TOTAL 18,000\nTUNAI 20,000\nKEMBALI 2,000",
  "18000.00",
);
assert.equal(
  check("TOTAL 17,000\nGrand Totar 18, 000", "18000.00").currency,
  "MIXED",
);
check("TOTAL 17,000\nGRAND TOTAL 18,000\nGRAND TOTAL 19,000", null);
check("TOTAL 17,000\nGRAND TOTAL ???", null);
check("Grand Totar 18,000\nGRAND TOTAL 19,000", null);
check("Refund\nTOTAL 17,000\nGrand TotaI 18,000", null);
check("결제약 8,240\n과세물품가액 8,240", "8240.00");
check('결제"의 8,240\n정상판매(8,240원)', "8240.00");
check("결제약 8,240\n과세물품가액 8,250", null);
check("결제약 8,240\n영수증번호 128,240", null);
check("결제약 8,240\n합계 9,000\n과세물품가액 8,240", "9000.00");
check("환불영수증\n결제약 8,240\n과세물품가액 8,240", null);
assert.equal(
  normalizeLocalReceiptOcrText("Grand Total item 3\n결제카드 8,240\n8,240"),
  "Grand Total item 3\n결제카드 8,240\n8,240",
);
assert.equal(
  normalizeLocalReceiptOcrText("Total 12O,000\nTax 3.5\nSKU 123 456 789"),
  "Total 12O,000\nTax 3.5\nSKU 123 456 789",
  "never repair digits",
);
// Tilted three-row receipt: raw y on the right overlaps the next label.
const line = (text: string, x: number, y: number, width: number) => ({
  text,
  confidence: 0.99,
  box: [
    [x, y],
    [x + width, y + width * 0.1],
    [x + width, y + width * 0.1 + 14],
    [x, y + 14],
  ],
});
const tilted = [
  line("TAX", 0, 20, 80),
  line("1,000", 300, 50, 80),
  line("GRAND TOTAL", 0, 40, 100),
  line("11,000", 300, 70, 80),
  line("CASH", 0, 60, 90),
  line("20,000", 300, 90, 80),
];
assert.equal(
  rows(tilted.reverse()),
  "TAX 1,000\nGRAND TOTAL 11,000\nCASH 20,000",
);
// Embedded alphabet must preserve Unicode and remove the terminal newline,
// otherwise every CTC output index maps to the wrong character.
const field = (id: number, value: Buffer) =>
  Buffer.concat([Buffer.from([id * 8 + 2, value.length]), value]);
const metadata = field(
  14,
  Buffer.concat([
    field(1, Buffer.from("character")),
    field(2, Buffer.from("가\nA\n0\n")),
  ]),
);
assert.deepEqual(modelDictionary(metadata), ["", "가", "A", "0", " "]);
assert.throws(() => modelDictionary(Buffer.from([114, 99, 1])), /Invalid/);
console.log(
  "Local receipt OCR: geometry, alphabet integrity, exact amount preservation, conflict/refund handling, raw audit and mandatory review passed.",
);

const original = wrap("TL 18,000");
const edited = replaceLocalReceiptOcrText(original, "TL 19,000");
assert.equal(readLocalReceiptOcrText(edited), "TL 19,000");
assert.equal(edited.slice(0, edited.indexOf("[[OCR_TEXT]]")), original.slice(0, original.indexOf("[[OCR_TEXT]]")), "editing displayed text preserves raw OCR evidence");
assert.equal(replaceLocalReceiptOcrText("manual text", "new notes"), "new notes");

const { corroborateWords } = require("../lib/receipt-ocr-worker.cjs");
const box = {};
const best = { text: "ROASTED CAPROT", confidence: 0.96, box };
const other = { text: "ROASTED CARROT" };
const witness = { text: "ROASTED CARROT", confidence: 0.93 };
assert.equal(corroborateWords(best, other, witness, new Map()).text, other.text);
assert.equal(corroborateWords(best, best, witness, new Map()), best);
assert.equal(corroborateWords(best, best, witness, new Map([["carrot", new Set([box])]])), best);
assert.equal(corroborateWords(best, best, witness, new Map([["carrot", new Set([{}])]])).text, other.text);
const splitWord = { ...best, text: "Blue berry tart" };
const joinedWord = { ...other, text: "Blueberry tart", confidence: 0.95 };
assert.equal(corroborateWords(splitWord, joinedWord, joinedWord, new Map()).text, joinedWord.text);
assert.equal(corroborateWords(splitWord, joinedWord, splitWord, new Map()), splitWord);
assert.equal(corroborateWords(splitWord, { ...joinedWord, confidence: 0.4 }, joinedWord, new Map()), splitWord);
assert.equal(corroborateWords({ ...best, text: "ITEM 58" }, other, witness, new Map()).text, "ITEM 58");
const receipt = wrap("Cafe\nOfficial Receipt\n2026-11-19\nQty Item Description Amount\n1 ROASTED CAPROT 25.00\n1 Coffee 10.00\nSubtotal 35.00\nTotal Amount 35.00");
const raw = readLocalReceiptOcrText(receipt)!;
const supported = encodeLocalReceiptOcr({ engine: "ppocr-v5-local", text: raw, itemWordCorrections: [{ original:best.text, corrected:other.text }] });
assert.equal(parseReceiptText(supported).items[0].description, "ROASTED CARROT");
assert.equal(parseReceiptText(supported).total, "35.00");
assert.equal(readLocalReceiptOcrText(parseReceiptText(supported).receiptText), raw);

for (const [printed, corrected] of [["Café. Glass", "Café, Glass"], ["Éclalr", "Éclair"], ["Choclate tart", "Chocolate tart"], ["Cherry cake (S mall)", "Cherry cake (Small)"]]) {
  const primary = { text: printed, confidence: .96 };
  const witness = { text: corrected, confidence: .93 };
  assert.equal(corroborateWords(primary, witness, witness, new Map()).text, corrected);
  assert.equal(corroborateWords(primary, witness, primary, new Map()), primary);
  const evidence = encodeLocalReceiptOcr({ engine: "ppocr-v5-local", text: printed,
    itemWordCorrections: [{ original: printed, corrected }] });
  assert.equal(refineReceiptItemWords(evidence, [{ description: printed }])[0].description, corrected);
}
const decimal = { text: "Tea 12.50", confidence: .96 };
const altered = { text: "Tea 12,50", confidence: .95 };
assert.equal(corroborateWords(decimal, altered, altered, new Map()), decimal);
const wrappedItem = encodeLocalReceiptOcr({ engine: "ppocr-v5-local", text: "SALAD CAPROT",
  itemWordCorrections: [
    { original: "CAPROT", corrected: "CARROT" }, { original: "CARROT", corrected: "PARROT" },
    { original: "SALAD", corrected: "SALAT" },
  ],
});
assert.deepEqual(refineReceiptItemWords(wrappedItem, [{ description: "SALAD CAPROT", amount: "4.50" }]),
  [{ description: "SALAT CARROT", amount: "4.50" }]);

const { mostLikelyClass } = require("../lib/receipt-ocr-worker.cjs");
for (const values of [[.9,.05,.05], [.1,.2,.7], [.4,.4,.2], [.2,.3,.5], [.34,.33,.33]]) {
  const row = Float32Array.from(values);
  const padded = Float32Array.from([0, ...row]);
  const expected = row.indexOf(Math.max(...row));
  assert.equal(mostLikelyClass(padded, 1, row.length), expected);
  for (const preferred of [[2], [1], [2, 1]]) {
    assert.equal(mostLikelyClass(padded, 1, row.length, preferred), expected);
  }
}
const { tensor } = require("../lib/receipt-ocr-worker.cjs");
const pixels = Uint8Array.from({ length: 256 * 3 }, (_, i) => i % 256);
for (const [detection, normalize] of [[true,true],[false,true],[false,false]]) {
  const input = tensor(pixels, 256, 1, detection, 260, normalize);
  for (let c = 0; c < 3; c++) {
    const mean = detection ? [0.485,0.456,0.406][c] : 0.5;
    const deviation = detection ? [0.229,0.224,0.225][c] : 0.5;
    for (let x = 0; x < 256; x++) {
      const v = Math.fround((pixels[x*3 + 2-c] / 255 - mean) / deviation);
      assert.equal(input.data[c*260+x], normalize ? v : Math.fround((v+1)/2));
    }
    assert.equal(input.data[c*260+259], 0);
  }
  input.dispose();
}

const { recognitionThreads, isClearNumericBox } = require("../lib/receipt-ocr-worker.cjs");
assert.equal(recognitionThreads(16, 100000, 100000), 1);
assert.equal(recognitionThreads(16, 200000, 100000), 2);
assert.equal(recognitionThreads(16), 4);
assert.equal(recognitionThreads(2), 2);
for (const text of ["1", "18", "350.00", "₱ 350.00", "2 175.00 350.00"]) assert.ok(isClearNumericBox({ text, minConfidence: .99 }));
for (const text of ["2026", "11/19/26", "Tea 2", "1개", "11.19.26", "11/19/26 350.00"]) assert.ok(!isClearNumericBox({ text, minConfidence: .99 }));
assert.ok(!isClearNumericBox({ text: "1", minConfidence: .8 }));

const { agreedWordLine } = require("../lib/receipt-ocr-worker.cjs");
const clearWord = {text: "Black Tea", minConfidence: .99};
assert.ok(agreedWordLine(clearWord, clearWord));
for (const text of ["Sub-total:", "Food & Dining", "VAT/Tax"]) {
  assert.ok(agreedWordLine({...clearWord, text}, {...clearWord, text}));
}
assert.ok(!agreedWordLine(clearWord, {...clearWord, text: "Black Pea"}));
assert.ok(!agreedWordLine(clearWord, {...clearWord, minConfidence: .7}));
assert.ok(!agreedWordLine(clearWord, undefined));
for (const text of ["125.00", "Tea 2"]) {
  assert.ok(!agreedWordLine({...clearWord, text}, {...clearWord, text}));
}

const { strongerDateReading, corroboratedTimestamp } = require("../lib/receipt-ocr-worker.cjs");
const datedBox = {text:"11/19/26 10:12 PM",confidence:0.97,weakDigits:[7]};
const competingYear = {...datedBox,text:"11/19/25 10:12 PM"};
assert(corroboratedTimestamp(datedBox,datedBox,datedBox));
assert(corroboratedTimestamp(datedBox,competingYear,{...datedBox,weakDigits:[]}));
assert(!corroboratedTimestamp(datedBox,competingYear,datedBox));
assert(!corroboratedTimestamp(datedBox,datedBox,competingYear));
assert(!corroboratedTimestamp(datedBox,datedBox,{...datedBox,confidence:0.70}));
const faintDate = {text:"11/19/25",weakDigits:[7]};
const clearDate = {text:"11/19/26",minConfidence:0.95};
assert.equal(strongerDateReading(faintDate, faintDate, clearDate), clearDate);
for (const candidate of [
  {...clearDate,minConfidence:0.78}, {...clearDate,text:"11/18/26"},
  {...clearDate,text:"11/19/2B"}, {...clearDate,characterAlternatives:[{index:7,text:"5"}]},
]) assert.equal(strongerDateReading(faintDate, faintDate, candidate), null);
assert.equal(strongerDateReading(faintDate,{...faintDate,weakDigits:[6]},clearDate),null);
const amount = {text:"1470.54",weakDigits:[6]};
assert.equal(strongerDateReading(amount,amount,{text:"1470.59",minConfidence:0.99}),null);
const leapDate = {text:"02/29/24",weakDigits:[7]};
assert.equal(strongerDateReading(leapDate,leapDate,{text:"02/29/25",minConfidence:0.99}),null);

const {suggestedDateYear} = require("../lib/receipt-ocr-worker.cjs");
const bestYear = {text:"11/19/26 10:12 PM", confidence:.97, minConfidence:.7};
const weakerYear = {text:"11/19/25 10:12 PM", confidence:.94, minConfidence:.6};
assert.equal(suggestedDateYear(bestYear, weakerYear, bestYear), true);
assert.equal(suggestedDateYear(bestYear, weakerYear, weakerYear), false);
assert.equal(suggestedDateYear(bestYear, {...weakerYear,text:"11/18/26 10:12 PM"}, bestYear), false);
assert.equal(suggestedDateYear(bestYear, {...weakerYear,confidence:.99}, bestYear), false);

const {fragmentedPage,usableGrouping}=require("../lib/receipt-ocr-worker.cjs");
const regions=(count:number,width:number)=>Array.from({length:count},(_,i)=>{
  const y=1000*i/count;
  return [[0,y],[width,y],[width,y+20],[0,y+20]];
});
const page={width:600,height:1500};
assert.equal(fragmentedPage(regions(120,20),page),true);
assert.equal(fragmentedPage(regions(120,180),page),false);
assert.equal(fragmentedPage(regions(18,20),page),false);
assert.equal(usableGrouping(regions(120,20),regions(20,150)),true);
assert.equal(usableGrouping(regions(120,20),regions(20,150).slice(5)),false);
assert.equal(usableGrouping(regions(120,20),regions(20,20)),false);

for (const [input, expected] of [["Qty Item Amount < Egg Sandwich", "Egg Sandwich"],
  ["Qty Item Amount 1Iced Tea", "Iced Tea"], ["Qty Item Amount 12 Eggs", "12 Eggs"], ["Qty Item Amount 1Liter Milk", "1Liter Milk"],
  ["Item Amount Cake", "Item Amount Cake"]]) {
  assert.equal(refineReceiptItemWords(input, [{description:input}])[0].description, expected);
}
for (const [input, alternate, confidence, expected] of [
  ["Übe Latte", "Ube Latte", .99, "Ube Latte"],
  ["Übe Latte", "Ube Latte", .72, "Übe Latte"],
  ["Café Latte", "Cafe Latte", .99, "Café Latte"],
] as const) {
  const primary = { ...best, text:input };
  assert.equal(corroborateWords(primary, primary, {text:alternate,confidence}, new Map()).text, expected);
}

// A same-page font substitution needs optical support for this exact item.
{
  const {
    pageInitialConfusions,
    supportedInitial,
  } = require("../lib/receipt-ocr-worker.cjs");
  const read = (text: string, confidence = 0.97) => ({
    text,
    confidence,
    box: [],
  });
  const pairs = pageInitialConfusions(
    [
      [read("PARTITA IUA 12345678901")],
      [read("UIA Roma")],
      [read("Harina"), read("Marina"), read("Marina")],
    ],
    new Map([["marina", new Set([{}])]]),
  );
  const change = (first: string, alt: string, confidence = 0.97) =>
    supportedInitial(read(first), [read(alt, confidence)], pairs).text;
  assert.equal(change("Uerdure fresche", "Verdure fresche"), "Verdure fresche");
  assert.equal(change("Hozzarella", "Mozza rella"), "Mozzarella");
  assert.equal(change("Uerdure fresche", "Verdure fritte"), "Uerdure fresche");
  assert.equal(change("Uerdure 2", "Verdure 2"), "Uerdure 2");
  assert.equal(change("Hozzarella", "Mozzarella", 0.6), "Hozzarella");
  assert.equal(change("Harina", "Marina"), "Marina");
  assert.equal(
    supportedInitial(read("Harina"), [read("Marina")], new Set()).text,
    "Harina",
  );
}

{
  const source = encodeLocalReceiptOcr({
    engine: "ppocr-v5-local",
    text: "Soup",
    itemWordCorrections: [
      { original: "Soup", corrected: "Soap" },
      { original: "Soap", corrected: "Soak" },
    ],
  });
  const once = refineReceiptItemWords(source, [{ description: "Soup" }]);
  assert.deepEqual(refineReceiptItemWords(source, once), once);
}
{
  const {
    balancedRegisterBoxes,
    recurringRegisterBoxes,
    repeatedTaxFlags,
    narrowDensePage, widerColumn, inclusiveRegisterBoxes,
    mirroredRegisterLabels,
    redundantUnitBoxes,
    parallelRegisterBoxes,
    denseRegisterBoxes,
  } = require("../lib/receipt-ocr-worker.cjs");
  const rows = Array.from({ length: 5 }, (_, i) => ({
    text: "2.50 E",
    box: [i],
    minConfidence: 0.99,
  }));
  const products = rows.map((row, i) => ({
    ...row,
    text: "12345 ORGANIC MILK",
    box: [10 + i],
  }));
  const flags = rows.map((row, i) => ({ ...row, text: "E", box: [30 + i] }));
  const cell = (text: string, x: number, y: number) => ({
    text,
    minConfidence: 0.999,
    box: [
      [x, y],
      [x + 5, y],
      [x + 5, y + 1],
      [x, y + 1],
    ],
  });
  const imageSize = {width:720,height:960};
  const centered = Array.from({length:90},(_,i)=>cell("x",300,i*8).box);
  assert.equal(narrowDensePage(centered,imageSize),true);
  assert.equal(narrowDensePage(centered.slice(0,15),imageSize),false);
  assert.equal(narrowDensePage(centered,{width:360,height:960}),false);
  assert.equal(widerColumn(centered,centered,imageSize),false);
  assert.equal(widerColumn(centered,[...centered,...Array.from({length:18},(_,i)=>cell("x",450,i*8).box)],imageSize),true);
  const copies = Array.from({length:5}, (_,i)=>[
    cell(String(10000+i)+" APPLES",0,i*2),cell(String(10000+i),30,i*2)
  ]).flat();
  const context = ["TOTAL","TAX","04/05/2019 15:24",...Array(48).fill("OTHER")].map((t,i)=>cell(t,0,20+i));
  const paired = [...copies,...context,{...cell("4.50",20,10),weakDigits:[0]}];
  assert.deepEqual(parallelRegisterBoxes(paired),copies.map(c=>c.box));
  assert.deepEqual(parallelRegisterBoxes(paired.slice(1)),[]);
  assert.deepEqual(parallelRegisterBoxes(paired.map(c=>cell(c.text,0,0))),[]);
  const gst = [...context,cell("TAX INVOICE",0,0),cell("TOTAL(INCL GST)",0,1),
    ...Array.from({length:6},(_,i)=>[cell(i+".99",1,i),cell(i+".99-Z",2,i)]).flat(),
    cell("1×",0,0),{...cell("123456",0,0),weakDigits:[0]}];
  assert.equal(inclusiveRegisterBoxes(gst).length,13);
  const mirrored = ["TAX","SUBTOTAL","CHANGE","APPLES","RED PEARS","123456 BREAD",
    "01/05/2023","7.99"].flatMap((t,i)=>[cell(t,5,i*5),cell(t,55,i*5)]);
  const padding = Array(50).fill(cell("OTHER",0,0));
  assert.deepEqual(mirroredRegisterLabels([...padding,...mirrored],100,100),mirrored.slice(0,12).map(x=>x.box));
  assert.deepEqual(mirroredRegisterLabels([...padding,...mirrored.slice(1)],100,100),[]);
  assert.deepEqual(mirroredRegisterLabels([...padding,...mirrored],200,100),[]);
  const qty = cell("1x",0,0), unit = cell("7.49",20,0), ext = cell("7.49 Z",50,0);
  const redundant = (row: typeof gst) => redundantUnitBoxes(row,row.map(x=>x.box));
  assert.deepEqual(redundant([qty,unit,ext]),[unit.box,qty.box]);
  assert.deepEqual(redundantUnitBoxes([qty,unit,ext],[]),[]);
  for (const other of [cell("7.49-Z",50,0),cell("7.48 Z",50,0),cell("7.49 Z",50,20),{...ext,minConfidence:.8}])
    assert.deepEqual(redundant([qty,unit,other]),[]);
  assert.deepEqual(redundant([cell("2x",0,0),unit,ext]),[]);

  assert.deepEqual(inclusiveRegisterBoxes(gst.slice(0,-3)),[]);
  const column = Array.from({ length: 20 }, (_, i) =>
    cell(i === 0 ? "1.00-A" : "1.00 A", 50, i * 2),
  );
  const summary = [
    cell("SUBTOTAL", 1, 50),
    cell("18.00", 50, 50),
    cell("TAX", 1, 52),
    cell("1.00", 50, 52),
    cell("TOTAL", 1, 54),
    cell("19.00", 50, 54),
  ];
  assert.deepEqual(
    balancedRegisterBoxes([...summary, ...column]),
    column.map((c) => c.box),
  );
  assert.deepEqual(
    balancedRegisterBoxes([
      ...summary.slice(0, -1),
      cell("19.01", 50, 54),
      ...column,
    ]),
    [],
  );
  assert.deepEqual(
    balancedRegisterBoxes([
      ...summary,
      ...column.slice(1),
      cell("1.00 A", 50, 0),
    ]),
    [],
  );
  assert.equal(
    balancedRegisterBoxes([
      ...summary,
      ...column.slice(1),
      { ...column[0], weakDigits: [0] },
    ]).length,
    19,
  );
  assert.equal(
    balancedRegisterBoxes([
      ...summary,
      ...column.slice(1),
      { ...column[0], minConfidence: 0.95 },
    ]).length,
    19,
  );
  const clearSku = cell("123456 GREEN BEANS", 1, 2);
  assert.ok(balancedRegisterBoxes([...summary, ...column, clearSku]).includes(clearSku.box));
  assert.ok(!balancedRegisterBoxes([...summary, ...column, {...clearSku,minConfidence:0.8}]).includes(clearSku.box));
  const date = cell("11/19/26", 1, 3);
  assert.ok(!balancedRegisterBoxes([...summary, ...column, date]).includes(date.box));
  const register = [
    ...["TOTAL", "SUBTOTAL", "TAX", "12/04/26"].map((text) => ({
      text,
      minConfidence: 1,
    })),
    ...Array(20).fill(rows[0]),
    ...Array(10).fill(products[0]),
    { ...products[0], weakDigits: [1] },
  ];
  const gstPrices = Array.from({length:20},(_,i)=>cell(i % 2 ? "2.99G" : "1.00-G",2,i));
  const gstCodes = Array.from({length:10},(_,i)=>cell((100000+i)+" SOAP 4PK",1,i));
  const gstTable = [...register.slice(0,4), ...gstPrices, ...gstCodes];
  assert.deepEqual(denseRegisterBoxes(gstTable),gstPrices.map(l=>l.box));
  assert.deepEqual(denseRegisterBoxes(gstTable.slice(0,-1)),[]);
  assert.deepEqual(denseRegisterBoxes(gstTable.slice(1)),[]);
  assert.ok(!denseRegisterBoxes([...gstTable,{...date,text:"1.00G",weakDigits:[0]}]).includes(date.box));
  assert.equal(denseRegisterBoxes(register).length, 30);
  assert.deepEqual(denseRegisterBoxes(register.slice(1)), []);
  const dense = [
    ...rows,
    ...rows,
    ...flags,
    ...products,
    { ...flags[0], box: [50], minConfidence: 0.4 },
  ];
  assert.deepEqual(
    repeatedTaxFlags(dense, new Set(recurringRegisterBoxes(dense))),
    flags,
  );
  assert.equal(recurringRegisterBoxes([...rows, ...rows, ...flags]).length, 15);
  assert.equal(recurringRegisterBoxes([...rows, ...flags]).length, 5);
  const weak = { ...products[0], minConfidence: 0.5, box: [22] };
  assert.equal(recurringRegisterBoxes([...rows, ...products]).length, 5);
  assert.equal(
    recurringRegisterBoxes([...rows, ...rows, ...products, weak]).length,
    15,
  );
  for (const flag of ["G","Z"]) {
    const tagged = Array.from({length:5},(_,i)=>cell("4.25"+flag,20,i));
    assert.equal(recurringRegisterBoxes(tagged).length,5);
    assert.deepEqual(recurringRegisterBoxes(tagged.slice(1)),[]);
  }
  assert.deepEqual(recurringRegisterBoxes(rows.slice(1)), []);
  assert.deepEqual(
    recurringRegisterBoxes([
      ...rows,
      { text: "1.00 E", box: [8], minConfidence: 0.65 },
      { text: "2026-02-01", box: [9], minConfidence: 1 },
    ]),
    rows.map((x) => x.box),
  );
}

async function checkStripeRouting() {
  const { receiptInkPreview } = await import("../lib/receipt-stripe.server");
  const width = 180,
    height = 300,
    data = Buffer.alloc(width * height * 3, 230);
  const image = { width, height, data };
  assert.equal(await receiptInkPreview(image), image);
  for (let y = 30; y < 260; y++)
    for (let x = 132; x < 138; x++) {
      const i = (y * width + x) * 3;
      data[i] = 210;
      data[i + 1] = data[i + 2] = 40;
    }
  const before = Buffer.from(data),
    result = await receiptInkPreview(image);
  assert.equal(result.height, 1200);
  assert.deepEqual(data, before);
  assert.equal(result.data.length, result.width * result.height * 3);
  for (let y = 30; y < 260; y++)
    data.copyWithin(
      y * width * 3,
      (y * width + 132) * 3,
      (y * width + 138) * 3,
    );
  assert.equal(await receiptInkPreview(image), image);
}
checkStripeRouting().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
{
  const { reversedDateCrop } = require("../lib/receipt-ocr-worker.cjs");
  for (const slope of [0, 0.55]) {
    const width = 500,
      data = Buffer.alloc(width * 48 * 3, 255);
    for (let y = 12; y < 40; y++) {
      data.fill(0, 3 * (y * width + 10), 3 * (y * width + 170));
      for (const slot of [2, 5]) {
        const x = Math.round((183 * (slot + 0.5)) / 10 + (25 - y) * slope);
        data.fill(255, 3 * (y * width + x - 2), 3 * (y * width + x + 2));
      }
    }
    assert.equal(Boolean(reversedDateCrop({ width, data })), slope > 0);
  }
}
