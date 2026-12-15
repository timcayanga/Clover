import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.port, process.env.CLOVER_QA_PARSER_PORT ?? "55441");
assert.equal(url.pathname, "/clover_migration_qa");
assert(process.argv.includes("--execute"));
globalThis.fetch = async () => {
  throw Error("External network disabled for direct bill QA");
};
const require = createRequire(import.meta.url);
async function main() {
  const { prisma: db } = await import("../lib/prisma");
  const id = require.resolve("../lib/split-bill-access");
  const saved = require.cache[id];
  let user: any;
  require.cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports: { getSplitBillCurrentUser: async () => user },
  } as NodeModule;
  const { POST } = await import("../app/api/split-bills/route");
  user = await db.user.create({
    data: {
      clerkUserId: "split-" + randomUUID(),
      email: randomUUID() + "@example.invalid",
      verified: true,
      environment: "staging",
    },
  });
  const other = await db.user.create({
    data: {
      clerkUserId: "split-" + randomUUID(),
      email: randomUUID() + "@example.invalid",
      verified: true,
      environment: "staging",
    },
  });
  const workspace = await db.workspace.create({
      data: { userId: user.id, name: "Direct split QA" },
    }),
    foreign = await db.workspace.create({
      data: { userId: other.id, name: "Foreign QA" },
    });
  const account = await db.account.create({
    data: {
      workspaceId: workspace.id,
      name: "Confirmed bank",
      type: "bank",
      currency: "PHP",
      balance: "9876.54",
    },
  });
  const category = await db.category.create({
    data: { workspaceId: workspace.id, name: "Food & Dining", type: "expense" },
  });
  const original = await db.transaction.create({
    data: {
      workspaceId: workspace.id,
      accountId: account.id,
      date: new Date("2026-11-01"),
      amount: "123.45",
      currency: "PHP",
      type: "expense",
      merchantRaw: "Preserved",
      reviewStatus: "confirmed",
    },
  });
  const group = await db.splitBillGroup.create({
    data: {
      userId: user.id,
      name: "Dinner group",
      members: { create: [{ name: "Alex" }, { name: "Bea" }] },
    },
  });
  const snapshot = async () =>
    JSON.stringify({
      account: await db.account.findUnique({ where: { id: account.id } }),
      original: await db.transaction.findUnique({ where: { id: original.id } }),
    });
  const before = await snapshot();
  const body = () => {
    const me = randomUUID(),
      friend = randomUUID();
    return {
      title: "Dinner",
      note: "Shared meal",
      billDate: "2026-11-20",
      currency: "PHP",
      total: "100.00",
      groupId: group.id,
      participants: [
        { id: me, name: "Alex" },
        { id: friend, name: "Bea" },
      ],
      items: [
        {
          description: "Dinner",
          amount: "100.00",
          participantIds: [me, friend],
        },
      ],
      payments: [{ participantId: me, amount: "100.00" }],
      expense: {
        workspaceId: workspace.id,
        accountId: account.id,
        categoryId: category.id,
        attemptId: randomUUID(),
      },
    };
  };
  const post = (body: unknown) =>
    POST(
      new Request("https://staging.clover.ph/api/split-bills", {
        method: "POST",
        headers: {
          origin: "https://staging.clover.ph",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
  try {
    const request = body();
    const [a, b] = await Promise.all([post(request), post(request)]);
    assert.equal(a.status, 201, JSON.stringify(await a.clone().json()));
    assert.equal(b.status, 201, JSON.stringify(await b.clone().json()));
    const first = (await a.json()).bill,
      second = (await b.json()).bill;
    assert.equal(first.id, second.id);
    assert.equal(first.group.id, group.id);
    const savedPeople = () => db.splitBillPerson.findMany({ where: { userId: user.id }, orderBy: { name: "asc" }, select: { name: true } });
    assert.deepEqual(await savedPeople(), [{ name: "Alex" }, { name: "Bea" }]);
    const { POST: createGroup } = await import("../app/api/split-bill-groups/route");
    const savedGroup = await createGroup(new Request("https://staging.clover.ph/api/split-bill-groups", {
      method: "POST", headers: { origin: "https://staging.clover.ph", "content-type": "application/json" },
      body: JSON.stringify({ name: "Weekend", members: [{ name: "bea" }, { name: "Carlo" }] }),
    }));
    assert.equal(savedGroup.status, 201);
    assert.deepEqual(await savedPeople(), [{ name: "Alex" }, { name: "Bea" }, { name: "Carlo" }]);

    const {PATCH: editPerson} = await import("../app/api/split-bill-people/[personId]/route");
    const {POST: addContact} = await import("../app/api/split-bill-people/route");
    const bea = await db.splitBillPerson.findFirstOrThrow({where:{userId:user.id,name:"Bea"}});
    const edit = (name:string,email:string|null,phone:string|null) => editPerson(new Request("https://staging.clover.ph/api/split-bill-people/"+bea.id,{
      method:"PATCH",body:JSON.stringify({name,email,phone})
    }),{params:Promise.resolve({personId:bea.id})});
    assert.equal((await edit("Beatrice","bea@example.test","5550101")).status,200);
    assert.equal((await edit("Carlo",null,null)).status,409);
    const picked = await addContact(new Request("https://staging.clover.ph/api/split-bill-people",{
      method:"POST",body:JSON.stringify({name:"Beatrice",fromContacts:true})
    }));
    const contact = (await picked.json()).person;
    assert.equal(contact.id,bea.id);
    assert.equal(contact.fromContacts,true);
    assert.equal(contact.phone,"5550101");
    assert.equal((await edit("Beatrice",null,null)).status,200);
    const updated = await db.splitBillPerson.findUniqueOrThrow({where:{id:bea.id}});
    assert.equal(updated.name,"Bea");
    assert.equal(updated.displayName,"Beatrice");
    assert.equal(updated.email,null);
    assert.equal(updated.phone,null);
    assert.equal(await db.splitBill.count({ where: { userId: user.id } }), 1);
    assert.equal(
      await db.transaction.count({ where: { workspaceId: workspace.id } }),
      2,
    );
    const bill = await db.splitBill.findUniqueOrThrow({
      where: { id: first.id },
    });
    assert(bill.transactionId);
    const row = await db.transaction.findUniqueOrThrow({
      where: { id: bill.transactionId! },
    });
    assert.equal(row.amount.toFixed(2), "100.00");
    assert.equal(row.categoryId, category.id);
    assert.equal(row.accountId, account.id);
    assert.equal(row.reviewStatus, "confirmed");
    assert.equal(row.description, "Shared meal");
    const rejected = body();
    rejected.expense.workspaceId = foreign.id;
    assert.equal((await post(rejected)).status, 400);
    const foreignGroup = await db.splitBillGroup.create({
      data: { userId: other.id, name: "Private group" },
    });
    const crossGroup = body();
    crossGroup.groupId = foreignGroup.id;
    assert.equal((await post(crossGroup)).status, 400);
    const wrongAccount = body();
    wrongAccount.expense.accountId = "missing";
    assert.equal((await post(wrongAccount)).status, 400);
    const wrongTotal = body();
    wrongTotal.total = "101";
    assert.equal((await post(wrongTotal)).status, 400);
    assert.equal(await db.splitBill.count({ where: { userId: user.id } }), 1);
    const cash = {
      ...body(),
      expense: { workspaceId: workspace.id, attemptId: randomUUID() },
      sourceType: "receipt",
      receiptFileName: "receipt.jpg",
      receiptText: "Dinner TOTAL PHP 100",
      receiptConfidence: 55,
    };
    assert.equal((await post(cash)).status, 201);
    const cashRow = await db.transaction.findFirstOrThrow({
      where: { workspaceId: workspace.id, account: { type: "cash" } },
    });
    assert.equal(cashRow.amount.toFixed(2), "100.00");
    assert.equal(
      (cashRow.rawPayload as any).receiptLineItems[0].description,
      "Dinner",
    );
    assert.equal(
      (await db.account.findUniqueOrThrow({ where: { id: cashRow.accountId } }))
        .balance,
      null,
    );
    const { expense, ...legacy } = body();
    assert.equal((await post(legacy)).status, 201);
    assert.equal(
      await db.transaction.count({ where: { workspaceId: workspace.id } }),
      3,
      "Legacy callers do not silently create transactions",
    );
    const circle = await db.circle.create({data: {ownerUserId:user.id, name:"Circle QA", memberships:{create:[
      {userId:user.id,displayName:"Alex",role:"organizer",status:"active"},
      {displayName:"Bea",role:"member",status:"invited"},
    ]}}});
    await db.splitBillGroup.update({where:{id:group.id},data:{circleId:circle.id}});
    const {mobileSplitBillInput, mobileSplitBillPayload} = await import("../lib/mobile-together-input");
    const initialCount = await db.transaction.count({where:{workspaceId:workspace.id}});
    let standaloneId = "";
    for (const total of ["1470.54", ""]) {
      const standalone = mobileSplitBillInput.parse({
        expense:{workspaceId:workspace.id,attemptId:randomUUID(),splitOnly:true,categoryId:category.id},
        title:"Cafe", total, note:"", currency:"PHP", billDate:"2026-11-19",
        participants:[{name:"Alex"}], paidByIndex:total ? 0 : null,
      });
      const create = () => post(mobileSplitBillPayload(standalone));
      const response = await create();
      assert.equal(response.status,201,JSON.stringify(await response.clone().json()));
      const {bill} = await response.json();
      assert.equal((await (await create()).json()).bill.id,bill.id);
      const record = await db.splitBill.findUniqueOrThrow({where:{id:bill.id}});
      if (total) standaloneId = bill.id;
      assert.equal(record.transactionId,null);
      assert.equal(record.total?.toFixed(2) ?? "",total);
      assert.equal((record.rawPayload as Record<string,unknown>).categoryName,category.name);
      if (!total) {
        const {mergeMobileBillEdit} = await import("../lib/mobile-split-bill-edit");
        const participantIds = bill.participants.map((person:{id:string})=>person.id);
        const corrected = mergeMobileBillEdit(bill,{title:"Cafe",billDate:"2026-11-19",missingTotal:"1470.54",
          items:[{id:bill.id+"-total",description:"Cafe",amount:"1470.54",participantIds,splitMethod:"equal",allocations:[]}]});
        assert.equal(corrected.total,"1470.54");
        assert.equal(corrected.billDate,"2026-11-19");
      }
    }
    assert.equal(await db.transaction.count({where:{workspaceId:workspace.id}}),initialCount);
    // Reopen the group ledger after a real receipt save. The mobile projection
    // must preserve every purchase and the separate service charge.
    {
      const {encodeLocalReceiptOcr} = await import("../lib/local-receipt-ocr-envelope");
      const {parseReceiptPhotoText} = await import("../lib/split-bill");
      const {canSaveReceiptForReview} = await import("../lib/receipt-progressive.server");
      const {mobileApiResponse} = await import("../lib/mobile-api-response");
      const {withMobileRequestContext} = await import("../lib/mobile-request-context");
      const {GET} = await import("../app/api/split-bills/route");
      const source = process.env.CLOVER_QA_OPTICAL_TRANSCRIPT
        ? require("node:fs").readFileSync(process.env.CLOVER_QA_OPTICAL_TRANSCRIPT, "utf8")
        : encodeLocalReceiptOcr({text:["THE SPIRITS LIBRARY INC.", "MAKATI", "11/19/26 10:12 PM",
          "Qty Item Description Amount", "1 Mocktail 350.00", "1 Cavinti Fizz 480.00", "1 Punch from the Past 520.00",
          "Sub-total: 1350.00", "Service Charge: 120.54", "3 Item(s) Total Amount 1470.54", "Total Amount 1470.54"].join("\n")});
      const preview = parseReceiptPhotoText(source, "PHP");
      assert(canSaveReceiptForReview(preview), "A reconciled optical receipt can persist as a reviewable group bill");
      assert(!canSaveReceiptForReview({...preview,total:"1480.54"}));
      const input = mobileSplitBillInput.parse({expense:{workspaceId:workspace.id,attemptId:randomUUID(),splitOnly:true},
        title:preview.merchantName, total:preview.total, note:"", currency:"PHP",billDate:"2026-11-19",groupId:group.id,
        participants:[{name:"Alex"},{name:"Bea"}],paidByIndex:0,receipt:{storageKey:"split-bill-receipts/"+user.id+"/qa.jpg",
          fileName:"test.jpg",mimeType:"image/jpeg",text:source,confidence:preview.confidence,needsReview:true,
          items:preview.items.map(item=>({...item, quantity:1, wrapped:false}))}});
      assert.deepEqual(Object.keys(input.receipt!.items[0]).sort(), ["amount","description"]);
      const saved = await post(mobileSplitBillPayload(input));
      assert.equal(saved.status,201,JSON.stringify(await saved.clone().json()));
      const id = (await saved.json()).bill.id;
      assert.equal((await (await post(mobileSplitBillPayload(input))).json()).bill.id,id);
      const incomplete = mobileSplitBillInput.parse({...input, groupId:undefined, total:"", billDate:"", paidByIndex:null,
        participants:[{name:"Alex"}], expense:{...input.expense!,attemptId:randomUUID()}, receipt:{...input.receipt!,items:[]}});
      assert(!mobileSplitBillInput.safeParse({...incomplete, receipt:undefined}).success);
      const pending = await post(mobileSplitBillPayload(incomplete));
      assert.equal(pending.status,201);
      const pendingId = (await pending.json()).bill.id;
      assert.equal((await (await post(mobileSplitBillPayload(incomplete))).json()).bill.id,pendingId);
      for (const query of ["?view=ledger&groupId="+group.id,"?page=1"]) {
        const request = new Request("https://staging.clover.ph/api/split-bills"+query);
        const response = await withMobileRequestContext(user.clerkUserId,request,()=>GET(request));
        const payload = mobileApiResponse("split-bills",await response.json()) as {bills:{id:string;group:{id:string};items:{amount:string}[];rawPayload?:{receiptNeedsReview?:boolean}}[]};
        if (query === "?page=1") {
          const pendingRows = payload.bills.filter(row=>row.id===pendingId);
          assert.equal(pendingRows.length,1);
          assert.deepEqual(pendingRows[0].rawPayload,{receiptNeedsReview:true,receiptDateSource:"upload"});
        }
        const bill = payload.bills.find(row=>row.id===id);
        assert.equal(bill?.group.id,group.id);
        assert.deepEqual(bill.items.map(row=>Number(row.amount)),[350,480,520,120.54]);
        assert.equal(bill.rawPayload?.receiptNeedsReview,true);
      }
    }
    // The owner can inspect detected rows even when there is no allocatable total.
    {
      const {mobileApiResponse} = await import("../lib/mobile-api-response");
      const evidence = [{description:"Coffee",amount:"80.00"}];
      const bill = {sourceType:"receipt",items:[],rawPayload:{receiptNeedsReview:true,receipt:{items:evidence}}};
      const detail = (canReviewReceipt:boolean) => (mobileApiResponse("split-bill", {bill:{...bill,canReviewReceipt}}) as {bill:{detectedReceiptItems?:unknown}}).bill;
      assert.deepEqual(detail(true).detectedReceiptItems,evidence);
      assert.equal(detail(false).detectedReceiptItems,undefined);
      const reviewItems=[{id:"edit",description:"Espresso",amount:"80.00",participantIds:[],splitMethod:"equal",allocations:[]}];
      Object.assign(bill.rawPayload,{pendingReviewItems:reviewItems});
      assert.deepEqual(detail(true).detectedReceiptItems,evidence);
      assert.deepEqual(Reflect.get(detail(true),"reviewItems"),reviewItems);
      assert.equal(Reflect.get(detail(false),"reviewItems"),undefined);
    }
    // An external manifest keeps customer photos and labels outside the checkout.
    const manifest = process.argv.indexOf("--camera-cases");
    if (manifest >= 0) {
      const { firstReceiptRead, reconciledDeviceBill, singleReadReceiptPreview, canSaveReceiptForReview } = await import("../lib/receipt-progressive.server");
      const { shutdownLocalReceiptOcr } = await import("../lib/local-receipt-ocr.server");
      const { editableReceiptItems } = await import("../../shared/split-bill-experience");
      const fs = await import("node:fs/promises");
      const cases = JSON.parse(await fs.readFile(process.argv[manifest+1], "utf8"));
      try {
        for (const expected of cases) {
          const started = performance.now();
          const bytes = expected.path ? await fs.readFile(expected.path) : Buffer.alloc(0);
          const preview = expected.savedPreview
            ? singleReadReceiptPreview(JSON.parse(await fs.readFile(expected.savedPreview,"utf8")).preview.receiptText,"PHP")
            : (await firstReceiptRead(bytes,"receipt.jpg","image/jpeg","PHP")).preview;
          if (expected.opticalEvidence) {
            const evidence = JSON.parse(await fs.readFile(expected.opticalEvidence,"utf8"));
            const metadata = {version:1, source:"apple_vision", durationMs:1000};
            const device = reconciledDeviceBill({...evidence,primary:{...evidence.primary,...metadata},
              witness:{...evidence.witness,...metadata}}, "PHP", bytes);
            if (device) {
              assert.equal(device.merchantName,expected.name);
              assert.equal(device.total,expected.total);
              assert.equal(device.billDate?.slice(0,10) ?? null,expected.date);
              assert.deepEqual(editableReceiptItems(device).map(i=>[i.description,i.amount]),expected.lines);
            }
          }
          assert(preview);
          const elapsed = Math.round(performance.now()-started);
          assert.equal(preview.merchantName,expected.name);
          assert.equal(preview.billDate?.slice(0,10) ?? null,expected.date);
          if (expected.reviewAmounts) {
            assert(preview.itemAmountsNeedReview);
            assert.equal(canSaveReceiptForReview(preview),false);
          }
          const items = editableReceiptItems(preview);
          const input = mobileSplitBillInput.parse({
            expense:{workspaceId:workspace.id,attemptId:randomUUID(),splitOnly:true},
            title:preview.merchantName,total:preview.total,currency:preview.currency,billDate:preview.billDate?.slice(0,10) ?? "",
            note:"",participants:[{name:"Alex"}],paidByIndex:0,reviewedItems:items,
            receipt:{storageKey:"split-bill-receipts/"+user.id+"/"+randomUUID()+".jpg",fileName:"receipt.jpg",
              mimeType:"image/jpeg",text:preview.receiptText,confidence:preview.confidence,items:preview.items,needsReview:true},
          });
          const count = await db.splitBill.count({where:{userId:user.id}});
          const saved = await post(mobileSplitBillPayload(input));
          assert.equal(saved.status,201,JSON.stringify(await saved.clone().json()));
          const {bill} = await saved.json();
          assert.equal((await (await post(mobileSplitBillPayload(input))).json()).bill.id,bill.id);
          assert.equal(await db.splitBill.count({where:{userId:user.id}}),count+1);
          const stored = await db.splitBill.findUniqueOrThrow({where:{id:bill.id},include:{items:{orderBy:{sortOrder:"asc"}}}});
          assert.equal(stored.title,expected.name);
          if (expected.category) assert.equal((stored.rawPayload as {categoryName?:string})?.categoryName, expected.category);
          assert.equal(stored.total?.toFixed(2),expected.total);
          assert.equal(stored.billDate.toISOString().slice(0,10),expected.date ?? new Intl.DateTimeFormat("en-CA",
            {timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()));
          assert.deepEqual(stored.items.map(item => [item.description,item.amount.toFixed(2)]),expected.lines);
          const {GET:detail} = await import("../app/api/split-bills/[billId]/route");
          const {mobileApiResponse} = await import("../lib/mobile-api-response");
          const opened = await detail(new Request("https://clover.test"),{params:Promise.resolve({billId:bill.id})});
          const projected = mobileApiResponse("split-bill", await opened.json()) as {bill:{items:{description:string;amount:string}[]}};
          assert.deepEqual(projected.bill.items.map(item=>[item.description,Number(item.amount).toFixed(2)]), expected.lines);
          console.log(expected.name,elapsed,"ms to local preview. Verified persisted fields and one bill after retry.");
        }
      } finally { await shutdownLocalReceiptOcr(); }
    }
    // Supply the two private originals locally. Never store the photos in Git.
    const photos = process.argv.indexOf("--receipt-photos");
    if (photos >= 0) {
      const {firstReceiptRead, reconciledDeviceBill, cachedReceiptDraft, storeReceiptDraft} = await import("../lib/receipt-progressive.server");
      const {shutdownLocalReceiptOcr} = await import("../lib/local-receipt-ocr.server");
      const {editableReceiptItems} = await import("../../shared/split-bill-experience");
      const {mobileApiResponse} = await import("../lib/mobile-api-response");
      const {mergeMobileBillEdit} = await import("../lib/mobile-split-bill-edit");
      const {PATCH} = await import("../app/api/split-bills/[billId]/route");
      for (const [index, expected] of [
        {name:"The Spirits Library Inc.", total:"1470.54", date:"2026-11-19", lines:[["Mocktail REFRESHING","350.00"],["Cavinti Fizz","480.00"],["Punch from the Past","520.00"],["Service Charge","120.54"]]},
        {name:"Velveteen House", total:"990.00", date:null, lines:[["Buttergold","550.00"],["Virgin Dirty Olivia","350.00"],["Service Charge","90.00"]]},
      ].entries()) {
        const started = performance.now();
        const original = require("node:fs").readFileSync(process.argv[photos+1+index]) as Buffer;
        const readerFlag = process.argv.indexOf("--device-reader");
        let deviceEvidence: Record<string, unknown> | undefined;
        const deviceRead = readerFlag < 0 ? undefined : import("node:child_process").then(({execFile}) =>
          new Promise<void>((resolve, reject) => execFile(process.argv[readerFlag+1], [process.argv[photos+1+index]], (error, stdout) => {
            if (error) return reject(error);
            try {
              const data = JSON.parse(stdout);
              const metadata = {version:1, source:"apple_vision", durationMs:Math.round(performance.now()-started)};
              deviceEvidence = {...data, primary:{...data.primary,...metadata}, witness:{...data.witness,...metadata}};
              resolve();
            } catch (e) { reject(e); }
          })));
        let source: Uint8Array = original;
        const {stageReceipt, receiptMultipartLimit} = await import("../../shared/receipt-upload");
        if (original.length > receiptMultipartLimit) {
          const {readReceiptUpload, nativeUploadRequest} = await import("../lib/native-upload-store");
          const {NATIVE_UPLOAD_PART_SIZE} = await import("../../shared/native-upload");
          const id = randomUUID();
          const send = async (action: string, body: BodyInit, index?: number) => {
            const request = new Request("http://localhost/receipt" + (index === undefined ? "" : "?index="+index), {
              method:"POST", headers:{"content-type":index === undefined ? "application/json" : "application/octet-stream"}, body,
            });
            const response = await nativeUploadRequest(request,id,user.clerkUserId,workspace.id,action);
            assert.equal(response.status,200);
            return response.json();
          };
          await stageReceipt(id,{name:"receipt.jpg",mimeType:"image/jpeg",size:original.length},
            async () => {throw Error("Expected binary upload");},
            (action,_id,body) => send(action,JSON.stringify(body)),undefined,
            (part,length) => send("part",Uint8Array.from(original.subarray(part*NATIVE_UPLOAD_PART_SIZE,part*NATIVE_UPLOAD_PART_SIZE+length)),part));
          source = (await readReceiptUpload(id,user.clerkUserId,workspace.id)).sourceBytes;
          assert.deepEqual(Buffer.from(source), original);
          await send("cancel","{}");
        }
        // For the device-path regression, emulate the ordering where the
        // camera read finishes before the last upload acknowledgement.
        if (process.argv.includes("--require-device-preview")) await deviceRead;
        const devicePreview = reconciledDeviceBill(deviceEvidence, "PHP", source);
        if (process.argv.includes("--require-device-preview")) assert(devicePreview);
        const uploadMs = Math.round(performance.now() - started);
        const reading = devicePreview ? {preview:devicePreview} : await firstReceiptRead(source, "receipt.jpg","image/jpeg","PHP");
        assert(reading.preview);
        const {preview} = mobileApiResponse("split-receipt-preview", reading) as {preview: Pick<typeof reading.preview,
          "merchantName" | "total" | "billDate" | "currency" | "currencyWarning" | "items" | "serviceCharge" | "receiptText" | "confidence">};
        const elapsed = Math.round(performance.now() - started);
        await deviceRead;
        if (deviceEvidence) {
          assert.equal(reconciledDeviceBill({...deviceEvidence,sha256:"0".repeat(64)}, "PHP", source), null);
          const candidate = reconciledDeviceBill(deviceEvidence, "PHP", source);
          if (candidate) {
            assert.equal(candidate.merchantName, expected.name);
            assert.equal(candidate.total, expected.total);
            assert.equal(candidate.billDate?.slice(0,10) ?? null, expected.date);
            assert.deepEqual(editableReceiptItems(candidate).map(i => [i.description,i.amount]), expected.lines);
          }
          console.log("Part upload and assembly", uploadMs, "ms. Preview reader:", devicePreview ? "device" : "server",
            "Device result:", candidate ? "reconciled" : "declined");
        }
        await shutdownLocalReceiptOcr();
        assert(preview);
        assert.equal(preview.merchantName, expected.name);
        assert.equal(preview.total, expected.total);
        assert.equal(preview.billDate?.slice(0,10) ?? null, expected.date);
        const rows = editableReceiptItems(preview);
        assert.deepEqual(rows.map(i => [i.description,i.amount]), expected.lines);
        // Earlier clients could retry a partial preview which had the total but no rows.
        const prefix = "receipt-drafts/qa/" + randomUUID();
        await storeReceiptDraft(prefix, {
          draftId:prefix, fileName:"receipt.jpg", mimeType:"image/jpeg", attemptId:randomUUID(),
          receiptStorageKey:"receipt", reliableForScopedSplit:false, refining:false,
          preview:{...reading.preview, merchantName:"Unreadable merchant", items:[], serviceCharge:null}
        });
        const recovered = await cachedReceiptDraft(prefix);
        assert.equal(recovered?.preview.merchantName, expected.name);
        assert.deepEqual(editableReceiptItems(recovered!.preview).map(i => [i.description,i.amount]), expected.lines);
        const input = mobileSplitBillInput.parse({
          expense:{workspaceId:workspace.id,attemptId:randomUUID(),splitOnly:true},
          title:preview.merchantName, total:preview.total, currency:preview.currency, billDate:preview.billDate?.slice(0,10) ?? "",
          note:"", participants:[{name:"Alex"}], paidByIndex:0, reviewedItems:rows,
          receipt:{storageKey:"split-bill-receipts/"+user.id+"/test.jpg",fileName:"test.jpg",mimeType:"image/jpeg",
            text:preview.receiptText,confidence:preview.confidence,items:preview.items,needsReview:true,
            dateSource:undefined},
        });
        // Exercise the same first-read path with rotated and resized picker bytes.
        if (!process.argv.includes("--original-bytes-only")) {
          const sharp = require("sharp");
          const upright = await sharp(original).rotate().png().toBuffer();
          const inputs = [
            ...[85,90].map(quality => ({label:"jpeg-"+quality,image:sharp(original).rotate().jpeg({quality}), uncertainDate:false})),
            {label:"rotated",image:sharp(upright).rotate(90).png().withMetadata({orientation:8}), uncertainDate:false},
            ...[2048,1600,1280].map(height => ({label:"resize-"+height,image:sharp(original).rotate().resize({height,withoutEnlargement:true}).jpeg({quality:88}), uncertainDate:true})),
          ];
          for (const {label,image, uncertainDate} of inputs) {
            const {preview:compressed} = await firstReceiptRead(await image.toBuffer(),label==="rotated"?"receipt.png":"receipt.jpg",label==="rotated"?"image/png":"image/jpeg","PHP");
            assert(compressed);
            assert.equal(compressed.merchantName,expected.name,label);
            assert.equal(compressed.total,expected.total);
            assert.deepEqual(editableReceiptItems(compressed).map(i=>[i.description,i.amount]),expected.lines);
            if (compressed.itemAmountsNeedReview) {
              assert.equal(compressed.requiresReview,true);
              assert(compressed.confidence <= 45);
              const {canSaveReceiptForReview} = await import("../lib/receipt-progressive.server");
              assert.equal(canSaveReceiptForReview(compressed),false);
              const {readReceiptOpticalEvidence} = await import("../lib/local-receipt-ocr-envelope");
              const {readReviewedMenuPhoto} = await import("../lib/reviewed-menu-photo");
              const evidence = readReceiptOpticalEvidence(compressed.receiptText);
              const middleItem = evidence.find(line => /cavinti/i.test(line.text));
              assert(middleItem);
              for (const invalid of [
                [...evidence,{...middleItem,text:"Additional drink"}],
                evidence.map(line => line.text === expected.total ? {...line,text:"1914.30"} : line),
                evidence.filter(line => line !== middleItem),
              ]) {
                assert.equal(readReviewedMenuPhoto(invalid,invalid.map(line=>line.text).join("\n"),true),null);
              }
            }
            const date = compressed.billDate?.slice(0,10) ?? null;
            if (!uncertainDate || date !== null) assert.equal(date,expected.date);
          }
        }
        const before = await db.splitBill.count({where:{userId:user.id}});
        const saved = await post(mobileSplitBillPayload(input));
        assert.equal(saved.status,201,JSON.stringify(await saved.clone().json()));
        const {bill} = await saved.json();
        const retry = await post(mobileSplitBillPayload(input));
        assert.equal((await retry.json()).bill.id,bill.id);
        assert.equal(await db.splitBill.count({where:{userId:user.id}}),before+1);
        const stored = await db.splitBill.findUniqueOrThrow({where:{id:bill.id},include:{items:{orderBy:{sortOrder:"asc"}}}});
        assert.equal(stored.total?.toFixed(2),expected.total);
        assert.equal(stored.billDate.toISOString().slice(0,10),expected.date ?? new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()));
        assert.equal((stored.rawPayload as Record<string,unknown>).categoryName,"Food & Dining");
        assert.equal((stored.rawPayload as Record<string,unknown>).receiptDateSource,expected.date ? undefined : "upload");
        const {readReviewedMenuPhoto} = await import("../lib/reviewed-menu-photo");
        const {readReceiptOpticalEvidence} = await import("../lib/local-receipt-ocr-envelope");
        const blocks = readReceiptOpticalEvidence(preview.receiptText);
        // Mutate the labeled amount itself. Camera OCR can damage the
        // word TOTAL or the decimal separator in the first item's price.
        // The device pair may retain a decimal separator that OCR read as
        // whitespace. Run single-pass mutation checks on server evidence.
        if (!devicePreview) {
          const payable = blocks.filter(block => block.text === expected.total);
          assert(payable.length);
          const conflicting = blocks.map(block => payable.includes(block) ? {...block,text:"1234.56", alternatives:[]} : block);
          const digits = (value:string) => value.replace(/[., ]/g,"");
          const missing = blocks.filter(block => digits(block.text) !== digits(expected.lines[0][1]));
          assert(missing.length < blocks.length);
          for (const invalid of [conflicting, missing]) {
            assert.equal(readReviewedMenuPhoto(invalid,invalid.map(b=>b.text).join("\n"),true),null);
          }
        }
        assert.deepEqual(stored.items.map(i => [i.description,i.amount.toFixed(2)]),expected.lines);
        const body = mergeMobileBillEdit(bill,{title:"Edited name",total:"999.00",billDate:"2026-11-27",
          items:bill.items.map(({id,description,amount,participantIds,splitMethod,allocations}:any) =>
            ({id,description,amount:String(amount),participantIds,splitMethod:splitMethod ?? "equal",allocations:allocations ?? []}))});
        const edit = await PATCH(new Request("https://staging.clover.ph/api/split-bills/"+bill.id,{
          method:"PATCH",headers:{origin:"https://staging.clover.ph","content-type":"application/json"},body:JSON.stringify(body)
        }),{params:Promise.resolve({billId:bill.id})});
        assert.equal(edit.status,200,JSON.stringify(await edit.clone().json()));
        const updated = await db.splitBill.findUniqueOrThrow({where:{id:bill.id}});
        assert.equal(updated.total?.toFixed(2),"999.00");
        assert.equal(updated.title,"Edited name");
        assert.equal(updated.receiptText,stored.receiptText);
        console.log(expected.name,elapsed,"ms local first preview; saved, retried and edited");
      }
    }
    const {linkStandaloneBillExpense} = await import("../lib/split-bill-direct-expense");
    const link = () => db.$transaction(tx => linkStandaloneBillExpense(tx,user.id,standaloneId,workspace.id));
    await Promise.all([link(),link()]);
    assert.equal(await db.transaction.count({where:{workspaceId:workspace.id}}),initialCount + 1);
    const draft = {expense:body().expense, circleId:circle.id, groupId:group.id, title:"Taxi", total:"80.00", note:"",
      currency:"PHP", billDate:"2026-11-20", participants:[{name:"Alex"}], paidByIndex:0};
    assert.equal(mobileSplitBillInput.safeParse({...draft,circleId:undefined}).success,false);
    const saveCircle = (value: typeof draft) => post(mobileSplitBillPayload(mobileSplitBillInput.parse(value)));
    const outside = await saveCircle({...draft, participants:[{name:"Outside Circle"}]});
    assert.equal(outside.status,400);
    const circleResponse = await saveCircle(draft);
    assert.equal(circleResponse.status,201,JSON.stringify(await circleResponse.clone().json()));
    const savedExpense = (await circleResponse.json()).bill;
    assert.deepEqual(savedExpense.participants.map((person:{name:string})=>person.name),["Alex"]);
    assert.equal(savedExpense.group.id,group.id);
    const { mobileInput, expected } = await import("./conversational-split-regression");
    const mobile = mobileInput(workspace.id);
    const converted = mobileSplitBillPayload(mobileSplitBillInput.parse(mobile));
    const read = async (payload: unknown) => {
      const response = await post(payload);
      const data = await response.json();
      assert.equal(response.status, 201, JSON.stringify(data));
      return data.bill;
    };
    const dinner = await read(converted);
    assert.deepEqual(
      Object.fromEntries(
        dinner.settlement.participants.map((p: any) => [p.name, Math.round(p.owed * 100)]),
      ),
      expected,
    );
    assert.equal(dinner.settlement.transfers.length, 4);
    assert.equal(dinner.items.length, 6);
    const retry = await read(mobileSplitBillPayload(mobileSplitBillInput.parse(mobile)));
    assert.equal(retry.id, dinner.id);
    assert.deepEqual(retry.settlement, dinner.settlement);
    for (const patch of [
      { total: "3148.36" },
      { creditEvidence: { discount: "1" } },
      { payments: [], items: converted.items.map((i) => ({ ...i, participantIds: ["unrelated"] })) },
      { tax: "10" },
    ]) {
      assert.equal(
        (
          await post({
            ...converted,
            ...patch,
            expense: { ...converted.expense, attemptId: randomUUID() },
          })
        ).status,
        400,
      );
    }
    const { mergeMobileBillEdit: editGuided } = await import("../lib/mobile-split-bill-edit");
    const { PATCH: updateGuided, GET: readGuided } =
      await import("../app/api/split-bills/[billId]/route");
    const context = { params: Promise.resolve({ billId: dinner.id }) };
    const editRows = dinner.items.map(
      ({ id, description, amount, participantIds, splitMethod, allocations }: any) => ({
        id,
        description,
        amount: String(amount),
        participantIds,
        splitMethod,
        allocations,
      }),
    );
    const milk = editRows.find((i: any) => i.description === "Thai Milk Tea");
    milk.participantIds = [dinner.participants.find((p: any) => p.name === "Anton").id];
    const editBody = editGuided(dinner, { title: dinner.title, items: editRows });
    const patch = (value: unknown) =>
      updateGuided(
        new Request("https://staging.clover.ph/api/split-bills/" + dinner.id, {
          method: "PATCH",
          headers: { origin: "https://staging.clover.ph", "content-type": "application/json" },
          body: JSON.stringify(value),
        }),
        context,
      );
    const edited = await patch(editBody);
    assert.equal(edited.status, 200, JSON.stringify(await edited.clone().json()));
    assert.equal((await patch({ ...editBody, total: "1" })).status, 400);
    const reopened = await (await readGuided(new Request("https://clover.test"), context)).json();
    assert.deepEqual(
      Object.fromEntries(
        reopened.bill.settlement.participants.map((p: any) => [p.name, Math.round(p.owed * 100)]),
      ),
      { ...expected, George: 89874, Anton: 93749 },
    );
    const oldPayment = reopened.bill.payments[0];
    const newPayer = dinner.participants.find((p: any) => p.id !== oldPayment.participantId).id;
    const changePayer = (bill: any, payerId: string) =>
      editGuided(bill, { title: bill.title, items: editRows, payerId });
    assert.throws(() => changePayer(reopened.bill, "unknown"));
    assert.throws(() => changePayer({...reopened.bill, payments:[oldPayment,oldPayment]},newPayer));
    assert.throws(() => changePayer({...reopened.bill, payments:[{...oldPayment, amount:"10"}]},newPayer));
    assert.throws(() => changePayer({...reopened.bill, transferSettlements:[{}]},newPayer));
    const switched = changePayer(reopened.bill, newPayer);
    const switchedResponse = await patch(switched);
    assert.equal(switchedResponse.status, 200, JSON.stringify(await switchedResponse.clone().json()));
    const readBack = (await (await readGuided(new Request("https://clover.test"), context)).json()).bill;
    assert.deepEqual(readBack.payments, [{ ...oldPayment, participantId:newPayer }]);
    assert.equal(readBack.settlement.participants.find((p:any)=>p.id===newPayer).paid, Number(dinner.total));
    assert.deepEqual(readBack.items, reopened.bill.items);
    assert.equal((await patch(changePayer(readBack,oldPayment.participantId))).status,200);
    console.log("PASS changed payer, payment identity, balances, unchanged shares and reload");
    const { POST: requestPayment } =
      await import("../app/api/split-bills/[billId]/payment-requests/route");
    assert.equal(await db.splitBillPaymentRequest.count({ where: { billId: dinner.id } }), 0);
    const method = await db.splitBillPaymentProfile.create({
      data: {
        userId: user.id,
        label: "QA only",
        provider: "Bank",
        currency: "PHP",
        accountName: "Daryl",
        accountNumber: "0000",
      },
    });
    const transfer = reopened.bill.settlement.transfers.find(
      (t: any) => t.fromParticipantName === "George",
    );
    const requestShare = (amount: string) =>
      requestPayment(
        new Request("https://clover.test", {
          method: "POST",
          body: JSON.stringify({
            amount,
            paymentProfileId: method.id,
            recipientParticipantId: transfer.fromParticipantId,
            payeeParticipantId: transfer.toParticipantId,
          }),
        }),
        context,
      );
    assert.equal((await requestShare("898.75")).status, 400);
    const paymentLink = await (await requestShare("898.74")).json();
    assert.equal((await patch(switched)).status,400);
    const locked = (await (await readGuided(new Request("https://clover.test"), context)).json()).bill;
    assert.equal(locked.payerLocked,true);
    assert.deepEqual(locked.payments,[oldPayment]);
    assert.match(paymentLink.request.shareUrl, /^\/split-bill\/request\//);
    assert.equal(Number(paymentLink.request.amount), 898.74);
    assert.equal((await (await requestShare("898.74")).json()).request.id, paymentLink.request.id);
    assert.equal(await db.splitBillPaymentRequest.count({ where: { billId: dinner.id } }), 1);
    console.log(
      "PASS isolated payment link, edited amount, overcharge rejection and duplicate protection",
    );
    const webInput = {
      ...converted,
      expense: { ...body().expense },
      items: converted.items.map((i) => ({ ...i, id: randomUUID() })),
    };
    const webDinner = await read({
      ...webInput,
      participants: webInput.participants.map((p) => ({ ...p, id: "web-" + p.id })),
      items: webInput.items.map((i) => ({
        ...i,
        participantIds: i.participantIds.map((id) => "web-" + id),
        allocations: i.allocations.map((a) => ({ ...a, participantId: "web-" + a.participantId })),
      })),
      payments: webInput.payments.map((p) => ({ ...p, participantId: "web-" + p.participantId })),
    });
    assert.deepEqual(
      Object.fromEntries(
        webDinner.settlement.participants.map((p: any) => [p.name, Math.round(p.owed * 100)]),
      ),
      expected,
    );
    const shared = {
      ...draft,
      guidedSplit: true,
      total: "10.01",
      participants: [{ name: "Alex" }, { name: "Bea" }],
      reviewedItems: [{ description: "Tea", amount: "10.01", participantIndexes: [0, 1] }],
    };
    const offline = await read(mobileSplitBillPayload(mobileSplitBillInput.parse({
      ...shared,guidedSplit:undefined,circleId:undefined,expense:{...body().expense,splitOnly:true},
      reviewedItems:[{...shared.reviewedItems[0],splitMethod:"exact",allocations:[
        {participantIndex:0,value:"2.00"},{participantIndex:1,value:"8.01"}
      ]}]
    })));
    assert.equal(offline.settlement.transfers[0].amount,8.01);
    for (const circleId of [undefined, circle.id]) {
      const bill = await read(
        mobileSplitBillPayload(
          mobileSplitBillInput.parse({ ...shared, circleId, expense: { ...body().expense } }),
        ),
      );
      assert.equal(bill.group.id, group.id);
      assert.equal(bill.settlement.transfers[0].amount, 5);
    }
    console.log(
      "PASS guided web, native, group and Circle saves, credits, payment transfers, tamper rejection and retry",
    );

    assert.equal(
      await snapshot(),
      before,
      "Confirmed transaction and balance must stay unchanged",
    );
    console.log(
      "PASS direct Split Bill atomic create, repeat request, group retention, ownership, optional Cash/category, receipt evidence, rollback and confirmed-data preservation",
    );
  } finally {
    await db.user.deleteMany({ where: { id: { in: [user.id, other.id] } } });
    if (saved) require.cache[id] = saved;
    else delete require.cache[id];
    await db.$disconnect();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
