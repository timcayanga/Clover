const currencyFlags: Record<string, string> = {
  PHP: "🇵🇭",
  USD: "🇺🇸",
  EUR: "🇪🇺",
  GBP: "🇬🇧",
  SGD: "🇸🇬",
  THB: "🇹🇭",
  JPY: "🇯🇵",
  IDR: "🇮🇩",
  MYR: "🇲🇾",
  HKD: "🇭🇰",
  AUD: "🇦🇺",
  CAD: "🇨🇦",
  CNY: "🇨🇳",
  KRW: "🇰🇷",
  VND: "🇻🇳",
  INR: "🇮🇳",
  CHF: "🇨🇭",
  NZD: "🇳🇿"
};

export function currencyMark(code: string) {
  code = code.trim().toUpperCase();
  if (code === "BTC") return "₿";
  if (currencyFlags[code]) return currencyFlags[code];
  // ISO 4217 national currencies begin with the issuing territory’s ISO code.
  // Shared currencies have no single national flag.
  if (!/^[A-Z]{3}$/.test(code) || code.startsWith("X")) return "🌐";
  const region = ({ANG:"CW", CNH:"CN"} as Record<string,string>)[code] ?? code.slice(0,2);
  return String.fromCodePoint(...Array.from(region, c => 0x1f1e6 + c.charCodeAt(0) - 65));
}
