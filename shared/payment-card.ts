import type { MessageMethod } from "./group-payment-request";

export type CardMethod = MessageMethod & { qrThumbnail?: string | null };

// A card can be forwarded independently. Keep bearer links in the text only.
export function paymentCard(message: string, selected: CardMethod[]) {
  const codes = selected.flatMap((m) => {
    const uri = m.qrThumbnail || m.qrImageData;
    if (!uri && !m.qrPayload) return [];
    if (
      !uri ||
      !/^data:image\/(?:png|jpe?g|webp);base64,[a-zA-Z0-9+/=]+$/i.test(uri)
    )
      throw new Error(
        "A selected QR code is unavailable. Check your payment options.",
      );
    const label = [
      m.provider,
      m.label !== m.provider ? m.label : null,
      m.currency,
      m.accountName,
      m.accountNumber ? "••" + m.accountNumber.slice(-4) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return [{ uri, label }];
  });
  const lines = message
    .split("\n")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        !/^(See the (?:bill|full) breakdown|You can check the breakdown at |Already paid\?|Once you’ve sent your share,)/.test(
          s,
        ),
    )
    .map((s) =>
      s
        .replace(/https?:\/\/\S+/gi, "")
        .replace(/QR code in the Clover link/g, "QR code")
        .trim(),
    )
    .filter(Boolean);
  return { lines, codes };
}
