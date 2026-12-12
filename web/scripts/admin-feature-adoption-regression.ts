import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FEATURE_FUNNEL_DEFINITIONS } from "../lib/feature-adoption";

const readSource = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const expectedFeatures = [
  "Authentication",
  "Onboarding",
  "Home",
  "Accounts",
  "Transactions",
  "Imports",
  "Review Queue",
  "Recurring",
  "Ask Clover",
  "Reports",
  "Split Bills",
  "Circles",
  "Budgeting",
  "Goals",
  "Investments",
  "Notifications",
  "Settings",
  "Help and Support",
  "Categories and Rules",
  "Profiles and Workspaces",
  "Billing and Plans",
];

assert.deepEqual(FEATURE_FUNNEL_DEFINITIONS.map((feature) => feature.label), expectedFeatures);
assert.ok(FEATURE_FUNNEL_DEFINITIONS.every((feature) => feature.steps.length >= 2));
assert.ok(FEATURE_FUNNEL_DEFINITIONS.some((feature) => feature.key === "recurring" && feature.steps.length >= 4));

const querySource = readSource("lib/posthog-query.ts");
assert.match(querySource, /getPostHogFeatureFunnels/);
assert.match(querySource, /buildFeatureFunnelQuery/);
const sequenceSource = readSource("lib/feature-funnel-query.ts");
assert.match(sequenceSource, /FEATURE_FUNNEL_WINDOW_DAYS = 7/);
assert.match(sequenceSource, /windowFunnel/);
assert.match(sequenceSource, /GROUP BY e.person_id/);
assert.match(sequenceSource, /environment_accounts/);
assert.match(sequenceSource, /toUnixTimestamp64Milli/);
assert.match(sequenceSource, /screen_viewed/);

const commandCenterSource = readSource("components/admin-command-center.tsx");
assert.match(commandCenterSource, /className="admin-feature-line"/);
assert.match(commandCenterSource, /className="admin-feature-line__chart"/);
assert.match(commandCenterSource, /ordered event steps within 7 days/);
assert.match(commandCenterSource, /database adoption shown separately/);
assert.match(commandCenterSource, /name="adoptionFrom"/);
assert.match(commandCenterSource, /name="adoptionTo"/);
assert.match(commandCenterSource, /type="date"/);
assert.match(commandCenterSource, /point\.rate/);

console.log("Admin feature adoption regression passed.");
