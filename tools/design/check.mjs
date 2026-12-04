// A change detector, not a claim that the initial inventory has pixel parity.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const target = process.argv[2];
if (!["mobile", "web"].includes(target)) throw Error("Expected mobile or web");
const list = execFileSync(
  "git",
  [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    target,
    "shared",
  ],
  { encoding: "utf8", maxBuffer: 32e6 },
).split("\0");
const current = {};
for (const path of list.sort()) {
  if (
    !fs.existsSync(path) ||
    !fs.statSync(path).isFile() ||
    /\/(scripts|tests|__tests__|prisma|workers)\//.test(path)
  )
    continue;
  if (
    !/\.(tsx|jsx|css|scss|html|swift|kt|svg|png|webp|jpe?g|gif|avif|woff2?|ttf|otf)$/.test(
      path,
    ) &&
    !/(?:theme|style|token|color|typograph|palette|layout|design|icon|font)[^/]*\.(ts|js|json)$/i.test(
      path,
    )
  )
    continue;
  current[path] = createHash("sha256")
    .update(fs.readFileSync(path))
    .digest("hex");
}
const dir = "tools/design/" + target;
const baseline = JSON.parse(fs.readFileSync(dir + "-inventory.json", "utf8"));
const reviews = JSON.parse(fs.readFileSync(dir + "-reviews.json", "utf8"));
let failures = 0;
for (const path of new Set([
  ...Object.keys(current),
  ...Object.keys(baseline),
  ...Object.keys(reviews),
])) {
  const review = reviews[path],
    digest = current[path] ?? "removed";
  if (!review && baseline[path] === digest) continue;
  if (
    review?.digest === digest &&
    /^https:\/\/www\.figma\.com\/design\/[^/]+\/.*[?&]node-id=\d+-\d+/.test(
      review.frame,
    ) &&
    review.check?.trim() &&
    (review.matchesDesign === true || review.ownerRequest?.trim())
  )
    continue;
  console.error(path, digest, "needs Figma review. See docs/design-parity.md");
  failures++;
}
if (failures) process.exitCode = 1;
else
  console.log(
    target,
    Object.keys(current).length,
    "UI sources checked against inventory and recorded reviews",
  );
