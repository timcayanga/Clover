// A change detector, not a claim that the initial inventory has pixel parity.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const target = process.argv[2];
if (!["mobile", "web"].includes(target)) throw Error("Expected mobile or web");
// Keep the original inventory immutable. Approvals belong in reviews.
const pinned = {
  mobile: "cb095b61b7615b24fe68f5bb44e15b8fd917e521dea1b20f5b9a8b3e9a4cbeb0",
  web: "a0ede29b10db25a6737aa34ae3d2f71030de1ff3c753c083fb0f29341682f9f4",
};
const dir = "tools/design/" + target;
const inventory = fs.readFileSync(dir + "-inventory.json");
if (createHash("sha256").update(inventory).digest("hex") !== pinned[target])
  throw Error(
    "Original design inventory changed. Restore it and document the affected frames in reviews.",
  );
const baseline = JSON.parse(inventory);
const reviews = JSON.parse(fs.readFileSync(dir + "-reviews.json", "utf8"));

// Vercel source archives can omit .git. Check the same app files there,
// excluding generated copies except for explicitly inventoried assets.
function walk(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = root + "/" + entry.name;
    if (
      ["node_modules", ".next", ".expo", "dist", ".vercel", ".git"].includes(
        entry.name,
      )
    )
      return [];
    if (path === "web/public/assets")
      return [
        ...new Set([...Object.keys(baseline), ...Object.keys(reviews)]),
      ].filter((k) => k.startsWith(path + "/"));
    return entry.isDirectory() ? walk(path) : [path];
  });
}
const list =
  process.argv.includes("--archive") || !fs.existsSync(".git")
    ? [...walk(target), ...walk("shared")]
    : execFileSync(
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
