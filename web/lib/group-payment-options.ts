import { toDataURL } from "qrcode";
import { paymentOptionBrand } from "./payment-option-brand";
import { paymentQrThumbnail } from "./payment-qr-thumbnail";
import type { GroupPaymentOption } from "../../shared/group-payment-request";

export const groupPaymentOptionSelect = {
  id: true,
  label: true,
  provider: true,
  currency: true,
  isDefault: true,
  accountName: true,
  accountNumber: true,
  routingCode: true,
  qrPayload: true,
  qrImageData: true,
} as const;

type SavedOption = Omit<GroupPaymentOption, "brandLogoUrl" | "brandPalette">;

export async function groupPaymentOption(profile: SavedOption): Promise<GroupPaymentOption> {
  const image = profile.qrImageData && /^data:image\/(?:jpeg|png|webp);base64,/i.test(profile.qrImageData)
    ? profile.qrImageData
    : null;
  const qrPayload = profile.qrPayload;
  const qrImageData = image
    ? await paymentQrThumbnail(image) ?? image
    : qrPayload && Buffer.byteLength(qrPayload) <= 2300
      ? await toDataURL(qrPayload, { width: 288, margin: 4 }).catch(() => null)
      : null;
  return { ...profile, ...paymentOptionBrand(profile.provider, profile.label), qrImageData };
}
