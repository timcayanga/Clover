import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, dependencies, Decoder = TextDecoder) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { FormData, exports, Error, URL, URLSearchParams, setTimeout, clearTimeout, TextDecoder: Decoder, require: name => {
    assert(name in dependencies, `Unexpected dependency ${name}`);
    return dependencies[name];
  } });
  return exports;
}
const limits = load('../../shared/native-upload.ts', {});
assert(limits.isUploadPdf("Document", " Application/PDF ; version=1.7"));
assert(limits.isUploadPhoto("Photo", " Image/PNG; charset=binary"));
assert(!limits.isUploadPdf("Document", "application/pdfx"));
let diskSize = 0;
const { resolveSelectedFile, fileProblem } = load('../src/upload.ts', {
  '../../shared/native-upload': limits,
  '../../shared/import-format-policies': load('../../shared/import-format-policies.ts', {}),
  'react-native': { Platform: { OS: 'android' } },
  'expo-file-system': { File: class { get size() { return diskSize; } } },
});
const queueModule = load('../src/offline/file-queue.ts', {
  '../../../shared/import-commit-timing': load('../../shared/import-commit-timing.ts', {}),
  '../../../shared/native-upload': limits,
  '../../../shared/analytics': { telemetry() {} },
  '../../../shared/receipt-first-attempt': {},
});

const { FileQueue } = queueModule;

// Exercise the selected-file reader and the preview writer with the SDK's
// range and append contract. The native filesystem itself is stubbed here.
const sourceBytes = Buffer.concat([
  Buffer.alloc(limits.NATIVE_UPLOAD_PART_SIZE, 10),
  Buffer.alloc(limits.NATIVE_UPLOAD_PART_SIZE, 20),
  Buffer.from([30, 31, 32, 33, 34]),
]);
const reads = [], writes = [];
const { selectedUploadPartReader, withUploadCopy } = load('../src/offline/file-storage.ts', {
  'react-native': { Platform: { OS: 'android' } },
  '../../../shared/import-commit-timing': load('../../shared/import-commit-timing.ts', {}),
  '../../../shared/native-upload': limits,
  './file-queue': queueModule,
  'expo-file-system/legacy': {
    cacheDirectory: 'file:///cache/',
    EncodingType: { Base64: 'base64' },
    readAsStringAsync: async (uri, options) => {
      assert.equal(uri, 'file:///cache/large.pdf');
      assert.equal(options.encoding, 'base64');
      reads.push([options.position, options.length]);
      return sourceBytes.subarray(options.position, options.position + options.length).toString('base64');
    },
    writeAsStringAsync: async (_uri, part, options) => {
      assert.equal(options.encoding, 'base64');
      assert.equal(options.append, writes.length > 0);
      writes.push(Buffer.from(part, 'base64'));
    },
    deleteAsync: async uri => { assert.match(uri, /clover-offline-/); },
  },
});
const large = {
  id: '00000000-0000-4000-8000-000000000001',
  uri: 'file:///cache/large.pdf', name: 'large.pdf', mimeType: 'application/pdf', size: sourceBytes.length,
};
await withUploadCopy({ ...large, name: "Document", mimeType: "application/pdf; version=1.7" }, selectedUploadPartReader(large), async uri => {
  assert.match(uri, /\.pdf$/);
  assert.deepEqual(Buffer.concat(writes), sourceBytes);
});
assert.deepEqual(reads, [
  [0, limits.NATIVE_UPLOAD_PART_SIZE],
  [limits.NATIVE_UPLOAD_PART_SIZE, limits.NATIVE_UPLOAD_PART_SIZE],
  [limits.NATIVE_UPLOAD_PART_SIZE * 2, 5],
]);

// Document providers can supply a MIME type without a filename extension.
const previewReads = [];
const table = "Bank report\nDate\tDescription\tAmount\n2026-11-19\tCafé\t-2.50";
let tableBytes = Buffer.from(table);
class MobileUtf8Decoder extends TextDecoder {
  constructor(encoding, options) {
    if (encoding !== 'utf-8') throw new RangeError('Unsupported encoding');
    super(encoding, options);
  }
}
const { previewFile } = load('../src/offline/file-preview.ts', {
  '../../../shared/device-text-evidence': load('../../shared/device-text-evidence.ts', {}),
  '../../../shared/import-format-policies': load('../../shared/import-format-policies.ts', {}),
  '../../../shared/native-upload': limits,
  './table-preview': load('../src/offline/table-preview.ts', {}),
  './file-storage': { withUploadCopy: async (_file, _bytes, run) => { previewReads.push('copy'); return run('local-copy'); } },
  './local-ocr-slot': { tryRunLocalOcr: run => run() },
  '../../../shared/unicode-table': load('../../shared/unicode-table.ts', {}, MobileUtf8Decoder),
  'expo-file-system': { File: class { async bytes() { return tableBytes; } } },
  '../../modules/clover-local-ai': { CloverLocalAI: { extractText: async () => ({ text: 'Total 2.50', pagesRead: 1, totalPages: 1, complete: true }) } },
});
for (const source of ['apple_vision', 'google_mlkit']) {
  const deviceText = { version: 1, source, text: 'First page only', complete: true, pagesRead: 1, totalPages: 2, durationMs: 30 };
  const file = { ...large, name: 'report.pdf', deviceText };
  assert.match(await previewFile(file, null), /Read 1 of 2 pages. Partial preview/);
  assert.equal(previewReads.length, 0);
}
const invalidPreview = await previewFile({
  ...large, name: 'receipt.jpg', deviceText: { text: 'stale cache' },
}, null);
assert.match(invalidPreview, /Total 2.50/);
assert.doesNotMatch(invalidPreview, /stale cache/);
for (const mimeType of ['application/pdf; version=1.7', 'image/jpeg']) {
  assert.match(await previewFile({ ...large, name: 'Document', mimeType }, null), /Total 2.50/);
}
assert.match(await previewFile({ ...large, name: 'Document', mimeType: 'text/tab-separated-values; charset=utf-8', size: 130 }, null), /Amount: -2.50/);
for (const be of [false, true]) {
  for (const bom of [false, true]) {
    tableBytes = Buffer.from((bom ? '\ufeff' : '') + table, 'utf16le');
    if (be) tableBytes.swap16();
    assert.match(await previewFile({ ...large, name: 'bank.tsv', size: tableBytes.length }, null), /Café/);
  }
}
tableBytes = Buffer.from([255, 254, 65]);
await assert.rejects(previewFile({ ...large, name: 'bank.csv', size: 3 }, null), /Incomplete UTF-16/);
const copies = previewReads.length;
await assert.rejects(previewFile({ ...large, name: 'large.csv' }, null), /too large/);
assert.equal(previewReads.length, copies, 'Oversized table previews must skip the temporary copy');

// Expo Android may return the original size with a compressed output URI.
// Exercise selection through encrypted-queue retention, including absent and
// over-limit source metadata, without trusting the original photo's metadata.
for (const reportedSize of [undefined, 0, 17 * 1024 * 1024, 3 * 1024 * 1024]) {
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  diskSize = bytes.length;
  const selected = resolveSelectedFile({ uri: 'file:///cache/compressed.jpg', name: 'receipt.jpg', mimeType: 'image/jpeg', size: reportedSize });
  assert.equal(selected.size, bytes.length);
  assert.equal(fileProblem(selected), null);
  const values = new Map();
  const store = { keys: async prefix => [...values.keys()].filter(k => k.startsWith(prefix)), get: async k => values.get(k), set: async (k, v) => values.set(k, v) };
  const queue = new FileQueue(store, {}, async () => {});
  const file = { ...selected, id: 'receipt', workspaceId: 'personal', state: 'draft', createdAt: new Date().toISOString() };
  await queue.add(file, bytes.toString('base64'));
  assert.equal((await queue.list())[0].size, bytes.length);
  assert.equal(await queue.bytes(file), bytes.toString('base64'));
  await assert.rejects(queue.add({ ...file, id: 'truncated' }, 'AA=='), /could not be read completely/);
}
for (const [name, mimeType, limit] of [['receipt.jpg', 'image/jpeg', limits.IMPORT_PHOTO_MAX_SIZE], ['statement.pdf', 'application/pdf', limits.NATIVE_UPLOAD_MAX_SIZE]]) {
  const picked = { uri: 'file:///cache/file', name, mimeType, size: 1 };
  diskSize = limit;
  assert.equal(fileProblem(resolveSelectedFile(picked)), null);
  diskSize = limit + 1;
  assert.match(fileProblem(resolveSelectedFile(picked)), /up to (10|25) MB/);
  diskSize = 0;
  assert.match(fileProblem(resolveSelectedFile(picked)), /empty/);
}
console.log('PASS native upload: compressed camera/library bytes, absent/stale metadata, bounded reads and preview appends, queue retention, corruption and actual photo/document limits');

for (const mimeType of ['application/pdf', 'image/jpeg', 'text/csv', 'application/x-ofx']) {
  assert.equal(fileProblem({ name: 'download', mimeType, size: 200 }), null);
}
assert.match(fileProblem({ name: 'download', mimeType: 'application/octet-stream', size: 200 }), /supported/);

const fullRead = {text: "Example Cafe\nOfficial Receipt\n2026-11-19\nTotal PHP 180.00", complete:true, pagesRead:1, totalPages:1};
for (const [os, initial, expectedReads] of [
  ["android", fullRead, 1],
  ["android", {...fullRead, complete:false}, 2],
  ["android", {...fullRead, text:""}, 2],
  ["ios", {...fullRead, complete:false}, 2],
]) {
  let calls = 0;
  let fullReadUri;
  const reader = load('../src/offline/device-text.ts', {
    'expo-device': {totalMemory: 4 * 1024 ** 3},
    'react-native': {Platform:{OS:os}, AppState:{currentState:'active'}},
    '../../../shared/device-text-evidence': load('../../shared/device-text-evidence.ts', {}),
    '../../../shared/native-upload': limits,
    '../../modules/clover-local-ai': {CloverLocalAI:{
      extractPhotoTextFast: async () => { calls++; return initial; },
      extractText: async uri => { calls++; fullReadUri = uri; return fullRead; },
    }},
    './file-storage': {},
    './local-ocr-slot': {tryRunLocalOcr: work => work()},
  });
  const result = await reader.prepareSelectedPhoto({name:"receipt.jpg", mimeType:"image/jpeg", size:40000}, "file:///qa.jpg").full;
  assert.equal(result?.complete, true);
  assert.equal(calls, expectedReads);
  calls = 0;
  const selectedStatement = reader.prepareSelectedPhoto({name:"bank.png", mimeType:"image/png", size:40000}, "file:///bank.png", false);
  assert.equal(selectedStatement.partial, undefined);
  assert.equal((await selectedStatement.full)?.text, fullRead.text);
  assert.equal(calls, 1);
  assert.equal(fullReadUri, "file:///bank.png", "The full read uses the selected URI");
}
console.log("PASS selected photo reuses complete Android OCR and retries partial or unreadable readings");

const { stageReceipt } = load('../../shared/receipt-upload.ts', { './native-upload': limits });
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const receiptFile = { name: 'receipt.jpg', mimeType: 'image/jpeg', size: limits.NATIVE_UPLOAD_PART_SIZE * 4 };
for (const [size,slots] of [[7*1024*1024,3],[9*1024*1024,2]]) {
  let release;
  const barrier = new Promise(resolve=>{release=resolve});
  const ranges = [];
  const pending = stageReceipt('bounded', {...receiptFile,size},async()=>assert.fail('unexpected base64'),
    async()=>({binaryParts:true,binaryPartsPerRequest:2}),undefined,
    async(index,length)=>{ranges.push([index,length]);await barrier});
  await nextTurn();
  assert.equal(ranges.length,slots);
  release();
  await pending;
  assert.deepEqual(ranges.map(([index])=>index),[0,2,4]);
  assert.equal(ranges.reduce((sum,[,length])=>sum+length,0),size);
}
for (const fail of [false, true]) {
  const events = [];
  const progress = [];
  let releaseFirst;
  const slowFirst = new Promise(resolve => { releaseFirst = resolve; });
  const staged = stageReceipt('test-receipt', receiptFile, async () => 'bytes', async (action, _id, body) => {
    events.push(action === 'part' ? body.index : action);
    if (body.index === 0) await slowFirst;
    if (body.index === 1 && fail) throw Error('part failed');
  }, value => progress.push(value));
  await nextTurn();
  // A stalled part neither blocks the next available slot nor races cancellation.
  assert.deepEqual(events, fail ? ['start', 0, 1] : ['start', 0, 1, 2, 3]);
  releaseFirst();
  if (fail) {
    await assert.rejects(staged, /part failed/);
    assert.deepEqual(events, ['start', 0, 1, 'cancel']);
  } else {
    await staged;
    assert.deepEqual(progress, [.25, .5, .75, 1]);
  }
}
console.log('Receipt transfer slots refill and drain before cancellation.');

for (const platform of ['ios', 'android']) {
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 107, 31);
  bytes[limits.NATIVE_UPLOAD_PART_SIZE] = 47;
  let openHandles = 0;
  let failDirect = false;
  const etag = '"'+'a'.repeat(32)+'"';
  class NativeFile {
    async upload(url,options) {
      assert.equal(new URL(url).host,'qa.r2.cloudflarestorage.com');
      assert.equal(options.httpMethod,'PUT');
      assert.equal(options.headers['Content-Length'],String(bytes.length));
      assert.equal(options.headers.Authorization,undefined);
      if (failDirect) throw Error('storage unavailable');
      options.onProgress({bytesSent:bytes.length,totalBytes:bytes.length});
      return {status:200,headers:{ETag:etag}};
    }
    constructor(uri) { this.uri=uri; }
    get size() { return this.uri?.endsWith("small.jpg") ? 500000 : bytes.length; }
    open(mode) {
      assert.equal(mode, 'read');
      openHandles++;
      return {
        offset: 0,
        async readBytes(length) { return bytes.subarray(this.offset, this.offset + length); },
        close() { openHandles--; },
      };
    }
  }
  let releaseRead;
  let starts = 0;
  const native = load('../src/upload-selected-file.ts', {
    '../../shared/register-preview': {deviceRegisterPreview:()=>null},
    '../modules/clover-local-ai': {CloverLocalAI:{readSplitReceipt:()=>{ starts++; return new Promise(resolve => {releaseRead=resolve;}); }}},
    './offline/local-ocr-slot': load('../src/offline/local-ocr-slot.ts', {}),
    '../../shared/device-text-evidence': load('../../shared/device-text-evidence.ts', {}),
    '../../shared/native-upload': limits,
    'expo-crypto': { randomUUID: () => 'receipt-transfer' },
    'expo-file-system': {File: NativeFile},
    './offline/file-storage': { selectedUploadPartReader: () => () => assert.fail('Unexpected base64 read') },
    '../../shared/receipt-upload': load('../../shared/receipt-upload.ts', { './native-upload': limits }),
    'react-native': { Platform: { OS: platform } },
    './upload': load('../src/upload.ts', {
      'react-native': { Platform: { OS: platform } },
      'expo-file-system': { File: NativeFile, FileMode: { ReadOnly: 'read' } },
      '../../shared/native-upload': limits,
      '../../shared/import-format-policies': load('../../shared/import-format-policies.ts', {}),
    }),
  });
  {
    const evidence={sha256:"a".repeat(64),primary:{text:"Coffee"}};
    const path="split-bill-receipts/preview?deviceFirst=1&progressive=1";
    const file={uri:"file:///cache/small.jpg",name:"small.jpg",mimeType:"image/jpeg",size:bytes.length};
    let calls=0;
    await native.uploadSelectedFile(path,async (url,options)=>{
      calls++;
      assert.equal(url,path);
      assert.equal(typeof options.onUploadProgress, platform === "android" ? "undefined" : "function");
      assert.deepEqual(JSON.parse(options.body.get("opticalEvidence")),evidence);
      assert.ok(options.body.has("file"));
    },file,()=>{},undefined,evidence);
    assert.equal(calls,1);
    // An oversized transcript must use the part protocol without truncation.
    await assert.rejects(native.uploadSelectedFile(path,async url=>{
      assert.match(url,/action=start/);
      throw Error("part protocol");
    },file,()=>{},undefined,{primary:{text:"x".repeat(270000)}}),/part protocol/);
  }
  for (const binaryPartsPerRequest of [undefined, 2]) {
    const received = [];
    const result = await native.uploadSelectedFile('/preview?scope=main', async (path, options) => {
      const params = new URL(path, 'https://example.test').searchParams;
      if (params.get('action') === 'start') return { binaryParts: true, binaryPartsPerRequest };
      if (params.get('action') === 'part') {
        assert.equal(options.headers['Content-Type'], 'application/octet-stream');
        received[Number(params.get('index'))] = options.body;
        return { ok: true };
      }
      assert.equal(openHandles, 0);
      const parts = received.filter(Boolean);
      assert.equal(parts.length, binaryPartsPerRequest === 2 ? 2 : 3);
      assert.deepEqual(Buffer.concat(parts), bytes);
      return 'editable preview';
    }, { uri:'file:///cache/test.jpg', name:'test.jpg', mimeType:'image/jpeg', size:bytes.length });
    assert.equal(result, 'editable preview');
  }
  const receipt = {uri:'file:///cache/test.jpg', name:'test.jpg', mimeType:'image/jpeg', size:bytes.length};
  const main = 'split-bill-receipts/preview?scope='+encodeURIComponent(JSON.stringify(['','','']));
  const optical = {text:'Coffee', complete:true, pagesRead:1,totalPages:1};
  for (const ready of [true,false]) {
    const previous = starts;
    let supplied = false;
    await native.uploadSelectedFile(main, async (url, options) => {
      const action = new URL(url,'https://example.test').searchParams.get('action');
      if (action === 'start') {
        assert.equal(starts,previous + Number(platform==='ios'));
        return {binaryParts:true,binaryPartsPerRequest:2};
      }
      if (action === 'part') {
        if (ready && releaseRead) releaseRead({sha256:'a'.repeat(64),primary:optical,witness:optical});
        return {};
      }
      supplied = Boolean(options.body);
      if (supplied) assert.equal(JSON.parse(options.body).opticalEvidence.sha256,'a'.repeat(64));
      return {};
    },receipt);
    assert.equal(supplied, platform==='ios' && ready);
    if (releaseRead) releaseRead({sha256:'a'.repeat(64),primary:optical,witness:optical});
  }

  if (platform==='ios') {
    // Let the intentionally delayed reader from the preceding case release its slot.
    await new Promise(resolve=>setImmediate(resolve));
    for (failDirect of [false,true]) {
      let cancelled=0,partCount=0,starts=0;
      await native.uploadSelectedFile(main,async (path, options) => {
        const params=new URL(path,'https://example.test').searchParams;
        switch(params.get('action')){
          case 'start':
            starts++;
            releaseRead?.({sha256:'a'.repeat(64),primary:optical,witness:optical});
            if (params.has('originalTransfer')) return {originalTransfer:{url:'https://qa.r2.cloudflarestorage.com/receipt'}};
            return {binaryParts:true,binaryPartsPerRequest:2};
          case 'cancel': cancelled++; return {};
          case 'part': partCount++; return {};
          default:
            assert.equal(params.get('directETag'),failDirect?null:etag);
            assert(options.body);
            return {};
        }
      },receipt);
      assert.equal(starts,failDirect?2:1);
      assert.equal(cancelled,Number(failDirect));
      assert.equal(partCount,failDirect?2:0);
    }
  }

}
console.log('PASS iOS and Android binary receipt transfer using bounded file ranges and negotiated support');

const { SplitReceiptQueue,saveBody,issue,needsApproval } = load('../src/offline/split-receipts.ts', {
  '../../../shared/native-upload': limits,
  '../../../shared/receipt-printed-bundle': load('../../shared/receipt-printed-bundle.ts', {}),
  '../../../shared/receipt-section-evidence': load('../../shared/receipt-section-evidence.ts', {}),
  '../../../shared/receipt-printed-brand': load('../../shared/receipt-printed-brand.ts', {}),
  '../../../shared/receipt-product': load('../../shared/receipt-product.ts', {}),
  '../../../shared/split-bill-experience': load('../../shared/split-bill-experience.ts', {}),
});
{
  const records = new Map();
  const store = {
    get: async key => structuredClone(records.get(key)),
    set: async (key,value) => records.set(key,structuredClone(value)),
    remove: async key => records.delete(key),
    keys: async prefix => [...records.keys()].filter(key=>key.startsWith(prefix)),
  };
  const preview = {merchantName:'Cafe',currency:'PHP',billDate:'2026-11-19',total:'88.00',
    items:[{description:'Coffee',amount:'80.00'}],serviceCharge:'8.00',
    // A rejected OCR alternative with the same month and day must never
    // replace the final year. The original envelope still goes to storage.
    receiptText:'[[CLOVER_LOCAL_RECEIPT_OCR_V1]]\n{"alternatives":[{"text":"11/19/20"}]}\n[[OCR_TEXT]]\nCafe',confidence:80};
  const seed = {file:{id:'scan',workspaceId:'qa',name:'receipt.jpg',size:4,mimeType:'image/jpeg'},
    participants:[{name:'Alex'}],currency:'PHP',date:'2026-12-04'};
  let rows=[], reads=0, uploads=0, attempts=0, saved=0, persisted;
  const settle = async()=>{await new Promise(resolve=>setImmediate(resolve));};
  const services = {
    access:async id=>assert.equal(id,'qa'),
    changed:value=>{rows=value;},
    read:async (_,part)=>{reads++;assert.equal(await part(0),'photo');return {preview,evidence:null};},
    upload:async (_,part)=>{uploads++;assert.equal(await part(0),'photo');return {
      attemptId:'same-attempt',receiptStorageKey:'source',preview:{...preview,merchantName:'Online Cafe'}};},
    save:async (_,body,recover)=>{
      attempts++;
      assert.equal(body.title,'Edited offline');
      assert.equal(body.billDate,'2026-11-19');
      assert.equal(body.receipt.text,preview.receiptText);
      assert.equal(body.reviewedItems.length,2);
      assert.equal(body.reviewedItems[0].description,'Iced coffee');
      assert.equal(body.reviewedItems[1].amount,'8.00');
      if(!recover){
        persisted={...body,id:'one',items:body.reviewedItems};
        throw Error('lost response');
      }
      return persisted;
    },
    saved:(_,bill)=>{assert.equal(bill.id,'one');saved++;},
  };
  for (const [source, expected] of [["user_default", "EGP"], ["receipt_location", "USD"]]) {
    let savedCurrency;
    const device = {...preview, currency:"EGP", currencySource:"receipt_location", receiptText:"Paid in EGP"};
    const sync = new SplitReceiptQueue(store, {...services, changed:()=>{}, saved:()=>{},
      read:async()=>({preview:device,evidence:null}),
      upload:async()=>({attemptId:"sync",receiptStorageKey:"receipt",preview:{...device,currency:"USD",currencySource:source,receiptText:"Cafe"}}),
      save:async(_,body)=>{savedCurrency=body.currency;return {...body,id:"test",items:body.reviewedItems}}});
    await sync.add({...seed,currency:"USD"},async()=>"photo");
    await settle();
    sync.connect(true);
    await settle();
    assert.equal(savedCurrency,expected);
    await sync.close();
    records.clear();
  }
  // Hold recognition open and prove transfer starts, but final processing
  // cannot run until the exact read has been saved. No second upload on success.
  {
    let release, starts=0, finishes=0;
    const first=new Promise(resolve=>{release=resolve});
    const parallel=new SplitReceiptQueue(store,{...services,changed:()=>{},saved:()=>{},
      read:async()=>{throw Error("unexpected second read")},
      upload:async (_,part,progress,evidence)=>{
        starts++;
        assert.equal(await part(0),"photo");
        assert.deepEqual(await evidence(),{proof:true});
        finishes++;
        return {attemptId:"parallel",receiptStorageKey:"source",preview};
      },save:async()=>({id:"parallel"})});
    parallel.connect(true);
    await parallel.add({...seed,file:{...seed.file,id:"parallel",size:1500000}},async()=>"photo",first);
    await settle();
    assert.deepEqual([starts,finishes],[1,0]);
    release({preview,evidence:{proof:true}});
    await settle();
    assert.deepEqual([starts,finishes,records.size],[1,1,0]);
    await parallel.close();
    console.log("PASS fresh transfer overlaps recognition and finalizes once with durable evidence");
  }
  for (const alternate of [false,true]) for (const edited of [false,true]) {
    let savedDate;
    const disputed = new SplitReceiptQueue(store,{
      ...services, changed:()=>{}, saved:()=>{},
      read:async()=>({preview,evidence:null}),
      upload:async()=>({attemptId:"date",receiptStorageKey:"source",preview:{
        ...preview,billDate:alternate?"2026-10-15":null,alternateOpticalDate:alternate?"2026-11-19":undefined,requiresReview:true,disputedSaleDate:true,receiptText:"11/19/26"
      }}),
      save:async(_,body)=>{savedDate=body.billDate;return {id:"date"};},
    });
    await disputed.add(seed,async()=>"photo");
    await settle();
    if(edited) await disputed.update("scan",{date:"2026-11-20"});
    disputed.connect(true);
    await settle();
    assert.equal(savedDate,edited?"2026-11-20":alternate?"2026-10-15":seed.date);
    await disputed.close();
  }
  let queue=new SplitReceiptQueue(store,services);
  await queue.add(seed,async()=>'photo');
  await settle();
  assert.equal(rows[0].fields.total,'88.00');
  assert.equal(uploads,0);
  await queue.update('scan',{title:'Edited offline'});
  await queue.line('scan',0,{description:'Iced coffee'});
  await queue.close();
  queue=new SplitReceiptQueue(store,services);
  await queue.restore();
  assert.equal(rows[0].fields.title,'Edited offline');
  queue.hold('scan',true);
  queue.connect(true);
  await settle();
  assert.equal(attempts,0);
  queue.hold('scan',false);
  await settle();
  assert.equal(rows[0].error,'lost response');
  await assert.rejects(queue.discard('scan'), /saved bill/);
  await queue.close();
  queue=new SplitReceiptQueue(store,services);
  await queue.restore();
  queue.connect(true);
  queue.flush();
  await settle();
  assert.deepEqual([reads,uploads,attempts,saved,rows.length,records.size],[1,1,2,1,0,0]);
  await queue.close();

  // Swipe while the upload is running. Late callbacks cannot restore the row.
  let finishUpload, reportProgress;
  queue = new SplitReceiptQueue(store, {
    ...services,
    upload: (_, part, progress) => new Promise(resolve => {
      reportProgress = progress;
      finishUpload = resolve;
    }),
  });
  queue.connect(true);
  await queue.add(seed, async () => 'photo');
  await settle();
  reportProgress(0.5);
  assert.equal(queue.percent('scan'), 50);
  await queue.discard('scan');
  reportProgress(1);
  finishUpload({attemptId:'late',receiptStorageKey:'source',preview});
  await settle();
  assert.equal(queue.percent('scan'), 0);
  assert.equal(rows.length, 0);
  assert.equal(records.size, 0);
  assert.equal(attempts, 2);
  await queue.close();

  // Simulate process death after persisting the photo but before OCR returns.
  await queue.close();
  queue=new SplitReceiptQueue(store,{...services,read:()=>new Promise(()=>{})});
  await queue.add(seed,async()=>'photo');
  await settle();
  assert.equal(rows[0].readingOnDevice,true);
  await queue.close();
  let recovered=0;
  queue=new SplitReceiptQueue(store,{...services,read:async()=>{throw Error('must not repeat interrupted OCR')},
    upload:async(row,part)=>{
      assert.equal(row.evidence,null);
      assert.equal(await part(0),'photo');
      recovered++;
      return {attemptId:'recovered',receiptStorageKey:'source',preview};
    }});
  await queue.restore();
  await settle();
  assert.equal(recovered,0);
  assert.equal(rows[0].evidence,null);
  queue.connect(true);
  await settle();
  assert.equal(recovered,1);
  await queue.close();
  records.clear();
  console.log('PASS interrupted device read recovers online without reopening OCR');

  const noisy=[
    ["Senial","101.33"],["Item Price Qty Amount MEAL Tombik","595.00"],
    ["Beef, A LA TURKA, Bottled Watel MEAL Tombik","595.00"],
    ["Beef, A LA TURKA, DH Iced Tea 59500","595.00"],
    ["MEAL Tombik Beef, PARIS PARIS, Dt Iccci Tea Mezzo Platter","399.00"],
    ["Falafel","260.00"],["GCASH_HT","2618.57"],["Service Charge","174.57"]
  ].map(([description,amount])=>({description,amount}));
  const printed={...preview,merchantName:"DIRTY HANDS",total:"2618.57",items:noisy,serviceCharge:"174.57"};
  const expected=["MEAL Tombik · Beef, A LA TURKA, Bottled Water","MEAL Tombik · Beef, A LA TURKA, DH Iced Tea",
    "MEAL Tombik · Beef, PARIS PARIS, DH Iced Tea","Mezze Platter","Falafel","Service Charge"];
  const {reconcileReceiptRows}=load('../../shared/split-bill-experience.ts',{});
  assert.deepEqual(reconcileReceiptRows("Dirty Hands",noisy,"2618.58"),noisy);
  const screenshot=[
    ["u Sect PobaeMLo Mame","1210.00"],["Senal","101.33"],["Item Price QUy Amount MEAL Tombik","595.00"],
    ["Beef, A LA TURKA, Bottled Water MEAL Tombik","595.00"],
    ["Beef, A LA TURKA, DH Iced Tea MEAL Tombik 595 00","595.00"],
    ["Beef, PARIS PARIS, Dt Icea Tea Mezze Platter","399.00"],["Falafel","260.00"],["GCASH_HT","2618.57"]
  ].map(([description,amount])=>({description,amount}));
  const capture={...printed,items:screenshot,serviceCharge:null,billDate:seed.date,currency:"USD",receiptText:"11/19/26"};
  queue=new SplitReceiptQueue(store,{...services,read:async()=>({preview:capture,evidence:null})});
  await queue.add(seed,async()=>"photo");await settle();
  const repaired=rows[0];
  assert.deepEqual(Array.from(repaired.fields.items,i=>i.description),expected);
  assert.deepEqual(Array.from(repaired.fields.items,i=>i.amount),["595.00","595.00","595.00","399.00","260.00","174.57"]);
  assert.equal(repaired.fields.date,"2026-11-19");
  assert.equal(repaired.fields.currency,"PHP");
  assert.equal(repaired.inferredFee,true);
  await queue.addPerson("scan","Lee");
  await queue.line("scan",0,{participantIds:["1"],splitMethod:"exact",allocations:[{participantId:"1",value:"595"}]});
  await queue.close();
  queue=new SplitReceiptQueue(store,services);await queue.restore();
  const assigned={...rows[0],remote:{preview:capture,reliableForScopedSplit:true}};
  assert.equal(issue(assigned),"");
  assert.equal(issue({...assigned,participants:seed.participants,fields:{...assigned.fields,total:"",items:[]}}),"Enter the receipt amount");
  assert.equal(needsApproval(assigned),true);
  const disputedCurrency={...assigned,participants:[{name:"A"}],edited:{},inferredFee:false,remote:{...assigned.remote,preview:{...assigned.remote.preview,currencyWarning:"Check the currency"}}};
  const invoice={...disputedCurrency,remote:{...assigned.remote,preview:{...assigned.remote.preview,invoiceSuggestion:{currency:"USD",total:"8.00",items:[]}}}};
  const held={...invoice,devicePreview:invoice.remote.preview,fields:{...invoice.fields,title:"Corner Cafe",total:"8.00",currency:"USD",items:[]}};
  const weak={...held.devicePreview,invoiceSuggestion:undefined,merchantName:"Street",currencyWarning:null,total:null,items:[{description:"Telephone",amount:"8900.00"}]};
  assert.deepEqual(queue.accept(held,weak).fields,held.fields);
  assert.deepEqual(queue.accept(held,{...weak,total:"8.00"}).fields,held.fields);
  const stronger={...weak,currency:"USD",total:"8.00",merchantName:"Corner Cafe",items:[{description:"Lunch",amount:"8.00"}]};
  assert.equal(queue.accept({...held,edited:{}},stronger).fields.items[0].description,"Lunch");
  const separateTax={...disputedCurrency,approved:false,devicePreview:{deviceCardTable:true,currency:"USD",total:"5.50",items:[{description:"Soup",amount:"5.00"},{description:"Taxes",amount:"0.50"}]},remote:{preview:{currency:"USD",billDate:"2024-01-25",total:"5.50",items:[{description:"1 Soup",amount:"5.00"}],tax:"0.50"}}};
  assert.equal(needsApproval(separateTax),false);
  for(const conflict of [{currency:"CAD"},{billDate:null},{tax:"0.60"},{items:[{description:"Cake",amount:"5.00"}]}]){
    assert.equal(needsApproval({...separateTax,remote:{preview:{...separateTax.remote.preview,...conflict}}}),true);
  }
  assert.equal(needsApproval(invoice),true);
  assert.throws(() => saveBody(invoice), /confirm/i);
  assert.equal(needsApproval({...invoice,approved:true}),false);
  const weakerSync={...assigned,participants:["Only"],devicePreview:invoice.remote.preview,approved:false};
  assert.equal(needsApproval(weakerSync),true);
  assert.throws(()=>saveBody(weakerSync),/confirm/i);
  const uncertainCard={...assigned,approved:false,devicePreview:{...assigned.remote.preview,deviceCardTable:true},remote:{...assigned.remote,preview:{...assigned.remote.preview,billDate:null}}};
  assert.equal(needsApproval(uncertainCard),true);
  assert.throws(()=>saveBody(uncertainCard),/confirm/i);
  assert.equal(needsApproval(disputedCurrency),true);
  assert.equal(needsApproval({...disputedCurrency,approved:true}),false);
  assert.equal(needsApproval({...disputedCurrency,edited:{currency:true}}),false);
  assert.deepEqual(structuredClone(saveBody(assigned).reviewedItems[0]),{description:expected[0],amount:"595.00",participantIndexes:[1],splitMethod:"exact",allocations:[{participantIndex:1,value:"595"}]});
  assert.equal(saveBody(assigned).receipt.items.length,8);
  assert.ok(issue({...assigned,participants:seed.participants}));
  await queue.close();records.clear();
  for(const localized of [true,false]){
    const foreign={...preview,merchantName:"Market",receiptText:"SUMA PLN 7,50",currency:"PLN",currencyWarning:"Check payable",localizedTotalNeedsReview:localized,total:"7.50",items:[{description:"Bread",amount:"7.50"}],requiresReview:true,itemAmountsNeedReview:true};
    queue=new SplitReceiptQueue(store,{...services,read:async()=>({preview:foreign,evidence:null})});
    await queue.add({...seed,currency:"PHP"},async()=>"photo");await settle();
    assert.equal(rows[0].fields.currency,localized?"PLN":"PHP");
    assert.equal(needsApproval({...rows[0],participants:[{name:"A"},{name:"B"}],remote:{preview:foreign,reliableForScopedSplit:true}}),true);
    await queue.close();records.clear();
  }
  for(const [patch,count,inferred] of [[{receiptText:"Service Charge 174.57"},6,false],[{merchantName:"Another Cafe"},8,false],[{total:"2619.57"},8,false],[{receiptText:"Service Charge 125.00"},8,false]]){
    queue=new SplitReceiptQueue(store,{...services,read:async()=>({preview:{...capture,...patch},evidence:null})});
    await queue.add(seed,async()=>"photo");await settle();
    assert.equal(rows[0].fields.items.length,count);assert.equal(!!rows[0].inferredFee,inferred);
    await queue.close();records.clear();
  }
  console.log("PASS December screenshot, fee evidence and uncertainty, scoped allocations after restart");
  queue=new SplitReceiptQueue(store,{...services,read:async()=>({preview:{...capture,
    receiptText:"RETURNS WITH RECEIPT THRU\n05/31/2016\nAPRIL 1, 2016\n05/31/2016",
    billDate:"2016-04-01"},evidence:null})});
  await queue.add(seed,async()=>"photo");await settle();
  assert.equal(rows[0].fields.date,"2016-04-01");
  await queue.close();records.clear();
  // Simulate the pre-upgrade screenshot row, then a weaker network read.
  await store.set("split-draft:scan",{...seed,edited:{},evidence:{primary:{text:"11/19/26"}},
    fields:{title:capture.merchantName,total:capture.total,items:screenshot,date:seed.date,currency:"USD"}});
  let recoveredBody;
  queue=new SplitReceiptQueue(store,{...services,
    upload:async()=>({attemptId:"sync",receiptStorageKey:"source",preview:{...capture,items:[],receiptText:"",billDate:"2025-11-19"}}),
    save:async(_,body)=>{recoveredBody=body;return {...body,id:"one",items:body.reviewedItems}}});
  await queue.restore();
  assert.equal(rows[0].fields.currency,"PHP");
  assert.equal(rows[0].fields.date,"2026-11-19");
  queue.connect(true);await settle();
  assert.equal(recoveredBody,undefined);
  assert.equal(needsApproval(rows[0]),true);
  await queue.update("scan",{},true);queue.flush();await settle();
  assert.equal(recoveredBody.currency,"PHP");
  assert.equal(recoveredBody.billDate,"2026-11-19");
  assert.deepEqual(Array.from(recoveredBody.reviewedItems,i=>i.description),expected);
  assert.equal(records.size,0);
  await queue.close();
  console.log("PASS legacy repair, weaker sync, explicit fee approval and single save");
  let reopened=0,committed;
  const scanServices={...services,read:async()=>{reopened++;throw Error("unexpected second read")},
    upload:async()=>({attemptId:"clean",receiptStorageKey:"source",preview:{...printed,items:noisy.slice(0,3),itemAmountsNeedReview:true}}),
    save:async(_,body)=>{committed=body;return {...body,id:"one",items:body.reviewedItems}}};
  queue=new SplitReceiptQueue(store,scanServices);
  await queue.add(seed,async()=>"photo",Promise.resolve({preview:printed,evidence:null}));
  await settle();
  assert.equal(reopened,0);
  assert.deepEqual(rows[0].fields.items.map(i=>i.description),expected);
  assert.equal(rows[0].fields.items.reduce((s,i)=>s+Math.round(Number(i.amount)*100),0),261857);
  await queue.close();
  // An existing unedited build 85 row is repaired on restart. Edited items stay intact.
  const legacy={...rows[0],fields:{...rows[0].fields,items:noisy}};
  await store.set("split-draft:scan",{...legacy,edited:{items:true}});
  queue=new SplitReceiptQueue(store,scanServices);
  await queue.restore();
  assert.deepEqual(rows[0].fields.items,noisy);
  await queue.close();
  await store.set("split-draft:scan",legacy);
  queue=new SplitReceiptQueue(store,scanServices);
  await queue.restore();
  assert.deepEqual(rows[0].fields.items.map(i=>i.description),expected);
  queue.connect(true);
  await settle();
  assert.equal(committed.total,"2618.57");
  assert.deepEqual(committed.reviewedItems.map(i=>i.description),expected);
  assert.equal(committed.receipt.needsReview,true);
  assert.equal(records.size,0);
  await queue.close();
  console.log("PASS eight detected rows reconcile to six, retained edits, weaker sync and restart");
  // A single payment/placeholder can balance while erasing the basket.
  for (const label of ["Unitemized amount","GCASH_HT","Replacement meal"]) {
    let body;
    const first={...preview,merchantName:"Cafe",currency:"PHP",total:"90.00",serviceCharge:null,
      items:[{description:"Tea",amount:"30.00"},{description:"Toast",amount:"60.00"}]};
    queue=new SplitReceiptQueue(store,{...services,
      upload:async()=>({attemptId:"summary",receiptStorageKey:"source",reliableForScopedSplit:true,
        preview:{...first,items:[{description:label,amount:"90.00"}]}}),
      save:async(_,value)=>{body=value;return {...value,id:"one",items:value.reviewedItems}}});
    await queue.add({...seed,currency:"PHP",participants:[{name:"Me"}]},async()=>"photo",
      Promise.resolve({preview:first,evidence:null}));
    await settle();queue.connect(true);await settle();
    assert.deepEqual(Array.from(body.reviewedItems,i=>i.description),label==="Replacement meal"?[label]:["Tea","Toast"]);
    if(label!=="Replacement meal")assert.equal(body.receipt.needsReview,true);
    await queue.close();records.clear();
  }
  // Gross purchases, two printed credits and a fee must survive reconnect.
  // A balanced shared receipt still needs approval before allocating credits.
  {
    const sale={...preview,total:"78.00",discount:"10.00",discountParts:["3.00","7.00"]};
    let saves=0;
    queue=new SplitReceiptQueue(store,{...services,
      upload:async()=>({attemptId:"sale",receiptStorageKey:"source",preview:sale,reliableForScopedSplit:true}),
      save:async()=>{saves++;throw Error("Unexpected automatic split");}});
    await queue.add({...seed,participants:[{name:"Alex"},{name:"Sam"}]},async()=>"photo",
      Promise.resolve({preview:sale,evidence:null}));
    await settle();queue.connect(true);await settle();
    assert.equal(saves,0);
    assert.equal(issue(rows[0]),"");
    assert.equal(needsApproval(rows[0]),true);
    const body=saveBody(rows[0]);
    assert.deepEqual(Array.from(body.reviewedItems,i=>i.amount),["80.00","8.00","-3.00","-7.00"]);
    assert.deepEqual(Array.from(body.receipt.discountParts),sale.discountParts);
    await queue.close();records.clear();
  }
  {
    const disputed={...preview,items:[],reviewOnlyItems:[{description:"Coffee",amount:"60.00"},{description:"Toast",amount:"20.00"}],
      itemAmountsNeedReview:true,requiresReview:true};
    queue=new SplitReceiptQueue(store,{...services,
      upload:async()=>({attemptId:"disputed",receiptStorageKey:"source",preview:disputed})});
    await queue.add({...seed,participants:[{name:"Alex"},{name:"Sam"}]},async()=>"photo",
      Promise.resolve({preview:disputed,evidence:null}));
    await settle();queue.connect(true);await settle();
    assert.equal(rows[0].fields.items.length,2);
    assert.match(issue(rows[0]),/printed total/);
    assert.equal(needsApproval(rows[0]),true);
    assert.equal(saveBody(rows[0]).receipt.items.length,2);
    await queue.close();records.clear();
  }
  {
    let submitted;
    const disputed={...preview,items:[],serviceCharge:null,reviewOnlyItems:[{description:"Coffee",amount:"79.00"}],
      itemAmountsNeedReview:true,requiresReview:true};
    queue=new SplitReceiptQueue(store,{...services,
      upload:async()=>({attemptId:"solo-review",receiptStorageKey:"source",preview:disputed}),
      save:async(_,body)=>{submitted=body;return {...body,id:"review",items:[]};}});
    await queue.add(seed,async()=>"photo",Promise.resolve({preview:{...preview,total:null,serviceCharge:null,
      items:[{description:"Noise",amount:"1.00"}]},evidence:null}));
    await settle();queue.connect(true);await settle();
    assert.equal(submitted.receipt.needsReview,true);
    assert.equal(submitted.receipt.items[0].description,"Coffee");
    assert.ok(!submitted.reviewedItems?.length);
    await queue.close();records.clear();
  }
  const autosaves=[];
  const autoService={...services,
    upload:async()=>({attemptId:"allocated",receiptStorageKey:"source",preview,reliableForScopedSplit:true}),
    save:async(_,body)=>{autosaves.push(body);return {...body,id:"one",items:body.reviewedItems};}};
  queue=new SplitReceiptQueue(store,autoService);
  await queue.add(seed,async()=>"photo");await settle();
  await queue.addPerson("scan","Sam");
  await queue.line("scan",0,{participantIds:["1"]});
  await assert.rejects(queue.setPayer("scan",2));
  await queue.setPayer("scan",1);
  await queue.close();
  queue=new SplitReceiptQueue(store,autoService);
  await queue.restore();
  assert.equal(rows[0].paidByIndex,1);
  queue.hold("scan",true);
  queue.connect(true);await settle();
  assert.equal(autosaves.length,0);
  queue.hold("scan",false);await settle();
  assert.equal(autosaves.length,1);
  assert.equal(autosaves[0].paidByIndex,1);
  assert.deepEqual(Array.from(autosaves[0].reviewedItems[0].participantIndexes),[1]);
  await queue.close();records.clear();
  console.log("PASS offline payer, member and allocation edits auto-save once on reconnect");
  let posts=0;
  queue=new SplitReceiptQueue(store,{...services,
    upload:async()=>({attemptId:'second',receiptStorageKey:'source',preview:{...preview,total:'99.00'}}),
    save:async(_,body)=>{posts++;return {...body,id:'one',items:body.reviewedItems};}
  });
  queue.connect(true);
  await queue.add({...seed,participants:[{name:'Alex'},{name:'Sam'}]},async()=>'photo');
  await settle();
  assert.equal(posts,0);
  assert.equal(rows[0].fields.total,'99.00');
  await queue.update('scan',{total:'88.00'});
  queue.flush();
  await settle();
  assert.equal(posts,0);
  await queue.update('scan',{},true);
  queue.flush();
  await settle();
  assert.equal(posts,1);
  assert.equal(records.size,0);
  console.log('PASS offline draft, edits, restart, reconnect, lost response, one save, mismatch and group review');
}
