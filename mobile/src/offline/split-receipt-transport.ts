import { ApiError } from "../api";
import type { Preview } from "./split-receipts";
import { pendingReceiptLines, receiptScope } from "../../../shared/split-bill-experience";
import {
  readReceiptEvidence,
  selectedReceiptDraftId,
  uploadSelectedFile,
} from "../upload-selected-file";
import type { SavedBill } from "../direct-bill-editor";
import type { Transport } from "./engine";
import { withUploadCopy } from "./file-storage";
import type { RemoteReceipt, SplitReceiptQueue } from "./split-receipts";

type Services = ConstructorParameters<typeof SplitReceiptQueue>[1];
export async function readOriginalReceipt(
  uri: string,
  currency: string,
): ReturnType<Services["read"]> {
  const evidence = await readReceiptEvidence(uri, true).catch(() => undefined);
  if (!evidence) return { evidence: null };
  try {
    // Lazy-load the portable parser only when scanning. Keep Prisma's server
    // type graph outside the native project.
    const { parseDeviceReceipt } =
      require("../../../web/lib/device-receipt") as {
        parseDeviceReceipt: (
          input: unknown,
          currency: string,
        ) => { preview: Preview } | null;
      };
    const preview = parseDeviceReceipt(evidence, currency)?.preview;
    if (!preview) return { evidence };
    const items = pendingReceiptLines(preview.items, preview.total, evidence.primary.text);
    if (items === preview.items) return { evidence, preview };
    return {
      evidence,
      preview: {
        ...preview, items, requiresReview: true, itemAmountsNeedReview: true,
        confidence: Math.min(40, preview.confidence),
      },
    };
  } catch {
    // Preserve optical evidence and the original for the online reader.
    return { evidence };
  }
}
export function receiptTransport(
  request: Transport,
): Pick<Services, "read" | "upload" | "save"> {
  return {
    read: (file, parts, currency) =>
      withUploadCopy(file, parts, async (uri) => {
        return readOriginalReceipt(uri, currency);
      }),
    upload: (row, parts, progress, awaitEvidence) =>
      withUploadCopy(row.file, parts, async (uri) => {
        const scope = receiptScope(undefined, row.groupId, row.person);
        const path =
          "split-bill-receipts/preview?progressive=1&deviceFirst=1&workspaceId=" +
          encodeURIComponent(row.file.workspaceId) +
          "&scope=" +
          scope +
          "&scan=" +
          row.file.id +
          (row.started ? "&resume=1" : "");
        const file = { ...row.file, uri };
        if (row.started) {
          const draft = await selectedReceiptDraftId(file, row.currency);
          try {
            return await request<RemoteReceipt>(
              path + "&sameScope=1&status=" + draft,
              {
                method: "POST",
              },
            );
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 404))
              throw error;
          }
        }
        return uploadSelectedFile<RemoteReceipt>(
          path,
          request,
          file,
          progress,
          undefined,
          awaitEvidence ?? row.evidence ?? null,
        );
      }),
    async save(row, body, recover) {
      const path =
        "split-bills?workspaceId=" + encodeURIComponent(row.file.workspaceId);
      if (recover) {
        const existing = await request<{ bill: SavedBill | null }>(
          path +
            "&receiptAttempt=" +
            encodeURIComponent(body.expense.attemptId),
        );
        if (existing.bill) return existing.bill;
      }
      return (
        await request<{ bill: SavedBill }>(path, {
          method: "POST",
          body: JSON.stringify(body),
        })
      ).bill;
    },
  };
}
