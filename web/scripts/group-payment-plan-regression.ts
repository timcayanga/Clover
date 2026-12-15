import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  paymentProfileMatches,
  groupPaymentMessage,
  wholeBillMessage,
  ownerCurrencies,
  paymentPlan,
} from "../../shared/group-payment-request";

async function test() {
  assert.equal(paymentProfileMatches(null, "Bobby", "Tim"), false);
  assert.equal(paymentProfileMatches("Bobby", "Bobby", "Tim"), true);
  assert.equal(paymentProfileMatches(null, "You", "Tim"), true);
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
const profile={id:"own",currency:"PHP",provider:"Bank",label:"Bank",isDefault:true};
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
  const post = (id = "own") =>
    group.POST(
      new Request("https://clover.test", {
        method: "POST",
        body: JSON.stringify({
          snapshot: preview.snapshot,
          people: [],
          fullPlan: true,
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
  assert.match(text, /Pabs → Bobby · PHP 222.16/);
  assert.match(text, /Pabs → Tim · PHP 1533.38/);
  assert.doesNotMatch(text, /Bobby → Tim|tap Paid/);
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
  assert.match(billMessage, /Tim → Bobby/);
  assert.match(billMessage, /Pabs → Bobby/);
  assert.deepEqual(
    ownerCurrencies(paymentPlan("Tim", [result.plan.bills[1]])),
    [],
  );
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
