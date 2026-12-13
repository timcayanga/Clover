import {
  phReceiptSections,
  hasIdentifierOnlyLabel,
  pricedSectionItems,
  reconcileSectionSuggestions,
} from "../../shared/ph-receipt-sections";
import type { OpticalTextLine } from "../../shared/device-text-evidence";
import {
  readLocalReceiptImage,
  type LocalReceiptOcrTimings,
} from "./local-receipt-ocr.server";
import { readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";
import { groupReceiptOpticalLines } from "../../shared/receipt-optical-rows";
import type { ImagePreview } from "./import-image-validation.server";
import type { ReceiptPreviewResult } from "./split-bill";

type Field = "merchant" | "date" | "items" | "total";
type Band = { top: number; bottom: number };
const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\d]/gu, "");
// The caller supplies a budget/consent-checked reader. It only receives bounded
// pixels. Its single reading is an editable suggestion, never a verified label.
type BackupRead = (
  sections: ReadonlyArray<{ field: Field; image: ImagePreview }>,
) => Promise<Partial<Record<Field, string[]>>>;
function near(a: string, b: string) {
  const x = key(a),
    y = key(b);
  if (x === y) return true;
  if (x.length < 5 || Math.abs(x.length - y.length) > 2) return false;
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++)
      next.push(
        Math.min(
          prev[j] + 1,
          next[j - 1] + 1,
          prev[j - 1] + Number(x[i - 1] !== y[j - 1]),
        ),
      );
    prev = next;
  }
  return prev[y.length] <= Math.min(3, Math.floor(x.length / 5));
}
/** Opt-in bench arm. Local optical evidence is immutable. At most one Clover
 * inference per photo. Optional backup sees unresolved strips in one request. */
export async function experimentPhSections(
  base: ReceiptPreviewResult,
  rows: OpticalTextLine[],
  witness: OpticalTextLine[],
  frame: ImagePreview,
  backup?: BackupRead,
) {
  const proof = phReceiptSections(rows);
  if (!proof) return null;
  const p = {
    ...base,
    requiresReview: true,
    checkedLayout: "suggestion" as const,
  };
  const routes: Partial<Record<Field | "currency", string>> = {};
  if (proof.currency) {
    p.currency = proof.currency;
    p.currencySource = "receipt_location";
    routes.currency = "local";
  }
  if (proof.total) {
    p.total = proof.total;
    routes.total = "local";
  }
  if (proof.items) {
    p.items = proof.items;
    routes.items = "local";
  }
  const alt = phReceiptSections(witness);
  const sameBasket =
    proof.items &&
    alt?.items &&
    proof.items.length === alt.items.length &&
    proof.items.every(
      (v, i) =>
        key(v.description) === key(alt.items![i].description) &&
        v.amount === alt.items![i].amount,
    );
  if (proof.items && !sameBasket) delete routes.items;
  // A phone can disagree with itself on the day even if both readings
  // produced syntactically valid dates. Reserve the crop in that case.
  if (proof.date && (!alt?.date || proof.date === alt.date)) {
    p.billDate = proof.date + "T00:00:00.000Z";
    routes.date = "local";
  }
  const first = rows[0]?.text;
  if (
    first &&
    base.merchantName &&
    key(first) === key(base.merchantName) &&
    witness.slice(0, 3).some((v) => key(v.text) === key(first))
  )
    routes.merchant = "local";
  const requests = (["merchant", "date", "items", "total"] as Field[]).flatMap(
    (field) => {
      if (routes[field]) return [];
      const b = proof.bands[field];
      routes[field] = b ? "clover" : "review";
      return b ? [{ field, ...b }] : [];
    },
  );
  if (!requests.length) return { preview: p, routes, fraction: 0, calls: 0 };
  const bands: Band[] = [];
  for (const q of [...requests].sort((a, b) => a.top - b.top)) {
    const last = bands[bands.length - 1];
    if (last && q.top <= last.bottom + 0.005)
      last.bottom = Math.max(last.bottom, q.bottom);
    else bands.push({ top: q.top, bottom: q.bottom });
  }
  const fraction = bands.reduce((s, b) => s + b.bottom - b.top, 0);
  if (fraction > 0.72) {
    for (const q of requests) routes[q.field] = "review";
    return { preview: p, routes, fraction: 0, calls: 0 };
  }
  // White separators and a reverse coordinate map prevent boxes on either
  // side of a crop boundary from becoming one product.
  const blocks = bands.map((b) => ({
    y: Math.floor(frame.height * b.top),
    end: Math.ceil(frame.height * b.bottom),
    offset: 0,
  }));
  const stride = frame.width * 3;
  let height = 0;
  for (const b of blocks) {
    b.offset = height;
    height += b.end - b.y + 24;
  }
  const data = Buffer.alloc(stride * height, 255);
  for (const b of blocks)
    frame.data.copy(data, b.offset * stride, b.y * stride, b.end * stride);
  const timings: LocalReceiptOcrTimings = {};
  const source = await readLocalReceiptImage(
    { width: frame.width, height, data },
    timings,
  );
  const boxes: OpticalTextLine[] = [];
  for (const v of source ? readReceiptOpticalEvidence(source) : []) {
    const b = blocks.find(
      (c) =>
        v.box[1] * height >= c.offset &&
        v.box[3] * height <= c.offset + c.end - c.y,
    );
    if (b)
      boxes.push({
        ...v,
        box: [
          v.box[0],
          (v.box[1] * height - b.offset + b.y) / frame.height,
          v.box[2],
          (v.box[3] * height - b.offset + b.y) / frame.height,
        ],
      });
  }
  for (const q of requests) {
    const inside = boxes.filter(
      (v) => v.box[1] >= q.top - 0.002 && v.box[3] <= q.bottom + 0.002,
    );
    const lines = groupReceiptOpticalLines(inside).map((row) =>
      row.map((v) => v.text).join(" "),
    );
    routes[q.field] = "review";
    if (q.field === "merchant" && first) {
      const title = inside.find(
        (v) =>
          near(v.text, first) &&
          !/receipt|invoice|vat reg|owned by/i.test(v.text),
      );
      if (title) {
        p.merchantName = title.text;
        routes.merchant = "clover";
      }
    }
    if (q.field === "items" && proof.total) {
      const items = pricedSectionItems(
        lines,
        Math.round(Number(proof.total) * 100),
      );
      if (items) {
        p.items = items;
        routes.items =
          proof.items &&
          !items.every(
            (item, i) =>
              key(item.description) ===
                key(proof.items?.[i]?.description ?? "") &&
              item.amount === proof.items?.[i]?.amount,
          )
            ? "review"
            : "clover";
      }
    }
    if (q.field === "date" || q.field === "total") {
      const combined = phReceiptSections([
        ...rows.filter((v) => v.box[3] < q.top || v.box[1] > q.bottom),
        ...inside,
      ]);
      if (
        q.field === "date" &&
        combined?.date &&
        (combined.date === proof.date ||
          combined.date === alt?.date ||
          (!proof.date && !alt?.date))
      ) {
        p.billDate = combined.date + "T00:00:00.000Z";
        routes.date = "clover";
      }
      if (q.field === "total" && combined?.items && combined.total) {
        p.total = combined.total;
        routes.total = "clover";
      }
    }
  }
  const unresolved = requests.filter((q) => routes[q.field] === "review");
  let backupCalls = 0;
  if (backup && unresolved.length) {
    const regions = unresolved.map((q) => {
      const top = Math.max(0, Math.floor(frame.height * q.top)),
        end = Math.min(frame.height, Math.ceil(frame.height * q.bottom));
      return {
        field: q.field,
        image: {
          width: frame.width,
          height: end - top,
          data: frame.data.subarray(top * stride, end * stride),
        },
      };
    });
    backupCalls++;
    const suggestions = await backup(regions).catch(
      () => ({}) as Partial<Record<Field, string[]>>,
    );
    if (
      unresolved.some((q) => q.field === "items") &&
      unresolved.some((q) => q.field === "total") &&
      Array.isArray(suggestions.total) &&
      Array.isArray(suggestions.items)
    ) {
      const relevant = unresolved.filter(
        (q) => q.field === "items" || q.field === "total",
      );
      const anchors = [...rows, ...boxes]
        .filter((v) =>
          relevant.some(
            (q) => v.box[1] >= q.top - 0.002 && v.box[3] <= q.bottom + 0.002,
          ),
        )
        .map((v) => v.text);
      const pair = reconcileSectionSuggestions(
        suggestions.total,
        suggestions.items,
        anchors,
      );
      if (pair && !hasIdentifierOnlyLabel(pair.items, rows.map(row => row.text))) {
        p.total = pair.total;
        p.items = pair.items;
        p.itemAmountsNeedReview = true;
        routes.items = "backup_suggestion";
        routes.total = "backup_suggestion";
      }
    }
    for (const { field } of unresolved) {
      if (routes[field] === "backup_suggestion") continue;
      const lines = suggestions[field];
      if (
        !Array.isArray(lines) ||
        !lines.length ||
        lines.length > 200 ||
        lines.some((v) => typeof v !== "string" || v.length > 320)
      )
        continue;
      if (field === "items" && proof.total) {
        const items = pricedSectionItems(
          lines,
          Math.round(Number(proof.total) * 100),
        );
        if (items && !hasIdentifierOnlyLabel(items, rows.map(row => row.text))) {
          p.items = items;
          routes.items = "backup_suggestion";
        }
      } else if (
        field === "merchant" &&
        lines.length === 1 &&
        first &&
        near(lines[0], first)
      ) {
        p.merchantName = lines[0];
        routes.merchant = "backup_suggestion";
      } else if (field === "total" || field === "date") {
        const q = unresolved.find((v) => v.field === field)!;
        const optical = lines.map((text) => ({
          text,
          box: [0, q.top, 1, q.bottom] as [number, number, number, number],
        }));
        const checked = phReceiptSections([
          ...rows.filter((v) => v.box[3] < q.top || v.box[1] > q.bottom),
          ...optical,
        ]);
        if (field === "total" && checked?.total && checked.items) {
          p.total = checked.total;
          routes.total = "backup_suggestion";
        }
        if (
          field === "date" &&
          checked?.date &&
          (!proof.date ||
            checked.date === proof.date ||
            checked.date === alt?.date)
        ) {
          p.billDate = checked.date + "T00:00:00.000Z";
          routes.date = "backup_suggestion";
        }
      }
    }
  }
  if (
    Object.values(routes).some(
      (v) => v === "review" || v === "backup_suggestion",
    )
  ) {
    p.confidence = Math.min(p.confidence, 45);
    if (routes.items === "review" || routes.items === "backup_suggestion")
      p.itemAmountsNeedReview = true;
  }
  return {
    preview: p,
    routes,
    fraction,
    calls: 1,
    outcome: timings.outcome,
    backupCalls,
  };
}
