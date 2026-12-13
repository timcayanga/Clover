import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const requireFixture = createRequire(resolve("package.json"));
async function main() {
  const fixture = `
export const recordBankLinkStage=async()=>{};
export const monitorBankSync=fn=>fn();export const beginBankSync=async()=>{};export const bankAttemptId=()=> 'connection';export const withBankMonitoring=(_kind,fn)=>fn();export const bindBankMonitoring=async()=>{};export const bankJourney=()=>{};export const bankProducts=()=>{};export const bankJourneyFailure=()=>{};
let verified=true;export function setVerified(value){verified=value;}
let lifecycleCalls=0, discoveryReady=false, discoveryError=false, discoveryWrites=[];
export function setDiscoveryReady(value){discoveryReady=value;}
export function setDiscoveryError(value){discoveryError=value;}
let linkCalls=0;let claimed=false, exchanges=0, created=0, bankCalls=0, refreshCalls=0, updates=[], planTier='pro';
export function setPlan(value){planTier=value;}
let used=0;export function setUsed(value){used=value;}
export const readBankLinkUsage=async()=>({used,limit:planTier==='premium'?10:2});
export class FinverseApiError extends Error {}
export const getAccountBrand=()=>({logoSrc:null,logoSrcs:["/assets/banks/philippines/bpi.png"],fallbackIconSrc:"/assets/account-types/bank.png"});
export const getAccountWalletBrand=getAccountBrand;
export const accountBrandPalette=()=>({colors:["#123456","#234567"],foreground:"#ffffff"});
export const enforceBankAllowance=async()=>{};
let refreshLimitReached=false;
export function setRefreshLimit(value){refreshLimitReached=value;}
export class BankRefreshLimitError extends Error { retryAt=new Date(Date.now()+60000); }
export const reserveBankRefresh=async()=>{if(refreshLimitReached)throw new BankRefreshLimitError('Four refresh attempts used.');};
export const bankLifecycleOverview=async()=>{lifecycleCalls++;return {limit:2,connections:[]};};
export const hasUnlimitedPlanLimits=()=>false;
export const getProAccess=async()=>({planTier});
export const refreshProAccess=async()=>planTier;
export function reset(){claimed=false;exchanges=0;created=0;linkCalls=0;bankCalls=0;refreshCalls=0;updates=[];}
export function stats(){return {linkCalls,discoveryWrites,lifecycleCalls,exchanges,created,bankCalls,refreshCalls,updates};}
export const requireAuth=async()=>({userId:'owner'});
export const requireAdminAuth=async()=>{if(planTier==='free')throw Error('FORBIDDEN');return {userId:'owner'};};
export const getFinverseInstitutionCatalog=async()=>({mode:'live',institutions:[{id:'bpi',name:'BPI',countries:['PHL'],status:'BETA',products:['ACCOUNTS'],tags:['real'],shownInClover:false,excludedReasons:['Missing Accounts or Transactions support']}]});
export const assertWorkspaceAccess=async(user,id)=>{if(id!=='profile')throw Error('WORKSPACE_NOT_FOUND');return {id,userId:user};};
export class PlanQuotaError extends Error {}
export const assertPlanQuota=async()=>{};
export const getActiveFinverseToken=async()=>"access";
export const bankLinkAllowance=async()=>({usedIds:new Set(),remaining:5});
export const getFinverseAccountNumber=async()=>null;
export const getMobileRequestContext=()=>({userId:'owner'});
export const cachedFinverseBankName=id=>id==='bank'?'Test bank':undefined;
export const isFinverseEnabled=()=>true;
export const getFinverseConfig=()=>({redirectUri:'https://staging.clover.ph/api/integrations/finverse/callback',encryptionKey:'test'});
export const getFinverseBanks=async()=>{bankCalls++;return {banks:[{id:'bank',name:'Test bank',countries:['PHL']}],mode:'test'};};
export const createFinverseRefresh=async()=>{refreshCalls++;return {link_url:'https://link.finverse.com/refresh'};};
export const decryptFinverseToken=()=> 'access';
export const getFinverseLoginIdentity=async()=>({login_identity:{status:discoveryError?'ERROR':discoveryReady?'DATA_RETRIEVAL_COMPLETE':'DATA_RETRIEVAL_IN_PROGRESS',refresh:{refresh_allowed:true}}});
export const isFinverseDataReady=()=>discoveryReady;
export const getAllFinverseTransactions=async()=>[];
export const getFinverseAccounts=async()=>({accounts:[]});
export const normalizeFinverseAccount=()=>({});
export const normalizeFinverseTransaction=()=>null;
export const refreshFinverseToken=async()=>({});
export const getEffectiveUserLimits=()=>({accountLimit:10});
export const countNonCashAccounts=()=>0;
export const createFinverseLink=async()=>{linkCalls++;return {link_url:'https://link.finverse.com/test'};};
export const hashFinverseState=s=>s;
export const encryptFinverseToken=()=> 'encrypted';
export const exchangeFinverseCode=async()=>{exchanges++;return {login_identity_id:'identity',access_token:'secret',refresh_token:'secret',expires_in:3600};};
export const prisma={user:{findUnique:async()=>({clerkUserId:"owner"}),findUniqueOrThrow:async()=>({planTier,verified})},$transaction:async f=>f({}),finverseConnection:{
 findUniqueOrThrow:async()=>({status:"ready"}),
 findFirst:async({where})=>{if(where.workspaceId!=='profile'||where.user.clerkUserId!=='owner'||where.status.not!=='disconnected')throw Error('unsafe scope');return {id:'connection',userId:'owner',loginIdentityId:'identity',encryptedRefreshToken:'cipher',encryptedAccessToken:'cipher',accessTokenExpiresAt:new Date(Date.now()+3600000)};},
 findMany:async({where,select})=>{if(where.workspaceId!=='profile'||where.user.clerkUserId!=='owner')throw Error('unsafe scope');return [{id:'expired',workspaceId:'profile',createdAt:new Date(0),status:'link_pending',stateExpiresAt:new Date(0),institutionName:'Expired bank',lastSyncedAt:null,accountLinks:[]},{id:'failed',workspaceId:'profile',createdAt:new Date(0),status:'error',institutionName:'Failed bank',lastSyncedAt:null,accountLinks:[]},{id:'cancelled',status:'cancelled',institutionName:'Cancelled bank',lastSyncedAt:null,accountLinks:[]},{id:'pending',workspaceId:'profile',createdAt:new Date(0),encryptedRefreshToken:'cipher',status:'awaiting_selection',institutionId:'rcbc',institutionName:'RCBC - Personal',lastSyncedAt:null,accountLinks:[]},{id:'linked',status:'ready',institutionName:'Test bank',lastSyncedAt:new Date('2026-09-24T00:00:00Z'),encryptedRefreshToken:'cipher',accountLinks:[{account:{id:'account',name:'Savings',institution:'Test bank',accountNumber:'1234-5678-90',type:'bank'}}]}];},
 create:async({data})=>{created++;return{id:'connection'};},
 findUnique:async({where})=>['native.valid','native.refresh.valid','setup.valid'].includes(where.stateHash)?{id:'connection',workspaceId:'profile',stateExpiresAt:new Date(Date.now()+60000),status:claimed?'authorizing':'link_pending'}:null,
 updateMany:async({where,data})=>{if(where.accountLinks || where.status==='retrieving'){discoveryWrites.push({where,data});return {count:1};}if(where.status && typeof where.status === "object"){updates.push(data);return{count:1};}if(claimed)return{count:0};claimed=true;return{count:1};},
 update:async({data})=>{updates.push(data);return{};}
}};
`;
  const bundled = await build({ stdin: { contents: `export {observeFinverseDiscovery} from './lib/finverse-discovery-progress'; export {GET as catalog} from './app/api/admin/finverse/catalog/route'; export {POST as sync} from './app/api/integrations/finverse/sync/route'; export {GET as connections} from './app/api/integrations/finverse/connections/route'; export {GET as institutions} from './app/api/integrations/finverse/institutions/route'; export {POST as link} from './app/api/integrations/finverse/link/route'; export {GET as callback} from './app/api/integrations/finverse/callback/route'; export {reset,stats,setPlan,setRefreshLimit,setDiscoveryReady,setDiscoveryError,setVerified,setUsed} from 'fixture';`, resolveDir: process.cwd() }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false, plugins: [{ name: "finverse-boundaries", setup(b) { b.onResolve({filter:/^(fixture|@\/lib\/(bank-journey-monitor|bank-link-journey|admin|auth|finverse-refresh-limit|finverse-access-token|bank-link-usage|user-limits|account-limit-count|account-brand|finverse-lifecycle|workspace-access|finverse|prisma|plan-quota|pro-access|mobile-request-context))$/},()=>({path:"fixture",namespace:"test"})); b.onLoad({filter:/.*/,namespace:"test"},()=>({contents:fixture,loader:"ts",resolveDir:process.cwd()})); }}] });
  const Module = requireFixture("node:module"), mod = new Module(resolve("finverse-test.cjs")); mod.filename=resolve("finverse-test.cjs");mod.paths=Module._nodeModulePaths(process.cwd());mod._compile(bundled.outputFiles[0].text,mod.filename);
  const api=mod.exports;
  api.setVerified(false);
  const unverified=await api.link(new Request('https://clover.test/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspaceId:'profile'})}));
  assert.equal(unverified.status,403);assert.equal((await unverified.json()).emailVerificationRequired,true);
  assert.equal(api.stats().created,0,'No bank authorization is created before email verification');
  api.setVerified(true);
  api.setDiscoveryReady(true);
  await api.observeFinverseDiscovery('pending-connection','test-token');
  assert.deepEqual(api.stats().discoveryWrites,[{where:{id:'pending-connection',status:'retrieving',lastSyncedAt:null,disconnectRequestedAt:null,accountLinks:{none:{unlinkedAt:null,accountId:{not:null}}}},data:{status:'awaiting_selection'}}], 'Background discovery must never overwrite linked, synced or disconnecting accounts');
  api.setDiscoveryReady(false);
  api.setDiscoveryError(true);
  await api.observeFinverseDiscovery('failed-connection','test-token');
  assert.equal(api.stats().discoveryWrites.at(-1).data.status,'error');
  assert.equal(api.stats().discoveryWrites.at(-1).where.status,'retrieving');
  api.setDiscoveryError(false);
  api.setPlan('free');
  assert.equal((await api.catalog(new Request('https://clover.test/catalog'))).status,403);
  api.setPlan('pro');
  const catalog=await api.catalog(new Request('https://clover.test/catalog'));
  assert.equal(catalog.headers.get('cache-control'),'private, no-store');
  const catalogue=await catalog.json(); assert.equal(catalogue.total,1);
  assert.equal(catalogue.institutions[0].shownInClover,false);
  assert.deepEqual(catalogue.institutions[0].countryNames,['Philippines']);
  const csv=await api.catalog(new Request('https://clover.test/catalog?format=csv'));
  assert(csv.headers.get('content-disposition').includes('finverse-institutions.csv'));
  assert((await csv.text()).includes('BETA'));

  assert.equal((await api.connections(new Request('https://clover.test/api?workspaceId=other'))).status,404);
  const connections=await api.connections(new Request('https://clover.test/api?workspaceId=profile'));
  assert.equal(connections.headers.get('cache-control'),'private, no-store');
  const linkedData=await connections.json();
  assert.deepEqual(linkedData.pending,[{id:'pending',institutionId:'rcbc',workspaceId:'profile',createdAt:new Date(0).toISOString(),name:'RCBC',logoUrl:'/assets/banks/philippines/rcbc.png',status:'awaiting_selection'}], 'Discard abandoned attempts and preserve authorized account selection');
  assert.equal(linkedData.accounts[0].last4,'7890');
  assert.equal(linkedData.accounts[0].logoUrl,'/assets/banks/philippines/bpi.png','variant-only bank branding must not use the generic icon');
  assert.equal(linkedData.accounts[0].lastSyncedAt,'2026-09-24T00:00:00.000Z');
  assert(!JSON.stringify(linkedData).includes('1234567890'));

  const lifecycleBefore = api.stats().lifecycleCalls;
  const banksBefore = api.stats().bankCalls;
  for (const tier of ['free','pro']) {
    api.setPlan(tier);
    const picker = await api.connections(new Request('https://clover.test/api?view=picker&workspaceId=profile'));
    assert.equal(picker.headers.get('cache-control'),'private, no-store');
    const data = await picker.json();
    assert.equal(data.upgradeRequired,tier === 'free');
    assert.deepEqual(data.accounts,linkedData.accounts);
    assert.equal(data.lifecycle,undefined);
  }
  assert.equal(api.stats().lifecycleCalls,lifecycleBefore,'Picker must skip cross-profile lifecycle history');
  assert.equal(api.stats().bankCalls,banksBefore,'Linked accounts must not wait for Finverse');
  assert.equal((await api.connections(new Request('https://clover.test/api?view=picker&workspaceId=other'))).status,404);
  api.setPlan('pro');
  assert.equal((await api.institutions(new Request('https://clover.test/api?workspaceId=other'))).status,404);
  assert.deepEqual(await (await api.institutions(new Request('https://clover.test/api?workspaceId=profile'))).json(),{banks:[{id:'bank',name:'Test bank',countries:['PHL'],brandKey:'bank',accessType:'Bank access',connectorName:'Test bank',accountTypes:{PHL:'Bank access'},logoUrl:'/assets/account-types/bank.png',logoUrls:{PHL:'/assets/account-types/bank.png'}}],mode:'test',available:true});
  const link=(body:object)=>api.link(new Request('https://clover.test/link',{method:'POST',body:JSON.stringify(body)}));
  api.reset(); api.setPlan('free');
  const freeList = await api.institutions(new Request('https://clover.test/api?workspaceId=profile'));
  assert.equal(freeList.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await freeList.json(), {banks:[],available:false,upgradeRequired:true});
  const freeLink = await link({workspaceId:'profile',institutionId:'bank'});
  assert.equal(freeLink.status,403);
  assert.equal((await freeLink.json()).upgradeRequired,true);
  assert.equal(api.stats().bankCalls,0,'Free users must not retrieve Finverse banks');
  assert.equal(api.stats().created,0,'Free users must not create connections');
  const freePicker=await (await api.institutions(new Request('https://clover.test/api?view=picker&workspaceId=profile'))).json();
  assert.equal(freePicker.banks.length,1);
  assert.equal(freePicker.upgradeRequired,true);
  api.setPlan('pro'); api.setUsed(2);
  const cappedPlus = await link({workspaceId:'profile',institutionId:'bank'});
  assert.equal(cappedPlus.status,403);
  assert.equal((await cappedPlus.json()).upgradeTier,'premium');
  api.setPlan('premium'); api.setUsed(10);
  const cappedPro = await link({workspaceId:'profile',institutionId:'bank'});
  assert.equal(cappedPro.status,403);
  assert.equal((await cappedPro.json()).upgradeRequired,false);
  assert.equal(api.stats().created,0,'Capped plans must not start an authorization');
  api.setUsed(0);
  for (const tier of ['plus','pro']) {
    api.setPlan(tier);
    const paidList=await api.institutions(new Request('https://clover.test/api?workspaceId=profile'));
    assert.equal((await paidList.json()).available,true);
    assert.equal((await link({workspaceId:'profile',institutionId:'bank'})).status,200);
  }
  api.reset();
  assert.equal((await link({workspaceId:'profile',institutionId:'unknown'})).status,400);
  assert.equal((await link({workspaceId:'profile',institutionId:'bank',returnUrl:'https://evil.test'})).status,400);
  assert.equal((await link({workspaceId:'other',institutionId:'bank'})).status,404);
  assert.equal(api.stats().created,1,'Unavailable bank selection is retained as an operational attempt');
  assert.equal(api.stats().linkCalls,0,'Unknown bank never opens provider authorization');
  assert.equal((await link({workspaceId:'profile',institutionId:'bank'})).status,200);
  const sync=(body:object)=>api.sync(new Request('https://clover.test/sync',{method:'POST',body:JSON.stringify(body)}));
  api.reset();api.setPlan('free');
  assert.equal((await sync({workspaceId:'profile',connectionId:'connection',refresh:true})).status,403);
  assert.equal(api.stats().refreshCalls,0);
  api.setPlan('pro');
  assert.equal((await sync({workspaceId:'other',connectionId:'connection',refresh:true})).status,404);
  const refreshResponse=await sync({workspaceId:'profile',connectionId:'connection',refresh:true});
  assert.equal((await refreshResponse.json()).status,'authorize');
  assert.equal(api.stats().refreshCalls,1);
  assert(api.stats().updates.every((data:Record<string,unknown>)=>!('lastSyncedAt' in data)),'Starting refresh must not update Last Synced');
  api.setDiscoveryError(true);
  const failed = await sync({workspaceId:'profile',connectionId:'connection'});
  assert.equal(failed.status,422);
  assert.equal((await failed.json()).reconnectRequired,true);
  assert.equal(api.stats().created,0,'Failed retrieval must not create accounts or reserve slots');
  api.setDiscoveryError(false);
  const polling=await sync({workspaceId:'profile',connectionId:'connection'});
  assert.equal((await polling.json()).status,'retrieving');
  assert.equal(api.stats().refreshCalls,1,'Polling must not start another provider refresh');
  assert(api.stats().updates.every((data:Record<string,unknown>)=>!('lastSyncedAt' in data)));
  api.setRefreshLimit(true);
  const limited=await sync({workspaceId:'profile',connectionId:'connection',refresh:true});
  assert.equal(limited.status,429);assert(Number(limited.headers.get('Retry-After'))>0);
  assert((await limited.json()).retryAt);assert.equal(api.stats().refreshCalls,1);
  assert.equal((await sync({workspaceId:'profile',connectionId:'connection'})).status,200,'Polling remains available at the refresh limit');
  api.setRefreshLimit(false);
  const callback=(state:string,code='code')=>api.callback(new Request(`https://clover.test/callback?state=${state}&code=${code}`));
  api.reset();
  const webSetup = await callback('setup.valid');
  const setupUrl = new URL(webSetup.headers.get('location')!);
  assert.equal(setupUrl.pathname, '/accounts/link');
  assert.equal(setupUrl.searchParams.get('finverseConnection'), 'connection');
  assert.equal(setupUrl.searchParams.get('finverseWorkspace'), 'profile');
  assert.equal(api.stats().exchanges, 1);
  api.reset();
  const responses=await Promise.all([callback('native.valid'),callback('native.valid')]);
  assert.equal(api.stats().exchanges,1);
  assert.equal(responses.filter((r:Response)=>r.headers.get('location')?.startsWith('clover://accounts')).length,1);
  const success=responses.find((r:Response)=>r.headers.get('location')?.startsWith('clover://accounts'));
  assert(!success.headers.get('location').includes('secret'));
  assert(success.headers.get('location').includes('finverseWorkspace=profile'));
  api.reset();
  const rejected=await api.callback(new Request('https://clover.test/callback?state=native.valid&error=invalid_credentials&code=unused'));
  assert(rejected.headers.get('location')?.includes('finverse=error'));
  assert.equal(api.stats().exchanges,0,'Rejected authentication must not exchange even an included code');
  api.reset(); const cancelled=await callback('native.valid',''); assert.equal(api.stats().exchanges,0);assert(cancelled.headers.get('location')?.includes('finverse=cancelled'));
  api.reset();const invalid=await callback('native.invalid');assert.equal(api.stats().exchanges,0);assert(invalid.headers.get('location')?.startsWith('https://staging.clover.ph/accounts'));
  api.reset();
  const refreshed = await callback('native.refresh.valid','');
  assert(refreshed.headers.get('location')?.includes('finverse=connected'));
  assert.equal(api.stats().exchanges,0,'Refresh retains existing credentials');
  const refreshReplay = await callback('native.refresh.valid','');
  assert(refreshReplay.headers.get('location')?.includes('invalid_callback'));
  api.reset();
  const refreshError = await api.callback(new Request('https://clover.test/callback?state=native.refresh.valid&error=login_cancelled'));
  assert(refreshError.headers.get('location')?.includes('finverse=error'));
  console.log('Finverse routes: workspace isolation, bank validation, fixed native redirect, cancellation and concurrent replay protection passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
