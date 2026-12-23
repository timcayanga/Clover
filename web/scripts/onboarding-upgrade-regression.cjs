const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const root=path.resolve(__dirname,'..');
function load(file,deps={},extra={}){const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,{exports,console,URL,AbortController,Date,...extra,require:name=>{if(name.endsWith('.png'))return name;if(!(name in deps))throw Error('Missing dependency '+name);return deps[name];}});return exports;}
const catalog=load('../shared/plan-catalog.ts'),rules=load('../shared/onboarding-upgrade.ts',{'./plan-catalog':catalog});
for(const tier of ['pro','premium'])assert(rules.onboardingCanConnect(tier));for(const tier of ['free',undefined,'Plus','unknown'])assert(!rules.onboardingCanConnect(tier));
assert.equal(rules.stageAfterVerifiedUpgrade('free','upload','beginner'),'upgrade');assert.equal(rules.stageAfterVerifiedUpgrade('pro','upload','beginner'),'upload');assert.equal(rules.stageAfterVerifiedUpgrade('premium','upload',null),'experience');
for(const value of [null,'null','{}','broken',JSON.stringify({step:'upload',returnStep:'upload',experience:null,pending:false})])assert.equal(rules.readOnboardingUpgradeDraft(value),null);
assert.equal(rules.readOnboardingUpgradeDraft(JSON.stringify({step:'upload',returnStep:'upload',experience:'beginner',pending:true})).step,'upload');
const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'Fragment'};
const nodes=t=>!t||typeof t!=='object'?[]:Array.isArray(t)?t.flatMap(nodes):[t,...nodes(t.props?.children)];
const text=t=>t==null?'':typeof t==='string'||typeof t==='number'?String(t):Array.isArray(t)?t.map(text).join(''):text(t.props?.children);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function hooks(){const state=[],refs=[],effects=[],callbacks=[];let si=0,ri=0,ei=0,ci=0,pending=[];const same=(a,b)=>a&&b&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));const h={useState(value){const i=si++;if(!(i in state))state[i]=typeof value==='function'?value():value;return[state[i],v=>state[i]=typeof v==='function'?v(state[i]):v];},useRef(value){return refs[ri++]??=({current:value});},useEffect(fn,deps){const i=ei++;if(!effects[i]||!same(effects[i].deps,deps)){const old=effects[i];effects[i]={deps};pending.push(()=>{old?.cleanup?.();effects[i].cleanup=fn();});}},useCallback(fn,deps){const i=ci++;if(!callbacks[i]||!same(callbacks[i].deps,deps))callbacks[i]={fn,deps};return callbacks[i].fn;},useMemo:fn=>fn(),useTransition:()=>[false,fn=>fn()]};return{h,state,refs,render(fn){si=ri=ei=ci=0;const t=fn();for(const n of nodes(t)){if(n.props?.ref&&n.props.ref.current===null)n.props.ref.current={close(){},showModal(){}};}while(pending.length)pending.shift()();return t;},stop(){effects.forEach(e=>e?.cleanup?.());}};}
const styles={__esModule:true,default:new Proxy({},{get:(_,key)=>String(key)})};
async function offerChecks(){
 const h=hooks(),events=[],timers=new Map(),listeners=new Map();let timerId=0,tier='free',pending=false;const verified=[];
 const offer={market:'ph',prices:{monthly:'₱169',annual:'₱1,259'},paddlePrices:{monthly:'US$2.69',annual:'US$19.99'},paddle:{monthly:'plus-month',annual:'plus-year'},paypal:{monthly:null,annual:null},pro:{paddle:{monthly:'pro-month',annual:'pro-year'},paddlePrices:{monthly:'US$5.99',annual:'US$49.99'}}};
 const fakeFetch=async url=>({ok:true,json:async()=>url.includes('/offers')?offer:{planTier:tier}});
 const funnel={planFunnelProperties:(entry,period,currency,tier)=>({entry_point:entry,billing_interval:period,displayed_currency:currency,selected_plan:tier})};
 const {OnboardingPlanOffers}=load('components/onboarding-plan-offers.tsx',{'react':h.h,'react/jsx-runtime':jsx,'./paddle-checkout-button':{PaddleCheckoutButton:'Paddle'},'./paypal-subscribe-button':{PayPalSubscribeButton:'PayPal'},'./posthog-analytics':{capturePostHogClientEvent:(...e)=>events.push(e)},'../../shared/plan-catalog':catalog,'../../shared/onboarding-upgrade':rules,'../../shared/plan-funnel':funnel,'./plan-card-surface.module.css':styles,'./onboarding-plan-offers.module.css':styles},{fetch:fakeFetch,document:{visibilityState:'visible'},window:{addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n)},setTimeout:(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id)});
 const render=()=>h.render(()=>OnboardingPlanOffers({customerId:'fixture',email:'qa@example.invalid',paddleClientToken:'public-fixture',paddleEnvironment:'sandbox',paypalClientId:null,paypalBuyerCountry:null,pending,onPending:()=>{pending=true;},onVerified:t=>verified.push(t)}));
 render();await flush();let t=render();let buttons=nodes(t).filter(n=>n.type==='Paddle');assert.deepEqual(buttons.map(b=>b.props.priceId),['plus-year','pro-year']);
 nodes(t).find(n=>n.type==='button'&&text(n)==='Monthly').props.onClick();t=render();
 buttons=nodes(t).filter(n=>n.type==='Paddle');assert.deepEqual(buttons.map(b=>b.props.priceId),['plus-month','pro-month']);assert.deepEqual(buttons.map(b=>b.props.planTier),['pro','premium']);buttons[0].props.onCancelled();t=render();assert(text(t).includes('Checkout closed'));assert.equal(pending,false);assert.equal(verified.length,0);
 buttons=nodes(t).filter(n=>n.type==='Paddle');buttons[1].props.onCompleted();render();await flush();t=render();assert.equal(verified.length,0,'Provider completion cannot grant paid access');assert(nodes(t).find(n=>n.type==='fieldset').props.disabled);assert(timers.size);tier='premium';const [id,timer]=timers.entries().next().value;assert.equal(timer.delay,2500);timers.delete(id);await timer.fn();await flush();render();assert.equal(verified.at(-1),'premium');h.stop();assert.equal(timers.size,0);assert.equal(listeners.size,0);assert(events.some(e=>e[0]==='plan_viewed'));
 console.log('PASS actual web offer hooks: tier/product/price mapping, cancellation, server-verified delayed access, duplicate-purchase blocking, bounded polling and cleanup.');
}
async function paddleChecks(){
 const h=hooks(),listeners=new Map(),outcomes=[],calls=[];let sdkCallback, resolvePreparation; let delay=false, starts=0;
 const window={Paddle:{Environment:{set(){}},Initialize:({eventCallback})=>sdkCallback=eventCallback,Checkout:{open:options=>calls.push(options)}},addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n),dispatchEvent:event=>listeners.get(event.type)?.(event)};
 const funnel={planFunnelProperties:()=>({entry_point:'onboarding'}),beginCheckoutPreparation:()=>({id:'prep',finish(){}})};
 const {PaddleCheckoutButton}=load('components/paddle-checkout-button.tsx',{'react':h.h,'react/jsx-runtime':jsx,'next/script':{default:'Script'},'./referral-checkout-field':{ReferralCheckoutField:'Referral',prepareCheckout:async()=>{starts++;return delay?new Promise(resolve=>resolvePreparation=resolve):{checkoutId:'attempt'};}},'../../shared/plan-funnel':funnel,'@/components/posthog-analytics':{capturePostHogClientEvent:(...e)=>outcomes.push(e)}},{window,CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}}});
 const overlay=[];let completed=0,canceled=0;const render=()=>h.render(()=>PaddleCheckoutButton({onOverlayChange:active=>overlay.push(active),clientToken:'fixture',environment:'sandbox',priceId:'pro-month',planTier:'premium',customerId:'fixture',customerEmail:'qa@example.invalid',interval:'monthly',entryPoint:'onboarding',onCompleted:()=>completed++,onCancelled:()=>canceled++}));
 let t=render();
 delay=true;
 const proceed=()=>nodes(t).find(n=>n.type==='button'&&text(n)==='Continue to payment').props.onClick();
 proceed();
 nodes(t).find(n=>['Back','Cancel'].includes(text(n))&&n.type==='button').props.onClick();
 resolvePreparation({checkoutId:'stale'});await flush();
 assert.equal(calls.length,0,'Late response opened checkout after cancellation');
 t=render();proceed();proceed();assert.equal(starts,2,'Double tap started a duplicate checkout');
 nodes(t).find(n=>n.type==='dialog').props.onCancel();
 resolvePreparation({checkoutId:'escaped'});await flush();assert.equal(calls.length,0);
 delay=false;t=render();nodes(t).find(n=>n.type==='button'&&text(n)==='Continue to payment').props.onClick();await flush();render();assert.equal(calls[0].items[0].priceId,'pro-month');sdkCallback({name:'checkout.closed'});render();assert.equal(canceled,1);assert.equal(completed,0);
 t=render();nodes(t).find(n=>n.type==='button'&&text(n)==='Continue to payment').props.onClick();await flush();render();sdkCallback({name:'checkout.completed'});sdkCallback({name:'checkout.closed'});render();assert.equal(completed,1);assert.equal(canceled,1,'Completion followed by close must not be reported as cancellation');assert.deepEqual(overlay,[true,false,true,false]);h.stop();assert.equal(listeners.size,0);
 console.log('PASS actual Paddle callbacks: correct Pro product, cancellation return, one completion callback and no false cancellation after completion.');
}
async function nativeChecks(){
 const h=hooks(),timers=new Map(),listeners=new Set(),events=[],verified=[],catalogStore=load('../shared/store-catalog.ts'),policy=load('../mobile/src/store-change-policy.ts',{'../../shared/store-catalog':catalogStore});
 let pending=false,serverTier='free',cancel=true,timerId=0,buys=0;const status=()=>({available:true,appUserId:'user_fixture',entitlementId:'clover_plus',productIds:['plus','pro'],planTier:serverTier,accessEndsAt:null,renewing:false,hasPaidSubscription:serverTier!=='free'});
 const packages=catalogStore.STORE_PACKAGES.map(p=>({identifier:p.identifier,product:{identifier:p.ios,subscriptionPeriod:p.period,priceString:p.tier==='pro'?'169':'399',currencyCode:'PHP'}}));
 const session={demo:false,request:async()=>status(),refresh(){}};
 const billing={canUseStore:()=>true,loadStorePackages:async()=>packages,purchaseStorePackage:async(_status,item,_owner,ready)=>{ready();buys++;if(cancel)throw{userCancelled:true,code:'1'};},restoreStorePurchases:async()=>{}};
 const funnel={planFunnelProperties:()=>({entry_point:'onboarding'}),beginCheckoutPreparation:()=>({id:'prepare',finish(){}})};
 const {OnboardingPlanOffers}=load('../mobile/src/onboarding-plan-offers.tsx',{'react':h.h,'react/jsx-runtime':jsx,'react-native':{View:'View',Pressable:'Pressable',Platform:{OS:'ios'},AppState:{currentState:'active',addEventListener:(_name,fn)=>{listeners.add(fn);return{remove:()=>listeners.delete(fn)};}}},'./session':{useSession:()=>session},'./app-text':{Text:'Text'},'./ui':{Body:'Body',Button:'Button',Notice:'Notice'},'./plan-card-surface':{PlanCardSurface:'PlanCard'},'./store-billing':billing,'./store-change-policy':policy,'./store-presentation':{storePriceLabel:p=>p.priceString+' '+p.currencyCode},'../../shared/store-catalog':catalogStore,'../../shared/plan-catalog':catalog,'../../shared/onboarding-upgrade':rules,'../../shared/analytics':{telemetry:(...args)=>events.push(args),newTelemetryId:()=> 'attempt'},'../../shared/plan-funnel':funnel},{setTimeout:(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id)});
 const render=()=>h.render(()=>OnboardingPlanOffers({pending,onPending:v=>pending=v,onBusy(){},onVerified:t=>verified.push(t)}));render();await flush();let t=render();const choose=label=>nodes(t).find(n=>n.type==='Button'&&n.props.title===label);
 assert(choose('Choose Plus'));assert(choose('Choose Pro'));choose('Choose Plus').props.onPress();await flush();t=render();assert.equal(pending,false);assert(text(t).includes('Checkout closed'));assert.equal(verified.length,0);
 cancel=false;choose('Choose Pro').props.onPress();await flush();t=render();await flush();t=render();assert(pending);assert(choose('Choose Plus').props.disabled);assert.equal(verified.length,0,'Native store return cannot grant access without Clover verification');assert(timers.size);serverTier='premium';const[id,timer]=timers.entries().next().value;timers.delete(id);await timer.fn();await flush();render();assert.equal(verified.at(-1),'premium');assert.equal(buys,2);h.stop();assert.equal(timers.size,0);assert.equal(listeners.size,0);assert(events.some(e=>e[0]==='checkout_started'));
 console.log('PASS actual native offer hooks: store products, canceled purchase, delayed server verification, no false unlock or extra purchase, bounded polling and cleanup.');
}


async function firstActionHandoffChecks(){
 const h=hooks(),routes=[],requests=[],drafts=new Map();
 const router={replace:href=>routes.push(href)};
 const region={baseCurrency:'PHP',countryCode:'PH',timeZone:'Asia/Manila',locale:'en-PH',detectionSource:'location'};
 const {OnboardingForm}=load('components/onboarding-form.tsx',{'../../shared/ai-consent':load('../shared/ai-consent.ts'),'react':h.h,'react/jsx-runtime':jsx,'next/dynamic':()=> 'ImportFilesModal','next/navigation':{useRouter:()=>router},'@/lib/entry-method-icons':{getEntryMethodIconSrc:m=>'/fixture/'+m},'@/components/upload-source-buttons':{UploadSourceButtons:'UploadSources'},'@/lib/import-format-policies':{PUBLIC_IMPORT_ACCEPT:'image/*,application/pdf'},'@/components/page-file-drop-zone':{PageFileDropZone:'DropZone'},'@/components/posthog-analytics':{PostHogEvent:'Event',analyticsOnceKey:()=> 'fixture'},'@/lib/goals':{getFinancialExperienceDefinition:()=>({title:'Still learning'})},'./onboarding-plan-offers':{OnboardingPlanOffers:'Offers'},'./onboarding-plan-offers.module.css':styles,'../../shared/onboarding-upgrade':rules,'@/components/clover-route-loading-screen':{CloverRouteLoadingScreen:'Loading'},'@/components/currency-selector':{CurrencySelector:'Currency'},'@/lib/currencies':{getCurrencyCatalogCodes:()=>['PHP'],getCurrencyCatalogOption:()=>({code:'PHP',name:'Philippine Peso'})},'@/lib/regional-preferences':{normalizeRegionalPreferences:p=>p,persistRegionalPreferences(){}}},{navigator:{languages:['en-PH'],language:'en-PH'},sessionStorage:{getItem:k=>drafts.get(k)??null,setItem:(k,v)=>drafts.set(k,v),removeItem:k=>drafts.delete(k)},fetch:async(url,options)=>{requests.push({url,options});return{ok:true,json:async()=>({termsAccepted:false})};}});
 const render=()=>h.render(()=>OnboardingForm({workspaceId:'qa-profile',billingCustomerId:'qa-user',workspaceAccounts:[],currentExperience:'beginner',regionalDefaults:region}));
 let t=render();await flush();t=render();
 const proceed=tree=>nodes(tree).find(n=>n.type==='button'&&text(n)==='Continue');
 assert(proceed(t).props.disabled);
 nodes(t).find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});
 t=render();assert(!proceed(t).props.disabled);await proceed(t).props.onClick();
 assert.equal(requests.at(-1).url,'/api/settings/ai-consent');
 assert.equal(JSON.parse(requests.at(-1).options.body).allow,true);
 t=render();
 assert(nodes(t).some(n=>n.type==='h3'&&text(n)==='Set up Clover'),'Terms must lead straight to setup');
 assert(!nodes(t).some(n=>n.type==='Offers'),'First setup screen must leave bank upgrades contextual');
 assert(nodes(t).some(n=>n.type==='Currency'),'Changing the default currency must remain available');
 assert(!text(t).includes('How comfortable are you'));
 nodes(t).find(n=>n.props?.id==='onboarding-connect').props.onClick();t=render();assert(!nodes(t).some(n=>n.type==='button'&&text(n)==='Connect a bank'),'Free first action cannot bypass upgrade');nodes(t).find(n=>n.type==='Offers').props.onVerified('pro');t=render();nodes(t).find(n=>n.type==='button'&&text(n)==='Connect a bank').props.onClick();await flush();assert.equal(routes.length,1);const destination=new URL(routes[0],'https://clover.invalid');assert.equal(destination.pathname,'/accounts/new','Bank handoff must enter the creation route directly, avoiding query-dropping mobile canonicalization');assert.equal(destination.searchParams.get('onboarding'),'connect');assert.equal(JSON.parse(requests.at(-1).options.body).startAction,'connect');assert(!Object.hasOwn(JSON.parse(requests.at(-1).options.body),'experience'));h.stop();
 for(const mobile of [true,false]){
  const state=hooks(),location={pathname:destination.pathname,search:destination.search,hash:''};let open=false;const pushes=[],listeners=new Map();
  const {useMobileCreationRoute}=load('lib/use-mobile-creation-route.ts',{'react':state.h,'next/navigation':{usePathname:()=>location.pathname,useRouter:()=>({replace(){}})},'./responsive-layout':{MOBILE_LAYOUT_MEDIA_QUERY:'(max-width:767px)'}},{location,matchMedia:()=>({matches:mobile,addEventListener(){},removeEventListener(){}}),window:{history:{state:{},pushState:(...args)=>pushes.push(args)}},document:{body:{classList:{add(){},remove(){}}}},addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n)});
  state.render(()=>useMobileCreationRoute(open,v=>open=v,'/accounts'));state.render(()=>useMobileCreationRoute(open,v=>open=v,'/accounts'));assert(open);assert.equal(location.search,'?onboarding=connect');assert.equal(pushes.length,0,'Direct creation must retain Sync intent on both viewport sizes');state.stop();
 }
 console.log('PASS actual Free-to-Plus first-action handoff: direct after terms, no Free bypass, direct bank creation with Sync intent on mobile and desktop.');
}

async function paypalChecks(){
 const h=hooks();let config,renders=0,closed=0,completed=0,canceled=0;
 const window={paypal:{Buttons:options=>{config=options;return{render:async()=>{renders++;},close:()=>closed++};}}};
 const funnel={planFunnelProperties:()=>({entry_point:'onboarding'}),beginCheckoutPreparation:()=>({id:'prep',finish(){}})};
 const {PayPalSubscribeButton}=load('components/paypal-subscribe-button.tsx',{'react':h.h,'react/jsx-runtime':jsx,'next/script':{default:'Script'},'./referral-checkout-field':{ReferralCheckoutField:'Referral',prepareCheckout:async()=>({checkoutId:'attempt'})},'../../shared/plan-funnel':funnel,'@/components/posthog-analytics':{capturePostHogClientEvent(){}}},{window,URLSearchParams});
 const render=()=>h.render(()=>PayPalSubscribeButton({clientId:'fixture',planId:'plus-month',customId:'fixture',entryPoint:'onboarding',onApproved:()=>completed++,onCancelled:()=>canceled++,onStart(){}}));
 let t=render();nodes(t).find(n=>n.type==='button'&&text(n)==='Subscribe').props.onClick();render();await flush();render();assert.equal(renders,1);assert.equal(closed,0,'Changing callback identities must not close the active payment renderer');
 let created;
 const stale=config.createSubscription(null,{subscription:{create:async()=>{created=true;}}});
 nodes(render()).find(n=>n.type==='dialog').props.onCancel();render();
 await assert.rejects(stale);assert.equal(created,undefined,'Closed PayPal dialog reached subscription creation');
 t=render();nodes(t).find(n=>n.type==='button'&&text(n)==='Subscribe').props.onClick();render();await flush();
 await config.createSubscription(null,{subscription:{create:async payload=>{created=payload;return 'subscription';}}});assert.equal(created.plan_id,'plus-month');config.onCancel();render();assert.equal(canceled,1);assert.equal(completed,0);
 t=render();nodes(t).find(n=>n.type==='button'&&text(n)==='Subscribe').props.onClick();render();await flush();await config.onApprove();render();assert.equal(completed,1);h.stop();
 console.log('PASS actual PayPal renderer: stable callbacks, correct product, cancellation and completion return.');
}
async function readinessChecks(){
 const warnings=[],env={PADDLE_ENV:'live',PADDLE_API_KEY:'private-fixture',PADDLE_CLIENT_TOKEN:'public-fixture',PADDLE_WEBHOOK_SECRET:'webhook-fixture'};
 const plan={tier:'plus',interval:'monthly',priceId:'private-price-fixture'};
 let status=403,approved=false,environment='production';
 const {getVerifiedBillingOffers}=load('lib/billing-offers.server.ts',{'./paddle-plans':{getPaddlePlans:()=>[plan]},'./deployment-environment':{getDeploymentEnvironment:()=>environment},'./env':{getEnv:()=>env},'./paypal-billing':{fetchPayPalPlan:async()=>null},'./onboarding-pricing':{matchesOnboardingPrice:()=>false},'./billing-offer-rules':{pricingMarketForCountry:()=> 'ph',matchesPaddleApprovedPrice:()=>approved,paddleProPricing:{ph:{monthly:{label:'2.69'},annual:{label:'19.99'}}},paddlePremiumPricing:{ph:{monthly:{label:'5.99'},annual:{label:'49.99'}}}},'./public-plan-comparison':{plannedProPrices:()=>({monthly:'169',annual:'1259'})}},{console:{warn:(...args)=>warnings.push(args)},fetch:async()=>({ok:status===200,status,json:async()=>({data:{}})}),AbortSignal});
 assert.equal((await getVerifiedBillingOffers('PH')).paddle.monthly,null);assert(warnings.some(x=>x[1].reason==='provider_http_403'));
 status=200;assert.equal((await getVerifiedBillingOffers('PH')).paddle.monthly,null);approved=true;assert.equal((await getVerifiedBillingOffers('PH')).paddle.monthly,plan.priceId);
 environment='staging';assert.equal((await getVerifiedBillingOffers('PH')).paddle.monthly,null);assert(warnings.some(x=>x[1].reason==='environment_mismatch'));
 assert(!JSON.stringify(warnings).includes('private-'));assert(!JSON.stringify(warnings).includes('webhook-fixture'));
 console.log('PASS billing readiness diagnostics: rejected provider/configuration/prices stay unavailable; credentials and provider IDs never logged.');
}

async function planDialogChecks(){
 const h=hooks(), outer={open:false,showModal(){this.open=true;},close(){this.open=false;}};
 const {PlanDialog}=load('components/settings-plan-dialog.tsx',{'react':h.h,'react/jsx-runtime':jsx});
 let dismissed=0;
 const render=suspended=>h.render(()=>PlanDialog({open:true,suspended,title:'Plan',onClose:()=>dismissed++,children:'Checkout'}));
 render(false).props.ref.current=outer;
 const paused=render(true);
 assert(text(paused).includes('Checkout'),'Provider handoff must keep the event listener mounted');
 const resumed=render(false);
 assert(outer.open);
 resumed.props.onCancel({target:{},currentTarget:outer});
 assert.equal(dismissed,0,'Escape inside checkout should not dismiss plan selection');
 resumed.props.onClose?.({target:{},currentTarget:outer});
 assert.equal(dismissed,0,'Nested close events must not tear down checkout');
 resumed.props.onCancel({target:outer,currentTarget:outer});
 assert.equal(dismissed,1);
 h.stop();
 console.log('PASS plan dialog handoff, child dismissal and return.');
}
async function settingsChecks(){
 const page=load('app/settings/page.tsx',{
   'react/jsx-runtime':jsx,'@/components/clover-shell':{CloverShell:'Shell'},'@/components/settings-hub':{SettingsHub:'Hub'},
   '@/lib/page-auth':{getPageSessionContext:async()=>({isGuest:true})},'@/lib/env':{getEnv:()=>({})},
   '@/lib/paddle-billing':{isPaddleCheckoutReady:()=>false},'next/headers':{},'@/lib/starter-data':{},'@/lib/user-context':{},
   '@/lib/workspace-selection':{},'@/lib/prisma':{},'@/lib/user-limits':{},'@/lib/plan-access':{},'@/lib/regional-preferences':{},'@/lib/clover-token-usage':{}
 }).default;
 for(const upgrade of ['pro','premium',undefined]){
   const tree=await page({searchParams:Promise.resolve({upgrade,interval:'monthly'})});
   const hub=tree.props.children.props;
   assert.equal(hub.initialSection,upgrade?'plan':'account');
   assert.equal(hub.mobileSectionOpen,Boolean(upgrade));
   assert.equal(hub.preferredBillingInterval,'monthly');
 }
 for(const [tier,paid,trial,targets] of [
   ['free',false,false,['Pro','Plus']],['pro',false,false,['Pro']],['premium',false,false,[]],
   ['premium',true,false,['Plus','Free']],['pro',false,true,['Pro','Plus','Free']]
 ]){
   const h=hooks(), timers=new Map();
   let reloads=0,verified=false;
   const sessionStorage={getItem:()=>JSON.stringify({workspaceId:'test',institutionId:'test-bank',tier:'pro',returnPath:'/accounts'})};
   const window={location:{search:tier==='free'?'?upgrade=premium':'?upgrade=pro',reload:()=>reloads++},
     addEventListener(){},removeEventListener(){},setInterval(){},clearInterval(){},setTimeout:fn=>{const id=timers.size+1;timers.set(id,fn);return id},clearTimeout:id=>timers.delete(id)};
   const fetch=async url=>({ok:true,json:async()=>url.includes('/offers')?
     {market:'ph',paddle:{annual:'plus'},pro:{paddle:{annual:'pro'},paddlePrices:{annual:'US$49.99'}},paypal:{},prices:{},paddlePrices:{annual:'US$19.99'}}:
     {planTier:verified?'premium':tier,hasPaidSubscription:paid||verified,usage:{budgets:0,goals:0,circles:0},limits:{},trial:{relyingOnTrial:trial}}});
   const {SettingsPlanPanel}=load('components/settings-plan-panel.tsx',{
     react:h.h,'react/jsx-runtime':jsx,'next/dynamic':()=>null,'../../shared/plan-catalog':catalog,
     '../../shared/signup-trial':{},'./signup-trial-summary':{},'./switch-campaign':{},'./plan-card-surface.module.css':styles,
     './settings-plan-dialog':{PlanDialog:'PlanDialog'},'@/lib/public-plan-comparison':{plannedPremiumPrices:()=>({})},
     '@/components/billing-actions':{},'@/components/paypal-subscribe-button':{},'@/components/paddle-checkout-button':{PaddleCheckoutButton:'Paddle'},
     '@/components/plan-feature-item':{},'@/components/posthog-analytics':{capturePostHogClientEvent(){}},
     '@/lib/billing-offer-rules':{paddlePlusPricing:{ph:{currency:'USD'}}},'../../shared/plan-funnel':{planEntryPoint:()=> 'settings',planFunnelProperties:()=>({})}
   },{fetch,window,URLSearchParams,sessionStorage});
   const render=()=>h.render(()=>SettingsPlanPanel({planTier:tier,planLoaded:true,profileCount:1,profileLimit:3,planUsage:{accountCount:0},planLimits:{accountLimit:10},
     billingCustomerId:'qa',paddleCheckoutReady:true,paddleClientToken:'test',billingSubscription:paid?{provider:'paddle',status:'active',providerSubscriptionId:'test'}:null}));
   const switches=tree=>nodes(tree).filter(n=>n.props.className==='settings-plan-switch');
   render();await flush();
   const buttons=switches(render());
   assert.deepEqual(buttons.map(n=>text(n).match(/(Pro|Plus|Free)/)[0]),targets);
   if(tier==='free'){
     assert.equal(nodes(render()).find(n=>n.type==='PlanDialog').props.title,'Switch to Pro','Old bank selection must not override Pro');
     const checkout=nodes(render()).find(n=>n.type==='Paddle');
     assert.equal(checkout.props.displayPrice,'US$49.99');
     checkout.props.onCompleted();render();await flush();
     assert.equal(reloads,0);assert.equal(switches(render()).length,0);
     verified=true;await timers.get(2)();assert.equal(reloads,1);
   }else{
     assert(!nodes(render()).find(n=>n.type==='PlanDialog').props.open,'Bank return must not reopen checkout');
     assert(text(render()).includes('Continue bank linking'));
   }
   h.stop();
 }
 console.log('PASS Settings Free, granted Plus/Pro, paid and trial actions, delayed verified upgrade.');
}

(async()=>{await planDialogChecks();await settingsChecks();await offerChecks();await paddleChecks();await paypalChecks();await nativeChecks();await firstActionHandoffChecks();await readinessChecks();})().catch(e=>{console.error(e);process.exitCode=1;});
