import { createHash } from "node:crypto";

// Only immutable subjects from the designated QA roster qualify. Never grant
// by email, domain, analytics audience, request headers or a client flag.
const staging = new Set<string>([
  "245d46668406795df47de8738ed0a2bc71fef82c3c019ade7402ba46cbd324be",
  "3d5e1065f9f3be67cfbe8afa3ada8c670e794005ad610532e6c76506a71e6978",
  "e0a1d6eab97f916b4e7fab16270b1a1879169aced4d700e9de97722da2c90ad6"
]);
const production = new Set<string>([
  "8c7879dc63da96bffd54863c9e1ec1be2b85d95c8b40de6685e97240e5570f5a",
  "f08ddd99939412fdbdf3989a05e96339ebbaaeb1289e6b7107eea7868ec9093e",
  "adda184eebebc9184a994df9e2f9f1d2b7d30289456c650d34e57af0565760ac"
]);

export function hasQaUploadAllowance(subject?: string | null) {
  if (!subject) return false;
  if (process.env.NODE_ENV === "test" && !process.env.VERCEL_ENV && subject === "isolated-qa") return true;
  const deployment = process.env.CLOVER_DEPLOYMENT_ENVIRONMENT;
  const roster = deployment === "production" && process.env.VERCEL_ENV === "production" ? production
    : deployment === "staging" && process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_REF === "staging" ? staging
    : null;
  return roster?.has(createHash("sha256").update(subject).digest("hex")) ?? false;
}

export const uploadSessionsPerDay = (subject: string) => hasQaUploadAllowance(subject) ? 1000 : 100;
export const previewsPerMinute = (subject?: string | null) => hasQaUploadAllowance(subject) ? 30 : 12;
export const qaTokens = { monthly: 10_000_000, rolling24h: 1_500_000 };
