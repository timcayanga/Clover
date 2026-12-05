export const NAVIGATION_ICON_ASSET_ROOT = "/assets/3d%20icons/navigation/freestanding-v1";

export const NAVIGATION_ICON_SOURCE_FILES = {
  home: "freestanding/home.png",
  accounts: "freestanding/accounts.png",
  investments: "freestanding/investments.png",
  splitBills: "freestanding/splitBills.png",
  circles: "freestanding/circles.png",
  transactions: "freestanding/transactions.png",
  recurring: "freestanding/recurring.png",
  reports: "freestanding/reports.png",
  adviser: "../mascots/velvet-compact.png",
  budgeting: "freestanding/budgeting.png",
  goals: "freestanding/goals.png",
  plan: "freestanding/plan.png",
  more: "freestanding/more.png",
  notifications: "freestanding/notifications.png",
  settings: "freestanding/settings.png",
  help: "freestanding/help.png",
  search: "freestanding/search.png",
  profile: "freestanding/profile.png",
  signOut: "freestanding/signOut.png",
  profiles: "freestanding/profiles.png",
  display: "freestanding/display.png",
  data: "freestanding/data.png",
  review: "freestanding/review.png",
  categories: "freestanding/categories.png",
  security: "freestanding/security.png",
  region: "freestanding/region.png",
} as const;

export type NavigationIconName = keyof typeof NAVIGATION_ICON_SOURCE_FILES;

export const getNavigationIconSrc = (name: NavigationIconName) =>
  `${NAVIGATION_ICON_ASSET_ROOT}/${name === "adviser" ? "adviser-velvet-v3" : name}.webp`;

// These are visible in the primary desktop or mobile navigation on first paint.
export const CRITICAL_NAVIGATION_ICON_NAMES: NavigationIconName[] = [
  "home",
  "adviser",
  "accounts",
  "transactions",
  "recurring",
  "circles",
  "splitBills",
  "budgeting",
  "goals",
  "investments",
  "more",
  "profile",
  "notifications",
  "help",
];
