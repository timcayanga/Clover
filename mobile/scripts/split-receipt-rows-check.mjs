// Exercise the actual row components with host elements in place of native views.
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import {renderToStaticMarkup as render} from "react-dom/server";
const h=React.createElement;
const session={profileId:"a",offlineStatus:{online:true},receipts:{percent:()=>100},pendingBills:[]};
const box=({children})=>h("div",null,children);
const deps={
 react:React,"react/jsx-runtime":jsx,
 "react-native":{View:box,Pressable:box,ActivityIndicator:box},
 "react-native-safe-area-context":{useSafeAreaInsets:()=>({bottom:0})},
 "@clerk/expo":{useUser:()=>({})},
 "./app-text":{Text:box},"./person-avatar":{PersonAvatar:({name})=>name},
 "./session":{useSession:()=>session},"./adaptive-modal":{},"./inline-detail-row":{},
 "./plan-ui":{},"./offline/split-receipts":{issue:()=>"",needsApproval:()=>false},
 "./ui":{Body:box,CategoryMark:({name})=>name,money:v=>v,useTheme:()=>({colors:{}})},
 "../../shared/split-bill-experience":{suggestBillCategory:()=>({name:"Dining"})},
};
function load(file){
 const exports={};
 const code=ts.transpileModule(fs.readFileSync(new URL("../src/"+file+".tsx",import.meta.url),"utf8"),
   {compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 Function("exports","require",code)(exports,k=>{assert(k in deps,k);return deps[k]});
 return exports;
}
deps["./split-bill-row"]=load("split-bill-row");
const {BillRows,ReceiptSyncProgress}=load("pending-split-bills");
const row={file:{workspaceId:"a",id:"1"},groupId:"g",participants:[{name:"Sam"}],evidence:null,
 fields:{title:"Cafe",date:"2026-11-19",currency:"PHP",total:"88.00",items:[]}};
session.pendingBills=[row,{...row,file:{workspaceId:"other",id:"2"},fields:{...row.fields,title:"Private"}}];
const expected=render(h(deps["./split-bill-row"].SplitBillRow,{demo:false,people:[],bill:{
 title:"Cafe",billDate:row.fields.date,currency:"PHP",total:"88.00",participants:[{id:"1",name:"Sam"}]}}));
for(const scope of [{},{groupId:"g"},{groupId:"g",person:"Sam"}]){
 const html=render(h(BillRows,{...scope,people:[],saved:[{date:"2026-11-20",node:"Yesterday"},{date:"2026-11-18",node:"Earlier"}]}));
 assert.equal(html,"<div>Yesterday"+expected+"Earlier</div>");
}
assert.equal(render(h(BillRows,{people:[],saved:[],groupId:"other"})),"");
assert.equal(render(h(ReceiptSyncProgress)),"");
row.posting=true;
assert.equal(render(h(ReceiptSyncProgress)),"");
console.log("PASS same bill row across scopes, date ordering, workspace isolation and no foreground bar during sync/save");
