/** Divisible by three so encrypted base64 can be sliced without decoding the entire file. */
export const NATIVE_UPLOAD_PART_SIZE = 1_572_864;
// Two stored parts fit in one binary request below the HTTP body limit.
export const RECEIPT_PARTS_PER_REQUEST = 2;
export const NATIVE_UPLOAD_MAX_SIZE = 25 * 1024 * 1024;
export const RECEIPT_IMAGE_MAX_EDGE = 2800;
export const IMPORT_PHOTO_MAX_SIZE = NATIVE_UPLOAD_MAX_SIZE;
export function isUploadPdf(name: string, mimeType?: string | null) {
  return /\.pdf$/i.test(name) || /^application\/pdf\s*(?:;|$)/i.test(mimeType?.trim() ?? "");
}
export function isUploadPhoto(name: string, mimeType?: string | null) {
  return /\.(png|jpe?g|webp|hei[cf]|gif|bmp|avif)$/i.test(name) || /^image\//i.test(mimeType?.trim() ?? "");
}
export function uploadSizeProblem(name: string, mimeType: string | null | undefined, size: number) {
  return isUploadPhoto(name, mimeType) && size > IMPORT_PHOTO_MAX_SIZE
    ? "Choose a photo up to 25 MB."
    : size > NATIVE_UPLOAD_MAX_SIZE ? "Choose a file up to 25 MB." : null;
}
export function nativeUploadPartBytes(size: number, index: number) {
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= Math.ceil(size / NATIVE_UPLOAD_PART_SIZE)
  )
    throw new Error("Invalid upload part.");
  return Math.min(
    NATIVE_UPLOAD_PART_SIZE,
    size - index * NATIVE_UPLOAD_PART_SIZE,
  );
}

/** Refill each free transfer slot immediately. Drain outstanding parts before cleanup. */
export async function transferUploadParts(count: number, concurrency: number, transfer: (index: number) => Promise<void>) {
  let next = 0;
  let failure: { reason: unknown } | undefined;
  async function run() {
    while (!failure && next < count) {
      const index = next++;
      try {
        await transfer(index);
      } catch (reason) {
        failure ??= { reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, concurrency) }, run));
  if (failure) throw failure.reason;
}

/** Transport telemetry uses a fixed vocabulary and never records parser text. */
export function nativeUploadRejection(code: unknown) {
  switch (code) {
    case "IMPORT_PASSWORD_REQUIRED": return "password_required";
    case "I-108": return "non_financial_file";
    case "I-109": return "source_review_required";
    case "I-104": return "visual_repair_needed";
    default: return "unclassified";
  }
}
