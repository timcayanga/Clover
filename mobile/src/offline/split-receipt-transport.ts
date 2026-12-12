import { ApiError } from "../api";
import type { Preview } from "./split-receipts";
import {
  pendingReceiptLines,
  receiptScope,
} from "../../../shared/split-bill-experience";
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
// Limit the wait on the first preview. The optional task owns its temporary
// file even if it completes after the deadline. Never mutate a queued scan.
async function boundedDetailRead(
  uri: string,
  width: number,
  region?: { x: number; y: number; bottom: number; quality?: number },
  angle = 0,
  compactPrint = false,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = async () => {
    const { manipulateAsync, SaveFormat } =
      require("expo-image-manipulator") as typeof import("expo-image-manipulator");
    const actions: Parameters<typeof manipulateAsync>[1] = [];
    if (region) {
      const { Image } =
        require("react-native") as typeof import("react-native");
      const [w, h] = await new Promise<[number, number]>((resolve, reject) =>
        Image.getSize(uri, (w, h) => resolve([w, h]), reject),
      );
      const originX = Math.floor(region.x * w),
        originY = Math.floor(region.y * h);
      actions.push({
        crop: {
          originX,
          originY,
          width: w - originX,
          height: Math.floor(region.bottom * h) - originY,
        },
      });
    }
    if (angle) actions.push({ rotate: angle });
    if (compactPrint) {
      const { Image } = require("react-native") as typeof import("react-native");
      const [w,h] = await new Promise<[number, number]>((resolve,reject) =>
        Image.getSize(uri,(w,h)=>resolve([w,h]),reject));
      const height = Math.round(width * h / w * 0.65);
      if (!(height > 0 && height <= 3000)) return;
      actions.push({rotate:4},{resize:{width,height}});
    } else actions.push({ resize: { width } });
    const image = await manipulateAsync(uri, actions, {
      format: SaveFormat.JPEG,
      compress: region?.quality ?? (angle || region?.x === 0 ? 0.99 : 0.97),
    });
    if (image.uri === uri) return;
    try {
      return (await readReceiptEvidence(image.uri, false))?.primary;
    } finally {
      const { File } =
        require("expo-file-system") as typeof import("expo-file-system");
      new File(image.uri).delete();
    }
  };
  try {
    return await Promise.race([
      read().catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1400);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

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
        ) => { preview: Preview; reliable?: boolean } | null;
      };
    const parsed = parseDeviceReceipt(evidence, currency);
    let preview = parsed?.preview;
    if (
      preview &&
      !parsed?.reliable &&
      evidence.primary.source === "google_mlkit" &&
      evidence.primary.complete
    ) {
      try {
        const recovery =
          require("../../../web/lib/receipt-optical-recovery") as {
            detailWidth: (preview: Preview) => number | null;
            recoverDetail: (preview: Preview, detail: unknown) => Preview;
          };
        const width = recovery.detailWidth(preview);
        const column = require("../../../web/lib/receipt-description-column");
        const region = column.descriptionColumn(preview, evidence.primary);
        const counter = require("../../../web/lib/receipt-counter-summary");
        const register = require("../../../web/lib/receipt-shifted-prices");
        const registerWidth = register.registerDetailWidth(preview);
        const dates = require("../../../web/lib/receipt-date-evidence") as {
          cashierDateBand(primary: NonNullable<typeof evidence>["primary"]): {top: number; bottom: number} | null;
          damagedDateStamp(text: string): RegExpMatchArray | null;
          recoverLabeledDate(primary: string, detail: string): string | null;
        };
        const damaged = preview.checkedLayout && !preview.billDate && !preview.disputedSaleDate
          ? dates.damagedDateStamp(evidence.primary.text) : null;
        const dateBox = damaged && evidence.primary.opticalLines?.find(row => row.text.includes(damaged[0]))?.box;
        const cashierBand = preview.currency === "PHP" && preview.total && preview.billDate &&
          !preview.disputedSaleDate && dates.cashierDateBand(evidence.primary);
        if (cashierBand) {
          const dateView = await boundedDetailRead(uri, 1050, {
            x:0, y:cashierBand.top, bottom:cashierBand.bottom, quality:0.99,
          });
          if (dateView?.complete) {
            const next = parseDeviceReceipt({...evidence,dateView},currency)?.preview;
            if (next?.billDate && next.billDate !== preview.billDate && next.total === preview.total) {
              evidence.dateView = dateView;
              preview = next;
            }
          }
        } else if (dateBox) {
          const [left, top, , bottom] = dateBox;
          const height = bottom - top;
          const dateView = await boundedDetailRead(uri, 980, {
            x: Math.max(0,left - height * 2), y: Math.max(0, top - height * 0.8),
            bottom: Math.min(1,bottom + height * 0.8), quality:0.98,
          });
          if (dateView?.complete && dates.recoverLabeledDate(evidence.primary.text,dateView.text)) {
            const next = parseDeviceReceipt({...evidence,dateView},currency)?.preview;
            if (next?.billDate && next.total === preview.total) {
              evidence.dateView = dateView;
              preview = next;
            }
          }
        } else if (registerWidth) {
          const detail = await boundedDetailRead(uri, registerWidth, undefined, register.registerAngle(preview), register.compactPrint(preview));
          if (detail?.complete) {
            const next = parseDeviceReceipt({ ...evidence, detail }, currency)?.preview;
            if (next && (next.total || (!preview.billDate && next.billDate)) && (!preview.total || Number(next.total) === Number(preview.total))) {
              evidence.detail = detail;
              preview = next;
            }
          }
        } else if (
          require("../../../web/lib/receipt-secondary-print").needsSecondaryPrint(
            preview,
          )
        ) {
          const detail = await boundedDetailRead(uri, 1450);
          if (detail?.complete) {
            const next = parseDeviceReceipt(
              { ...evidence, detail },
              currency,
            )?.preview;
            if (
              next &&
              (!preview.total ||
                Number(next.total) === Number(preview.total)) &&
              next.items.length >= preview.items.length
            ) {
              evidence.detail = detail;
              preview = next;
            }
          }
        } else if (counter.stockNeedsCrop(preview)) {
          const detail = await boundedDetailRead(uri, 1450, {
            x: 0,
            y: 0.2,
            bottom: 0.82,
            quality: 0.97,
          });
          if (detail?.complete) {
            const improved = parseDeviceReceipt(
              { ...evidence, detail },
              currency,
            )?.preview;
            const before = preview.items;
            if (
              improved &&
              improved.items.length === before.length &&
              improved.items.some(
                (item, i) => item.description !== before[i].description,
              )
            ) {
              evidence.detail = detail;
              preview = improved;
            }
          }
        } else if (region) {
          const detail = await boundedDetailRead(uri, 1050, region);
          const improved = column.reconcileDescriptionColumn(
            preview,
            evidence.primary,
            detail,
          );
          if (improved !== preview) {
            evidence.detail = detail;
            preview = improved;
          }
        } else if (column.ambiguousBadges(preview)) {
          const a = await boundedDetailRead(uri, 1050, undefined, 8);
          const b = a && (await boundedDetailRead(uri, 1050, undefined, 12));
          if (a && b) {
            const improved = column.reconcileBadges(preview, [a, b]);
            if (improved !== preview) {
              evidence.badgeViews = [a, b];
              preview = improved;
            }
          }
        } else if (
          require("../../../web/lib/receipt-guest-column").guestColumnNeeded(
            preview,
          )
        ) {
          const detail = await boundedDetailRead(uri, 1050, undefined, -4);
          const improved =
            require("../../../web/lib/receipt-guest-column").guestColumn(
              preview,
              detail,
            );
          if (improved !== preview) {
            evidence.detail = detail;
            preview = improved;
          }
        } else if (
          require("../../../web/lib/receipt-context-repair").missingCounterDate(
            preview,
          )
        ) {
          const detail = await boundedDetailRead(uri, 560);
          const improved =
            detail?.complete &&
            require("../../../web/lib/receipt-context-repair").counterDate(
              preview,
              detail.text,
            );
          if (improved && improved !== preview) {
            evidence.detail = detail;
            preview = improved;
          }
        } else if (
          require("../../../web/lib/receipt-product-column").productColumnNeeded(
            preview,
          )
        ) {
          const detail = await boundedDetailRead(uri, 1700);
          const improved =
            require("../../../web/lib/receipt-product-column").productColumn(
              preview,
              detail,
            );
          if (improved !== preview) {
            evidence.detail = detail;
            preview = improved;
          }
        } else if (
          require("../../../web/lib/receipt-extension-consensus").needsExtensions(
            preview,
          )
        ) {
          const a = await boundedDetailRead(uri, 1100);
          const b = a && (await boundedDetailRead(uri, 1350));
          if (a && b) {
            const improved =
              require("../../../web/lib/receipt-extension-consensus").reconcileExtensions(
                preview,
                [a, b],
              );
            if (improved !== preview) {
              evidence.extensionViews = [a, b];
              preview = improved;
            }
          }
        } else if (
          require("../../../web/lib/receipt-context-repair").cashMenuRegion(
            preview,
          )
        ) {
          const menu = require("../../../web/lib/receipt-context-repair");
          const detail = await boundedDetailRead(
            uri,
            1050,
            menu.cashMenuRegion(preview),
          );
          const improved = menu.cashMenu(preview, detail);
          if (improved !== preview) {
            evidence.detail = detail;
            preview = improved;
          }
        } else if (width) {
          // The original stays the upload and hash identity. This temporary
          // local view is only used to corroborate damaged text.
          const detail = await boundedDetailRead(uri, width);
          const improved = recovery.recoverDetail(preview, detail);
          if (improved !== preview) {
            evidence.detail = detail;
            preview = improved;
          }
        }
        const labels = require("../../../web/lib/receipt-secondary-print");
        if (preview && evidence.detail && !preview.merchantName) {
          const next = parseDeviceReceipt(evidence, currency)?.preview;
          if (
            next?.merchantName &&
            next.total === preview.total &&
            next.items.length === preview.items.length &&
            next.items.every(
              (item, i) => item.amount === preview?.items[i].amount,
            )
          )
            preview = next;
        }
        if (preview && labels.needsBeverageView(preview)) {
          const detail = await boundedDetailRead(uri, 1150, {
            x: 0,
            y: 0.25,
            bottom: 0.52,
            quality: 0.97,
          });
          if (detail?.complete) {
            const next = parseDeviceReceipt(
              { ...evidence, labelView: detail },
              currency,
            )?.preview;
            if (
              next &&
              next.total === preview.total &&
              next.items.length === preview.items.length
            ) {
              evidence.labelView = detail;
              preview = next;
            }
          }
        }
      } catch {
        // Optional detail must never suppress the original reading.
      }
    }
    if (!preview) return { evidence };
    // On a tipped terminal slip the only purchased charge can be labeled
    // “Total”. The layout reader has reconciled that base with the tip and
    // the separately printed card payment. Filter the goods against the base.
    const hasVerifiedBase =
      preview.checkedLayout &&
      preview.items.length === 1 &&
      preview.items[0].description === "Total" &&
      preview.items[0].amount === preview.subtotal &&
      Number(preview.tip) > 0 &&
      Math.round(Number(preview.subtotal) * 100) +
        Math.round(Number(preview.tip) * 100) ===
        Math.round(Number(preview.total) * 100);
    const items = pendingReceiptLines(
      preview.items,
      hasVerifiedBase ? preview.subtotal ?? null : preview.total,
      evidence.primary.text,
    );
    if (items === preview.items) return { evidence, preview };
    return {
      evidence,
      preview: {
        ...preview,
        items,
        requiresReview: true,
        itemAmountsNeedReview: true,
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
