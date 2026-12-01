import { deviceRegisterPreview } from "../../shared/register-preview";
import type { LocalBillPreview } from "./local-bill-previews";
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
  local?: { currency: string; show: (preview: LocalBillPreview) => void },
) {
  const file = Platform.OS === "web" ? selected : resolveSelectedFile(selected);
  const blob = Platform.OS === "web" ? await (await fetch(file.uri)).blob() : null;
  const size = blob?.size ?? file.size;
  const problem = fileProblem({ ...file, size });
  if (problem || !size) throw new Error(problem || "The file is empty.");
  const parallelReceipt = Platform.OS === "ios" && file.uri.startsWith("file://") &&
      path.split("?")[0] === "split-bill-receipts/preview" &&
      new URLSearchParams(path.split("?")[1]).get("scope") === JSON.stringify(["","",""]) && size <= 10 * 1024 * 1024 &&
      isUploadPhoto(file.name, file.mimeType);
  if (size <= receiptMultipartLimit && !(parallelReceipt && size >= 1024 * 1024 && CloverLocalAI?.readSplitReceipt)) {
    const useNativeXhr = progress && Platform.OS !== "web";
    const body = useNativeXhr ? new FormData() : await receiptPhotoForm(file, blob);
    // RN XMLHttpRequest resolves URI parts through its native networking module.
    if (useNativeXhr) body.append("file", {uri: file.uri, name: file.name, type: file.mimeType || "application/octet-stream"} as unknown as Blob);
    return request<T>(path, { method: "POST", body, onUploadProgress: progress });
  }
  // Start the optical read before initiating the network request.
  let deviceRead: Promise<unknown> | undefined;
  const selectedAt = Date.now();
  let evidence: { primary: DeviceTextEvidence; witness: DeviceTextEvidence; sha256: string } | undefined;
  if (parallelReceipt && CloverLocalAI?.readSplitReceipt) {
    const readReceipt = CloverLocalAI.readSplitReceipt.bind(CloverLocalAI);
    const started = Date.now();
    deviceRead = tryRunLocalOcr(async () => {
      const reads = await readReceipt(file.uri);
      const metadata = {version: 1, source: "apple_vision",
        durationMs: Date.now() - started};
      const primary = normalizeDeviceTextEvidence({...reads.primary, ...metadata});
      const witness = normalizeDeviceTextEvidence({...reads.witness, ...metadata});
      if (primary?.complete && witness?.complete) {
        evidence = {primary, witness, sha256: reads.sha256};
        const preview = local && deviceRegisterPreview(primary.opticalLines ?? [], witness.opticalLines ?? [], local.currency);
        if (preview) local?.show(preview);
      }
    }).catch(() => {});
  }
  const read = blob ? (index: number) => browserReceiptPart(blob, index) : selectedUploadPartReader(file);
  let uploaded = 0;
  const notify = (fraction: number) => {
    uploaded = Math.max(uploaded,Math.min(1,fraction));
    progress?.(uploaded);
  };
  let triedStorage = false;
  const putOriginal = parallelReceipt ? async (url: string) => {
    triedStorage = true;
    const target = new URL(url);
    if (target.protocol !== "https:" || !target.hostname.endsWith(".r2.cloudflarestorage.com"))
      throw Error("Invalid receipt storage destination.");
    const response = await new File(file.uri).upload(url, {
      httpMethod:"PUT", headers:{"Content-Length":String(size)}, sessionType:"foreground",
      onProgress:event => notify(event.bytesSent/size)
    });
    const etag = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "etag")?.[1];
    if (response.status < 200 || response.status >= 300 || !etag || !/^"[a-f0-9]{32}"$/i.test(etag))
      throw Error("Clover could not finish the receipt upload. Please try again.");
    notify(1);
    return etag;
  } : undefined;
  async function transfer(direct?: (url: string) => Promise<string>) {
    const id = randomUUID();
    const url = path + (path.includes("?") ? "&" : "?") + "uploadId=" + id;
    const sendPart = async (index: number, length: number) => {
      const body = blob ? receiptBlobPart(blob,index,length) : await readReceiptFilePart(file.uri,index,length);
      return request(url + "&action=part&index=" + index, {
        method:"POST", headers:{"Content-Type":"application/octet-stream"}, body,
      });
    };
    const etag = await stageReceipt(id, {name:file.name,mimeType:file.mimeType || "application/octet-stream",size:size!}, read,
      (action,_id,data) => request(url + "&action=" + action + (direct && action === "start" ? "&originalTransfer=1" : ""),
        {method:"POST",body:JSON.stringify(data)}),
      notify,blob || file.uri.startsWith("file://") ? sendPart : undefined,direct);
    return {url,etag};
  }
  // A network can allow Clover while blocking the storage host. Keep the
  // current scan and local read while switching back to the app's part route.
  const {url:uploadUrl,etag} = await transfer(putOriginal).catch(error => {
    if (!triedStorage) throw error;
    return transfer();
  });
  // A direct PUT can beat the second optical rendering on fast networks.
  // Give an already-running read a short head start over remote recognition.
  const remaining = Math.min(1500, 4500 - (Date.now() - selectedAt));
  if (etag && !evidence && deviceRead && remaining > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([deviceRead,new Promise<void>(resolve => { timer = setTimeout(resolve,remaining); })]);
    } finally { clearTimeout(timer); }
  }
  const previewUrl = etag ? uploadUrl + "&directETag="+encodeURIComponent(etag) : uploadUrl;
  return request<T>(previewUrl, evidence
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ opticalEvidence: evidence }) }
    : { method: "POST" });
}
