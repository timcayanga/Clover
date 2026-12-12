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
  // A stylized logo can be entirely absent above a tagline. Include the
  // website in the enlarged heading so the same visual read can check it.
  const domain = evidence.find(
    (r) => r.box[1] < 0.32 && /^www\.[a-z0-9.-]{5,50}$/i.test(r.text.trim()),
  );
  if (
    first &&
    domain &&
    first.box[1] > 0.08 &&
    first.box[1] < 0.2 &&
    evidence.some(
      (r) =>
        r.box[1] < domain.box[1] &&
        /^\d+ .+\b(?:road|street|avenue|blvd|drive)\b/i.test(r.text),
    ) &&
    !evidence.some(
      (r) => r.box[1] < domain.box[3] && /\d[.,]\d\d\b/.test(r.text),
    )
  ) {
    const middle = (domain.box[0] + domain.box[2]) / 2;
    const left = Math.floor(width * Math.max(0, middle - 0.24));
    return {
      left,
      top: 0,
      width: Math.min(width - left, Math.ceil(width * 0.48)),
      height: Math.min(height, Math.ceil(height * (domain.box[3] + 0.01))),
    };
  }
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
  // Inverted logos beside a large two-line heading are often read
  // out of order. Magnify the logo only when it sits above an address.
  const street = evidence.find(
    (r) =>
      r.box[1] < 0.55 &&
      /^\d+ .+\b(?:DR|RD|ST|AVE|BLVD)\.?$/i.test(r.text.trim()),
  );
  if (street) {
    const above = evidence.filter(
      (r) => r.box[3] < street.box[1] && street.box[1] - r.box[1] < 0.19,
    );
    const logo = above.find(
      (r) =>
        /^[A-Z]{4,16}$/.test(r.text) &&
        r.box[2] < 0.5 &&
        above.filter((t) => t.box[0] > r.box[2] && /^[A-Z]{3,20}$/.test(t.text))
          .length >= 2,
    );
    if (logo && street.box[1] > logo.box[1] + 0.01) {
      const left = Math.max(0, Math.floor((logo.box[0] - 0.05) * width)),
        top = Math.max(0, Math.floor((logo.box[1] - 0.115) * height));
      return {
        left,
        top,
        width: Math.ceil((logo.box[2] + 0.03) * width) - left,
        height: Math.floor(street.box[1] * height) - top,
        invertedCandidate: true,
      };
    }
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
  if (!("invertedCandidate" in box) && box.top === 0 && width <= 1400) {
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
  if ("invertedCandidate" in box) {
    const { left, top, width: cropWidth, height: cropHeight } = box;
    const crop = await sharp(jpeg)
      .extract({ left, top, width: cropWidth, height: cropHeight })
      .greyscale()
      .normalize()
      .png()
      .toBuffer();
    // Sample the lettering area. White margins can dominate the full logo.
    const sample = await sharp(crop)
      .extract({
        left: Math.floor(cropWidth * 0.22),
        top: Math.floor(cropHeight * 0.57),
        width: Math.max(1, Math.floor(cropWidth * 0.55)),
        height: Math.max(1, Math.floor(cropHeight * 0.26)),
      })
      .png()
      .toBuffer();
    const { channels } = await sharp(sample).stats();
    if (channels[0].mean >= 128) return jpeg;
    // Preserve the neighboring words and natural polarity. An isolated
    // inverted word can be expanded into an unrelated longer name.
    const detail = await sharp(jpeg)
      .extract({ left, top, width: width - left, height: cropHeight })
      .greyscale()
      .normalize()
      .resize(840, 660, { fit: "contain", background: "white" })
      .sharpen({ sigma: 1 })
      .png()
      .toBuffer();
    return sharp({
      create: {
        width: Math.max(width, 840),
        height: height + 676,
        channels: 3,
        background: "white",
      },
    })
      .composite([
        { input: detail, left: 0, top: 0 },
        { input: jpeg, left: 0, top: 676 },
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

// Remove large camera margins only for a complete register with the
// store header, product identifiers, item count and customer-copy footer.
// The audit source remains the untouched upload.
export function registerInkBox(raw: string, width: number, height: number) {
  if (height < 1500 || width < 900 || width >= height) return null;
  const lines = readReceiptOpticalEvidence(raw);
  if (
    !lines.some((r) => /ITEMS SOLD/i.test(r.text)) ||
    !lines.some((r) => /CUST[OU]MER COPY/i.test(r.text) && r.box[1] > 0.6) ||
    !lines.some((r) => /^ST#/.test(r.text)) ||
    lines.filter((r) => /\b\d{12}\b/.test(r.text)).length < 2
  )
    return null;
  const x = Math.min(...lines.map((r) => r.box[0])),
    y = Math.min(...lines.map((r) => r.box[1])),
    right = Math.max(...lines.map((r) => r.box[2])),
    bottom = Math.max(...lines.map((r) => r.box[3]));
  if (
    x < 0.12 ||
    right > 0.88 ||
    y < 0.08 ||
    bottom > 0.95 ||
    right - x < 0.25 ||
    bottom - y < 0.45
  )
    return null;
  const left = Math.floor((x - 0.06) * width),
    top = Math.floor((y - 0.065) * height);
  return {
    left,
    top,
    width: Math.ceil((right + 0.06) * width) - left,
    height: Math.min(height, Math.ceil((bottom + 0.05) * height)) - top,
  };
}

// Keep the whole image. For a short, dense table give the existing single
// vision request an enlarged copy above it. Never replace the source bytes.
export async function withTableDetail(
  jpeg: Buffer,
  raw: string,
  width: number,
  height: number,
) {
  const lines = readReceiptOpticalEvidence(raw);
  const starts = lines.filter((l) =>
    /^(?:tax invoice|item(?:s)?(?: qty.*)?)$/i.test(l.text.trim()),
  );
  const ends = lines.filter((l) =>
    /^(?:sub ?total|item\(s\)|total incl)\b/i.test(l.text.trim()),
  );
  if (!starts.length || !ends.length || height < 600) return jpeg;
  const top = Math.min(...starts.map((l) => l.box[1]));
  const end = Math.min(
    ...ends.filter((l) => l.box[1] > top + 0.035).map((l) => l.box[1]),
  );
  if (!Number.isFinite(end) || end - top > 0.3) return jpeg;
  const rows = lines.filter((l) => l.box[1] >= top && l.box[1] <= end);
  if (rows.length < 5 || !rows.some((l) => /\d+[.,]\d\d/.test(l.text)))
    return jpeg;
  const left = Math.max(
    0,
    Math.floor((Math.min(...rows.map((l) => l.box[0])) - 0.035) * width),
  );
  const right = Math.min(
    width,
    Math.ceil((Math.max(...rows.map((l) => l.box[2])) + 0.035) * width),
  );
  const y = Math.max(0, Math.floor((top - 0.015) * height));
  const h = Math.min(height, Math.ceil((end + 0.02) * height)) - y;
  if (right - left < 80 || h < 45 || right - left > 1100) return jpeg;
  const { default: sharp } = await import("sharp");
  const detail = await sharp(jpeg)
    .extract({ left, top: y, width: right - left, height: h })
    .greyscale()
    .normalize()
    .resize({ width: 1100, height: 900, fit: "inside" })
    .sharpen({ sigma: 0.65 })
    .png()
    .toBuffer({ resolveWithObject: true });
  // Stack the detail above the original so tall scans retain readable type.
  const w = Math.max(width, detail.info.width);
  return sharp({
    create: {
      width: w,
      height: height + detail.info.height + 20,
      channels: 3,
      background: "white",
    },
  })
    .composite([
      { input: detail.data, left: 0, top: 0 },
      { input: jpeg, left: 0, top: detail.info.height + 20 },
    ])
    .jpeg({ quality: 94 })
    .toBuffer();
}

// Some photographed registers have readable tender lines and a nearly
// empty OCR band directly above them. Magnify that band alongside the
// intact page in the same consented request. Keep original coordinates.
export function missingRegisterBox(raw: string, width: number, height: number) {
  const lines = readReceiptOpticalEvidence(raw);
  const cash = lines.filter((l) =>
    /^cash(?: tend(?:ered)?)?$/i.test(l.text.trim()),
  );
  if (
    cash.length !== 1 ||
    !lines.some((l) => /^# *items/i.test(l.text)) ||
    !lines.some((l) => /^change/i.test(l.text))
  )
    return null;
  const y = cash[0].box[1];
  const band = lines.filter((l) => l.box[1] >= y - 0.15 && l.box[1] < y);
  if (band.length < 4 || band.some((l) => /^subtotal\b/i.test(l.text)))
    return null;
  const left = Math.max(
    0,
    Math.floor((Math.min(...band.map((l) => l.box[0])) - 0.07) * width),
  );
  const top = Math.max(0, Math.floor((y - 0.16) * height));
  const right = Math.min(
    width,
    Math.ceil((Math.max(...band.map((l) => l.box[2])) + 0.07) * width),
  );
  const bottom = Math.min(height, Math.ceil((y + 0.05) * height));
  if (!(right - left >= 160 && bottom - top >= 90 && right - left <= 950))
    return null;
  return { left, top, width: right - left, height: bottom - top };
}
