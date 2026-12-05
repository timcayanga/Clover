const destinations = {
  accounts: { label: "Accounts", href: "/accounts", native: "/accounts", icon: "business-outline" },
  transactions: { label: "Transactions", href: "/transactions", native: "/(tabs)/transactions", icon: "swap-horizontal-outline" },
  recurring: { label: "Recurring", href: "/recurring", native: "/recurring", icon: "repeat-outline" },
  investments: { label: "Investments", href: "/investments", native: "/investments", icon: "trending-up-outline" },
  adviser: { label: "Ask Clover", href: "/adviser", native: "/(tabs)/adviser", icon: "chatbubble-ellipses-outline" },
  reports: { label: "Reports", href: "/reports", native: "/reports", icon: "pie-chart-outline" },
  splitBills: { label: "Split Bills", href: "/split-bill", native: "/split-bills", icon: "receipt-outline" },
  circles: { label: "Circles", href: "/circles", native: "/circles", icon: "people-circle-outline" },
  budgeting: { label: "Budgeting", href: "/budgeting", native: "/budgeting", icon: "wallet-outline" },
  goals: { label: "Goals", href: "/goals", native: "/goals", icon: "flag-outline" },
  profile: { label: "Account", href: "/settings?section=account", native: "/(tabs)/account", icon: "person-outline" },
  settings: { label: "Settings", href: "/settings", native: "/settings", icon: "settings-outline" },
  notifications: { label: "Notifications", href: "/notifications", native: "/notifications", icon: "notifications-outline" },
  help: { label: "Help", href: "/help", native: null, icon: "help-circle-outline" },
  more: { label: "More", href: "/more", native: "/(tabs)/more", icon: "ellipsis-horizontal" },
} as const;

function items<const Key extends keyof typeof destinations>(...keys: Key[]) {
  return keys.map((key) => ({ key, ...destinations[key] }));
}

export const quickAccessRows = [
  items("accounts", "transactions", "reports", "adviser"),
  items("recurring", "splitBills", "circles", "more"),
];

export const moreSections = [
  { title: "Manage", items: items("accounts", "transactions", "recurring", "investments") },
  { title: "Understand", items: items("adviser", "reports") },
  { title: "Share", items: items("splitBills", "circles") },
  { title: "Plan", items: items("budgeting", "goals") },
  { title: "Support", items: items("profile", "settings", "notifications", "help") },
];
