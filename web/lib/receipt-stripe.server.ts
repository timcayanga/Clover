import type { ImagePreview } from "./import-image-validation.server";

// A narrow vertical red roll-end stripe can obscure black ink in the price
// column. Use its red channel for OCR only. Keep the colour original for
// evidence, image classification and any consented visual fallback.
export async function receiptInkPreview(
  image: ImagePreview,
): Promise<ImagePreview> {
  const { width, height, data } = image;
  if (
    height > 900 ||
    height < 220 ||
    width >= height ||
    data.length !== width * height * 3
  )
    return image;
  const columns = new Uint32Array(width);
  let count = 0,
    rows = 0;
  for (let y = 0; y < height; y++) {
    let marked = false;
    for (let x = 0; x < width; x++) {
      const i = 3 * (y * width + x),
        red = data[i];
      if (red > 110 && red - data[i + 1] > 55 && red - data[i + 2] > 50) {
        columns[x]++;
        count++;
        marked = true;
      }
    }
    if (marked) rows++;
  }
  if (
    rows < height * 0.55 ||
    count < width * height * 0.005 ||
    count > width * height * 0.06
  )
    return image;
  let left = 0,
    right = width - 1;
  for (let n = 0; n + columns[left] <= count * 0.05; left++) n += columns[left];
  for (let n = 0; n + columns[right] <= count * 0.05; right--)
    n += columns[right];
  if (left < width * 0.5 || right > width * 0.97 || right - left > width * 0.14)
    return image;
  const { default: sharp } = await import("sharp");
  // Red ink also darkens the red channel. Compensate for excess red
  // above a warm paper tint, retaining neutral dark strokes at crossings.
  const gray = Buffer.alloc(width * height);
  for (let i = 0; i < gray.length; i++) {
    const red = data[3 * i], green = data[3 * i + 1];
    gray[i] = Math.min(255, Math.round(red + 0.6 * Math.max(0, red - green - 42)));
  }
  const result = await sharp(gray, { raw: { width, height, channels: 1 } })
    .resize({ height: 1200 })
    .normalise()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: result.data, width: result.info.width, height: result.info.height };
}
