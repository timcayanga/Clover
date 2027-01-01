const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const resetHelpers={}, authHelpers={};
vm.runInNewContext(compile('shared/auth-reset-recovery.ts'),{exports:resetHelpers,Date,Math,Map,Error});
vm.runInNewContext(compile('shared/auth-failure.ts'),{exports:authHelpers});
let clock=1_000_000,index=0,tick=()=>{},calls=0,resends=0,mode='ok';
const states=[],events=[],output={};
const recovery=resetHelpers.createAuthResetRecovery(()=>clock);
const clerk={id:undefined,supportedFirstFactors:[{strategy:'reset_password_email_code',emailAddressId:'verified-address-reference'}],
 create:async()=>{calls++;clerk.id='reset-a';return {};},
 prepareFirstFactor:async()=>{resends++;if(mode==='429')throw {status:429,retryAfter:120,errors:[{code:'too_many_requests'}]};if(mode==='504')throw {status:504,clerkTraceId:'550e8400-e29b-41d4-a716-446655440000'};return {};},
 attemptFirstFactor:async()=>({status:'needs_new_password'}),
};
vm.runInNewContext(compile('web/components/clerk-auth-screen.tsx')+'\nexports.Inner=ClerkAuthScreenInner;',{
 exports:output,Date,Math,Error,setInterval:fn=>{tick=fn;return 1;},clearInterval(){},
 require:name=>{
  if(name==='react')return {useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v;}];},useRef:value=>{const i=index++;return states[i]??={current:value};},useMemo:fn=>fn(),useEffect(){}};
  if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'Fragment'};
  if(name==='next/navigation')return {useRouter:()=>({replace(){}})};
  if(name==='@clerk/nextjs')return {useAuth:()=>({isLoaded:true,isSignedIn:false}),useSignIn:()=>({isLoaded:true,signIn:clerk}),useSignUp:()=>({isLoaded:true,signUp:{}})};
  if(name.includes('auth-reset-recovery'))return {...resetHelpers,authResetRecovery:()=>recovery};
  if(name.includes('auth-failure'))return authHelpers;
  if(name.includes('use-social-providers'))return {useSocialProviders:()=>[]};
  if(name.includes('posthog-analytics'))return {capturePostHogClientEvent:(event,properties)=>events.push({event,...properties}),clearPendingSignIn(){},trackSignInStep(){}};
  return {};
 }
});
function nodes(){index=0;const all=[];function visit(v){if(Array.isArray(v))return v.forEach(visit);if(!v||typeof v!=='object')return;all.push(v);visit(v.props?.children);}visit(output.Inner({mode:'sign-in',completeRedirectUrl:'/home'}));return all;}
function text(v){return typeof v==='string'?v:Array.isArray(v)?v.map(text).join(''):v?.props?text(v.props.children):'';}
const button=label=>{const n=nodes().find(v=>v.type==='button'&&text(v)===label);assert(n,`Missing ${label}`);return n;};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const submit=()=>nodes().find(v=>v.type==='form').props.onSubmit({preventDefault(){}});
(async()=>{
 await button('Forgot password?').props.onClick();await settle();
 nodes().find(v=>v.type==='input'&&v.props.type==='email').props.onChange({target:{value:'private@example.test'}});
 const first=submit();submit();await first;await settle();
 assert.equal(calls,1,'Rapid submit cannot send twice');
 assert.equal(button('Resend code in 30s').props.disabled,true);
 clock+=30_001;mode='429';
 // The request guard is authoritative even if the displayed timer has not rerendered.
 await button('Resend code in 30s').props.onClick();await settle();
 assert.equal(resends,1);
 assert.equal(button('Resend code in 120s').props.disabled,true);
 await button('Resend code in 120s').props.onClick();await settle();
 assert.equal(resends,1,'Stale handler cannot bypass provider waiting period');
 await button('Back to sign in').props.onClick();await settle();
 await button('Forgot password?').props.onClick();await settle();
 await submit();
 assert.equal(resends,1,'Navigating through login cannot bypass a wait');
 assert(nodes().some(v=>v.type==='input'&&v.props.autoComplete==='one-time-code'));
 clock+=120_001;mode='504';await button('Resend code in 120s').props.onClick();await settle();
 assert.equal(resends,2);
 assert(events.some(v=>v.stage==='reset_send_failed'&&v.status===504&&v.auth_request_id==='550e8400-e29b-41d4-a716-446655440000'),'Provider trace reaches the web failure event');
 assert(nodes().some(v=>v.type==='input'&&v.props.autoComplete==='one-time-code'),'Keep code entry after uncertain resend');
 nodes().find(v=>v.type==='input'&&v.props.autoComplete==='one-time-code').props.onChange({target:{value:'123456'}});
 await submit();
 assert(nodes().some(v=>v.type==='input'&&v.props.autoComplete==='new-password'));
 assert.equal(calls,1,'Reuse the prepared reset attempt');
 assert(events.some(v=>v.stage==='reset_send_failed'&&v.status===429));
 assert(events.some(v=>v.stage==='reset_code_verified'));
 assert.doesNotMatch(JSON.stringify(events),/private|example|123456|reset-a/);
 console.log('PASS actual web reset form: duplicate/stale submit, 429 wait, navigation, prepared attempt reuse, 504 late code, safe diagnostics');
})().catch(e=>{console.error(e);process.exitCode=1;});
