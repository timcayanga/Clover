import { sharePaymentMessage } from "../lib/share-payment-message";
import { mobileApiResponse } from "../lib/mobile-api-response";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  paymentProfileMatches,
  methodLine,
  methodSelection,
  groupPaymentMessage,
  wholeBillMessage,
  ownerCurrencies,
  paymentPlan,
} from "../../shared/group-payment-request";

async function test() {
  assert.equal(paymentProfileMatches(null, "Bobby", "Tim"), false);
  assert.equal(paymentProfileMatches("Bobby", "Bobby", "Tim"), true);
  assert.equal(paymentProfileMatches(null, "You", "Tim"), true);
  const account = {
    id: "bank",
    provider: "BPI",
    label: "BPI",
    currency: "PHP",
    isDefault: true,
    accountNumber: "001234",
    accountName: "Tim",
  };
  const qr = {
    ...account,
    id: "qr",
    isDefault: false,
    provider: "GCash",
    label: "QR",
    qrImageData: "data:image/png;base64,AAAA",
  };
  const methods = [
    account,
    qr,
    { ...account, id: "other", personName: "Bobby" },
    { ...account, id: "foreign", currency: "USD" },
  ];
  const selected = methodSelection(
    methods,
    "Tim",
    "PHP",
    methods.map((p) => p.id),
  ).selected;
  assert.deepEqual(selected, [account, qr]);
  assert.equal(methodLine(account), "BPI · Tim · 001234");
  const fixture = `
export const owner={id:"owner",firstName:"Tim",lastName:"",email:""};
export const getSplitBillCurrentUser=async()=>owner;
export const splitBillRecordInclude={};
export const serializeSplitBillRecord=b=>b;
const t=(from,to,amount)=>({fromParticipantName:from,toParticipantName:to,fromParticipantId:from,toParticipantId:to,amount});
const bill=(id,transfers)=>({id,title:id,currency:"PHP",settlementStatus:"open",items:[{description:"Dinner",amount:"100"}],paymentRequests:[],settlement:{transfers}});
export const bills=[
bill("A",[t("Pabs","You",1360),t("Joby","You",1910),t("Bobby","You",1960),t("Naomi","You",1910)]),
bill("B",[t("You","Bobby",595.54),t("Joby","Bobby",595.54),t("Naomi","Bobby",595.54),t("Pabs","Bobby",395.54)])];
const profile={id:"own",currency:"PHP",provider:"BPI",label:"Personal",accountNumber:"001234",accountName:"Tim",qrPayload:"sample-only",isDefault:true};
const group={name:"BGC",archivedAt:null};
let share;
export const prisma={
  $transaction:fn=>fn(prisma),$queryRaw:async()=>[],
  user:{findUnique:async()=>owner},splitBillGroup:{findFirst:async()=>group},
  splitBill:{findMany:async()=>bills},splitBillPerson:{findMany:async()=>[]},
  splitBillPaymentProfile:{findMany:async()=>[profile]},
  splitBillGroupPaymentShare:{upsert:async({create})=>share?.scopeKey===create.scopeKey?share:(share={...create,group}),findUnique:async()=>share},
};
`;
  const bundle = await build({
    stdin: {
      contents: `
export * as group from './app/api/split-bill-groups/[groupId]/payment-requests/route';
export * as link from './app/api/split-bill-group-requests/[token]/route';
export {bills} from 'fake-db';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    plugins: [
      {
        name: "fixture",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(fake-db|@\/lib\/(prisma|split-bill|split-bill-loaders|split-bill-access))$/,
            },
            () => ({ path: "fixture", namespace: "mock" }),
          );
          b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
            contents: fixture,
            loader: "ts",
          }));
        },
      },
    ],
  });
  const mod = { exports: {} as any };
  new Function("require", "module", "exports", bundle.outputFiles[0].text)(
    createRequire(resolve("package.json")),
    mod,
    mod.exports,
  );
  const { group, link, bills } = mod.exports;
  const ctx = { params: Promise.resolve({ groupId: "bgc" }) };
  const preview = await (await group.GET(null, ctx)).json();
  const mobile = (data: any) =>
    mobileApiResponse("group-payment-requests", data) as any;
  const projected = mobile({
    ...preview,
    plan: {
      ...preview.plan,
      privateEmail: "private",
      bills: preview.plan.bills.map((b: any) => ({
        ...b,
        rawPayload: "private",
      })),
    },
  });
  assert.deepEqual(projected.plan, preview.plan);
  assert.ok(!JSON.stringify(projected.plan).includes("private"));
  const expected = [
    ["Joby", "Tim", 250554],
    ["Naomi", "Tim", 250554],
    ["Pabs", "Tim", 153338],
    ["Pabs", "Bobby", 22216],
  ];
  assert.deepEqual(
    preview.plan.transfers.map((d: any) => [d.from, d.to, d.cents]),
    expected,
  );
  const post = (id = "own", original = false) =>
    group.POST(
      new Request("https://clover.test", {
        method: "POST",
        body: JSON.stringify({
          snapshot: preview.snapshot,
          people: [],
          fullPlan: true,
          original,
          methods: { PHP: [id] },
        }),
      }),
      ctx,
    );
  assert.notEqual((await post("unrelated")).status, 200);
  const response = await post();
  const ready = await response.json();
  assert.equal(response.status, 200, JSON.stringify(ready));
  assert.equal((await (await post()).json()).groupPath, ready.groupPath);
  const text = groupPaymentMessage(
    ready,
    "https://clover.test",
    (a, c) => c + " " + a.toFixed(2),
  );
  assert.equal(
    groupPaymentMessage(
      mobile(ready),
      "https://clover.test",
      (a, c) => c + " " + a.toFixed(2),
    ),
    text,
  );
  assert.match(text, /BPI · Personal · Tim · 001234/);
  assert.match(text, /QR code in the Clover link/);
  assert.doesNotMatch(text, /data:image|sample-only/);
  assert.match(text, /Pabs → Bobby · PHP 222.16/);
  assert.match(text, /Pabs → Tim · PHP 1533.38/);
  assert.doesNotMatch(text, /Bobby → Tim|tap Paid/);
  const single = groupPaymentMessage(
    {
      ...ready,
      owner: "Tim",
      plan: undefined,
      people: [{ name: "Pabs", totals: [{ cents: 136000, currency: "PHP" }] }],
    },
    "https://clover.test",
    String,
  );
  assert.match(single, /BPI · Personal · Tim · 001234/);
  const prior = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    for (const allowed of [false, true]) {
      const sent: ShareData[] = [];
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          canShare: (payload:ShareData) => !payload.text || allowed,
          share: async (payload: ShareData) => {
            sent.push(payload);
          },
        },
      });
      const card=new File(["card"],"payment.png",{type:"image/png"});
      await sharePaymentMessage(card,text);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].text, allowed ? text : undefined);
      assert.deepEqual(sent[0].files,[card]);
      if (allowed) assert.equal(sent[0].files?.[0].type, "image/png");
    }
  } finally {
    if (prior) Object.defineProperty(globalThis, "navigator", prior);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
  const linkCtx = {
    params: Promise.resolve({ token: ready.groupPath.split("/").pop() }),
  };
  const read = () => link.GET(null, linkCtx);
  const result = await (await read()).json();
  assert.deepEqual(result.plan, preview.plan);
  assert.equal(result.plan.bills.length, 2);
  assert.equal(result.paymentOptions.length, 1);
  assert.equal(
    (
      await link.POST(
        new Request("https://clover.test", {
          method: "POST",
          body: JSON.stringify({ person: "person-1" }),
        }),
        linkCtx,
      )
    ).status,
    404,
  );
  const billMessage = wholeBillMessage(
    { ...bills[1], recorder: "Tim", total: "2777.68" },
    (a) => String(a),
  );
  const selectedBill = wholeBillMessage(
    { ...bills[0], recorder: "Tim", total: "9150" },
    String,
    false,
    selected,
  );
  assert.match(selectedBill, /BPI · Tim · 001234/);
  assert.match(selectedBill, /GCash/);
  assert.doesNotMatch(selectedBill, /data:image/);
  assert.doesNotMatch(
    wholeBillMessage(
      { ...bills[1], recorder: "Tim", total: "2777.68" },
      String,
      false,
      selected,
    ),
    /BPI/,
  );
  assert.match(billMessage, /Tim → Bobby/);
  assert.match(billMessage, /Pabs → Bobby/);
  assert.deepEqual(
    ownerCurrencies(paymentPlan("Tim", [result.plan.bills[1]])),
    [],
  );
  const original = await (await post("own", true)).json();
  assert.notEqual(original.groupPath, ready.groupPath);
  assert.equal(mobile(original).plan.transfers.length, 8);
  assert.deepEqual((await (await read()).json()).plan, original.plan);
  assert.match(
    groupPaymentMessage(mobile(original), "https://clover.test", (a) =>
      String(a),
    ),
    /Bobby → Tim · 1960/,
  );
  await post();
  bills[1].settlement.transfers[0].amount = 500;
  assert.equal((await read()).status, 410);
  assert.equal((await post()).status, 409);
  console.log(
    "BGC group preview, scoped profiles, cent allocation, shared message, public breakdown, retry, stale links and report isolation passed.",
  );
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
