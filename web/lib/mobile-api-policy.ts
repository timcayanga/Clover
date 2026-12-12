export function mobileOperation(method: string, segments: string[]) {
  if(method==="POST" && segments.length===3 && segments[0]==="accounts" && segments[2]==="merge")return "account-merge";
  if (segments.join("/") === "home-banners" && method === "GET") return "home-banners";
  if (segments.join("/") === "billing/store/recover" && method === "POST") return "store-recovery";
  if (segments.join("/") === "settings/ai-consent" && ["GET", "POST"].includes(method)) return "settings-ai-consent";
  if (segments.join("/") === "referrals" && ["GET", "POST"].includes(method)) return "referrals";
  if (segments.join("/") === "billing/usage" && method === "GET") return "billing-usage";
  if (segments.join("/") === "billing/store" && ["GET", "POST"].includes(method)) return "store-billing";
  if (segments.join("/") === "settings/preferences" && ["GET", "PATCH"].includes(method)) return "settings-preferences";
  const path = segments.join("/");
  if(method==="GET"&&segments.length===3&&segments[0]==="transactions"&&segments[2]==="related")return "transaction-related";
  if (path === "fx-rate" && method === "GET") return "fx-rate";
  if(path === "reports/workspace" && method === "GET") return "reports-workspace";
  if(path === "reports/recoveries" && ["GET","POST"].includes(method)) return "reports-recoveries";
  if(path === "reports/saved" && ["GET","POST"].includes(method)) return "reports-saved";
  if (path === "finverse/connections" && ["GET", "POST"].includes(method)) return "finverse-connections";
  if (path === "finverse/institutions" && method === "GET") return "finverse-institutions";
  if (["finverse/link", "finverse/sync", "finverse/unlink", "finverse/displayed", "finverse/journey"].includes(path) && method === "POST") return path.replace("/", "-");
  if (path === "circle-invitations" && method === "GET") return "circle-invitations";
  if (segments.length === 2 && segments[0] === "circle-invitations" && ["GET", "POST"].includes(method)) return "circle-invitation";
  if (segments.length === 3 && segments[0] === "circles" && segments[2] === "invitations" && ["GET", "POST"].includes(method)) return "circle-invite";
  if (segments.length === 4 && segments[0] === "circles" && segments[2] === "invitations" && ["PATCH", "DELETE"].includes(method)) return "circle-invite-manage";
  if (path === "settings/wipe-data" && method === "POST") return "settings-wipe-data";
  if (path === "settings/delete-account" && ["GET", "POST"].includes(method)) return "settings-delete-account";
  if (path === "settings/data" && ["GET", "DELETE"].includes(method)) return "settings-data";
  if (method === "POST" && path === "offline/allowance") return "offline-allowance";
  if (method === "POST" && path === "offline/sync") return "offline-sync";
  if (["settings/export/transactions", "settings/export/account-balances"].includes(path) && method === "GET") return "settings-export";
  if (path === "settings/profiles" && ["GET", "POST"].includes(method)) return "settings-profiles";
  if (segments.length === 3 && segments[0] === "settings" && segments[1] === "profiles" && ["PATCH", "DELETE"].includes(method)) return "settings-profile";
  if (path === "settings/categories" && ["GET", "POST", "PATCH", "DELETE"].includes(method)) return "settings-categories";
  if (path === "activation" && ["GET", "POST"].includes(method)) return "activation";
  if (path === "missions" && ["GET", "POST"].includes(method)) return "missions";
  if (path === "onboarding" && method === "POST") return "onboarding";
  if (path === "settings/account" && ["GET", "PATCH"].includes(method)) return "settings-account";
  if (path === "settings/regional" && ["GET", "PATCH"].includes(method)) return "settings-regional";
  if (path === "split-bill-receipts/preview" && method === "POST") return "split-receipt-preview";
  if (["investments", "investment-quote", "market-history", "market-news", "together-options", "reports"].includes(path) && method === "GET") return path;
  if (segments.length === 3 && segments[0] === "investment-positions" && segments[2] === "history" && method === "GET") return "investment-position-history";
  if (segments.length === 2 && segments[0] === "investment-holdings" && method === "DELETE") return "investment-holding-delete";
  if (path === "investment-positions" && method === "GET") return "investment-positions";
  if (segments.length === 3 && segments[0] === "accounts" && segments[2] === "positions" && method === "POST") return "investment-position-save";
  if (segments.length === 3 && segments[0] === "accounts" && segments[2] === "trades" && ["GET","POST","DELETE"].includes(method)) return "investment-trades";
  if (segments.length === 3 && segments[0] === "accounts" && segments[2] === "history" && method === "GET") return "account-history";
  if (segments.length === 3 && segments[0] === "accounts" && segments[2] === "purchases" && method === "POST") return "investment-purchase-create";
  if (segments.length === 4 && segments[0] === "accounts" && segments[2] === "purchases" && method === "DELETE") return "investment-purchase-delete";
  if (segments.length === 2 && segments[0] === "accounts" && ["GET", "PATCH", "DELETE"].includes(method)) return "account";
  if (path === "recurring" && method === "POST") return "recurring-create";
  if (path === "recurring-suggestions/dismiss" && method === "POST") return "recurring-dismiss";
  if (segments.length === 2 && segments[0] === "recurring" && ["PATCH", "DELETE"].includes(method)) return "recurring-edit";
  if (segments.length === 3 && segments[0] === "recurring" && segments[2] === "completion" && method === "PATCH") return "recurring-completion";
  if (path === "adviser/attachments" && method === "POST") return "adviser-attachments";
  if (["transactions/review", "transactions/bulk-delete"].includes(path) && method === "POST") return path === "transactions/review" ? "transaction-review" : "transaction-bulk-delete";
  if (path === "transactions/batch") return method === "POST" ? "transaction-batch" : null;
  if (path === "transaction-category-suggestions" && method === "POST") return "transaction-category-suggestions";
  if (path === "adviser/entries" && ["GET", "POST"].includes(method)) return "adviser-entries";
  if (path === "adviser/conversations" && ["GET", "POST"].includes(method)) return "adviser-conversations";
  if (path === "adviser/chat" && method === "POST") return "adviser-chat";
  if (segments.length === 3 && segments[0] === "circles" && segments[2] === "archive" && method === "POST") return "circle-archive";
  if (segments.length === 3 && segments[0] === "circles" && segments[2] === "resources" && method === "POST") return "circle-resource";
  if (path === "circles" && ["GET", "POST"].includes(method)) return "circles";
  if (segments.length === 2 && segments[0] === "circles" && ["GET", "PATCH"].includes(method)) return "circle";
  if (segments.length === 2 && segments[0] === "split-bill-payment-profiles" && method === "PATCH") return "payment-profile-edit";
  if (segments.length === 2 && segments[0] === "split-bill-payment-profiles" && method === "DELETE") return "payment-profile-delete";
  if (segments.length===3 && segments[0]==="split-bills" && segments[2]==="payment-requests" && method==="GET") return "payment-requests";
  if (segments.length === 3 && segments[0] === "split-bills" && ["payment-requests", "transfer-settlements", "preview", "resolution"].includes(segments[2]) && method === "POST") return segments[2];
  if (segments.length === 2 && segments[0] === "split-bill-people" && method === "PATCH") return "split-person-edit";
  if(path==="split-bill-people"&&method==="POST")return "split-person-create";
  if(path==="split-bill-payment-profiles"&&method==="POST")return "split-payment-create";
  if (segments.length === 3 && segments[0] === "split-bill-groups" && segments[2] === "payment-requests" && ["GET", "POST"].includes(method)) return "group-payment-requests";
  if (path === "split-bill-groups" && method === "POST") return "split-group-create";
  if (segments.length === 2 && segments[0] === "split-bill-groups" && ["PATCH","DELETE"].includes(method)) return "split-group-edit";
  if (path === "split-bills" && ["GET", "POST"].includes(method)) return "split-bills";
  if (segments.length === 2 && segments[0] === "split-bills" && ["GET", "PATCH", "DELETE"].includes(method)) return "split-bill";
  if (path === "budgets" && ["GET", "POST"].includes(method)) return "budgets";
  if (path === "budgets/options") return method === "GET" ? "budget-options" : null;
  if (segments.length === 2 && segments[0] === "budgets" && ["GET", "PATCH", "DELETE"].includes(method)) return "budget";
  if (path === "goals" && ["GET", "POST", "DELETE"].includes(method)) return "goals";
  if (path === "notifications" && ["GET", "PATCH"].includes(method)) return "notifications";
  if (method === "POST" && path === "transactions") return "transaction-create";
  if (method === "POST" && path === "accounts") return "account-create";
  if (
    method === "GET" &&
    ["bootstrap", "transactions", "accounts", "imports", "options", "home", "recurring"].includes(path)
  )
    return path;
  if (
    segments.length === 2 &&
    segments[0] === "transactions" &&
    ["GET", "PATCH", "DELETE"].includes(method)
  )
    return "transaction";
  if (segments.length === 3 && segments[0] === "uploads" && ["start", "part", "complete", "cancel"].includes(segments[2]) && method === "POST") return "native-upload";
  if (segments.length === 3 && segments[0] === "imports") {
    if (["GET", "PATCH", "POST"].includes(method) && segments[2] === "receipt-draft") return "import-receipt-draft";
    if (method === "GET" && segments[2] === "review") return "import-review";
    if (method === "POST" && segments[2] === "confirm") return "import-confirm";
    if (method === "GET" && segments[2] === "status") return "import-status";
    if (method === "POST" && segments[2] === "process") return "import-process";
    if (method === "POST" && segments[2] === "control") return "import-control";
    if (method === "POST" && segments[2] === "resume") return "import-resume";
  }
  return null;
}

export const mobileResponseHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Authorization",
  "X-Content-Type-Options": "nosniff",
};

// Call only on cryptographically verified Clerk claims. Pending-factor tokens
// are not an authenticated application session.
export function mobileSessionUser(claims: {
  sub?: unknown;
  sid?: unknown;
  sts?: unknown;
}) {
  if (
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.sid !== "string" ||
    !claims.sid
  )
    return null;
  if (claims.sts !== undefined && claims.sts !== "active") return null;
  return claims.sub;
}
