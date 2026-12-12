// From web/: tsx scripts/replay-ph-receipt-sections.ts input.ndjson
// Each line: {"image":"image.jpg","evidence":"phone.json","id":"receipt-id"}.
// The phone file holds the actual native envelope, including the original-byte hash.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { getBoundedImportImagePreview } from "../lib/import-image-validation.server";
import { deviceBillRead } from "../lib/receipt-progressive.server";
import { experimentPhSections } from "../lib/ph-receipt-region-experiment";
import { shutdownLocalReceiptOcr } from "../lib/local-receipt-ocr.server";
import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";

async function main() {
  const manifest = resolve(process.argv[2]);
  for (const line of (await readFile(manifest, "utf8")).trim().split(/\r?\n/)) {
    const { id, image, evidence } = JSON.parse(line);
    const root = dirname(manifest);
    const [bytes, raw] = await Promise.all([
      readFile(resolve(root, image)),
      readFile(resolve(root, evidence), "utf8"),
    ]);
    const env = JSON.parse(raw);
    if (createHash("sha256").update(bytes).digest("hex") !== env.sha256)
      throw new Error("Photo and phone evidence differ for " + id);
    const primary = normalizeDeviceTextEvidence(env.primary),
      witness = normalizeDeviceTextEvidence(env.witness);
    const read = deviceBillRead(env, "PHP", bytes);
    const base =
      read?.verified ??
      read?.suggestion ??
      read?.spelling ??
      read?.fieldEvidence;
    if (!base || !primary?.wordRows || read?.invoiceOnly) {
      console.log(JSON.stringify({ id, status: "outside experiment" }));
      continue;
    }
    const start = performance.now();
    const result = await experimentPhSections(
      base,
      primary.wordRows,
      witness?.wordRows ?? [],
      await getBoundedImportImagePreview(bytes),
    );
    if (!result) {
      console.log(JSON.stringify({ id, status: "outside experiment" }));
      continue;
    }
    const { preview, routes, fraction, calls } = result;
    console.log(
      JSON.stringify({
        id,
        routes,
        cropFraction: fraction,
        cloverCalls: calls,
        hostMs: Math.round(performance.now() - start),
        merchant: preview.merchantName,
        date: preview.billDate,
        currency: preview.currency,
        total: preview.total,
        items: preview.items.map((i) => [i.description, i.amount]),
      }),
    );
  }
}
main()
  .finally(shutdownLocalReceiptOcr)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
