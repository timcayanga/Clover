// Dense registers can put product names and extensions on opposite sides
// of a sloping row. Find the horizontal ink bands independently of OCR boxes.
async function denseRegister(image, lines, recognize, sharp) {
  const cy = (l) => l.box.reduce((s, p) => s + p[1], 0) / 4,
    cx = (l) => l.box.reduce((s, p) => s + p[0], 0) / 4;
  const sorted = [...lines].sort((a, b) => cy(a) - cy(b)),
    one = (re) => {
      const m = sorted.filter((l) => re.test(l.text));
      return m.length === 1 ? m[0] : null;
    };
  const count = one(/^#? *ITEMS SOLD +\d+$/i),
    head = one(/^ST#? +\d+ .*TER .*TR#/i),
    sub = one(/^SUBTOTAL\.?$/i),
    tax = one(/^TAX +\d/i),
    total = one(/^TOTAL$/i);
  if (!count || !head || !sub || !tax || !total) return null;
  const n = Number(count.text.match(/\d+/)[0]),
    start = Math.round(cy(head)),
    end = Math.round(cy(sub));
  if (
    n < 30 ||
    n > 100 ||
    end <= start ||
    end - start > 2400 ||
    cy(tax) <= end ||
    cy(total) <= cy(tax)
  )
    return null;
  const { width: w, height: h, data } = image,
    span = Math.round(head.box[1][0] - head.box[0][0]),
    left = Math.round(head.box[0][0] - span * 0.02),
    right = left + Math.round(span * 1.06),
    mid = (left + right) / 2,
    pitch = (end - start) / (n + 1);
  if (
    left < 1 ||
    right >= w ||
    pitch < 8 ||
    pitch > 20 ||
    span < 14 * pitch ||
    span > 32 * pitch
  )
    return null;
  const money = (t) =>
    /^\d+\.\d\d$/.test(t) ? Math.round(Number(t) * 100) : NaN;
  const adjacent = (l) =>
    sorted.filter(
      (t) =>
        cx(t) > mid + span * 0.3 &&
        Math.abs(cy(t) - cy(l)) < pitch * 0.46 &&
        money(t.text) > 0,
    );
  const recap = [sub, tax, total].map(adjacent);
  if (recap.some((r) => r.length !== 1)) return null;
  const [subtotal, levy, payable] = recap.map((r) => money(r[0].text));
  if (
    subtotal + levy !== payable ||
    !sorted.some((l) => l.text === recap[2][0].text + " TOTAL PURCHASE")
  )
    return null;
  const tender = one(/^DEBIT TEND$/i);
  if (
    !tender ||
    adjacent(tender).length !== 1 ||
    money(adjacent(tender)[0].text) !== payable
  )
    return null;
  const peaks = [],
    step = Math.round(pitch * 5.35),
    pad = Math.round(pitch),
    radius = Math.round(pitch * 0.27);
  const edge = 4 * pad + Math.ceil((right - left) * 0.08);
  if (start < edge || end + edge + step >= h) return null;
  for (let base = start - 2 * pad + 3; base < end; base += step) {
    let best = -1,
      angle,
      hist;
    for (let k = -8; k <= 8; k++) {
      const a = k * 0.01,
        t = Array.from({ length: step + 2 * pad }, (_, j) => {
          let s = 0;
          for (let x = left; x < right; x++)
            s += Math.max(
              0,
              115 -
                data[
                  3 * (Math.round(base - pad + j + (x - mid) * a) * w + x) + 1
                ],
            );
          return s;
        });
      const score = t.reduce((n, x) => n + x * x, 0);
      if (score > best) {
        best = score;
        angle = a;
        hist = t;
      }
    }
    const sum = (k) =>
      hist.slice(k - radius, k + radius + 1).reduce((s, x) => s + x, 0);
    for (let j = pad; j < pad + step; j++) {
      const y = base + j - pad;
      if (
        y <= start + pitch * 0.45 ||
        y >= end - pitch * 0.45 ||
        sum(j) < span * 4
      )
        continue;
      let peak = true;
      for (let k = 1; k <= Math.floor(pitch * 0.45); k++)
        if (sum(j) <= sum(j - k) || sum(j) < sum(j + k)) peak = false;
      if (peak && (!peaks.length || y - peaks.at(-1).y > pitch * 0.45))
        peaks.push({ y, a: angle });
    }
  }
  if (peaks.length < n || peaks.length > n * 1.3) return null;
  const inputs = [];
  for (const row of peaks) {
    const { y, a } = row,
      H = Math.round(pitch * 1.08),
      W = right - left,
      buf = Buffer.alloc(H * W);
    for (let i = 0; i < W; i++)
      for (let j = 0; j < H; j++)
        buf[j * W + i] =
          data[
            3 *
              (Math.round(
                y + j - Math.floor((H - 1) / 2) + (left + i - mid) * a,
              ) *
                w +
                left +
                i) +
              1
          ];
    const x = Math.round(W * 0.755),
      width = Math.round(((W - x) * 48) / H);
    const pixels = await sharp(buf, {
      raw: { width: W, height: H, channels: 1 },
    })
      .extract({ left: x, top: 0, width: W - x, height: H })
      .resize(width, 48)
      .linear(1.65, -75)
      .toColourspace("srgb")
      .raw()
      .toBuffer();
    row.box = [
      [x, y],
      [W, y],
      [W, y + H],
      [x, y + H],
    ];
    inputs.push({ width, data: pixels, box: row.box });
    row.cells = sorted.filter(
      (l) => Math.abs(cy(l) - y - (cx(l) - mid) * a) < pitch * 0.46,
    );
  }
  const read = await recognize(inputs, "latin");
  for (const row of peaks) {
    row.price = read.find((t) => t.box === row.box)?.text || "";
    row.labels = row.cells
      .filter(
        (t) =>
          t.box[0][0] >= left - pitch &&
          t.box[0][0] < left + span * 0.21 &&
          t.text.length >= 3,
      )
      .map((t) => t.text);
    row.prices = row.cells
      .filter((t) => cx(t) > mid + span * 0.29)
      .map((t) => t.text);
  }

  const text = sorted.map((t) => t.text).join("\n");
  if (
    /\b(?:refund|void|discount|coupon|return|unpaid|cashback|deposit|exchange|pending|declined|invoice|CAD|EUR|GBP)\b/i.test(
      text,
    )
  )
    return null;
  const brands = sorted.filter(
    (l) =>
      cy(l) < start &&
      /^[A-Za-z]{4,30}$/.test(l.text) &&
      text.toLowerCase().includes(l.text.toLowerCase() + ".com"),
  );
  const date = one(/^\d{2}\/\d{2}\/\d{2} .*\d\d:\d\d:\d\d$/);
  if (
    brands.length !== 1 ||
    !date ||
    !/\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY) +\d{5}\b/.test(
      text,
    ) ||
    /\b(?:CAD|EUR|GBP|MXN|REFUND|VOID|DISCOUNT|COUPON)\b/i.test(text) ||
    !sorted.some(
      (l) =>
        /^CHANGE DUE$/i.test(l.text) &&
        sorted.some(
          (t) =>
            cx(t) > cx(l) &&
            Math.abs(cy(t) - cy(l)) < pitch * 0.46 &&
            t.text === "0.00",
        ),
    ) ||
    !/DEBIT TEND/i.test(text) ||
    !/CHANGE DUE/i.test(text)
  )
    return null;
  const [m, d, y] = date.text.split(" ")[0].split("/").map(Number),
    day = new Date(Date.UTC(2000 + y, m - 1, d));
  if (
    day.getUTCMonth() !== m - 1 ||
    day.getUTCDate() !== d ||
    day.getTime() > Date.now() + 86400000
  )
    return null;
  const items = [];
  let pending = null,
    sum = 0;
  for (const row of peaks) {
    const labels = row.labels.filter((t) => /[A-Z]{2}/.test(t));
    const weight = row.labels.some((t) => /^\d+\.\d+ +[1l]b/i.test(t));
    if (weight !== Boolean(pending) || (!weight && labels.length !== 1))
      return null;
    let name =
      pending || labels[0].replace(/ +\d{5}[A-Z0-9]{5,}.*$/, "").trim();
    // A faded zero within an alphabetic word and a leading S in an imperial
    // weight are common glyph substitutions. Preserve all optical forms.
    name = name
      .replace(/\bSLB\b(?= +[A-Z0-9])/g, "5LB")
      .replace(/\b0(?=[A-Z]{3})/g, "O");
    const direct = row.prices
      .map((t) => /^(\d+\.\d\d)(?: *[A-Z0])?$/.exec(t))
      .filter(Boolean);
    const strip = /^[^\d-]*(\d+\.\d\d)(?: *[A-Z0%])?$/i.exec(row.price);
    if (direct.length > 1 || row.prices.some((t) => /- *\d|\d-/.test(t)))
      return null;
    const value = direct[0]?.[1] ?? strip?.[1];
    if (!value) {
      if (weight) return null;
      pending = name;
      continue;
    }
    pending = null;
    const cost = money(value);
    if (
      !(cost > 0) ||
      !name ||
      name.length > 80 ||
      /\b(?:total|tax|change|tend|payment)\b/i.test(name)
    )
      return null;
    // Remove edge bleed only when another same-priced row supplies the
    // complete uppercase label and the extra fragments contain lowercase.
    const prior = items.find(
      (i) =>
        i.cents === cost &&
        name.includes(" " + i.description + " ") &&
        /^[a-z]+ [A-Z ]+ [\da-z]+$/.test(name),
    );
    if (prior) name = prior.description;
    items.push({ description: name, cents: cost });
    sum += cost;
  }
  if (pending || items.length !== n || sum !== subtotal) return null;
  return {
    merchant: brands[0].text,
    day: day.toISOString(),
    items,
    subtotal,
    levy,
    payable,
    count: n,
    bands: peaks.map(({ y, a, price, prices, labels }) => ({
      y,
      a,
      price,
      prices,
      labels,
    })),
  };
}
module.exports = { denseRegister };
