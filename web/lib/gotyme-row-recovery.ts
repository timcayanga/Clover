import { completeGoTymeRead, goTymePage } from "./gotyme-pages";

// Only a single damaged movement cell on a regularly spaced printed table.
// Require a unique physical row grid and a matching balance on both reads.
// This supplies OCR text only. The full document must still reconcile.
type Frame = { data: Uint8Array; width: number; height: number };
function rowGrid({ data, width, height }: Frame, count: number) {
  const bands: { top: number; bottom: number }[] = [];
  const left = Math.round(width * 0.64),
    right = Math.floor(width * 0.95);
  for (let y = 0; y < height; y++) {
    let dark = 0;
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 3;
      if (data[i] + data[i + 1] + data[i + 2] < 480) dark++;
    }
    if (dark < 5 || dark > width * 0.23) continue;
    const last = bands.at(-1);
    if (last && y - last.bottom <= 3) last.bottom = y;
    else bands.push({ top: y, bottom: y });
  }
  const rows = bands.filter((b) => b.bottom - b.top > height * 0.0025);
  const grids = [];
  for (let i = 0; i <= rows.length - count; i++) {
    const pitch = (rows[i + count - 1].top - rows[i].top) / (count - 1);
    if (pitch < height * 0.018 || pitch > height * 0.045) continue;
    const grid = rows.slice(i, i + count);
    if (
      grid.every(
        (r, j) =>
          Math.abs(r.top - rows[i].top - j * pitch) < pitch * 0.09 &&
          r.bottom - r.top < pitch * 0.5,
      )
    )
      grids.push(grid);
  }
  return grids.length === 1 ? grids[0] : null;
}
const cents = (s: string) => Number(s.replace(/[,.]/g, ""));
export async function recoverGoTymeCell(
  text: string,
  frame: Frame,
  read: (bytes: Buffer) => Promise<string>,
) {
  if (!goTymePage(text) || frame.width < 800 || frame.width > 2400) return null;
  const lines = text.split("\n");
  const rows = lines.flatMap((line, i) =>
    /\d-\d\d-\d{4}/.test(line) ? [i] : [],
  );
  if (rows.length < 5 || rows.length > 60) return null;
  const bad = rows.filter(
    (i) => !/[\d.,]+\s+[\d.,]+\s+[\d.,n]+\s*$/.test(lines[i]),
  );
  if (bad.length !== 1) return null;
  const i = bad[0],
    index = rows.indexOf(i);
  if (!index) return null;
  const movement = lines[i].match(
    /^(.*?\s+)(\S+)\s+(\S+)\s+([\d,]+\.\d\d)\s*$/,
  );
  const prior = lines[rows[index - 1]].match(/\s([\d,]+(?:\.\d\d)?)\s*$/);
  if (
    !movement ||
    !prior ||
    !(movement[2] === "0.00" || movement[3] === "0.00")
  )
    return null;
  const band = rowGrid(frame, rows.length)?.[index];
  if (!band) return null;
  const left = Math.floor(frame.width * 0.63),
    width = Math.floor(frame.width * 0.35);
  const margin = Math.round(frame.height * 0.0055);
  if (band.top < margin || band.bottom + margin >= frame.height) return null;
  const { default: sharp } = await import("sharp");
  const bytes = await sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: 3 },
  })
    .extract({
      left,
      width,
      top: band.top - margin,
      height: band.bottom - band.top + 1 + margin * 2,
    })
    .resize(width * 4)
    .png()
    .toBuffer();
  const cells = (await read(bytes))
    .trim()
    .match(/^([\d,]+\.\d\d)[ \t]+([\d,]+\.\d\d)[ \t]+([\d,]+\.\d\d)$/);
  if (!cells || cents(cells[3]) !== cents(movement[4])) return null;
  const credit = cents(cells[1]),
    debit = cents(cells[2]);
  if (
    ![credit, debit, cents(prior[1]), cents(cells[3])].every(
      Number.isSafeInteger,
    )
  )
    return null;
  if (
    (credit === 0) !== (movement[2] === "0.00") ||
    (debit === 0) !== (movement[3] === "0.00") ||
    cents(prior[1]) + credit - debit !== cents(cells[3])
  )
    return null;
  lines[i] = movement[1] + cells.slice(1).join(" ");
  const result = lines.join("\n");
  return completeGoTymeRead(result) ? result : null;
}
