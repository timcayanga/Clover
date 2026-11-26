import { NATIVE_UPLOAD_MAX_SIZE, NATIVE_UPLOAD_PART_SIZE, nativeUploadPartBytes, transferUploadParts } from "./native-upload";

/** Small receipts can use multipart. Larger originals travel in verified parts. */
// Leave room for multipart headers under the preview route's 4.5 MiB body limit.
export const receiptMultipartLimit = 4 * 1024 * 1024;

export async function stageReceipt(
  id: string,
  file: { name: string; mimeType: string; size: number },
  readPart: (index: number) => Promise<string>,
  post: (action: "start" | "part" | "cancel", id: string, body: object) => Promise<unknown>,
  progress?: (fraction: number) => void,
  postBinaryPart?: (index: number) => Promise<unknown>,
) {
  if (file.size > NATIVE_UPLOAD_MAX_SIZE) throw new Error("Choose a receipt up to 25 MB.");
  const session = await post("start", id, file);
  const useBinary = session && typeof session === "object" && "binaryParts" in session && session.binaryParts === true;
  try {
    const count = Math.ceil(file.size / NATIVE_UPLOAD_PART_SIZE);
    let uploaded = 0;
    await transferUploadParts(count, 2, async index => {
      if (useBinary && postBinaryPart) await postBinaryPart(index);
      else await post("part", id, { index, base64: await readPart(index) });
      uploaded += nativeUploadPartBytes(file.size, index);
      progress?.(uploaded / file.size);
    });
  } catch (error) {
    await post("cancel", id, {}).catch(() => {});
    throw error;
  }
}

export function receiptBlobPart(file: Blob, index: number) {
  return file.slice(index * NATIVE_UPLOAD_PART_SIZE, (index + 1) * NATIVE_UPLOAD_PART_SIZE);
}

export async function browserReceiptPart(file: Blob, index: number) {
  const reader = new FileReader();
  const part = receiptBlobPart(file, index);
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Unable to read the selected receipt."));
    reader.readAsDataURL(part);
  });
}
