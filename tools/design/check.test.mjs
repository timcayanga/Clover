import {execFileSync,spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const root=fs.mkdtempSync(path.join(os.tmpdir(),"clover-design-"));
try{
  execFileSync("git",["init","-q"],{cwd:root});
  fs.mkdirSync(root+"/tools/design",{recursive:true});
  fs.copyFileSync(new URL("./check.mjs",import.meta.url),root+"/tools/design/check.mjs");
  for(const target of ["mobile","web"]){
    fs.mkdirSync(root+"/"+target);
    const file=target+"/new.tsx", prefix=root+"/tools/design/"+target;
    const check=()=>spawnSync(process.execPath,["tools/design/check.mjs",target],{cwd:root,encoding:"utf8"});
    const reviews=entry=>fs.writeFileSync(prefix+"-reviews.json",JSON.stringify({[file]:entry}));
    fs.writeFileSync(prefix+"-inventory.json","{}");
    fs.writeFileSync(prefix+"-reviews.json","{}");
    assert.equal(check().status,0);
    fs.writeFileSync(root+"/"+file,"<OfflineEditor/>");
    const changed=check();
    assert.equal(changed.status,1);
    const entry={digest:changed.stderr.split(" ")[1],frame:"https://www.figma.com/design/example/?node-id=1-2",check:"fixture"};
    reviews(entry);assert.equal(check().status,1);
    reviews({...entry,matchesDesign:true});assert.equal(check().status,0);
    reviews({...entry,ownerRequest:"test exception"});assert.equal(check().status,0);
    fs.appendFileSync(root+"/"+file,"changed");assert.equal(check().status,1);
    fs.unlinkSync(root+"/"+file);assert.equal(check().status,1);
  }
  console.log("PASS mobile and web reject new, changed, removed and undocumented UI");
}finally{fs.rmSync(root,{recursive:true,force:true});}
