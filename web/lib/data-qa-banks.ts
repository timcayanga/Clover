const normalizeKey = (value: string) =>
  value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const DATE_LIKE_STAMP_PATTERN =
  /(?:\b\d{4}[-/]\d{2}[-/]\d{2}\b|\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b|\b\d{1,2}[.]\d{1,2}[.]\d{2,4}\b|\b\d{1,2}[:.]\d{2}[:.]\d{2}\b)/i;

export const isLikelyDateLikeBankLabel = (value?: string | null) => {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) {
    return false;
  }

  const hasLetters = /[a-z]/i.test(trimmed);
  if (!hasLetters && DATE_LIKE_STAMP_PATTERN.test(trimmed)) {
    return true;
  }

  if (/\b(downloaded|generated|printed|statement\s+date|run\s*date|rundate|as\s+of|created\s+on|downloaded\s+on)\b/i.test(trimmed) && DATE_LIKE_STAMP_PATTERN.test(trimmed)) {
    return true;
  }

  return false;
};

export const sanitizeBankNameLabel = (value?: string | null) => {
  const trimmed = String(value ?? "").trim();
  if (
    !trimmed ||
    isLikelyDateLikeBankLabel(trimmed) ||
    /\.pdf|\.csv|\.xlsx|\.xls|unlocked|compressor|msoa|cert/i.test(trimmed)
  ) {
    return null;
  }

  return trimmed.replace(/\s+/g, " ");
};

export const BANK_PRIORITY = [
  "BPI",
  "GCash",
  "RCBC",
  "UnionBank",
  "BDO",
  "Metrobank",
  "PNB",
  "Maya",
  "CIMB",
  "GoTyme",
  "Security Bank",
  "Maribank",
  "AUB",
  "Landbank",
  "EastWest Bank",
  "UCPB",
  "Chinabank",
  "PSBank",
  "Maybank",
  "ShopeePay",
  "GrabPay",
  "Citibank",
  "HSBC",
  "PDAX",
  "Wise",
  "Alipay",
  "AllBank",
  "Bank of China",
  "Bank of Commerce",
  "Bank of America",
  "Cebuana Lhuillier",
  "Bayad Center",
  "Coins.ph",
  "JP Morgan Chase",
  "Paymongo",
  "Standard Chartered",
  "Tonik Bank",
  "True Money",
  "UNO Bank",
  "Development Bank of the Philippines",
  "Cliqq",
  "OwnBank",
  "PayPal",
  "Tala Wallet",
  "Dragonpay",
  "Lazada Wallet",
  "PBCom",
  "Philtrust",
  "MUFG",
  "Philippine Veterans Bank",
  "CTBC",
  "Mizuho",
  "Deutsche Bank",
  "Sumitomo Mitsui",
  "Australia and New Zealand Bank",
  "ING Bank",
  "Keb Hana",
  "ICBC",
  "Bangkok Bank",
  "Industrial Bank of Korea",
  "Mega International Commercial Bank",
  "Shinhan Bank",
  "Chang Hwa Commercial Bank",
  "Cathay United Bank",
  "Hua Nan Bank",
  "United Overseas Bank",
  "First Commercial Bank",
  "Al-Amanah Islamic Bank",
  "Sterling Bank of Asia",
] as const;

const BANK_ALIAS_MAP = new Map<string, string>(
  [
    ["bankofthephilippineislands", "BPI"],
    ["bpi", "BPI"],
    ["rizal commercial banking corporation", "RCBC"],
    ["rcbc", "RCBC"],
    ["banco de oro", "BDO"],
    ["bandodeoro", "BDO"],
    ["bdo", "BDO"],
    ["metropolitanbank", "Metrobank"],
    ["metrobank", "Metrobank"],
    ["unioinbank", "UnionBank"],
    ["union bank", "UnionBank"],
    ["unionbank", "UnionBank"],
    ["land bank", "Landbank"],
    ["landbank", "Landbank"],
    ["eastwest", "EastWest Bank"],
    ["eastwestbank", "EastWest Bank"],
    ["maya", "Maya"],
    ["mayabank", "Maya"],
    ["maya savings", "Maya"],
    ["gcash", "GCash"],
    ["cimb", "CIMB"],
    ["gsave", "GSave"],
    ["ps bank", "PSBank"],
    ["psbank", "PSBank"],
    ["gotyme", "GoTyme"],
    ["gotymebank", "GoTyme"],
    ["pnb", "PNB"],
    ["chinabank", "Chinabank"],
    ["securitybank", "Security Bank"],
    ["maybank", "Maybank"],
    ["wise", "Wise"],
    ["paypal", "PayPal"],
  ].map(([key, value]) => [normalizeKey(key), value])
);

const BANK_ALIAS_ENTRIES = Array.from(BANK_ALIAS_MAP.entries());
// Normalize the constant search keys once; retain the original matching order.
const BANK_PRIORITY_KEYS = BANK_PRIORITY.map((name) => ({ name, key: normalizeKey(name) }));

export type BankSummaryItem = {
  bankName: string;
  bankSlug: string;
  priorityIndex: number;
};

export const getBankSlug = (bankName: string) =>
  bankName
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "bank";

export const normalizeBankName = (value: string | null | undefined) => {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return "Unknown";
  }

  const normalized = normalizeKey(trimmed);
  const alias = BANK_ALIAS_MAP.get(normalized);
  if (alias) {
    return alias;
  }

  for (const [aliasKey, aliasValue] of BANK_ALIAS_ENTRIES) {
    if (normalized.includes(aliasKey)) {
      return aliasValue;
    }
  }

  const priorityMatch = BANK_PRIORITY_KEYS.find((bank) => bank.key === normalized)?.name;
  if (priorityMatch) {
    return priorityMatch;
  }

  const sanitized = sanitizeBankNameLabel(trimmed);
  return sanitized ?? "Unknown";
};

export const inferBankNameFromText = (value: string | null | undefined) => {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return "Unknown";
  }

  const normalized = normalizeKey(trimmed);
  const alias = BANK_ALIAS_MAP.get(normalized);
  if (alias) {
    return alias;
  }

  for (const [aliasKey, aliasValue] of BANK_ALIAS_ENTRIES) {
    if (normalized.includes(aliasKey)) {
      return aliasValue;
    }
  }

  const priorityMatch = BANK_PRIORITY_KEYS.find((bank) => normalized.includes(bank.key))?.name;
  if (priorityMatch) {
    return priorityMatch;
  }

  return normalizeBankName(trimmed);
};

export const getBankPriorityIndex = (bankName: string) => {
  const normalized = normalizeKey(bankName);
  const alias = BANK_ALIAS_MAP.get(normalized);
  if (alias) {
    const aliasKey = normalizeKey(alias);
    const aliasIndex = BANK_PRIORITY_KEYS.findIndex((entry) => entry.key === aliasKey);
    if (aliasIndex >= 0) {
      return aliasIndex;
    }
  }

  return BANK_PRIORITY_KEYS.findIndex((entry) => entry.key === normalized);
};

export const sortBanksByPriority = (banks: BankSummaryItem[]) =>
  [...banks].sort((left, right) => {
    const leftIndex = left.priorityIndex >= 0 ? left.priorityIndex : Number.MAX_SAFE_INTEGER;
    const rightIndex = right.priorityIndex >= 0 ? right.priorityIndex : Number.MAX_SAFE_INTEGER;
    if (leftIndex !== rightIndex) {
      return leftIndex - rightIndex;
    }

    return left.bankName.localeCompare(right.bankName);
  });
