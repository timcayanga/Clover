// Offline, weak supervision from independently labeled receipt fields.
// No text, merchant identifiers or reference values enter the exported weights.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { features, key, score, pairs } from "../lib/receipt-layout-features";
type Sample = { f: number[]; y: number; fold: number; image: string };
const links: Sample[] = [];
const merchants: Sample[] = [],
  items: Sample[] = [],
  seen = new Set<string>();
for (const line of fs
  .readFileSync(process.argv[2], "utf8")
  .trim()
  .split("\n")) {
  const { r, e, review } = JSON.parse(line);
  if (!r.sha256 || r.sha256 !== e.sha256 || seen.has(e.sha256))
    throw Error("Invalid training digest");
  seen.add(e.sha256);
  const names = r.merchant.split("|").map(key);
  const fold = createHash("sha256").update(names[0]).digest()[0] % 5;
  const group = { fold, image: r.sha256 };
  const prices = new Set<string>(
    r.items.flatMap(([s, v]: [string, number]) =>
      s.split("|").map((a) => key(a) + "@" + v),
    ),
  );
  const boxes = e.primary.opticalLines;
  const candidates = pairs(boxes);
  const verified = new Map<number, number>();
  if (review) {
    if (
      createHash("sha256").update(JSON.stringify(boxes)).digest("hex") !==
      review.boxesSha256
    )
      throw Error("Reviewed box order or content changed");
    for (const [name, price] of review.links) {
      if (
        verified.has(price) ||
        !candidates.some((c) => c.name === name && c.price === price)
      )
        throw Error(
          "Invalid or unreachable reviewed link " + name + " " + price,
        );
      verified.set(price, name);
    }
  }
  for (const pair of candidates) {
    const name = boxes[pair.name].text.trim();
    const y = +[name, name.replace(/^\d+\s*(?:x\s+)?/i, "")].some((a) =>
      prices.has(key(a) + "@" + pair.cents),
    );
    links.push({
      ...group,
      f: pair.f,
      y: verified.has(pair.price)
        ? Number(verified.get(pair.price) === pair.name)
        : y,
    });
  }
  for (const [i, row] of features(e.primary.opticalLines).entries()) {
    if (i < 10)
      merchants.push({ ...group, f: row.f, y: +names.includes(key(row.text)) });
    if (row.price)
      items.push({
        ...group,
        f: row.f,
        y: +[row.label, row.label.replace(/^\d+\s+(?:x\s+)?/i, "")].some((a) =>
          prices.has(key(a) + "@" + row.price),
        ),
      });
  }
}
function fit(rows: Sample[]) {
  if (!rows.some((r) => r.y) || !rows.some((r) => !r.y))
    throw Error("Missing class");
  const w = rows[0].f.map(() => 0);
  for (let epoch = 0; epoch < 900; epoch++) {
    const g = w.map((x, i) => (i ? x * 0.65 : 0));
    for (const { f, y } of rows) {
      const d = score(f, w) - y;
      for (let i = 0; i < w.length; i++) g[i] += d * f[i];
    }
    for (let i = 0; i < w.length; i++) w[i] -= (g[i] * 0.65) / rows.length;
  }
  console.error(rows.length, rows.filter((r) => r.y).length);
  return w.map((v) => +v.toFixed(7));
}
// Group by normalized primary merchant. Estimate pair ranking separately
// from whole-receipt accuracy. Identical prices can yield noisy positives.
if (process.argv.includes("--cross-validate")) {
  for (const [role, data] of Object.entries({ merchants, items, links })) {
    let squared = 0,
      priorSquared = 0,
      positive = 0,
      top = 0,
      possible = 0,
      images = 0;
    for (let k = 0; k < 5; k++) {
      const train = data.filter((r) => r.fold !== k),
        w = fit(train);
      const prior = train.reduce((n, r) => n + r.y, 0) / train.length;
      const best = new Map<
        string,
        { rank: number; y: number; possible: boolean }
      >();
      for (const r of data.filter((r) => r.fold === k)) {
        const rank = score(r.f, w);
        squared += (rank - r.y) ** 2;
        priorSquared += (prior - r.y) ** 2;
        positive += r.y;
        const old = best.get(r.image);
        best.set(r.image, {
          ...(old && old.rank >= rank ? old : { rank, y: r.y }),
          possible: !!r.y || !!old?.possible,
        });
      }
      for (const b of best.values()) {
        images++;
        top += b.y;
        possible += Number(b.possible);
      }
    }
    console.error(
      JSON.stringify({
        role,
        rows: data.length,
        positive,
        brier: squared / data.length,
        constantBrier: priorSquared / data.length,
        ...(role === "merchants" ? { images, top, possible } : {}),
      }),
    );
  }
}
console.log(
  "export const layoutWeights = " +
    JSON.stringify({
      images: seen.size,
      merchant: fit(merchants),
      item: fit(items),
      link: fit(links),
    }) +
    ";",
);
