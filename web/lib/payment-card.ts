import { paymentCard, type CardMethod } from "../../shared/payment-card";

export async function renderPaymentCard(
  message: string,
  methods: CardMethod[],
) {
  const { lines, codes } = paymentCard(message, methods);
  const images = await Promise.all(
    codes.map(async ({ uri }) => {
      const img = new Image();
      img.src = uri;
      await img.decode();
      return img;
    }),
  );
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  const font = (bold: boolean) =>
    bold ? "bold 42px Arial, sans-serif" : "37px Arial, sans-serif";
  function wrap(value: string, width: number) {
    const out: string[] = [];
    let line = "";
    for (const word of value.split(/\s+/)) {
      if (line && ctx!.measureText(line + " " + word).width > width) {
        out.push(line);
        line = "";
      }
      if (line) line += " ";
      for (const ch of word) {
        if (ctx!.measureText(line + ch).width > width) {
          out.push(line);
          line = "";
        }
        line += ch;
      }
    }
    if (line) out.push(line);
    return out;
  }
  const rows = lines.map((s, i) => {
    const bold =
      i === 0 || s.startsWith("Payment options for") || s === "Bank details";
    ctx.font = font(bold);
    return { bold, parts: wrap(s, 952) };
  });
  ctx.font = "bold 32px Arial, sans-serif";
  const labels = codes.map((c) => wrap(c.label, 464));
  const heights = labels
    .filter((_, i) => i % 2 === 0)
    .map(
      (_, i) =>
        520 +
        Math.max(labels[2 * i].length, labels[2 * i + 1]?.length ?? 0) * 40,
    );
  const height =
    206 +
    rows.reduce((h, r) => h + 16 + r.parts.length * 54, 0) +
    heights.reduce((a, b) => a + b, 0);
  if (height > 15000) throw Error("Card too large");
  canvas.height = height;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 1080, height);
  const bg = ctx.createLinearGradient(0, 0, 1080, 0);
  bg.addColorStop(0, "#00acc1");
  bg.addColorStop(1, "#5cdbbb");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1080, 16);
  ctx.textBaseline = "top";
  ctx.font = "bold 48px Arial, sans-serif";
  ctx.fillStyle = "#007e8e";
  ctx.fillText("Clover   /   Payment request", 64, 55);
  let y = 144;
  for (const row of rows) {
    ctx.font = font(row.bold);
    ctx.fillStyle = row.bold ? "#006d79" : "#202936";
    for (const s of row.parts) {
      ctx.fillText(s, 64, y);
      y += 54;
    }
    y += 16;
  }
  ctx.textAlign = "center";
  ctx.font = "bold 32px Arial, sans-serif";
  ctx.fillStyle = "#202936";
  for (const [i, img] of images.entries()) {
    const x = images.length === 1 ? 540 : 290 + (i % 2) * 500;
    const factor = 432 / Math.max(img.width, img.height);
    const w = Math.round(img.width * factor),
      h = Math.round(img.height * factor);
    ctx.imageSmoothingEnabled = factor < 1;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      img,
      Math.round(x - w / 2),
      Math.round(y + 240 - h / 2),
      w,
      h,
    );
    labels[i].forEach((s, k) => ctx.fillText(s, x, y + 480 + k * 40));
    if (i % 2) y += heights[Math.floor(i / 2)];
  }
  return new Promise<File>((resolve, reject) =>
    canvas.toBlob(
      (b) =>
        b
          ? resolve(new File([b], "Clover-payment.png", { type: "image/png" }))
          : reject(Error("PNG unavailable")),
      "image/png",
    ),
  );
}
