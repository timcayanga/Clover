import { deviceRegisterPreview } from "../../shared/register-preview";
import type { LocalBillPreview } from "./local-bill-previews";
import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import { File } from "expo-file-system";
import { selectedUploadPartReader } from "./offline/file-storage";
import { browserReceiptPart, receiptBlobPart, stageReceipt, receiptMultipartLimit } from "../../shared/receipt-upload";
import { CloverLocalAI } from "../modules/clover-local-ai";
import { runQueuedLocalOcr, tryRunLocalOcr } from "./offline/local-ocr-slot";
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

export type ReceiptEvidence = {pieceRows?:string[];primary:DeviceTextEvidence; dateView?:DeviceTextEvidence; labelView?:DeviceTextEvidence; extensionViews?:DeviceTextEvidence[]; badgeViews?:DeviceTextEvidence[]; detail?:DeviceTextEvidence; witness?:DeviceTextEvidence; sha256:string};

export async function readReceiptEvidence(uri:string, waitForSlot=false):Promise<ReceiptEvidence | undefined> {
  const ai = CloverLocalAI;
  if (!ai) return;
  const run = waitForSlot ? runQueuedLocalOcr : tryRunLocalOcr;
  return run(async () => {
    const start = Date.now();
    if (Platform.OS === "ios" && ai.readSplitReceipt) {
      const reads = await ai.readSplitReceipt(uri);
      const meta = {version:1,source:"apple_vision",durationMs:Date.now()-start};
      const primary = normalizeDeviceTextEvidence({...reads.primary,...meta});
      const witness = normalizeDeviceTextEvidence({...reads.witness,...meta});
      if (primary) return {primary,witness:witness ?? undefined,sha256:reads.sha256};
      return;
    }
    const read = Platform.OS === "android" && ai.readReceiptPhoto && !/\.pdf$/i.test(uri)
      ? await ai.readReceiptPhoto(uri) : await ai.extractText(uri);
    const primary = normalizeDeviceTextEvidence({...read,version:1,
      source:Platform.OS === "ios" ? "apple_vision" : "google_mlkit",durationMs:Date.now()-start});
    if (!primary) return;
    if ("sha256" in read && typeof read.sha256 === "string" && /^[0-9a-f]{64}$/.test(read.sha256)) {
      return {primary, sha256: read.sha256, ...(read.pieceRows?.length ? {pieceRows:read.pieceRows} : {})};
    }
    const bytes = await new File(uri).bytes();
    const hash = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256,bytes));
    return {primary,sha256:Array.from(hash,b=>b.toString(16).padStart(2,"0")).join("")};
  });
}

/** Keep originals outside the HTTP body limit when previewing a large receipt. */
export async function uploadSelectedFile<T>(
  path: string,
  request: <R>(path: string, options: RequestInit & { onUploadProgress?: (fraction: number) => void }) => Promise<R>,
  selected: SelectedFile,
  progress?: (fraction: number) => void,
  local?: { currency: string; show: (preview: LocalBillPreview) => void },
  prepared?: ReceiptEvidence | null | (()=>Promise<ReceiptEvidence|null>),
) {
  const file = Platform.OS === "web" ? selected : resolveSelectedFile(selected);
  const blob = Platform.OS === "web" ? await (await fetch(file.uri)).blob() : null;
  const size = blob?.size ?? file.size;
  const problem = fileProblem({ ...file, size });
  if (problem || !size) throw new Error(problem || "The file is empty.");
  const parallelReceipt = Platform.OS === "ios" && file.uri.startsWith("file://") &&
      path.split("?")[0] === "split-bill-receipts/preview" &&
      (new URLSearchParams(path.split("?")[1]).get("deviceFirst") === "1" ||
       new URLSearchParams(path.split("?")[1]).get("scope") === JSON.stringify(["","",""])) && size <= 10 * 1024 * 1024 &&
      isUploadPhoto(file.name, file.mimeType);
  // Small queued photos already have their optical evidence. Send both in
  // one request instead of opening, populating and cleaning a part session.
  // Keep overlapping transfers and large evidence on the existing path.
  const inline =
    prepared &&
    typeof prepared !== "function" &&
    progress &&
    Platform.OS !== "web" &&
    size < 1024 * 1024 &&
    isUploadPhoto(file.name, file.mimeType) &&
    path.split("?")[0] === "split-bill-receipts/preview" &&
    new URLSearchParams(path.split("?")[1]).get("deviceFirst") === "1"
      ? JSON.stringify(prepared)
      : null;
  const compact = inline && inline.length <= 256 * 1024 ? inline : null;
  if ((!prepared || compact) && size <= receiptMultipartLimit && !(parallelReceipt && size >= 1024 * 1024 && CloverLocalAI?.readSplitReceipt)) {
    // Android can close a URI stream before a pooled connection is reused.
    // The existing File form lets fetch buffer this bounded request once.
    // Keep streaming progress for iOS and larger uploads.
    if (compact && Platform.OS === "android") {
      const body = await receiptPhotoForm(file);
      body.append("opticalEvidence", compact);
      const result = await request<T>(path, { method: "POST", body });
      progress?.(1);
      return result;
    }
    const useNativeXhr = progress && Platform.OS !== "web";
    const body = useNativeXhr ? new FormData() : await receiptPhotoForm(file, blob);
    // RN XMLHttpRequest resolves URI parts through its native networking module.
    if (useNativeXhr) body.append("file", {uri: file.uri, name: file.name, type: file.mimeType || "application/octet-stream"} as unknown as Blob);
    if (compact) body.append("opticalEvidence", compact);
    return request<T>(path, { method: "POST", body, onUploadProgress: progress });
  }
  // Start the optical read before initiating the network request.
  let deviceRead: Promise<unknown> | undefined;
  const selectedAt = Date.now();
  let evidence = typeof prepared==="function" ? undefined : prepared;
  if (prepared === undefined && parallelReceipt && CloverLocalAI?.readSplitReceipt) {
    deviceRead = readReceiptEvidence(file.uri).then(result => {
      if (!result?.primary.complete || !result.witness?.complete) return;
      evidence = result;
      const preview = local && deviceRegisterPreview(result.primary.opticalLines ?? [], result.witness.opticalLines ?? [], local.currency);
      if (preview) local?.show(preview);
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
  // Transfer can overlap the already running optical read. Finalize only once
  // its evidence is durable and the queue still owns the active selection.
  if(typeof prepared==="function") evidence=await prepared();
  const previewUrl = etag ? uploadUrl + "&directETag="+encodeURIComponent(etag) : uploadUrl;
  return request<T>(previewUrl, evidence
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ opticalEvidence: evidence }) }
    : { method: "POST" });
}
