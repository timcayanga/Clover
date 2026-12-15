// The reference comes from the unified build 77 row (f51bfa949).
// Keep it independent of the current implementation. Review intentional changes
// against the design before updating the fixture. This checks structure and
// style props; it cannot measure native text wrapping or touch targets.
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup as render } from "react-dom/server";

const h = React.createElement;
const session = {
  profileId: "a",
  offlineStatus: { online: true },
  receipts: { percent: () => 100, isEditing: () => false },
  pendingBills: [],
};
const colors = {
  white: "surface",
  ink: "ink",
  muted: "muted",
  line: "divider",
};
// Keep the style, semantic role and visible content of every native element.
// Callbacks are omitted by JSON.stringify.
const host =
  (tag) =>
  ({ children, ...props }) =>
    h(tag, { "data-props": JSON.stringify(props) }, children);
let swipe;
const deps = {
  "./swipe-delete-row": { SwipeDeleteRow: props => {
    swipe = props;
    return props.children;
  } },
  react: React,
  "react/jsx-runtime": jsx,
  "react-native": {
    View: host("view-box"),
    Pressable: host("press-target"),
    ActivityIndicator: host("spinner-box"),
  },
  "react-native-safe-area-context": {
    useSafeAreaInsets: () => ({ bottom: 0 }),
  },
  "@clerk/expo": { useUser: () => ({}) },
  "./app-text": { Text: host("app-text") },
  "./person-avatar": { PersonAvatar: host("person-avatar") },
  "./session": { useSession: () => session },
  "./adaptive-modal": {},
  "./inline-detail-row": {},
  "./plan-ui": {
    Progress: host("progress-bar"),
    ProgressLabel: host("progress-label"),
  },
  "./offline/split-receipts": { issue: () => "", needsApproval: () => false },
  "./ui": {
    Body: host("body-text"),
    CategoryMark: host("category-mark"),
    money: (v, c) => c + " " + v,
    useTheme: () => ({ colors }),
  },
  "../../shared/split-bill-experience": {
    suggestBillCategory: () => ({ name: "Dining" }),
  },
};
function source(file) {
  return fs.readFileSync(new URL("../" + file, import.meta.url), "utf8");
}
function load(file) {
  const exports = {};
  const code = ts.transpileModule(source("src/" + file + (file==="bill-autosave"?".ts":".tsx")), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  Function(
    "exports",
    "require",
    code,
  )(exports, (k) => {
    assert(k in deps, k);
    return deps[k];
  });
  return exports;
}
deps["./split-bill-row"] = load("split-bill-row");
const { BillRows, ReceiptSyncProgress } = load("pending-split-bills");
const row = {
  file: { workspaceId: "a", id: "1" },
  groupId: "g",
  participants: [{ name: "Sam" }],
  evidence: null,
  fields: {
    title: "Cafe",
    date: "2026-11-19",
    currency: "PHP",
    total: "88.00",
    items: [],
  },
};
const saved = () =>
  h(deps["./split-bill-row"].SplitBillRow, {
    demo: false,
    people: [],
    onOpen: () => {},
    bill: {
      title: "Cafe",
      billDate: row.fields.date,
      currency: "PHP",
      total: "88.00",
      participants: [{ id: "1", name: "Sam" }],
    },
  });
function outline(html) {
  return (
    html
      .replaceAll("&quot;", '"')
      .replace(/<([a-z-]+) data-props="(\{[^<>]*?\})">/g, "<$1 $2>")
      .replaceAll("><", ">\n<") + "\n"
  );
}
const reference = fs.readFileSync(
  new URL("./fixtures/split-bill-row-build77.txt", import.meta.url),
  "utf8",
);
assert.equal(
  outline(render(saved())),
  reference,
  "Saved bill layout changed from build 77. Review the design before changing the reference.",
);
const scoped = (scope = {}) =>
  render(
    h(BillRows, {
      ...scope,
      people: [],
      saved: [
        { date: "2026-11-20", node: "Newer" },
        { date: "2026-11-18", node: "Older" },
      ],
    }),
  );
const expected = render(
  h(deps["react-native"].View, null, "Newer", saved(), "Older"),
);
for (const [state, patch] of Object.entries({
  reading: { evidence: undefined },
  offline: {},
  syncing: { started: true },
  saving: { posting: true },
  failed: { error: "Retry sync" },
})) {
  session.offlineStatus.online = state !== "offline";
  session.pendingBills = [
    { ...row, ...patch },
    {
      ...row,
      file: { workspaceId: "other", id: "2" },
      fields: { ...row.fields, title: "Private" },
    },
  ];
  for (const scope of [
    {},
    { groupId: "g" },
    { person: "Sam" },
    { groupId: "g", person: "Sam" },
  ]) {
    const active = ["reading", "syncing", "saving"].includes(state);
    swipe = undefined;
    const html = scoped(scope);
    assert.equal(swipe.flush, true);
    assert.equal(swipe.immediate, true);
    assert.equal(swipe.label, "Cafe");
    // Only the category slot and accessibility label change while syncing.
    if (active) assert.match(html, /spinner-box/);
    const category = expected.match(/<category-mark.*?<\/category-mark>/)[0];
    assert.equal(html.replace(/<spinner-box.*?<\/spinner-box>/, category)
      .replace("Cafe, syncing receipt", "Cafe"), expected, state);
  }
  const progress = render(h(ReceiptSyncProgress));
  if (state === "reading") assert.match(progress, /Reading receipt/);
  else if (state === "syncing") assert.match(progress, /Checking receipt details/);
  else if (state === "saving") assert.match(progress, /Saving bill/);
  else assert.equal(progress, "");
}
let deleted;
session.receipts.discard = async id => { deleted = id; };
await swipe.onDelete();
assert.equal(deleted, "1");
session.offlineStatus.online = true;
session.pendingBills = [{...row}, {...row,file:{workspaceId:"a",id:"2"},posting:true}];
session.receipts.isEditing = id => id === "1";
session.receipts.percent = () => 50;
assert.match(render(h(ReceiptSyncProgress)), /Syncing receipt/);
session.pendingBills[0].deferred = {};
assert.match(render(h(ReceiptSyncProgress)), /Close Bill Details/);
session.pendingBills[0] = {...row,remote:{}};
assert.equal(render(h(ReceiptSyncProgress)), "");
session.receipts.isEditing = () => false;
session.pendingBills = [{...row,error:"Retry sync"}];
assert.doesNotMatch(scoped({ groupId: "other" }), /Cafe/);
assert.doesNotMatch(scoped({ person: "other" }), /Cafe/);
assert.doesNotMatch(scoped({ search: "other" }), /Cafe/);
assert.doesNotMatch(scoped({ includeLocal: false }), /Cafe/);
session.pendingBills = [{ ...row, fields: { ...row.fields, total: "" } }];
assert.match(scoped(), /Add amount and people/);
session.pendingBills = [
  { ...row, participants: [{ name: "Sam" }, { name: "Lee" }] },
];
assert.doesNotMatch(scoped(), /Bill needs attention/);
session.pendingBills[0].error = "Retry sync";
assert.match(scoped(), /Bill needs attention/);

// The component tests above would still pass if a screen stopped using the
// unified list. Check the actual JSX entry points, including early previews.
for (const [file, minimumLists, minimumRows] of [
  ["app/split-bills.tsx", 1, 2],
  ["src/split-group-details.tsx", 2, 2],
]) {
  let lists = 0,
    rows = 0;
  function visit(node, inList = false) {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(tree);
      if (inList && tag === "SwipeDeleteRow") {
        assert(
          opening.attributes.properties.some(
            (prop) =>
              ts.isJsxAttribute(prop) &&
              prop.name.getText(tree) === "flush" &&
              (!prop.initializer ||
                prop.initializer.getText(tree) === "{true}"),
          ),
          file + " must keep swipe wrappers flush",
        );
      }
      if (tag === "BillRows") {
        lists++;
        inList = true;
      }
      if (tag === "SplitBillRow" && inList) rows++;
    }
    ts.forEachChild(node, (child) => visit(child, inList));
  }
  const tree = ts.createSourceFile(
    file,
    source(file),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  visit(tree);
  assert(
    lists >= minimumLists && rows >= minimumRows,
    file +
      " must route saved and incoming receipts through the shared list and row",
  );
}
console.log(
  "PASS build 77 row styling, four scopes, five receipt states, ordering, isolation, warnings and progress",
);

// Pending and saved bills must share the actual detail route and controls.
const pendingSource=source("src/pending-split-bills.tsx");
assert.doesNotMatch(pendingSource, /<(Modal|DetailRows|InlineDetailRow|SplitItemGrid)\b|Discard draft/);
assert.match(pendingSource, /<SplitBillRow\b[\s\S]*?bill=\{localBill\(row\)\}/);
const route=source("app/split-bills.tsx");
assert.match(route, /<PlanHeader\s+title=\{selected \|\| local \? "Bill Details"/);
assert.match(route, /<BillDetails\b[^>]*bill=\{localBill\(local\)\}/);
assert.ok((route.match(/<BillDetails\b/g)??[]).length>=2);
for(const file of ["app/split-bills.tsx","src/split-group-details.tsx"]){
  for(const tag of source(file).match(/<BillRows\b[^>]+/g)??[]) assert.match(tag,/onLocalOpen=/);
}
const details=source("src/bill-details.tsx");
assert.equal(details.match(/<SplitItemGrid\b/g)?.length,1);
assert.equal(details.match(/<DetailRows>/g)?.length,1);
assert.match(details, /<InlineDetailRow editInPlace calendar label="Date"/);
assert.match(details, /<InlineDetailRow editInPlace label="Currency"/);
console.log("PASS shared Bill Details route, inline fields and allocation grid");

// Render both paths through the real details and allocation components.
// Compare presentation up to balances, where available actions depend on sync.
Object.assign(deps["react-native"],{ScrollView:host("scroll-box"),TextInput:host("input-box")});
Object.assign(deps["./ui"],{dateLabel:v=>v,Card:host("card-box"),SectionTitle:host("section-title"),ButtonGradient:host("gradient-box"),Notice:host("notice-box")});
deps["./plan-ui"].PlanAction=host("plan-action");
deps["./bill-calendar"] = {};
deps["../../shared/currency-mark"] = { currencyMark: code => code };
deps["react-native"].useWindowDimensions = () => ({ width: 390, height: 844 });
deps["./ui"].Icon = host("icon-mark");
deps["./transaction-entry"]={};
deps["./inline-detail-row"] = load("inline-detail-row");
for (const file of ["app/transaction/[id].tsx", "app/recurring.tsx", "src/bill-details.tsx", "src/investment-views.tsx"]) {
  assert.match(source(file), /<RecordSummary\b/);
  assert.match(source(file), /<DetailRows>/);
}
deps["./payment-option-mark"]={};
deps["./api"]={};
deps["./pending-split-bills"]=load("pending-split-bills");
Object.assign(deps["../../shared/split-bill-experience"],{
  splitItemTotals:()=>({"0":88}),splitMethods:[{value:"equal",label:"Equally"}],
});
const product={};
Function("exports",ts.transpileModule(source("../shared/receipt-product.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(product);
deps["../../shared/receipt-product"]=product;
deps["../../shared/conversational-split"]={};
deps["./split-item-grid"]=load("split-item-grid");
deps["./bill-autosave"]=load("bill-autosave");
const debts = {};
Function("exports",ts.transpileModule(source("../shared/split-debts.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(debts);
const groupPayments={};
Function("exports","require",ts.transpileModule(source("../shared/group-payment-request.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(groupPayments,key=>{assert.equal(key,"./split-debts");return debts});
deps["../../shared/group-payment-request"]=groupPayments;
deps["./group-payment-request"]={GroupPaymentRequest:()=>null};
deps["./payment-share"]={sharePayment:()=>Promise.resolve()};
const {BillDetails}=load("bill-details");
const sample={...row,error:undefined,fields:{...row.fields,items:[{description:"Coffee",amount:"88.00"}]}};
const model=deps["./pending-split-bills"].localBill(sample);
function detailBody(local){
  const html=render(h(BillDetails,{bill:model,peopleProfiles:[],paymentProfiles:[],local}));
  for(const part of ["Edit Name","Edit Amount","Currency","Date","Coffee","person-avatar","Add Line Item","To Pay","People and balances"])
    assert.ok(html.includes(part),part);
  return html.split("People and balances")[0];
}
const regular=detailBody(undefined);
assert.doesNotMatch(details,/Confirm split/i);
const two={...sample,participants:[{name:"Sam"},{name:"Lee"}],paidByIndex:1};
const twoModel=deps["./pending-split-bills"].localBill(two);
const paid={...twoModel,payments:[{participantId:"1",amount:"88.00"}]};
const payerHtml=(bill,local)=>render(h(BillDetails,{bill,local,peopleProfiles:[],paymentProfiles:[]}));
for(const html of [payerHtml(twoModel,{row:two,queue:{}}),payerHtml(paid)]){
  assert.match(html,/Edit Paid By.*?>Lee</);
}
assert.doesNotMatch(payerHtml({...paid,payerLocked:true}),/Edit Paid By/);
assert.doesNotMatch(payerHtml({...paid,payments:[...paid.payments,...paid.payments]}),/Edit Paid By/);
const countSample = {...sample,fields:{...sample.fields,items:[
  {description:"2 × Coffee",amount:"88.00"},
  {description:"7 Up",amount:"40.00"},
  {description:"Service Charge",amount:"10.00"}
]}};
const countModel=deps["./pending-split-bills"].localBill(countSample);
const savedModel={...countModel,items:countModel.items.map((line,i)=>i?line:{...line,description:"Coffee",pricedDescription:"2 × Coffee"})};
for(const [bill,local] of [[countModel,{row:countSample,queue:{}}],[savedModel,undefined]]){
  const html=render(h(BillDetails,{bill,peopleProfiles:[],paymentProfiles:[],local})).replaceAll("&quot;",'"');
  assert.ok(html.indexOf(">Qty<")>html.indexOf(">Item<"));
  assert.match(html,/Quantity for Coffee","value":"2"/);
  assert.match(html,/Quantity for 7 Up","value":""/);
  assert.doesNotMatch(html,/Quantity for Service Charge/);
  assert.match(html,/"value":"Coffee"/);
}
console.log("PASS separate Qty after Item on pending and saved bills, numeric names and fees");
for(const online of [false,true]){
  session.offlineStatus.online=online;
  assert.equal(detailBody({row:sample,queue:{}}),regular);
}
console.log("PASS matching detail fields, item controls, avatars and totals through reconnect");

assert.doesNotMatch(details,/Save changes/i);
assert.match(details,/<CategoryMark name=\{bill.categoryName\}/);
const inline=source("src/inline-detail-row.tsx");
assert.match(inline,/options && <Modal transparent/);
assert.match(inline,/alignItems: "flex-start"/);
const {billWriter}=deps["./bill-autosave"];
const sent=[],ack=[];
let release;
const writer=billWriter(async patch=>{
  sent.push(patch);
  if(sent.length===1)await new Promise(resolve=>{release=resolve});
  if(sent.length===3)throw Error("offline");
  return patch;
},(_,more)=>ack.push(more),()=>{});
const first=writer.enqueue({title:"Lunch"});
const second=writer.enqueue({items:[1]},450);
const third=writer.enqueue({items:[2],currency:"PHP"},450);
assert.equal(sent.length,1);
release();
await Promise.all([first,second,third]);
assert.deepEqual(sent,[{title:"Lunch"},{items:[2],currency:"PHP"}]);
assert.deepEqual(ack,[true,false]);
await assert.rejects(writer.enqueue({total:"80"}),/offline/);
const retry=writer.enqueue({billDate:"2026-11-19"},450);
await writer.flush();
await retry;
assert.deepEqual(sent.at(-1),{total:"80",billDate:"2026-11-19"});
console.log("PASS ordered autosave, coalescing, retry and close flush");

// Render the People tab using the same ledger name resolution as the app.
Object.assign(deps,{
  "../../shared/split-debts":debts,
  react:{...React,useState:value=>React.useState(value==="Bills"?"People":value)},
  "./use-bill-deletion":{useBillDeletion:()=>({hidden:new Set()})},
  "./group-cover":{GroupCover:host("cover-box")},
  "@expo/vector-icons":{Ionicons:host("icon-box")},
  "./group-payment-request":{GroupPaymentRequest:()=>null},
  "./scoped-payment-request":{ScopedPaymentRequest:()=>null},
});
for(const name of ["./split-bill-quick-actions","./add-split-person","../../shared/split-person-ledger",
  "./prepare-display-photo","./upload","expo-image-picker","./together-toolbar","./direct-bill-editor",
  "./entry-overlay","./bill-entry-events","./simplified-debts"]) deps[name]={};
deps["./ui"].Screen=host("screen-box");
Object.assign(deps["./plan-ui"],{PlanTabs:()=>null,PlanHeader:()=>null,
  usePlanData:()=>({data:{bills:[],viewerName:"Alex"}})});
deps["./simplified-debts"]=load("simplified-debts");
const {SplitGroupDetails}=load("split-group-details");
for(const extra of [[],[{name:" alex "}],[{name:"You"}],[{name:"A.J.",previousNames:["Alex"]}]]){
  const roster=render(h(SplitGroupDetails,{group:{id:"group",name:"Dinner",members:[...extra,{name:"Lee"}]}}));
  assert.equal(roster.match(/<person-avatar/g)?.length,2);
  assert.match(roster,/Name for Lee/);
  assert.doesNotMatch(roster,/Name for (Alex|You|A.J.)/);
  assert.ok(roster.includes((extra[0]?.previousNames?"A.J.":"Alex")+" (You)"));
}
console.log("PASS Group People includes the viewer once, protects self and keeps other members editable");

deps["./plan-ui"].usePlanData=()=>({data:{viewerName:"Alex",bills:[{title:"Dinner",id:"b",currency:"PHP",settlementStatus:"open",settlement:{transfers:[{fromParticipantName:"Lee",toParticipantName:"Sam",amount:25}]}}]}});
const overview=render(h(SplitGroupDetails,{group:{id:"group",name:"Dinner",members:[{name:"Lee"},{name:"Sam"}]}}));
assert.match(overview,/Who pays whom/);
assert.match(overview,/Lee.*→.*Sam/);
assert.match(overview,/Simplify Debts/);
console.log("PASS Group People shows third-party payments and Simplify Debts");

// Stub the OS boundary only. Test actual share payload, fallback and temp-file disposal.
const paymentShare={},calls=[],platform={OS:"ios"};
let tempFiles=0;
const paymentDeps={
  "react-native":{Platform:platform,Share:{share:async data=>{calls.push(data);return {action:"sharedAction"}}}},
  "expo-file-system":{Paths:{cache:"cache"},File:class{
    uri="file:///test.png";
    create(){this.exists=true;tempFiles++}
    write(bytes,opts){assert.equal(bytes,"AAAA");assert.equal(opts.encoding,"base64")}
    delete(){tempFiles--}
  }},
  "expo-sharing":{shareAsync:async uri=>calls.push(uri)},
};
Function("exports","require",ts.transpileModule(source("src/payment-share.ts"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(paymentShare,k=>paymentDeps[k]);
const testQR={qrImageData:"data:image/png;base64,AAAA"};
await paymentShare.sharePayment("BPI · 001234",[testQR]);
assert.deepEqual(calls.pop(),{message:"BPI · 001234",url:"file:///test.png"});
await paymentShare.sharePayment("BPI · 001234",[{qrImageData:"invalid"}]);
assert.deepEqual(calls.pop(),{message:"BPI · 001234"});
platform.OS="android";
await paymentShare.sharePayment("BPI · 001234",[testQR]);
assert.deepEqual(calls.pop(),{message:"BPI · 001234"});
await paymentShare.shareQR(testQR.qrImageData);
assert.equal(calls.pop(),"file:///test.png");
assert.equal(tempFiles,0);
console.log("PASS payment share text, QR handoff, unsupported image fallback and cleanup with mocked platform adapters");
