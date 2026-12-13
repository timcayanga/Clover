import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { bankNumbersMatch, matchingBankAccounts } from '../lib/finverse-matching';
import { bankLinkPeriod, bankLinkAllowance, readBankLinkUsage } from '../lib/bank-link-usage';
async function main() {
 assert(bankNumbersMatch('0012345678901','001******8901'));
 assert(!bankNumbersMatch('0012345678901','0018901'));
 assert(!bankNumbersMatch('0012345678901','9912345678901'));
 const rcbc={institution:'RCBC',accountNumber:'1234567890121014',currency:'PHP',type:'credit_card'};
 assert.equal(matchingBankAccounts([rcbc],{...rcbc,institution:'RCBC - Personal'}).length,1);
 assert.equal(matchingBankAccounts([rcbc],{...rcbc,institution:'Rizal Commercial Banking Corporation'}).length,1);
 assert.equal(matchingBankAccounts([rcbc],{...rcbc,institution:'RCBC - Personal',accountNumber:'1014'}).length,0,'suffix alone must not auto-merge');
 const identity={institution:'Metrobank',accountNumber:'0012345678901',currency:'PHP',type:'bank'};
 assert.equal(matchingBankAccounts([identity],{...identity,institution:'Metropolitan Bank'}).length,1);
 assert.equal(matchingBankAccounts([identity],{...identity,currency:'USD'}).length,0);
 assert.equal(bankLinkPeriod(new Date('2026-01-31'),new Date('2026-02-28T01:00Z')).periodEnd.toISOString(),'2026-03-31T00:00:00.000Z');
 const usage:any[]=[];let active:{externalAccountId:string;normalizedPayload?:unknown}[]=[{externalAccountId:'a'},{externalAccountId:'b'}];
 const quotaTx:any={user:{findUniqueOrThrow:async()=>({id:'u',planTier:'pro',planTierLocked:false,proGrants:[],createdAt:new Date('2026-01-10'),clerkUserId:'qa'})},signupTrial:{findUnique:async()=>null},storeAccess:{findUnique:async()=>null},billingSubscription:{findUnique:async()=>({status:'active',interval:'monthly',approvedAt:new Date('2026-01-10')})},finverseAccountLink:{findMany:async()=>active},bankLinkUsage:{createMany:async({data}:any)=>{for(const d of data)if(!usage.some(u=>u.externalAccountId===d.externalAccountId&&+u.periodStart===+d.periodStart))usage.push(d);},findMany:async({where}:any)=>usage.filter(u=>+u.periodStart===+where.periodStart)}};
 assert.equal((await bankLinkAllowance(quotaTx,'u',new Date('2026-09-25'))).remaining,0);active=[{externalAccountId:'rotated-a',normalizedPayload:{quotaIdentity:'a'}},{externalAccountId:'b'}];
 assert.equal((await bankLinkAllowance(quotaTx,'u',new Date('2026-09-25'))).usedIds.size,2,'active reauthorized IDs retain their original quota identity');active=[];
 assert.equal((await bankLinkAllowance(quotaTx,'u',new Date('2026-09-26'))).remaining,0);
 assert.equal((await bankLinkAllowance(quotaTx,'u',new Date('2026-10-10'))).remaining,2);
 const beforeRead = usage.length;
 assert.deepEqual(await readBankLinkUsage(quotaTx, 'u', new Date('2026-09-26')), { used: 2, limit: 2 }, 'Unlinked accounts still consume reserved monthly slots');
 assert.deepEqual(await readBankLinkUsage(quotaTx, 'u', new Date('2026-10-10')), { used: 0, limit: 2 }, 'New period releases inactive slots');
 active = [{ externalAccountId: 'rotated-a', normalizedPayload: { quotaIdentity: 'a' } }, { externalAccountId: 'legacy' }];
 assert.equal((await readBankLinkUsage(quotaTx, 'u', new Date('2026-09-26'))).used, 3, 'Active legacy links count without double-counting a reauthorized identity');
 assert.equal(usage.length, beforeRead, 'Viewing usage must never create reservations');
 const fixture=`
let accounts=[],links=[],records=[],transactions=[],used=new Set(),creates=0,tail=Promise.resolve();
export function reset(){accounts=[{id:'existing',workspaceId:'w',name:'My Metrobank',institution:'Metrobank',accountNumber:'0012345678901',currency:'PHP',type:'bank',source:'manual',balance:'73000',finverseAccountLink:null}];links=[];records=[];transactions=[];used=new Set();creates=0;}
export function seed(){transactions.push({id:'t'+transactions.length,accountId:'existing',workspaceId:'w',createdAt:new Date(0),currency:'PHP',type:'expense',amount:100,date:new Date('2026-09-24'),merchantRaw:'Coffee store',description:'Coffee store Ref ABC12345'+(transactions.length+1),reviewStatus:'confirmed',categoryId:'user-category'});}
export function state(){return {accounts,links,records,transactions,used:[...used],creates};}
export function reserve(){used.add('bank-b');} export function disconnect(){links.forEach(l=>l.unlinkedAt=new Date());}
export function remove(){transactions=[];records.forEach(r=>r.transactionId=null);}
export const bankLinkAllowance=async()=>({usedIds:used,remaining:Math.max(0,2-used.size),periodStart:new Date('2026-09-01'),periodEnd:new Date('2026-10-01')});
export const refreshProAccess=async()=> 'pro';
export const enforceBankAllowance=async()=>{};
let disconnected=false;
const deferred=[];export const after=work=>{deferred.push(work);};
export const drain=async()=>{while(deferred.length)await deferred.shift()();};
export const requestBankDisconnect=async()=>{};
export const revokeBankConnection=async()=>{if(!disconnected){await fetch('https://api.prod.finverse.net/login_identity',{method:'DELETE'});links.forEach(l=>l.unlinkedAt=new Date());disconnected=true;}return true;};
export class PlanQuotaError extends Error {}
export const hasUnlimitedPlanLimits=()=>false;
export const getEffectiveUserLimits=()=>({accountLimit:10});export const countNonCashAccounts=r=>r.length;
export const requireAuth=async()=>({userId:'u'});export const assertWorkspaceAccess=async(u,w)=>{if(w!=='w')throw Error('WORKSPACE_NOT_FOUND');return {userId:'u',id:'w'};};export const getActiveFinverseToken=async()=>'token';export const getMobileRequestContext=()=>null;
const matchesWhere=(t,w)=>Object.entries(w).every(([k,v])=>v&&typeof v==='object'&&'startsWith' in v?String(t[k]??'').startsWith(v.startsWith):(t[k]??null)===v);
const tx={$executeRaw:async()=>0,workspace:{findUniqueOrThrow:async()=>({id:'w',userId:'u',user:{planTier:'pro'}})},finverseConnection:{findUniqueOrThrow:async()=>({status:'ready'}),update:async()=>({})},
account:{findMany:async()=>accounts.map(a=>({...a,finverseAccountLink:links.find(l=>l.accountId===a.id)||null})),create:async({data})=>{creates++;const a={id:'a'+creates,...data};accounts.push(a);return a;},update:async({where,data})=>Object.assign(accounts.find(a=>a.id===where.id),data)},
bankLinkUsage:{createMany:async({data})=>data.forEach(d=>used.add(d.externalAccountId))},
finverseAccountLink:{count:async({where})=>links.filter(l=>l.id!==(where.id?.not??where.NOT?.id)&&!l.unlinkedAt&&l.accountId).length,findFirst:async({where})=>links.find(l=>(!where.connectionId||l.connectionId===where.connectionId)&&(typeof where.accountId!=='string'||l.accountId===where.accountId)&&(!where.externalAccountId||l.externalAccountId===where.externalAccountId)&&(!('unlinkedAt' in where)||l.unlinkedAt===null)),update:async({where,data})=>Object.assign(links.find(l=>l.id===where.id),data),create:async({data})=>{const l={id:'l'+links.length,connection:{id:data.connectionId},...data};links.push(l);return l;}},
transaction:{findFirst:async({where})=>transactions.find(t=>matchesWhere(t,where))??null,updateMany:async({where,data})=>{const rows=transactions.filter(t=>matchesWhere(t,where));rows.forEach(t=>Object.assign(t,data));return {count:rows.length};},findMany:async({where})=>transactions.filter(t=>t.accountId===where.accountId&&t.currency===where.currency&&t.type===where.type&&Number(t.amount)===where.amount&&t.date>=where.date.gte&&t.date<where.date.lt&&!where.id?.notIn?.includes(t.id)&&!records.some(r=>r.transactionId===t.id&&r.connectionId===where.OR?.[1]?.finverseTransactionRecord?.connectionId?.not)).map(t=>({...t,finverseTransactionRecord:records.find(r=>r.transactionId===t.id)||null})),create:async({data})=>{const t={id:'new'+transactions.length,createdAt:new Date(),updatedAt:new Date(),...data};transactions.push(t);return t;}},
finverseTransactionRecord:{findFirst:async({where})=>records.find(r=>r.externalTransactionId===where.externalTransactionId&&r.externalAccountId===where.externalAccountId),update:async({where,data})=>Object.assign(records.find(r=>r.id===where.id),data),create:async({data})=>{const r={id:'r'+records.length,...data};records.push(r);return r;}}};
export const prisma={...tx,$transaction:fn=>{const result=tail.then(()=>fn(tx));tail=result.catch(()=>{});return result;}};
`;
 const output=await build({stdin:{contents:`export {importAccount,importTransaction} from './app/api/integrations/finverse/sync/route';export {POST as unlink} from './app/api/integrations/finverse/unlink/route';export {reset,seed,state,reserve,disconnect,remove,drain} from 'fixture';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',packages:'external',write:false,plugins:[{name:'fixture',setup(b){b.onLoad({filter:/integrations\/finverse\/sync\/route\.ts$/},a=>({contents:readFileSync(a.path,'utf8')+'\nexport {importAccount,importTransaction};',loader:'ts'}));b.onResolve({filter:/^next\/server$/},()=>({path:'next',namespace:'framework'}));b.onLoad({filter:/.*/,namespace:'framework'},()=>({contents:"export {NextResponse} from 'next/server.js';export {after} from 'fixture';",loader:'js',resolveDir:process.cwd()}));b.onResolve({filter:/^(fixture|@\/lib\/(prisma|auth|pro-access|workspace-access|plan-quota|bank-link-usage|user-limits|account-limit-count|mobile-request-context|finverse-access-token|finverse-lifecycle))$/},()=>({path:'fixture',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:fixture,loader:'ts',resolveDir:process.cwd()}));}}]});
 const require=createRequire(resolve('package.json'));const Module=require('node:module');const mod=new Module(resolve('preservation-test.cjs'));mod.filename=resolve('preservation-test.cjs');mod.paths=Module._nodeModulePaths(process.cwd());mod._compile(output.outputFiles[0].text,mod.filename);const api=mod.exports;
 const bank={account_id:'bank-a',account_name:'Savings',account_number_full:'0012345678901',account_currency:'PHP',balance:{value:45000}};
 api.reset();assert.equal(await api.importAccount('c1','w',bank,'Metrobank',true),'existing');assert.equal(api.state().creates,0);assert.equal(api.state().accounts[0].balance,'73000');assert.equal(api.state().links[0].normalizedPayload.balance,45000);
 api.reserve();api.disconnect();assert.equal(await api.importAccount('c1','w',bank,'Metrobank'),null);assert.equal(await api.importAccount('c2','w',bank,'Metrobank',true),'existing');await assert.rejects(api.importAccount('c2','w',{...bank,account_id:'bank-c',account_number_full:'9992345678901'},'Metrobank',true),/allowance is full/);
 api.seed();const before=JSON.stringify(api.state().transactions[0]);const payment={transaction_id:'p1',account_id:'bank-a',amount:{value:-100,currency:'PHP'},posted_date:'2026-09-24',description:'Coffee store Ref ABC123451'};
 assert.equal(await api.importTransaction('c2','w',payment),'existing');assert.equal(JSON.stringify(api.state().transactions[0]),before);assert.equal(await api.importTransaction('c2','w',payment),'existing');
 const next={...payment,transaction_id:'p2',amount:{value:-200,currency:'PHP'}};assert.deepEqual(await Promise.all([api.importTransaction('c2','w',next),api.importTransaction('c2','w',next)]),['created','existing']);
 assert.equal(await api.importTransaction('c2','w',{...payment,transaction_id:'pending',is_pending:true}),'skipped');api.remove();assert.equal(await api.importTransaction('c2','w',payment),'existing');
 api.reset();api.seed();api.seed();await api.importAccount('c1','w',bank,'Metrobank',true);assert.equal(await api.importTransaction('c1','w',payment),'existing');assert.equal(await api.importTransaction('c1','w',{...payment,transaction_id:'p2',description:'Coffee store Ref ABC123452'}),'existing');assert.equal(await api.importTransaction('c1','w',{...payment,transaction_id:'p3',description:'Coffee store Ref ABC123453'}),'created');
 api.reset();api.seed();await api.importAccount('c1','w',bank,'Metrobank',true);assert.equal(await api.importTransaction('c1','w',{...payment,description:'Different bank text'}),'created');assert.equal(api.state().transactions[1].isExcluded,false,'uncertain overlap remains included until the user deletes or ignores it');
 api.reset();api.seed();api.state().transactions[0].description='Coffee store';await api.importAccount('c1','w',bank,'Metrobank',true);
 const noReferenceBefore=JSON.stringify(api.state().transactions[0]);
 assert.equal(await api.importTransaction('c1','w',{...payment,description:'Coffee store'}),'created','Same merchant/day/amount without a shared reference cannot authorize a merge');
 assert.equal(JSON.stringify(api.state().transactions[0]),noReferenceBefore);
 assert.equal(api.state().transactions[1].reviewStatus,'pending_review');assert(api.state().transactions[1].reviewReasons.includes('finverse_possible_duplicate'));assert.equal(api.state().transactions[1].isExcluded,false);
 api.reset();api.seed();api.seed();await api.importAccount('c1','w',bank,'Metrobank',true);
 await api.importTransaction('c1','w',payment);await api.importTransaction('c1','w',{...payment,transaction_id:'p2',description:'Coffee store Ref ABC123452'});
 const confirmedHistory=JSON.stringify(api.state().transactions);const originalRecords=JSON.stringify(api.state().records);
 api.reserve();api.disconnect();const rotated={...bank,account_id:'rotated-bank-a'};
 assert.equal(await api.importAccount('c3','w',rotated,'Metrobank',true),'existing');
 assert.deepEqual(api.state().used,['bank-a','bank-b'],'reconnecting a rotated ID must not consume a new slot');
 assert.equal(api.state().links.length,1);assert.equal(api.state().links[0].normalizedPayload.quotaIdentity,'bank-a');
 const claimed=new Set<string>();
 for(const id of ['rotated-p1','rotated-p2']) assert.equal(await api.importTransaction('c3','w',{...payment,account_id:rotated.account_id,transaction_id:id,description:id.endsWith('p2')?'Coffee store Ref ABC123452':payment.description},claimed),'existing');
 assert.equal(JSON.stringify(api.state().transactions),confirmedHistory,'confirmed ledger rows remain unchanged');
 assert.equal(JSON.stringify(api.state().records.slice(0,2)),originalRecords,'original provider audit records remain intact');
 assert.equal(api.state().records[2].normalizedPayload.reconciledTransactionId,'t0');
 assert.equal(api.state().records[3].normalizedPayload.reconciledTransactionId,'t1');
 const replay=new Set<string>();
 for(const id of ['rotated-p1','rotated-p2']) assert.equal(await api.importTransaction('c3','w',{...payment,account_id:rotated.account_id,transaction_id:id,description:id.endsWith('p2')?'Coffee store Ref ABC123452':payment.description},replay),'existing');
 assert.equal(replay.size,2);assert.equal(api.state().transactions.length,2);
 api.reset();await assert.rejects(api.importAccount('c1','w',{...bank,account_number_full:'0099999999999'},'Metrobank',true,'foreign-account'),/Choose an existing account/);
 assert.equal(api.state().creates,0);assert.equal(api.state().links.length,0);
 api.reset();assert.equal(await api.importAccount('c1','w',{...bank,account_number_full:'0099999999999'},'Metrobank',true,'existing'),'existing');assert.equal(api.state().accounts[0].accountNumber,'0012345678901','explicit mapping preserves confirmed number');
 api.state().links[0].accountId=null;assert.equal(await api.importAccount('c1','w',bank,'Metrobank'),null,'deleted account is not silently recreated');assert.equal(await api.importAccount('c2','w',bank,'Metrobank',true,'existing'),'existing','explicit reconnect can repair a deleted-link tombstone');
 api.reset();Object.assign(api.state().accounts[0],{source:'finverse',accountNumber:'001******8901'});
 assert.equal(await api.importAccount('c1','w',{...bank,account_number_full:'0099999999999'},'Metrobank',true,'existing'),'existing','Explicit bank-account mapping remains available without inferring a card replacement');
 assert.equal(api.state().accounts[0].accountNumber,'001******8901','A different provider number must not overwrite an existing mask');
 const previousFetch=globalThis.fetch;let revokes=0;globalThis.fetch=(async(url,init)=>{assert.equal(String(url),'https://api.prod.finverse.net/login_identity');assert.equal(init?.method,'DELETE');revokes++;return new Response('{}');}) as typeof fetch;
 try {api.reset();await api.importAccount('c1','w',bank,'Metrobank',true);api.seed();const history=JSON.stringify(api.state().transactions);const request=(workspaceId:string)=>new Request('https://clover.test/unlink',{method:'POST',body:JSON.stringify({workspaceId,accountId:'existing'})});assert.equal((await api.unlink(request('other'))).status,404);assert.equal((await api.unlink(request('w'))).status,200);assert.equal(revokes,0,'Unlink acknowledges before calling the provider');await api.drain();assert.equal(revokes,1);assert.equal(api.state().accounts.length,1);assert.equal(JSON.stringify(api.state().transactions),history);assert(api.state().used.includes('bank-a'));assert(api.state().links[0].unlinkedAt);assert.equal((await api.unlink(request('w'))).status,200);await api.drain();assert.equal(revokes,1,'unlink retry is idempotent');} finally {globalThis.fetch=previousFetch;}

 api.reset();await api.importAccount('c1','w',bank,'Metrobank',true);
 await api.importTransaction('c1','w',payment);
 const saved=api.state().transactions[0];Object.assign(saved,{reviewStatus:'suggested',reviewPriority:'none',categoryId:null,categoryConfidence:0});
 const rawBefore=JSON.stringify(saved.rawPayload),amountBefore=saved.amount;
 const categorySuggestion={categoryId:'food',categoryConfidence:95,reviewStatus:'suggested',reviewPriority:'none',reviewReasons:[],learnedRuleIdsApplied:[],enrichment:{categoryName:'Food & Dining',reason:'learned',engineVersion:'v2'}};
 await api.importTransaction('c1','w',payment,new Set(),categorySuggestion);
 assert.equal(saved.categoryId,'food');assert.equal(saved.amount,amountBefore);assert.equal(JSON.stringify(saved.rawPayload),rawBefore);
 for(const status of ['confirmed','edited','rejected']){
   Object.assign(saved,{categoryId:null,categoryConfidence:0,reviewStatus:status});const before=JSON.stringify(saved);
   await api.importTransaction('c1','w',payment,new Set(),categorySuggestion);assert.equal(JSON.stringify(saved),before,status+' is preserved');
 }
 Object.assign(saved,{categoryId:'food',categoryConfidence:95,reviewStatus:'pending_review',reviewReasons:['category_low_confidence']});
 await api.importTransaction('c1','w',payment,new Set(),categorySuggestion);assert.equal(saved.reviewStatus,'suggested','automatic category warning refreshed on resync');
 Object.assign(saved,{categoryId:'user-choice',categoryConfidence:0,reviewStatus:'suggested'});
 await api.importTransaction('c1','w',payment,new Set(),categorySuggestion);assert.equal(saved.categoryId,'user-choice');
 console.log('Finverse preservation: account reuse, snapshots, confirmed edits, duplicate retries, concurrent sync, tombstones, pending entries, repeated same-amount payments, masked numbers, and monthly retention passed.');
}
void main().catch(e=>{console.error(e);process.exitCode=1;});
