import { Platform, Share } from "react-native";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

type QR = { qrImageData?: string | null };
async function withImage<T>(
  uri: string,
  send: (file: string, mime: string) => Promise<T>,
) {
  const data = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/=]+)$/.exec(
    uri,
  );
  if (!data) throw Error("Invalid payment image.");
  const file = new File(
    Paths.cache,
    `payment-${Date.now()}-${Math.random().toString(36).slice(2)}.${data[1]}`,
  );
  try {
    file.create();
    file.write(data[2], { encoding: "base64" });
    return await send(file.uri, "image/" + data[1]);
  } finally {
    if (file.exists) file.delete();
  }
}
export function shareQR(uri: string) {
  return withImage(uri, (url, mimeType) =>
    Sharing.shareAsync(url, { mimeType, dialogTitle: "Share payment card" }),
  );
}
export async function sharePayment(message: string, methods: QR[] = []) {
  const images = methods.flatMap((m) => (m.qrImageData ? [m.qrImageData] : []));
  // React Native supports one file URL with text on iOS. Android uses the self-contained card as the image attachment.
  if (Platform.OS === "android" && images.length === 1)
    return shareQR(images[0]);
  if (Platform.OS === "ios" && images.length === 1) {
    try {
      return await withImage(images[0], (url) => Share.share({ message, url }));
    } catch {
      /* The text still contains the method and payment link. */
    }
  }
  return Share.share({ message });
}
