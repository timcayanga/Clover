import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import { payPalRenewal, recordRenewal, paddleSignal, verifyPaddleInvoice } from "../lib/renewal-analytics";
import { storeRenewalSignal } from "../lib/store-billing-analytics";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.pathname,"/clover_migration_qa");
  assert.equal(process.env.BANK_IMPORT_QA_DATABASE_URL, url.href);
  const events: string[] = [], keys = new Set<string>();
  const user = randomUUID(), subscription = randomUUID();
  const capture: Parameters<typeof recordRenewal>[1] = async (event, identity, props, date) => {
    assert.equal(identity,user);
    assert.ok(date && +date > 0);
    assert(!JSON.stringify(props).includes(subscription));
    assert.match(String(props?.renewal_cycle_key), /^[a-f0-9]{64}$/);
    const key = String(props?.$insert_id);
    assert(!keys.has(key));
    keys.add(key);
    events.push(event);
  };
  const start = Date.now()-100000, date = (n:number) => new Date(start+n).toISOString();
  const sub = {id:subscription,current_billing_period:{starts_at:date(0)},status:"active"};
  const invoice = {subscription_id:subscription,origin:"subscription_recurring",billing_period:sub.current_billing_period,
    status:"completed",payments:[{amount:"269",status:"captured"}]};
  const completed = (payload: object) => paddleSignal("transaction.completed",{...invoice,...payload},date(4000),user,"pro");
  for (const payload of [{origin:"subscription_update"},{origin:"web"},{status:"paid"},{payments:[]},
      {payments:[{status:"captured",amount:"0"}]},{payments:[{status:"authorized",amount:"269"}]}])
    assert.equal(completed(payload),undefined);
  const lookup = { subscription, start:new Date(start), user, tier:"pro", price:"price", apiKey:"fixture", live:false };
  const result = (rows:unknown[]) => async (url: Parameters<typeof fetch>[0]) => {
    assert.equal(new URL(String(url)).searchParams.get("subscription_id"), subscription);
    return Response.json({data:rows});
  };
  const listed = { ...invoice, updated_at:date(4000), items:[{price:{id:"price"}}] };
  assert.equal((await verifyPaddleInvoice(lookup,result([listed])))?.kind,"paid");
  for (const rows of [[],[listed,listed],[{...listed,subscription_id:"wrong"}],[{...listed,items:[]}],
      [{...listed,billing_period:{starts_at:date(-86400000)}}],[{...listed,payments:[]}]])
    assert.equal(await verifyPaddleInvoice(lookup,result(rows)), undefined);
  const attempt = paddleSignal("subscription.updated",sub,date(1),user,"pro",new Date(start))!;
  const failed = paddleSignal("subscription.past_due",{...sub,status:"past_due"},date(2000),user,"pro")!;
  const paid = completed({})!;
  await recordRenewal(attempt,capture);
  assert.deepEqual(events,["billing_renewal_attempted"]);
  await Promise.all([failed,failed,failed].map(s=>recordRenewal(s,capture)));
  assert.deepEqual(events.splice(0),["billing_renewal_attempted","billing_payment_failed"]);
  await Promise.all([paid,paid].map(s=>recordRenewal(s,capture)));
  assert.deepEqual(events.splice(0).sort(),["billing_payment_recovered","billing_renewed"]);
  await recordRenewal({...paid,cycle:"second"},capture);
  assert.deepEqual(events.splice(0),["billing_renewal_attempted","billing_renewed"]);
  await recordRenewal({...failed,cycle:"second"},capture);
  assert.deepEqual(events.splice(0),["billing_payment_failed","billing_payment_recovered"]);
  await payPalRenewal(user,subscription,start,"paid",capture);
  assert.equal(events.length,0);
  await prisma.growthPayment.create({ data:{id:randomUUID(),paymentId:randomUUID(),userId:user,
    provider:"paypal",subscriptionId:subscription,paidAt:new Date(start-86400000),amount:"10"} });
  await payPalRenewal(user,subscription,start,"failed",capture);
  await payPalRenewal(user,subscription,start+2000,"paid",capture);
  await payPalRenewal(user,subscription,start+2000,"paid",capture);
  assert.deepEqual(events.splice(0),["billing_renewal_attempted","billing_payment_failed","billing_renewed","billing_payment_recovered"]);
  for (const store of ["APP_STORE","PLAY_STORE"]) {
    const rc = {type:"RENEWAL",environment:"PRODUCTION",store,product_id:store==="APP_STORE"?"clover.plus.monthly":"clover.plus:monthly",
      event_timestamp_ms:start+5000,original_transaction_id:subscription,transaction_id:store==="APP_STORE"?"2000000456789013":"GPA.1234-5678-9123-45678..1",period_type:"NORMAL",price:5,purchased_at_ms:start+3000};
    for (const other of [{store:"PADDLE"},{environment:"SANDBOX"},{price:0},{is_family_share:true},{is_trial_conversion:true},{type:"INITIAL_PURCHASE"}])
      assert.equal(storeRenewalSignal(user,{...rc,...other}),undefined);
    const issue = storeRenewalSignal(user,{...rc,type:"BILLING_ISSUE",event_timestamp_ms:start+100,expiration_at_ms:start})!;
    const success = storeRenewalSignal(user,rc)!;
    for (const signal of [issue,success,success]) await recordRenewal(signal,capture);
    assert.deepEqual(events.splice(0),["billing_renewal_attempted","billing_payment_failed","billing_renewed","billing_payment_recovered"]);
  }
  console.log("PASS renewal cycle attribution, concurrent retries, late failures, credit-only payments, mobile recovery and provider isolation");
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect());
