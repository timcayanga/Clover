import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import type { ReceiptPreviewResult as Bill } from "./split-bill";

// A narrow quantity gutter can be joined to a numeric product name. Only
// inspect it when several neighboring rows independently establish the gutter.
export function descriptionColumn(p: Bill, input: unknown) {
  if (
    p.checkedLayout !== "suggestion" ||
    !p.requiresReview ||
    p.participants?.length ||
    p.splitAllocations?.length ||
    p.items.some((i) => i.participantIds?.length)
  )
    return;
  const lines = normalizeDeviceTextEvidence(input)?.opticalLines ?? [];
  const first = p.items[0]?.description.trim();
  if (!first || !/^1[1-9] [\p{L}]/u.test(first)) return;
  const hits = lines.filter((l) => l.text === first);
  if (hits.length !== 1) return;
  const [left, top, right, bottom] = hits[0].box;
  const h = bottom - top;
  const peers = lines.filter(
    (l) =>
      l.box[1] > top &&
      l.box[1] < top + 10 * h &&
      Math.abs(l.box[0] - left) < h &&
      /^[1-9] \p{L}/u.test(l.text) &&
      p.items.slice(1).some((i) => i.description.startsWith(l.text.slice(2))),
  );
  if (peers.length < 3 || h <= 0) return;
  const x = left + (1.3 * (right - left)) / first.length;
  if (x >= 0.6) return;
  return {
    x,
    y: Math.max(0, top - h),
    bottom: Math.min(1, Math.max(...peers.map((l) => l.box[3])) + h),
    label: first.slice(1),
    peers: peers.map((l) => l.text.slice(2)),
  };
}
export function reconcileDescriptionColumn(
  p: Bill,
  input: unknown,
  detail: unknown,
): Bill {
  const crop = descriptionColumn(p, input);
  if (!crop) return p;
  const read = normalizeDeviceTextEvidence(detail);
  if (!read?.complete || read.source !== "google_mlkit") return p;
  const lines = read.text.split("\n").map((s) => s.trim());
  if (
    !lines.includes(crop.label) ||
    lines.includes(p.items[0].description) ||
    new Set(crop.peers.filter((name) => lines.includes(name))).size < 2
  )
    return p;
  return {
    ...p,
    items: p.items.map((item, i) =>
      i ? item : { ...item, description: crop.label, quantity: 1 },
    ),
    requiresReview: true,
    itemAmountsNeedReview: true,
  };
}

// Some tills prefix every own-brand product with the shop initial. Require
// independent recognition of that initial on EACH changed row. Never infer
// an entire basket from the shop name alone.
export function ambiguousBadges(p: Bill) {
  return (
    p.checkedLayout === "suggestion" &&
    p.requiresReview &&
    /^M/i.test(p.merchantName ?? "") &&
    !p.participants?.length &&
    !p.splitAllocations?.length &&
    p.items.length >= 3 &&
    p.items.length <= 16 &&
    p.items.every(
      (i) => !i.participantIds?.length && /^[MNH] [A-Z]{3}/.test(i.description),
    ) &&
    p.items.some((i) => i.description.startsWith("M ")) &&
    p.items.some((i) => !i.description.startsWith("M "))
  );
}
export function reconcileBadges(p: Bill, views: unknown): Bill {
  if (!ambiguousBadges(p) || !Array.isArray(views) || views.length !== 2)
    return p;
  const reads = views.map(normalizeDeviceTextEvidence);
  if (reads.some((r) => !r?.complete || r.source !== "google_mlkit")) return p;
  const labels = reads
    .flatMap((r) => r!.text.split("\n"))
    .filter((s) => /^\d+ *M [A-Z]/.test(s))
    .map((s) => s.replace(/^\d+ *M /, ""));
  const close = (a: string, b: string) =>
    a === b ||
    (a.length >= 8 &&
      a.length === b.length &&
      Array.from(a).filter((c, i) => c !== b[i]).length === 1);
  const names = p.items.map((i) => i.description.slice(2));
  if (
    !p.items.every(
      (item, i) =>
        item.description.startsWith("M ") ||
        labels.some(
          (s) =>
            close(s, names[i]) && names.filter((n) => close(s, n)).length === 1,
        ),
    )
  )
    return p;
  return {
    ...p,
    items: p.items.map((item, i) => ({
      ...item,
      description: "M " + names[i],
    })),
    confidence: Math.min(p.confidence, 35),
    itemAmountsNeedReview: true,
  };
}
