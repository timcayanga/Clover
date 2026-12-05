import assert from "node:assert/strict";
import { hasQaUploadAllowance, previewsPerMinute, uploadSessionsPerDay, qaTokens } from "../lib/qa-upload-policy";

const original = {...process.env};
try {
  for (const env of ["preview","production"]) {
    Object.assign(process.env,{VERCEL_ENV:env,VERCEL_GIT_COMMIT_REF:"staging",CLOVER_DEPLOYMENT_ENVIRONMENT:env==="preview"?"staging":"production"});
    for (const subject of ["isolated-qa","local-admin","qa@example.com","user_unknown",""]) {
      assert.equal(hasQaUploadAllowance(subject),false);
      assert.equal(uploadSessionsPerDay(subject),100);
      assert.equal(previewsPerMinute(subject),12);
    }
  }
  delete process.env.VERCEL_ENV;
  Object.assign(process.env,{NODE_ENV:"test"});
  assert.equal(uploadSessionsPerDay("isolated-qa"),1000);
  assert.equal(previewsPerMinute("isolated-qa"),30);
  assert.equal(hasQaUploadAllowance(undefined),false);
  assert.ok(qaTokens.monthly > qaTokens.rolling24h && Number.isFinite(qaTokens.monthly));
} finally {
  process.env=original;
}
