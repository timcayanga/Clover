import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const onboardingForm = readFileSync(resolve(process.cwd(), "components/onboarding-form.tsx"), "utf8");
const onboardingRoute = readFileSync(resolve(process.cwd(), "app/api/onboarding/route.ts"), "utf8");
const onboardingPage = readFileSync(resolve(process.cwd(), "app/onboarding/page.tsx"), "utf8");
const continuePage = readFileSync(resolve(process.cwd(), "app/continue/page.tsx"), "utf8");
const packageSource = readFileSync(resolve(process.cwd(), "package.json"), "utf8");
const prismaConfig = readFileSync(resolve(process.cwd(), "prisma.config.ts"), "utf8");
const categoryMetadataMigration = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/20260816050000_category_system_metadata/migration.sql",
  ),
  "utf8",
);

const uploadOpenHandler = onboardingForm.slice(
  onboardingForm.indexOf("const openImportFiles"),
  onboardingForm.indexOf("const handleFilePickerChange"),
);

assert.doesNotMatch(
  uploadOpenHandler,
  /persistOnboarding/u,
  "Opening or cancelling an import must not complete onboarding",
);
assert.match(
  onboardingForm,
  /if \(summary\.optimistic\) \{[\s\S]*?return;[\s\S]*?await persistOnboarding\("import"\)/u,
  "A completed, non-optimistic import must finish onboarding",
);
assert.match(onboardingForm, /capture="environment"/u, "Mobile onboarding must offer the rear camera");
const sourceButtons = readFileSync(resolve(process.cwd(), "components/upload-source-buttons.tsx"), "utf8");
assert.match(onboardingForm, /<UploadSourceButtons/u, "Onboarding must use the shared upload choices");
for (const label of ["Photo library", "Take photo", "Choose files"]) assert.ok(sourceButtons.includes(label));
assert.match(onboardingForm, /useState<"connect" \| "upload" \| "manual">\(upgradeForPro \? "connect" : "upload"\)/u, "Free upload must be the initial method unless the user requests an upgrade");
assert.match(onboardingForm, /\['connect','upload'\]/u, "Bank and upload must be the two primary first actions");
assert.match(onboardingForm, /Add a transaction manually/u, "Manual entry remains available");
assert.match(onboardingForm, /onboardingCanConnect\(planTier\)/u, "Free bank entry must offer an upgrade before account linking");
assert.match(onboardingForm, /onboarding=\$\{method\}/u, "Account handoff must retain the selected entry method");
assert.doesNotMatch(onboardingForm, /show you the magic behind the import/u, "Onboarding upload copy must stay concrete and concise");
assert.doesNotMatch(onboardingForm, /Set a goal/u, "Onboarding must not include goal setup");
assert.doesNotMatch(
  onboardingRoute,
  /planTier:\s*"free"/u,
  "Completing onboarding must not overwrite a paid or admin-assigned plan",
);
assert.match(onboardingRoute, /assertTrustedRequestOrigin/u, "Onboarding completion must reject untrusted origins");
assert.match(onboardingRoute, /requireAuth/u, "Onboarding completion must require authentication");
assert.match(onboardingPage, /hasCompletedOnboarding/u, "Completed users must skip onboarding");
assert.match(continuePage, /hasCompletedOnboarding/u, "Post-auth routing must resolve onboarding status directly");
assert.match(continuePage, /redirect\(hasCompletedOnboarding\(user\) \? "\/home" : "\/onboarding"\)/u);
assert.match(
  onboardingForm,
  /if \(isCompleting\) \{[\s\S]*?<CloverRouteLoadingScreen label="Clover" viewport/u,
  "Completed onboarding must use the shared full-viewport Clover splash",
);
assert.match(
  categoryMetadataMigration,
  /ADD COLUMN IF NOT EXISTS "isSystem" BOOLEAN NOT NULL DEFAULT true/u,
  "Workspace bootstrap category metadata must be represented in migration history",
);
assert.match(
  categoryMetadataMigration,
  /ADD COLUMN IF NOT EXISTS "isArchived" BOOLEAN NOT NULL DEFAULT false/u,
  "Category archive metadata must be represented in migration history",
);
assert.match(
  packageSource,
  /check-environment-isolation\.ts && tsx scripts\/apply-migrations\.ts/u,
  "Vercel builds must apply migrations only after the environment isolation guard passes",
);
assert.match(
  prismaConfig,
  /process\.env\.DIRECT_URL \?\? process\.env\.DATABASE_URL/u,
  "Prisma migrations must prefer the direct database connection over the transaction pooler",
);

console.log("Onboarding regression checks passed.");
