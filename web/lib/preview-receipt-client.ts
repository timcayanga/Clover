import { browserReceiptPart, receiptBlobPart, receiptMultipartLimit, stageReceipt } from "../../shared/receipt-upload";

export async function previewReceiptFile(file: File, url = "/api/split-bill-receipts/preview", progress?: (fraction: number) => void) {
  const separator = url.includes("?") ? "&" : "?";
  if (file.size <= receiptMultipartLimit) {
    const body = new FormData();
    body.set("file", file);
    return fetch(url, { method: "POST", body });
  }
  const id = crypto.randomUUID();
  const post = async (action: string, options: RequestInit) => {
    const response = await fetch(url + separator + "uploadId=" + id + "&action=" + action, { method: "POST", ...options });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Receipt upload failed.");
    return result;
  };
  await stageReceipt(id, { name: file.name, mimeType: file.type, size: file.size },
    index => browserReceiptPart(file, index),
    (action, _uploadId, data) => post(action, { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
    progress, (index, length) => post("part&index=" + index, {
      headers: { "Content-Type": "application/octet-stream" }, body: receiptBlobPart(file, index, length),
    }));
  return fetch(url + separator + "uploadId=" + id, { method: "POST" });
}
