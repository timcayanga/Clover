import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import { File } from "expo-file-system";
import { selectedUploadPartReader } from "./offline/file-storage";
import { browserReceiptPart, receiptBlobPart, stageReceipt, receiptMultipartLimit } from "../../shared/receipt-upload";
import { CloverLocalAI } from "../modules/clover-local-ai";
import { tryRunLocalOcr } from "./offline/local-ocr-slot";
import { normalizeDeviceTextEvidence, type DeviceTextEvidence } from "../../shared/device-text-evidence";
import { isUploadPhoto } from "../../shared/native-upload";
import { Platform } from "react-native";
import { fileProblem, receiptPhotoForm, readReceiptFilePart, resolveSelectedFile, type SelectedFile } from "./upload";

// Only explicit recovery needs a local byte hash to identify the interrupted upload.
export async function selectedReceiptDraftId(file: SelectedFile, currency: string) {
  const bytes = Platform.OS === "web" ? new Uint8Array(await (await fetch(file.uri)).arrayBuffer()) : await new File(file.uri).bytes();
  const prefix = new TextEncoder().encode("receipt-v1:" + currency + ":");
  const data = new Uint8Array(prefix.length + bytes.length);
  data.set(prefix);
  data.set(bytes, prefix.length);
  const hash = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, data));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Keep originals outside the HTTP body limit when previewing a large receipt. */
export async function uploadSelectedFile<T>(
  path: string,
  request: <R>(path: string, options: RequestInit & { onUploadProgress?: (fraction: number) => void }) => Promise<R>,
  selected: SelectedFile,
  progress?: (fraction: number) => void,
) {
  const file = Platform.OS === "web" ? selected : resolveSelectedFile(selected);
  const blob = Platform.OS === "web" ? await (await fetch(file.uri)).blob() : null;
  const size = blob?.size ?? file.size;
  const problem = fileProblem({ ...file, size });
  if (problem || !size) throw new Error(problem || "The file is empty.");
  if (size <= receiptMultipartLimit) {
    const useNativeXhr = progress && Platform.OS !== "web";
    const body = useNativeXhr ? new FormData() : await receiptPhotoForm(file, blob);
    // RN XMLHttpRequest resolves URI parts through its native networking module.
    if (useNativeXhr) body.append("file", {uri: file.uri, name: file.name, type: file.mimeType || "application/octet-stream"} as unknown as Blob);
    return request<T>(path, { method: "POST", body, onUploadProgress: progress });
  }
  // Use only a read that finishes during transfer. A slow OCR engine must
  // never hold up the preview request after the original has arrived.
  let evidence: { primary: DeviceTextEvidence; witness: DeviceTextEvidence; sha256: string } | undefined;
  if (Platform.OS === "ios" && file.uri.startsWith("file://") &&
      path.split("?")[0] === "split-bill-receipts/preview" &&
      new URLSearchParams(path.split("?")[1]).get("scope") === JSON.stringify(["","",""]) && size <= 10 * 1024 * 1024 &&
      isUploadPhoto(file.name, file.mimeType) && CloverLocalAI?.readSplitReceipt) {
    const readReceipt = CloverLocalAI.readSplitReceipt.bind(CloverLocalAI);
    const started = Date.now();
    void tryRunLocalOcr(async () => {
      const reads = await readReceipt(file.uri);
      const metadata = {version: 1, source: "apple_vision",
        durationMs: Date.now() - started};
      const primary = normalizeDeviceTextEvidence({...reads.primary, ...metadata});
      const witness = normalizeDeviceTextEvidence({...reads.witness, ...metadata});
      if (primary?.complete && witness?.complete) evidence = {primary, witness, sha256: reads.sha256};
    }).catch(() => {});
  }
  const id = randomUUID();
  const read = blob ? (index: number) => browserReceiptPart(blob, index) : selectedUploadPartReader(file);
  const uploadUrl = path + (path.includes("?") ? "&" : "?") + "uploadId=" + id;
  const postBinaryPart = async (index: number, length: number) => {
    const body = blob ? receiptBlobPart(blob, index, length) : await readReceiptFilePart(file.uri, index, length);
    return request(uploadUrl + "&action=part&index=" + index, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body,
    });
  };
  await stageReceipt(id, { name: file.name, mimeType: file.mimeType || "application/octet-stream", size }, read,
    (action, _uploadId, data) => request(uploadUrl + "&action=" + action, { method: "POST", body: JSON.stringify(data) }),
    progress, blob || file.uri.startsWith("file://") ? postBinaryPart : undefined);
  return request<T>(uploadUrl, evidence
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ opticalEvidence: evidence }) }
    : { method: "POST" });
}
