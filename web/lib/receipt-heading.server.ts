import { readReceiptOpticalEvidence } from "./local-receipt-ocr-envelope";

// A small receipt on top of printed paper can put its logo halfway down
// the photo. Locate an unread band immediately above the shop phone.
// Never enlarge a detected price or send a second image/request.
export function missingHeadingBox(raw: string, width: number, height: number) {
  if (width >= height || height > 960 || width < 180) return null;
  const evidence = readReceiptOpticalEvidence(raw);
  // When OCR starts at a street address, preserve the unread logo above
  // it. Require a nearby domain and leave the complete price table visible.
  const first = [...evidence].sort((a, b) => a.box[1] - b.box[1])[0];
  if (
    first &&
    first.box[1] > 0.1 &&
    first.box[1] < 0.26 &&
    /^\d{1,6} .+\b(?:ave|avenue|street|st|road|rd|blvd|drive|dr)\.?$/i.test(
      first.text.trim(),
    ) &&
    evidence.some(
      (line) =>
        line.box[1] > first.box[1] &&
        line.box[1] < first.box[1] + 0.12 &&
        /[a-z]\.(?:com|net|org)\b/i.test(line.text),
    )
  ) {
    return {
      left: 0,
      top: 0,
      width,
      height: Math.floor(height * first.box[1]),
    };
  }
  if (height > 768) return null;
  const rows = evidence
    .filter((r) => r.box[0] < 0.54 && r.box[2] > 0.46 && r.box[1] < 0.55)
    .sort((a, b) => a.box[1] - b.box[1]);
  let y = 0;
  for (const r of rows) {
    const gap = r.box[1] - y;
    if (
      gap > 0.08 &&
      gap < 0.31 &&
      /^\+?\(?\d{2,4}\)?[ .-]*\d{3,4}[ .-]\d{4}$/.test(r.text.trim())
    ) {
      const x = (r.box[0] + r.box[2]) / 2;
      if (
        evidence.some((line) => {
          const cx = (line.box[0] + line.box[2]) / 2,
            cy = (line.box[1] + line.box[3]) / 2;
          return (
            Math.abs(cx - x) < 0.21 &&
            cy > y &&
            cy < r.box[1] &&
            /\d[.,]\d{2}\b/.test(line.text)
          );
        })
      )
        return null;
      return {
        left: Math.round(width * Math.max(0, Math.min(0.58, x - 0.21))),
        top: Math.round(y * height),
        width: Math.round(width * 0.42),
        height: Math.round(height * (gap + 0.015)),
      };
    }
    y = Math.max(y, r.box[3]);
  }
  return null;
}

export async function emphasizeMissingHeading(
  jpeg: Buffer,
  raw: string,
  width: number,
  height: number,
) {
  const box = missingHeadingBox(raw, width, height);
  if (!box) return jpeg;
  const { default: sharp } = await import("sharp");
  if (box.top === 0 && box.width === width) {
    const detail = await sharp(jpeg)
      .extract(box)
      .greyscale()
      .normalize()
      .resize(1400)
      .sharpen({ sigma: 1.2 })
      .png()
      .toBuffer({ resolveWithObject: true });
    return sharp({
      create: {
        width: 1400,
        height: detail.info.height + height + 16,
        channels: 3,
        background: "white",
      },
    })
      .composite([
        { input: detail.data, left: 0, top: 0 },
        {
          input: jpeg,
          left: Math.floor((1400 - width) / 2),
          top: detail.info.height + 16,
        },
      ])
      .jpeg({ quality: 96 })
      .toBuffer();
  }
  const [full, top] = await Promise.all([
    sharp(jpeg)
      .resize(620, 960, { fit: "contain", background: "white" })
      .png()
      .toBuffer(),
    sharp(jpeg)
      .extract(box)
      .resize(1000, 650, { fit: "contain", background: "white" })
      .greyscale()
      .normalize()
      .sharpen()
      .png()
      .toBuffer(),
  ]);
  return sharp({
    create: { width: 1640, height: 960, channels: 3, background: "white" },
  })
    .composite([
      { input: full, left: 0, top: 0 },
      { input: top, left: 630, top: 0 },
    ])
    .jpeg({ quality: 96 })
    .toBuffer();
}
