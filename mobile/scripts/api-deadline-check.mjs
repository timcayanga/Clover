import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
const compile=file=>ts.transpileModule(fs.readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const deadlines=[];
const lifecycle={};vm.runInNewContext(compile('../src/request-lifecycle.ts'),{exports:lifecycle,AbortController,Promise,Error,setTimeout:(fn,ms)=>{deadlines.push(ms);return setTimeout(fn,Math.min(ms,15))},clearTimeout});
const upload={};vm.runInNewContext(compile('../../shared/native-upload.ts'),{exports:upload});
const events=[],api={};let fetchImpl;
class ReceiptXHR {
 upload={}; headers={};
 open(method,url){this.method=method; this.url=url;}
 setRequestHeader(k,v){this.headers[k]=v;}
 send(body){
   assert.equal(this.headers.authorization,"Bearer synthetic");
   assert.equal(body.get("file"),"fixture");
   this.upload.onprogress({loaded:1,total:4,lengthComputable:true});
   this.upload.onload();
   this.status=200; this.responseText='{"preview":{}}';
   this.onload(); this.onloadend();
 }
}
vm.runInNewContext(compile('../src/api.ts'),{exports:api,URL,Headers,FormData,Response,XMLHttpRequest:ReceiptXHR,AbortController,Date,Error,fetch:(...args)=>fetchImpl(...args),require:name=>{
 if(name==='./request-lifecycle')return lifecycle;
 if(name==='../../shared/native-upload')return upload;
 if(name==='./api-base')return {apiBase:()=> 'https://fixture.invalid'};
 if(name==='../../shared/split-bill-read')return {splitBillReadErrorCode:()=>undefined};
 if(name==='../../shared/analytics')return {newTelemetryId:()=>String(Math.random()),getTelemetryHeaders:()=>({}),requestTelemetry:path=>({operation:path.startsWith('uploads/')?'POST /uploads/:id/complete':path.startsWith('transactions')?'GET /transactions':'GET /bootstrap'}),telemetry:(event,p)=>events.push({event,...p}),beginTelemetry:()=>{let done=false;return(outcome,p)=>{if(done)return;done=true;events.push({event:outcome,...p})}}};
 throw Error(name);
}});
fetchImpl=async()=>({ok:true,status:200,json:async()=>({})});
for (const [suffix, expected] of [['',315000],['&uploadId=fixture',315000],['&action=part&uploadId=fixture',120000]]) {
 await api.apiRequest('synthetic','split-bill-receipts/preview?workspaceId=fixture'+suffix,{method:'POST'});
 assert.equal(deadlines.at(-1),expected);
}
const form = new FormData(); form.append("file","fixture");
const percentages=[];
const preview=await api.apiRequest("synthetic","split-bill-receipts/preview?workspaceId=qa",{
 method:"POST",body:form,onUploadProgress:fraction=>percentages.push(fraction),
});
assert.ok(preview.preview);
assert.deepEqual(percentages,[0.25,1]);
const tick=()=>new Promise(r=>setImmediate(r));
fetchImpl=()=>new Promise(()=>{});await assert.rejects(api.apiRequest('synthetic','bootstrap'),api.NetworkError);assert.equal(events.at(-1).reason,'timeout');
let resolveBody;fetchImpl=async()=>({ok:true,status:200,json:()=>new Promise(r=>resolveBody=r)});
const before=events.length;await assert.rejects(api.apiRequest('synthetic','bootstrap'),api.NetworkError);resolveBody({profiles:[]});await tick();assert.equal(events.length,before+1,'Late body cannot publish data_ready or successful completion');
const c=new AbortController();fetchImpl=()=>new Promise(()=>{});const canceled=api.apiRequest('synthetic','bootstrap',{signal:c.signal});c.abort(new lifecycle.RequestCancelledError('app_background'));await assert.rejects(canceled,lifecycle.RequestCancelledError);assert.equal(events.at(-1).event,'canceled');assert.equal(events.at(-1).reason,'app_background');
fetchImpl=async()=>({ok:false,status:401,json:async()=>({error:'expired'})});await assert.rejects(api.apiRequest('synthetic','bootstrap'),e=>e instanceof api.ApiError&&e.status===401);
fetchImpl=async()=>({ok:true,status:200,json:async()=>({profiles:[]})});assert.equal((await api.apiRequest('synthetic','bootstrap')).profiles.length,0);assert.equal(events.at(-1).event,'data_ready');
for(const [code, reason] of [['IMPORT_PASSWORD_REQUIRED','password_required'],['I-109','source_review_required'],['customer-private-text','unclassified']]){
 fetchImpl=async()=>({ok:false,status:422,json:async()=>({error:'private error detail',code})});
 await assert.rejects(api.apiRequest('synthetic','uploads/fixture/complete',{method:'POST'}),e=>e instanceof api.ApiError&&e.status===422);
 const outcome=events.at(-1);
 assert.equal(outcome.status,422);
 if(code==='IMPORT_PASSWORD_REQUIRED'){
   assert.equal(outcome.event,'input_required');
   assert.equal(outcome.reason,reason);
   assert.equal(outcome.upload_rejection,undefined);
 }else{
   assert.equal(outcome.event,'failed');
   assert.equal(outcome.upload_rejection,reason);
 }
}
assert.doesNotMatch(JSON.stringify(events),/customer-private-text|private error detail/);
fetchImpl=async()=>({ok:true,status:200,headers:new Headers({"Server-Timing":"tx_scope;dur=2.3, tx_query;dur=4.1, tx_rows;dur=1.0, tx_projection;dur=0.2, tx_private;dur=999"}),json:async()=>({transactions:[]})});
await api.apiRequest('synthetic','transactions?workspaceId=fixture');
const timings=events.at(-2);
assert.equal(timings.server_scope_ms,2.3);
assert.equal(timings.server_query_ms,4.1);
assert.equal(timings.server_rows_ms,1);
assert.equal(timings.server_projection_ms,0.2);
assert.equal(timings.server_private_ms,undefined);
console.log('PASS actual API transport: hung native fetch/body settle, cancellation distinct, late results emit no success, 401 preserved and later requests recover');
