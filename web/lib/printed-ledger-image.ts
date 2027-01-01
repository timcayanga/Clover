type Frame = { width: number; height: number; data: Uint8Array };
// Layout only selects an OCR profile. Never assign a bank from colours.
export function printHint({ width, height, data }: Frame) {
  if (width < 600 || width / height < 0.68 || width / height > 0.8) return null;
  let blueLines = 0,
    title = 0,
    subtitle = 0,
    left = 0;
  for (let y = 6; y < 35; y++) {
    let blue = 0;
    for (let x = 0; x < 160; x++) {
      const i =
        3 *
        (Math.floor((height * y) / 240) * width +
          Math.floor((width * x) / 160));
      if (data[i + 2] - data[i] > 95 && data[i + 2] > 140) blue++;
      if (data[i] + data[i + 1] + data[i + 2] < 600) {
        if (x < 85) left++;
        else if (y >= 12 && y <= 17) title++;
        else if (y >= 20 && y <= 24) subtitle++;
      }
    }
    if (blue >= 108 && blue < 148) blueLines++;
  }
  if (blueLines >= 2) return "blue";
  return left < 10 && title > 24 && subtitle > 8 ? "right" : null;
}

// Bring alternating lavender bands to white using the blue channel.
// Invert white-on-blue header text only inside the printed table.
export async function ledgerContrast({ data, width, height }: Frame) {
  const pixels = Buffer.allocUnsafe(width * height);
  for (let row = 0; row < height; row++) {
    const y = row * width * 3;
    let blue = 0;
    for (let j = 0; j < 9; j++) {
      const k = y + Math.floor(width * (0.11 + 0.09 * j)) * 3;
      if (data[k + 2] - data[k] > 95) blue++;
    }
    for (let x = 0; x < width; x++) {
      const p = y + x * 3;
      pixels[row * width + x] =
        blue >= 5 && x / width > 0.082 && x / width < 0.918
          ? 255 - data[p]
          : Math.min(255, Math.max(0, (data[p + 2] - 40) * 1.26));
    }
  }
  const { default: sharp } = await import("sharp");
  return sharp(pixels, { raw: { width, height, channels: 1 } })
    .greyscale()
    .resize({ height: Math.min(height * 2, 3200) })
    .png()
    .toBuffer();
}
export function printedWalletTable(text: string) {
  return (
    (/GCash\s+Transaction\s+Histor/i.test(text) &&
      /\d{4}-\d\d-\d\d\s+to\s+\d{4}-\d\d-\d\d/i.test(text)) ||
    (/Date and Time\s+Description\s+Reference No\.?\s+Debit\s+Credit\s+Balance/i.test(
      text,
    ) &&
      /\bGCash\b|Transfer from 09\d{9} to 09\d{9}/i.test(text) &&
      /\d{4}-\d\d-\d\d\s+\d\d:\d\d/.test(text))
  );
}
