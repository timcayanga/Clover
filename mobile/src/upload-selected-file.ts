import { randomUUID } from "expo-crypto";
import { selectedUploadPartReader } from "./offline/file-storage";
import { browserReceiptPart, receiptBlobPart, stageReceipt, receiptMultipartLimit } from "../../shared/receipt-upload";
import { Platform } from "react-native";
import { fileProblem, receiptPhotoForm, readReceiptFilePart, resolveSelectedFile, type SelectedFile } from "./upload";

/** Keep originals outside the HTTP body limit when previewing a large receipt. */
export async function uploadSelectedFile<T>(
  path: string,
  request: <R>(path: string, options: RequestInit) => Promise<R>,
  selected: SelectedFile,
  progress?: (fraction: number) => void,
) {
  const file = Platform.OS === "web" ? selected : resolveSelectedFile(selected);
  const blob = Platform.OS === "web" ? await (await fetch(file.uri)).blob() : null;
  const size = blob?.size ?? file.size;
  const problem = fileProblem({ ...file, size });
  if (problem || !size) throw new Error(problem || "The file is empty.");
  if (size <= receiptMultipartLimit)
    return request<T>(path, { method: "POST", body: await receiptPhotoForm(file, blob) });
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
  return request<T>(uploadUrl, { method: "POST" });
}
