import { NATIVE_UPLOAD_MAX_SIZE, NATIVE_UPLOAD_PART_SIZE, RECEIPT_PARTS_PER_REQUEST, transferUploadParts } from "./native-upload";

/** Small receipts can use multipart. Larger originals travel in verified parts. */
// Leave room for multipart headers under the preview route's 4.5 MiB body limit.
export const receiptMultipartLimit = 4 * 1024 * 1024;

export async function stageReceipt(
  id: string,
  file: { name: string; mimeType: string; size: number },
  readPart: (index: number) => Promise<string>,
  post: (action: "start" | "part" | "cancel", id: string, body: object) => Promise<unknown>,
  progress?: (fraction: number) => void,
  postBinaryPart?: (index: number, length: number) => Promise<unknown>,
  putOriginal?: (url: string) => Promise<string>,
) {
  if (file.size > NATIVE_UPLOAD_MAX_SIZE) throw new Error("Choose a receipt up to 25 MB.");
  const session = await post("start", id, file);
  const useBinary = session && typeof session === "object" && "binaryParts" in session && session.binaryParts === true;
  const partsPerRequest = useBinary && postBinaryPart && "binaryPartsPerRequest" in session &&
    session.binaryPartsPerRequest === RECEIPT_PARTS_PER_REQUEST ? RECEIPT_PARTS_PER_REQUEST : 1;
  try {
    if (putOriginal && session && typeof session === "object" && "originalTransfer" in session) {
      const target = session.originalTransfer;
      if (!target || typeof target !== "object" || !("url" in target) || typeof target.url !== "string")
        throw Error("Clover could not start the receipt upload.");
      return await putOriginal(target.url);
    }
    const count = Math.ceil(file.size / NATIVE_UPLOAD_PART_SIZE);
    let uploaded = 0;
    const batches = Math.ceil(count / partsPerRequest);
    // Avoid a second network round for a short final chunk. Bound the total
    // binary payload in flight and keep larger and base64 transfers at two.
    const parallel = batches === 3 && partsPerRequest > 1 && file.size <= 8 * 1024 * 1024 ? 3 : 2;
    await transferUploadParts(batches, parallel, async batch => {
      const index = batch * partsPerRequest;
      const length = Math.min(file.size - index * NATIVE_UPLOAD_PART_SIZE, partsPerRequest * NATIVE_UPLOAD_PART_SIZE);
      if (useBinary && postBinaryPart) await postBinaryPart(index, length);
      else await post("part", id, { index, base64: await readPart(index) });
      uploaded += length;
      progress?.(uploaded / file.size);
    });
  } catch (error) {
    await post("cancel", id, {}).catch(() => {});
    throw error;
  }
}

export function receiptBlobPart(file: Blob, index: number, length = NATIVE_UPLOAD_PART_SIZE) {
  const offset = index * NATIVE_UPLOAD_PART_SIZE;
  return file.slice(offset, offset + length);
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
