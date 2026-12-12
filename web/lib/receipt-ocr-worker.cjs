// Local PP-OCRv5 inference. Models: PaddlePaddle/RapidAI, Apache-2.0.
// No uploaded image, transcript or customer identifier leaves this process.
const { performance } = require("node:perf_hooks");
const { parentPort } = require("node:worker_threads");
const sharp = require("sharp");
const ort = require("onnxruntime-node");
const cvModule = require("@techstark/opencv-js");
const { loadModelBytes } = require("./receipt-ocr-models.cjs");
// Bound a single scan to the processors actually available to its worker.
function recognitionThreads(available, quota, period) {
  const limit = quota > 0 && period > 0 ? Math.ceil(quota / period) : available;
  return Math.max(1, Math.min(4, available, limit));
}
function workerThreads() {
  const available = require("node:os").availableParallelism();
  if (process.platform !== "linux") return recognitionThreads(available);
  const { readFileSync } = require("node:fs");
  try {
    const [quota, period] = readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(/\s+/);
    return recognitionThreads(available, Number(quota), Number(period));
  } catch {
    try {
      const quota = Number(readFileSync("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", "utf8"));
      const period = Number(readFileSync("/sys/fs/cgroup/cpu/cpu.cfs_period_us", "utf8"));
      return recognitionThreads(available, quota, period);
    } catch {
      return Math.min(2, available);
    }
  }
}
const threads = workerThreads();
const sessions = new Map();
async function getModel(name) {
  if (!sessions.has(name))
    sessions.set(
      name,
      (async () => {
        const bytes = await loadModelBytes(name);
        const dictionary = name === "detection" ? [] : modelDictionary(bytes);
        return {
          session: await ort.InferenceSession.create(bytes, {
            executionProviders: ["cpu"],
            intraOpNumThreads: threads,
            interOpNumThreads: 1,
            // Idle model pools share the same CPU quota with the active recognizer.
            extra: { session: { intra_op: { allow_spinning: "0" } } },
          }),
          dictionary,
          // In the Korean model, Latin letters and digits sit beyond class 11,500.
          asciiGlyphs: name === "korean" ? dictionary.flatMap((char, i) => /^[ -~]$/.test(char) ? [i] : []) : null,
          numericGlyphs: dictionary.flatMap((char, index) => index && /^[0-9OoIlSBZ]$/.test(char) ? [index] : []),
        };
      })().catch(error => {
        sessions.delete(name);
        throw error;
      }),
    );
  return sessions.get(name);
}
// ONNX embeds the exact CTC alphabet. Never substitute a similarly named dictionary.
function protobufFields(bytes) {
  const fields = [];
  let i = 0;
  const varint = () => {
    let n = 0,
      shift = 0,
      b;
    do {
      b = bytes[i++];
      if (b === undefined || shift > 49)
        throw new Error("Invalid ONNX metadata");
      n += (b & 127) * 2 ** shift;
      shift += 7;
    } while (b & 128);
    return n;
  };
  while (i < bytes.length) {
    const tag = varint(),
      wire = tag & 7;
    if (wire === 2) {
      const length = varint();
      if (i + length > bytes.length) throw new Error("Invalid ONNX field");
      fields.push([tag >> 3, bytes.subarray(i, i + length)]);
      i += length;
    } else if (wire === 0) varint();
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else throw new Error("Invalid ONNX wire type");
  }
  return fields;
}
function modelDictionary(bytes) {
  for (const [tag, data] of protobufFields(bytes))
    if (tag === 14) {
      const entry = Object.fromEntries(
        protobufFields(data).map(([key, value]) => [
          key,
          value.toString("utf8"),
        ]),
      );
      if (entry[1] === "character")
        return ["", ...entry[2].replace(/\n$/, "").split("\n"), " "];
    }
  throw new Error("OCR alphabet missing");
}
// The source values are bytes. A lookup preserves the original Float32
// preprocessing exactly, including the intermediate rounding of the alternate
// recognition pass, without reading and transforming an entire tensor twice.
function byteChannels(means, deviations, unitRange = false) {
  return means.map((mean, channel) => Float32Array.from({ length: 256 }, (_, value) => {
    const centered = Math.fround((value / 255 - mean) / deviations[channel]);
    return unitRange ? (centered + 1) / 2 : centered;
  }));
}
const detectionBytes = byteChannels([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
const recognitionBytes = byteChannels([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
const alternateBytes = byteChannels([0.5, 0.5, 0.5], [0.5, 0.5, 0.5], true);

function writeChannels(data, offset, rgb, width, height, detection, paddedWidth, normalize) {
  const channels = detection ? detectionBytes : normalize ? recognitionBytes : alternateBytes;
  for (let c = 0; c < 3; c++) {
    const lookup = channels[c];
    for (let y = 0; y < height; y++) {
      let src = y * width * 3 + 2 - c;
      let dest = offset + (c * height + y) * paddedWidth;
      for (let x = 0; x < width; x++, src += 3) data[dest++] = lookup[rgb[src]];
    }
  }
}
function tensor(rgb, width, height, detection, paddedWidth = width, normalize = true) {
  const data = new Float32Array(3 * height * paddedWidth);
  writeChannels(data, 0, rgb, width, height, detection, paddedWidth, normalize);
  return new ort.Tensor("float32", data, [1, 3, height, paddedWidth]);
}
async function infer(model, input) {
  try {
    const result = await model.session.run({
      [model.session.inputNames[0]]: input,
    });
    return result[model.session.outputNames[0]];
  } finally {
    input.dispose();
  }
}
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function rectangle(cv, contour, expansion = 0) {
  const rect = cv.minAreaRect(contour),
    rad = (rect.angle * Math.PI) / 180;
  const w = rect.size.width,
    h = rect.size.height;
  const pad = (expansion * w * h) / (2 * (w + h));
  const points = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]
    .map(([x, y]) => [
      rect.center.x +
        x * (w / 2 + pad) * Math.cos(rad) -
        y * (h / 2 + pad) * Math.sin(rad),
      rect.center.y +
        x * (w / 2 + pad) * Math.sin(rad) +
        y * (h / 2 + pad) * Math.cos(rad),
    ])
    .sort((a, b) => a[0] - b[0]);
  const left = points.slice(0, 2).sort((a, b) => a[1] - b[1]),
    right = points.slice(2).sort((a, b) => a[1] - b[1]);
  return { box: [left[0], right[0], right[1], left[1]], short: Math.min(w, h) };
}
async function detect(cv, image, size, slenderBoxes, maxScale = 1) {
  const edge = Math.max(image.width, image.height);
  // Small thumbnails can contain text narrower than a detection cell.
  // Enlarge the detection grid only, then recognize crops of the source pixels.
  const ratio = edge < 720 ? Math.min(4, 1250 / edge) : Math.min(maxScale, size / edge);
  const w = Math.max(32, Math.round((image.width * ratio) / 32) * 32),
    h = Math.max(32, Math.round((image.height * ratio) / 32) * 32);
  const bytes = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 3 },
  })
    .resize(w, h, { fit: "fill" })
    .raw()
    .toBuffer();
  const output = await infer(
    await getModel("detection"),
    tensor(bytes, w, h, true),
  );
  const mask = new cv.Mat(h, w, cv.CV_8UC1);
  const maskData = mask.data;
  const probabilities = output.data;
  for (let i = 0; i < w * h; i++) maskData[i] = probabilities[i] > 0.3 ? 255 : 0;
  output.dispose();
  const contours = new cv.MatVector(),
    hierarchy = new cv.Mat(),
    boxes = [];
  try {
    cv.findContours(
      mask,
      contours,
      hierarchy,
      cv.RETR_LIST,
      cv.CHAIN_APPROX_SIMPLE,
    );
    if (contours.size() > 1200) throw new Error("OCR page too complex");
    for (let i = 0; i < contours.size(); i++) {
      const contour = contours.get(i);
      try {
        const { box, short } = rectangle(cv, contour, 1.5);
        if (short < 2) continue;
        const mapped = box.map(([x, y]) => [
          Math.max(0, Math.min(image.width - 1, (x * image.width) / w)),
          Math.max(0, Math.min(image.height - 1, (y * image.height) / h)),
        ]);
        if (
          distance(mapped[0], mapped[1]) > 5 &&
          distance(mapped[0], mapped[3]) > 5
        ) {
          if (short < 3) slenderBoxes.add(mapped);
          boxes.push(mapped);
        }
      } finally {
        contour.delete();
      }
    }
  } finally {
    mask.delete();
    contours.delete();
    hierarchy.delete();
  }
  if (boxes.length > 300) {
    const ordinary = boxes.filter(box => !slenderBoxes.has(box));
    if (ordinary.length <= 300) return ordinary;
    throw new Error("OCR page has too many lines");
  }
  return boxes;
}
// Severe blur can turn letters into hundreds of isolated detections.
// Try grouping on a smaller grid before running either recognizer. Keep
// original pixels for reading, and the original boxes if grouping loses
// either end of the receipt or still produces mostly fragments.
// A narrow, low-resolution page surrounded by a wide margin can
// lose the price column at native scale. Compare detector coverage
// before recognizing any text. Never merge duplicate detections.
function narrowDensePage(boxes,image) {
  const edge = Math.max(image.width,image.height);
  if (edge < 720 || edge > 1056 || boxes.length < 80) return false;
  const central = boxes.filter(b=>b[0][0] > image.width*.12 &&
    b[1][0] < image.width*.8 && distance(b[0],b[3]) < edge*.032);
  return central.length >= boxes.length*.85;
}
function widerColumn(original, candidate,image) {
  if (candidate.length < original.length || candidate.length > original.length*1.6) return false;
  const edge = boxes=>boxes.map(b=>b[1][0]).sort((a,b)=>a-b)[Math.floor(boxes.length*.9)];
  const right = edge(original);
  if (edge(candidate) < right-image.width*.01) return false;
  // Count usable price-width boxes along the same right margin.
  // A single long footer or individual digits cannot justify switching.
  const cells = boxes=>boxes.filter(b=>{
    const width=b[1][0]-b[0][0];
    return Math.abs(b[1][0]-right)<image.width*.06 &&
      width>=image.width*.035 && width<=image.width*.15;
  }).length;
  return edge(candidate)>right+image.width*.012 || cells(candidate)>=cells(original)+6;
}

function fragmentedPage(boxes, image) {
  if (Math.max(image.width,image.height)<1100 || boxes.length<80) return false;
  const fragments=boxes.filter(box=>{
    const width=distance(box[0],box[1]);
    return width<image.width*0.08 && width<1.6*distance(box[0],box[3]);
  });
  return fragments.length>=boxes.length*0.65;
}
function usableGrouping(original, grouped) {
  if (grouped.length<8 || grouped.length>original.length/2) return false;
  const wide=grouped.filter(b=>distance(b[0],b[1])>=2*distance(b[0],b[3]));
  if (wide.length<grouped.length/2) return false;
  const extent=boxes=>boxes.flatMap(b=>b.map(point=>point[1]));
  const a=extent(original), b=extent(grouped);
  const tolerance=(Math.max(...a)-Math.min(...a))*0.15;
  return Math.min(...b)<=Math.min(...a)+tolerance && Math.max(...b)>=Math.max(...a)-tolerance;
}

async function crops(cv, image, boxes, slenderBoxes) {
  if (!boxes.length) return [];
  const small = Math.max(image.width, image.height) < 720;
  const src = cv.matFromArray(
      image.height,
      image.width,
      cv.CV_8UC3,
      image.data,
    ),
    result = [];
  try {
    for (const box of boxes) {
      const w = Math.max(
          1,
          Math.round(
            Math.max(distance(box[0], box[1]), distance(box[2], box[3])),
          ),
        ),
        h = Math.max(
          1,
          Math.round(
            Math.max(distance(box[0], box[3]), distance(box[1], box[2])),
          ),
        );
      if (h > w * 1.5) slenderBoxes.add(box);
      if (w * h > 3000000 || (slenderBoxes.has(box) && (h > w * 3 || Math.max(w, h) > 64))) continue;
      const rw = Math.min(2048, Math.max(1, Math.ceil((w * 48) / h)));
      const targetWidth = small ? rw : w, targetHeight = small ? 48 : h;
      const from = cv.matFromArray(4, 1, cv.CV_32FC2, box.flat()),
        to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, targetWidth, 0, targetWidth, targetHeight, 0, targetHeight]);
      const transform = cv.getPerspectiveTransform(from, to),
        dst = new cv.Mat();
      try {
        cv.warpPerspective(
          src,
          dst,
          transform,
          new cv.Size(targetWidth, targetHeight),
          cv.INTER_CUBIC,
          cv.BORDER_REPLICATE,
          new cv.Scalar(),
        );
        if (small) {
          // Resample tiny glyphs directly from the original frame. Warping
          // onto another thumbnail first loses strokes in prices and years.
          result.push({ box, data: Buffer.from(dst.data), width: rw });
          continue;
        }
        const data = await sharp(Buffer.from(dst.data), {
          raw: { width: w, height: h, channels: 3 },
        })
          .resize(rw, 48, { fit: "fill" })
          .raw()
          .toBuffer();
        result.push({ box, data, width: rw });
      } finally {
        from.delete();
        to.delete();
        transform.delete();
        dst.delete();
      }
    }
  } finally {
    src.delete();
  }
  return result;
}
// The pinned recognition models output a softmax distribution for each
// timestep. A class above half the probability mass is the unique winner.
function mostLikelyClass(probabilities, offset, classes, asciiGlyphs) {
  if (probabilities[offset] > 0.5) return 0;
  if (asciiGlyphs) {
    for (const c of asciiGlyphs) {
      if (probabilities[offset + c] > 0.5) return c;
    }
  }
  let best = 0;
  let maximum = probabilities[offset];
  for (let c = 1; c < classes && maximum <= 0.5; c++) {
    const probability = probabilities[offset + c];
    if (probability > maximum) {
      best = c;
      maximum = probability;
    }
  }
  return best;
}

function decodeLine(probabilities, classes, model, numericGlyphs, box) {
  let text = "",
    sum = 0,
    count = 0,
    last = -1,
    min = 1;
  const characterAlternatives = [];
  const weakDigits = [];
  let characterIndex = 0;
  for (let i = 0; i < probabilities.length; i += classes) {
    const best = mostLikelyClass(probabilities, i, classes, model.asciiGlyphs);
    if (best !== 0 && best !== last) {
      const glyph = model.dictionary[best];
      const p = probabilities[i + best];
      if (p < 0.85 && /^\d$/.test(glyph)) weakDigits.push(characterIndex);
      if (characterAlternatives.length < 8 && p < 0.85 && /^[0-9OoIlSBZ]$/.test(glyph)) {
        let next = -1;
        for (const c of numericGlyphs) {
          if (c !== best && (next === -1 || probabilities[i + c] > probabilities[i + next])) next = c;
        }
        if (next !== -1 && probabilities[i + next] >= 0.1 && p - probabilities[i + next] <= 0.25) {
          characterAlternatives.push({ index: characterIndex, text: model.dictionary[next], confidence: probabilities[i + next] });
        }
      }
      text += glyph;
      characterIndex += Array.from(glyph).length;
      sum += p;
      min = Math.min(min, p);
      count++;
    }
    last = best;
  }
  if (!text.trim()) return null;
  return {
    text,
    weakDigits,
    characterAlternatives: characterAlternatives.map(candidate => ({
      ...candidate, index: candidate.index - Array.from(text.match(/^\s*/u)?.[0] ?? "").length,
    })),
    confidence: count ? sum / count : 0,
    minConfidence: min,
    box,
  };
}

async function recognize(lines, language, normalize = true) {
  if (!lines.length) return [];
  // Standard-width crops share identical padding. Batch them together even
  // when the detector interleaves wide rows, then restore detector order.
  const original = lines;
  lines = [...lines.filter(line => line.width <= 320), ...lines.filter(line => line.width > 320)];
  const model = await getModel(language);
  const results = new Map();
  const { numericGlyphs } = model;
  const batchLimit = threads <= 2 ? 2 : language === "latin" ? 8 : 4;
  for (let start = 0; start < lines.length;) {
    const width = Math.max(320, lines[start].width);
    // Keep the exact original padding. A wider neighbour changes the model's
    // receptive field. Bound each batch, particularly for the Korean alphabet.
    let end = start + 1;
    while (width === 320 && end < lines.length && end - start < batchLimit && lines[end].width <= width) end++;
    const stride = 3 * 48 * width;
    const input = new Float32Array((end - start) * stride);
    for (let i = start; i < end; i++) {
      writeChannels(input, (i - start) * stride, lines[i].data, lines[i].width, 48, false, width, normalize);
    }
    const output = await infer(model, new ort.Tensor("float32", input, [end - start, 3, 48, width]));
    try {
      const [batch, steps, classes] = output.dims;
      if (batch !== end - start || classes !== model.dictionary.length)
        throw new Error(`Unexpected OCR output dimensions for ${language}`);
      const values = output.data;
      for (let i = 0; i < batch; i++) {
        const offset = i * steps * classes;
        const line = decodeLine(values.subarray(offset, offset + steps * classes), classes, model, numericGlyphs, lines[start + i].box);
        if (line) results.set(line.box, line);
      }
      start = end;
    } finally {
      output.dispose();
    }
  }
  return original.map(line => results.get(line.box)).filter(Boolean);
}
function rows(lines) {
  // Correct document skew before pairing distant labels and amounts. Reading
  // only top-left y joined TAX to the next GRAND TOTAL on tilted receipts.
  const slopes = lines
    .filter((l) => distance(l.box[0], l.box[1]) > 60)
    .map((l) => (l.box[1][1] - l.box[0][1]) / (l.box[1][0] - l.box[0][0]))
    .filter((s) => Math.abs(s) < 1)
    .sort((a, b) => a - b);
  const median = slopes[Math.floor(slopes.length / 2)] || 0;
  const supporting = slopes.filter(s => Math.abs(s - median) < 0.1).length;
  const slope = Math.abs(median) < 0.3 || supporting >= Math.max(3, slopes.length / 2) ? median : 0;
  const entries = lines
    .map((l) => ({
      ...l,
      x: (l.box[0][0] + l.box[2][0]) / 2,
      y:
        (l.box[0][1] + l.box[2][1]) / 2 -
        (slope * (l.box[0][0] + l.box[2][0])) / 2,
      h: distance(l.box[0], l.box[3]),
    }))
    .sort((a, b) => a.y - b.y);
  const groups = [];
  for (const line of entries) {
    const group = groups.find(
      (g) =>
        Math.abs(g.y - line.y) < Math.min(g.h, line.h) * 0.4 &&
        !g.lines.some(
          (other) =>
            Math.min(other.box[1][0], line.box[1][0]) -
              Math.max(other.box[0][0], line.box[0][0]) >
            Math.min(
              distance(other.box[0], other.box[1]),
              distance(line.box[0], line.box[1]),
            ) *
              0.3,
        ),
    );
    if (group) group.lines.push(line);
    else groups.push({ y: line.y, h: line.h, lines: [line] });
  }
  return groups
    .map((g) =>
      g.lines
        .sort((a, b) => a.x - b.x)
        .map((l) => l.text)
        .join(" "),
    )
    .join("\n");
}
// Only resolve competing alphabetic words. Numerical fields keep their
// separate optical disagreement checks. Never invent a word from a dictionary.
// Learn a directional initial-letter confusion only for this image. Fiscal
// labels supply known spellings. A second reader plus another printed box
// can also establish the same error in a repeated word.
function pageInitialConfusions(readings, printed) {
  const pairs = new Set();
  const reliable = readings.filter(([a]) => a.confidence >= 0.92);
  if (
    reliable.some(([a]) => /\bPARTITA\s+IUA\s+\d{11}\b/i.test(a.text)) &&
    reliable.some(([a]) => /^UIA\s+\p{L}/iu.test(a.text))
  )
    pairs.add("uv");
  for (const [a, b, c] of reliable) {
    if (!b || !c || Math.min(b.confidence, c.confidence) < 0.9) continue;
    const words = (x) => x.text.toLowerCase().match(/[a-z]{6,}/g) || [];
    const left = words(a),
      right = words(b),
      third = words(c);
    if (left.length !== right.length || right.length !== third.length) continue;
    left.forEach((word, i) => {
      const alt = right[i];
      if (
        word === alt ||
        alt !== third[i] ||
        word.slice(1) !== alt.slice(1) ||
        printed.has(word) ||
        ![...(printed.get(alt) || [])].some((box) => box !== a.box)
      )
        return;
      const pair = word[0] + alt[0];
      if (/^(?:hm|mh|mn|nm|uv|vu|il|li|ce|ec)$/.test(pair)) pairs.add(pair);
    });
  }
  return pairs;
}

function supportedInitial(best, others, pairs) {
  const text = best.text.trim();
  if (
    !pairs.size ||
    best.confidence < 0.9 ||
    !/^[A-Za-z]{6,}(?: [A-Za-z]+)*$/.test(text)
  )
    return best;
  const compact = (s) => s.toLowerCase().replace(/ /g, "");
  const choices = new Map();
  for (const alt of others) {
    if (
      !alt ||
      alt.confidence < 0.93 ||
      best.confidence - alt.confidence > 0.04
    )
      continue;
    const word = compact(alt.text);
    const pair = compact(text)[0] + word[0];
    if (
      !pairs.has(pair) ||
      pairs.has(pair[1] + pair[0]) ||
      word.slice(1) !== compact(text).slice(1)
    )
      continue;
    const initial = /^[A-Z]/.test(text) ? word[0].toUpperCase() : word[0];
    choices.set(initial, { ...alt, text: initial + text.slice(1) });
  }
  return choices.size === 1 ? [...choices.values()][0] : best;
}
function corroborateWords(best, other, independent, printedElsewhere) {
  if (!other || !independent || independent.confidence < 0.7 || /[0-9]/.test(best.text)) return best;
  // Accept one omitted space or interior letter when two other readings
  // agree on the complete phrase, including the printed punctuation.
  const preferred = best.text.trim();
  const agreed = other.text.trim();
  // Faint marks above a menu word sometimes become accents. Only accept
  // a known dish spelling when a separate reader supports the whole phrase.
  // Never strip accents across arbitrary names (café, piña, etc.).
  const menu = preferred.normalize("NFD").replace(/[\u0300-\u0308]/g, "");
  if (menu !== preferred && independent.text.trim() === menu &&
      (independent.confidence >= 0.97 || (independent.confidence >= 0.9 && other.confidence >= 0.9 && agreed === menu)) &&
      /^(?:ube|pandan|adobo|sisig|calamansi) (?:latte|cake|rice|juice|tea|bowl|roll|ice cream)$/i.test(menu)) {
    return independent;
  }
  // A period and comma can look alike in a small item-name crop. Require
  // agreement on the full phrase and change only the separator between words.
  if (other.confidence >= 0.85 && independent.confidence >= 0.85 &&
      agreed === independent.text.trim() && preferred !== agreed &&
      /^[\p{Script=Latin} '.(),-]+$/u.test(preferred) &&
      preferred.replace(/(?<=\p{L})[.,](?=\s+\p{L})/gu, ",") ===
        agreed.replace(/(?<=\p{L})[.,](?=\s+\p{L})/gu, ",")) {
    return { ...best, text: agreed, originalText: best.text };
  }
  if (other.confidence >= 0.75 && agreed.toLowerCase() === independent.text.trim().toLowerCase() &&
      /^[A-Za-z][A-Za-z '&.,()/-]*$/.test(preferred) && /^[A-Za-z][A-Za-z '&.,()/-]*$/.test(agreed) &&
      Math.abs(preferred.length - agreed.length) === 1) {
    const shorter = preferred.length < agreed.length ? preferred : agreed;
    const longer = preferred.length < agreed.length ? agreed : preferred;
    const a = longer.toLowerCase(), b = shorter.toLowerCase();
    let index = 0;
    while (index < b.length && a[index] === b[index]) index++;
    const interiorLetter = /[a-z]/.test(a.charAt(index - 1)) && /[a-z]/.test(a.charAt(index)) &&
      /[a-z]/.test(a.charAt(index + 1)) && independent.confidence >= 0.85 && other.confidence >= 0.85;
    if ((a[index] === " " || interiorLetter) && a.slice(index + 1) === b.slice(index)) {
      return { ...best, text: agreed, originalText: best.text };
    }
  }
  const words = best.text.split(/\s+/);
  const alternative = other.text.trim().split(/\s+/);
  const witness = independent.text.trim().split(/\s+/).filter(word => /\p{L}/u.test(word));
  const tokens = words.filter(word => /\p{L}/u.test(word));
  const candidates = alternative.filter(word => /\p{L}/u.test(word));
  if (tokens.length !== witness.length || tokens.length !== candidates.length) return best;
  let index = 0;
  const text = words.map(word => {
    if (!/\p{L}/u.test(word)) return word;
    const corroborated = witness[index];
    const competing = candidates[index++];
    if (!/^\p{Script=Latin}{4,}$/u.test(word) || !/^\p{Script=Latin}+$/u.test(corroborated) || word.length !== corroborated.length) return word;
    const candidate = corroborated.toLowerCase();
    const old = word.toLowerCase();
    if (candidate === old || Array.from(old).filter((c,i) => c !== candidate[i]).length !== 1) return word;
    if (competing.toLowerCase() === candidate) return competing;
    // Two variants from the same recognizer can share a spelling error.
    // Require this exact spelling in a different, high-confidence printed row.
    const boxes = printedElsewhere.get(candidate);
    return boxes && (boxes.size > 1 || !boxes.has(best.box)) ? corroborated : word;
  }).join(" ");
  return text !== words.join(" ") ? { ...best, text, originalText: best.text } : best;
}
// An identical reading from both recognizers is sufficient for clear words.
function agreedWordLine(line, witness) {
  return witness && line.text === witness.text && line.minConfidence >= 0.93 &&
    witness.minConfidence >= 0.93 && /^\p{Script=Latin}[\p{Script=Latin} '&.,():/%#–’-]*$/u.test(line.text);
}
// Each recognizer has already seen this same box. Only resolve a standalone
// date when the two variants are weak at the exact disputed digit.
function corroboratedTimestamp(primary, alternate, witness) {
  const match = /^(\d{1,2}\/\d{1,2}\/\d{2}(?:\d{2})?) \d{1,2}:\d{2} [AP]M$/i.exec(primary.text);
  if (!match || !alternate || !witness || witness.text !== primary.text ||
      !(primary.confidence >= 0.93 && alternate.confidence >= 0.93 && witness.confidence >= 0.93) ||
      witness.characterAlternatives?.length) return false;
  if (alternate.text === primary.text) return !primary.characterAlternatives?.length;
  if (alternate.text.length !== primary.text.length || witness.weakDigits?.length !== 0) return false;
  const disputed = [...primary.text].flatMap((ch,i) => ch !== alternate.text[i] ? [i] : []);
  return disputed.length === 1 && disputed[0] < match[1].length &&
    /\d/.test(primary.text[disputed[0]]) && /\d/.test(alternate.text[disputed[0]]) &&
    primary.weakDigits?.includes(disputed[0]) && alternate.weakDigits?.includes(disputed[0]);
}
// A rival last year digit stays in the evidence even when two recognizers
// support a suggested date. The preview still requires review.
function suggestedDateYear(primary, alternate, witness) {
  const date = /^(\d{1,2}\/\d{1,2}\/\d)(\d)(\s+\d{1,2}:\d{2}\s*[AP]M)?$/i.exec(primary.text);
  if (!date || !alternate || witness?.text !== primary.text || witness.confidence < .95 ||
      primary.confidence < .95 || primary.confidence <= alternate.confidence ||
      witness.confidence <= alternate.confidence || primary.minConfidence <= alternate.minConfidence) return false;
  const rival = alternate.text[date[1].length];
  return /^\d$/.test(rival) && rival !== date[2] &&
    alternate.text === date[1] + rival + (date[3] ?? "");
}
function strongerDateReading(primary, variant, witness) {
  if (!variant || !witness || !(witness.minConfidence >= 0.93) || witness.characterAlternatives?.length ||
      primary.text !== variant.text || primary.text.length !== witness.text.length ||
      !/^(?:\d{4}([/.-])\d{1,2}\1\d{1,2}|\d{1,2}([/.-])\d{1,2}\2(?:\d{2}|\d{4}))$/.test(primary.text)) return null;
  let changed = -1;
  for (let i = 0; i < primary.text.length; i++) {
    if (primary.text[i] === witness.text[i]) continue;
    if (changed !== -1 || !/\d/.test(witness.text[i]) || !primary.weakDigits?.includes(i) ||
        !variant.weakDigits?.includes(i)) return null;
    changed = i;
  }
  if (changed === -1) return null;
  const [a, b, c] = witness.text.split(/[./-]/);
  const yearFirst = a.length === 4;
  const year = yearFirst ? Number(a) : Number(c) + (c.length === 2 ? 2000 : 0);
  const isDay = (month, day) => {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  };
  if (yearFirst ? !isDay(Number(b),Number(c)) :
      (!isDay(Number(a),Number(b)) && !isDay(Number(b),Number(a)))) return null;
  return witness;
}
// Dense register receipts repeat one-letter tax flags beside prices.
// Use a separate arithmetic check for contrast. Defer the script witness
// only for clear, recurring price formats, and restore it on Korean text.
function recurringRegisterBoxes(lines) {
  const groups = new Map();
  for (const line of lines) {
    if (!(line.minConfidence >= .97) || line.weakDigits?.length) continue;
    const match = /^\d{1,5}\.\d{2} *-? *([AEFGNTZ])$/.exec(line.text.trim());
    if (!match) continue;
    if (!groups.has(match[1])) groups.set(match[1], []);
    groups.get(match[1]).push(line.box);
  }
  const prices = [...groups.values()].filter(group => group.length >= 5).flat();
  if (prices.length < 10) return prices;
  // A clear SKU followed by an uppercase product label adds little script
  // evidence. Keep the independent contrast pass and all uncertain labels.
  // A standalone tax code repeats down the same register column. It
  // can skip contrast on Latin pages. Any Korean signal restores the witness.
  for (const [flag, group] of groups) {
    if (group.length < 5) continue;
    const flags = lines.filter(line => line.text.trim() === flag &&
      line.minConfidence >= 0.98 && !line.weakDigits?.length);
    if (flags.length >= 5) prices.push(...flags.map(line => line.box));
  }
  const products = lines.filter(line => line.minConfidence >= 0.95 &&
    !line.weakDigits?.length && /^\d{5,9} +[A-Z][A-Z0-9 &.-]{3,30}$/.test(line.text));
  return products.length >= 5 ? prices.concat(products.map(line => line.box)) : prices;
}

function registerLabel(text) {
  return text
    .trim()
    .toUpperCase()
    .replace(/^SIJB/, "SUB")
    .replace(/TOTAI$/, "TOTAL");
}

// Only elide a contrast crop when two independent printed checks balance
// in cents. This is a scheduling hint. Never infer a missing amount from it.
// Totals, dates, uncertain digits and untagged amounts keep both readings.
function balancedRegisterBoxes(lines) {
  const amounts = [];
  for (const line of lines) {
    const m = /^(\d{1,6})\.(\d\d) *(-?) *([AEFGNT]?)$/.exec(line.text.trim());
    if (!m) continue;
    amounts.push({
      line,
      cents: Number(m[1] + m[2]) * (m[3] ? -1 : 1),
      tag: m[4],
    });
  }
  if (amounts.length < 23) return [];
  amounts.sort((a, b) => a.line.box[0][1] - b.line.box[0][1]);
  const summary = amounts.splice(-3);
  for (const [i, label] of ["SUBTOTAL", "TAX", "TOTAL"].entries()) {
    const matches = lines.filter((l) => registerLabel(l.text) === label);
    const { line, tag, cents } = summary[i];
    if (matches.length !== 1 || tag || cents < 0) return [];
    const [x, y] = line.box[0],
      height = line.box[3][1] - y;
    const [left, top] = matches[0].box[0];
    if (!(height > 0 && left < x && Math.abs(top - y) <= height * 1.5))
      return [];
  }
  const [sub, tax, total] = summary;
  if (
    !sub.cents ||
    sub.cents + tax.cents !== total.cents ||
    amounts.reduce((n, a) => n + a.cents, 0) !== sub.cents
  )
    return [];
  const tagged = amounts.filter((a) => a.tag);
  if (tagged.length < 10) return [];
  // The same balanced register may repeat isolated tax flags and clearly
  // printed SKU labels. Never skip a standalone number, date, or price
  // outside the checked column. Preserve ambiguous product descriptions.
  const flags = new Set(tagged.map(a=>a.tag));
  const stock = lines.filter(l => l.minConfidence >= 0.98 &&
    !l.weakDigits?.length && !l.characterAlternatives?.length &&
    (flags.has(l.text) || /^\d{5,10} +[A-Z][A-Z &\x27*-]{3,30}$/.test(l.text)));
  return tagged
    .filter(
      ({ line }) =>
        line.minConfidence >= 0.99 &&
        !line.weakDigits?.length &&
        !line.characterAlternatives?.length,
    )
    .map((a) => a.line.box).concat(stock.map(l=>l.box));
}

// On long English register slips the second script recognizer spends most
// of its time on stock codes and repeated price columns. Keep uncertain
// words and dates. Any Hangul signal restores every box.
function denseRegisterBoxes(lines) {
  const clear = lines.filter(
    (l) => l.minConfidence >= 0.92 && !l.weakDigits?.length,
  );
  // A worn U can split into IJ and the final L often reads as I.
  const words = new Set(lines.map((l) => registerLabel(l.text)));
  if (!words.has("SUBTOTAL") || !words.has("TOTAL") || !words.has("TAX"))
    return [];
  const prices = clear.filter((l) =>
    /^\d{1,5}\.\d{2} *-? *[AEFGNT]?$/.test(l.text),
  );
  const stock = clear.filter((l) =>
    /^(?:[EF] +)?\d{5,11}(?: +(?:\/ *\d{4,11}|[A-Z][A-Z &'*-]{2,30}))?$/.test(
      l.text,
    ),
  );
  // GST registers often append G to prices and mix digits into product
  // codes. Use that layout to route clear price cells only. Keep a second
  // reading for ambiguous descriptions, SKU digits, dates and headings.
  if (prices.length < 20) return [];
  if (stock.length < 10) {
    const codes = new Set(lines.flatMap(l => {
      const m = /^(\d{5,10}) +[A-Z][A-Z0-9 &'*-]{2,32}$/.exec(l.text.trim());
      return m ? [m[1]] : [];
    }));
    if (codes.size < 10 || prices.filter(l => /G$/.test(l.text)).length < 5) return [];
    return prices.filter(l => l.minConfidence >= .98 && !l.characterAlternatives?.length).map(l => l.box);
  }
  const wordsToKeep = /^(?:SUBTOTAL|TOTAL|TAX)$/;
  const labels = clear.filter(
    (l) => /^[A-Z][A-Z &'*-]{2,30}$/.test(l.text) && !wordsToKeep.test(l.text),
  );
  // Isolated punctuation and single glyphs cannot corroborate a date or
  // name. Keep their Latin contrast read, even for a faint tax flag.
  const fragments = lines.filter((l) => /^[A-Za-z0-9:. *-]{1,2}$/.test(l.text));
  const couponIds = lines.filter((l) =>
    /^\d{8,12} *\/ *\d{4,10}$/.test(l.text),
  );
  return [...prices, ...stock, ...labels, ...fragments, ...couponIds].map(
    (l) => l.box,
  );
}

// Two side-by-side register copies can double the expensive second
// alphabet pass. Match stock IDs by geometry, never merge the receipts.
// Keep both Latin reads, all timestamps and weak characters. A Hangul
// signal elsewhere still schedules the full second alphabet.
function parallelRegisterBoxes(lines) {
  if (lines.length < 60 || !lines.some(l => /\bTOTAL\b/i.test(l.text)) ||
      !lines.some(l => /\bTAX\b/i.test(l.text))) return [];
  const codes = new Map();
  for (const line of lines) {
    const id = /^(\d{5,10})(?: +[A-Z0-9 &'".*-]+)?$/.exec(line.text)?.[1];
    if (!id || !line.box?.[3]) continue;
    if (!codes.has(id)) codes.set(id, []);
    codes.get(id).push(line);
  }
  const pairs = [];
  for (const group of codes.values()) {
    if (group.length !== 2) continue;
    const [a,b] = group.map(l => l.box);
    const height = Math.max(a[3][1]-a[0][1], b[3][1]-b[0][1]);
    if (height > 0 && Math.abs(a[0][0]-b[0][0]) > 6*height &&
        Math.abs(a[0][1]-b[0][1]) < 3*height) pairs.push(...group);
  }
  if (pairs.length < 10) return [];
  return [...pairs, ...lines.filter(l => /^(?:[AEFNT]|\d{1,5}\.\d\d *[AEFNT]?)$/.test(l.text))]
    .filter(l => l.minConfidence >= 0.95 && !l.weakDigits?.length && !l.characterAlternatives?.length)
    .map(l => l.box);
}

// GST-inclusive registers can print quantity, unit and extended price
// in separate boxes. Defer second-script recognition of clear numeric
// cells only when the page shows repeated unit/extension pairs. Keep
// the Latin contrast pass on every amount, including negative credits.
function inclusiveRegisterBoxes(lines) {
  if (lines.length < 45 || !lines.some(l => /TOTAL *\(INCL\.? GST\)/i.test(l.text)) ||
      !lines.some(l => /TAX INVOICE/i.test(l.text))) return [];
  const units = new Set(lines.filter(l => /^\d+\.\d\d$/.test(l.text)).map(l => l.text));
  const matches = new Set();
  for (const line of lines) {
    const price = /^(\d+\.\d\d) *-? *[AZ]$/.exec(line.text);
    if (price && units.has(price[1])) matches.add(price[1]);
  }
  if (matches.size < 6) return [];
  return lines.filter(l => l.minConfidence >= 0.94 && !l.weakDigits?.length &&
    !l.characterAlternatives?.length &&
    /^(?:\d{1,3}[x×]|\d{5,9}|\d{1,5}\.\d\d(?: *-? *[AZ])?)$/i.test(l.text))
    .map(l => l.box);
}

// Some scans contain two copies side by side. The copies can have
// different dates, so never collapse rows or borrow fields between them.
// Only skip redundant work on identical, well aligned text cells.
function mirroredRegisterLabels(lines, width, height) {
  if (lines.length < 60 || !(width > 0 && height > 0)) return [];
  const groups = new Map();
  for (const line of lines) {
    if (!line.box?.[3] || !(line.minConfidence >= .97) ||
        line.weakDigits?.length || line.characterAlternatives?.length ||
        !/^(?:\d{5,10} +)?[a-z][a-z &'.-]{2,48}$/i.test(line.text)) continue;
    if (!groups.has(line.text)) groups.set(line.text, []);
    groups.get(line.text).push(line.box);
  }
  const pairs = [];
  for (const [text, boxes] of groups) {
    if (boxes.length !== 2) continue;
    const [a,b] = boxes;
    const span = Math.abs(a[0][0]-b[0][0])/width;
    if (span < .40 || span > .60 || Math.abs(a[0][1]-b[0][1]) > height*.02) continue;
    pairs.push({text,boxes});
  }
  if (pairs.length < 4 || !pairs.some(p=>/^sub *total$/i.test(p.text)) ||
      !pairs.some(p=>/^(?:total )?tax$/i.test(p.text))) return [];
  return pairs.flatMap(p=>p.boxes);
}

// On a single-unit register row the extended amount repeats the unit
// price. Keep the contrast read on the extension (a faint minus matters),
// and on any ambiguous cell. Do not manufacture a second OCR witness.
function redundantUnitBoxes(lines, eligible) {
  if (!eligible.length) return [];
  const allowed = new Set(eligible);
  const clear = lines.filter(l => allowed.has(l.box) && l.minConfidence >= .97 && l.box?.[3]);
  const result = [];
  for (const unit of clear) {
    if (!/^\d+\.\d\d$/.test(unit.text)) continue;
    const [x,y] = unit.box[0], h = unit.box[3][1]-y;
    if (!(h > 0)) continue;
    const row = clear.filter(l => Math.abs(l.box[0][1]-y) < h*.6);
    const quantities = row.filter(l => /^1[x×]$/i.test(l.text) && l.box[0][0]<x);
    const extensions = row.filter(l => l.box[0][0]>unit.box[1][0] &&
      l.text.replace(/ *[AZ]$/,"")===unit.text && /[AZ]$/.test(l.text));
    if (quantities.length===1 && extensions.length===1)
      result.push(unit.box, quantities[0].box);
  }
  return result;
}

function repeatedTaxFlags(lines, deferredBoxes) {
  return lines.filter(
    (line) => deferredBoxes.has(line.box) && /^[AEFNT]$/.test(line.text.trim()),
  );
}

function isClearNumericBox(line) {
  // Prices and isolated quantities contribute no script evidence. Keep the
  // contrast pass for their digits and keep date witnesses, including bare years.
  const text = line.text.trim();
  return line.minConfidence >= 0.97 &&
    (/^\d{1,3}$/.test(text) ||
      /^(?:\d{1,3}\s+)?(?:[₱$€£¥]\s*)?\d[\d,]*\.\d{2}(?:\s+(?:[₱$€£¥]\s*)?\d[\d,]*\.\d{2})*$/.test(text));
}

// Keep a competing year as a suggestion for review. Both an enhanced date
// cell and an independent model reading the whole timestamp must support it.
// Some registers reverse only the date on a mixed-polarity timestamp.
// Read that small prefix in isolation. Keep the original whole-line evidence.
function reversedDateCrop(line) {
  const { width, data } = line;
  if (width < 220) return null;
  const dark = (x, y) => data[3 * (y * width + x) + 1] < 118;
  let start = -1,
    end = -1,
    filled = 0;
  for (let x = 0; x < width * 0.6; x++) {
    let count = 0;
    for (let y = 5; y < 44; y++) if (dark(x, y)) count++;
    if (count >= 14) {
      if (start < 0) start = x;
      end = x;
      filled++;
    } else if ((end >= 0 && x - end >= 16) || (start < 0 && x > width * 0.08))
      break;
  }
  if (end - start < 100 || end > width * 0.53 || filled < (end - start) * 0.45)
    return null;
  const w = end + 14;
  // Slashes in white-on-black print often decode as sevens. Require both
  // thin strokes to slope down to the left before interpreting separators.
  for (const slot of [2, 5]) {
    const center = Math.round((w * (slot + 0.5)) / 10);
    const stroke = (y) => {
      const runs = [];
      for (let x = center - 12; x <= center + 12; x++) {
        if (dark(x, y)) continue;
        const first = x;
        while (x <= center + 12 && !dark(x, y)) x++;
        if (x - first >= 2 && x - first <= 7) runs.push((x + first - 1) / 2);
      }
      return runs;
    };
    const top = stroke(19),
      middle = stroke(25),
      bottom = stroke(31);
    if (
      !middle.some(
        (m) =>
          Math.abs(m - center) <= 6 &&
          top.some((t) => t - m >= 2 && t - m <= 6) &&
          bottom.some((b) => m - b >= 2 && m - b <= 6),
      )
    )
      return null;
  }
  const pixels = Buffer.alloc(w * 48 * 3);
  for (let y = 0; y < 48; y++)
    data.copy(pixels, y * w * 3, y * width * 3, (y * width + w) * 3);
  return { ...line, width: w, data: pixels };
}

async function reversedRegisterDate(lines, images) {
  if (!lines.some((l) => /ITEMS SOLD/i.test(l.text))) return null;
  const timed = lines.filter((l) =>
    /^[0-9A-Z/]{6,12} +\d\d?:\d\d(?: +\d+){2,}$/i.test(l.text),
  );
  if (timed.length !== 1) return null;
  const cell = images.find((i) => i.box === timed[0].box);
  const crop = cell && reversedDateCrop(cell);
  if (!crop) return null;
  const [a] = await recognize([crop], "latin");
  if (!a || a.confidence < 0.9) return null;
  const m = /^(0[1-9]|1[012])[/7](1[3-9]|2\d|3[01])[/7](20\d\d)$/.exec(a.text);
  if (!m) return null;
  const [b] = await recognize([crop], "korean");
  if (!b || b.confidence < 0.8 || b.text !== a.text) return null;
  return { box: cell.box, raw: a.text };
}

// Narrow thermal labels can lose a T crossbar or turn OZ into 0Z.
// Reuse the existing crops and models. Never change the original transcript.
async function widenedProductHints(readings, images) {
  const codes = readings.filter(([r]) => /^\d{10,14}[A-Z]?$/.test(r.text));
  if (codes.length < 4) return [];
  const byBox = new Map(images.map((c) => [c.box, c]));
  const selected = readings
    .map(([r]) => r)
    .filter((r) => {
      if (
        !/^[A-Z][A-Z0-9 ]{4,30}$/.test(r.text) ||
        !(
          /\b[1-9]\d?0Z\b/.test(r.text) ||
          (r.minConfidence < 0.84 && /[A-Z]I[A-Z]/.test(r.text))
        )
      )
        return false;
      const c = byBox.get(r.box);
      if (!c || c.width > 360) return false;
      const right = r.box[1],
        height = Math.abs(r.box[2][1] - right[1]);
      return codes.some(
        ([k]) =>
          k.box[0][0] >= right[0] - height * 0.35 &&
          Math.abs(k.box[0][1] - right[1]) < height * 0.45,
      );
    })
    .slice(0, 4);
  if (!selected.length) return [];
  const cropsWide = await Promise.all(
    selected.flatMap((r) => {
      const c = byBox.get(r.box);
      return [1.75, 2.25, 2.5].map(async (scale) => {
        const width = Math.round(c.width * scale);
        return {
          box: c.box.slice(),
          width,
          data: await sharp(c.data, {
            raw: { width: c.width, height: 48, channels: 3 },
          })
            .resize(width, 48, { fit: "fill" })
            .raw()
            .toBuffer(),
        };
      });
    }),
  );
  const latin = await recognize(cropsWide, "latin"),
    other = await recognize(cropsWide, "korean");
  return selected.flatMap((r, i) => {
    const keys = new Set(cropsWide.slice(i * 3, i * 3 + 3).map((c) => c.box));
    const a = latin.filter((t) => keys.has(t.box)),
      b = other.filter((t) => keys.has(t.box));
    const unit = r.text.replace(/\b([1-9]\d?)0Z\b/, "$1OZ");
    if (unit !== r.text) {
      if (
        b.filter((t) => t.text === unit && t.confidence >= 0.85).length < 2 ||
        !a.some((t) => t.text === r.text)
      )
        return [];
      return [
        {
          original: r.text,
          corrected: unit,
          confidence: 0.65,
          reason: "printed-unit",
        },
      ];
    }
    const strong = a.find((t) => t.minConfidence >= 0.88 && t.text !== r.text);
    if (
      !strong ||
      a.filter((t) => t.text === strong.text).length < 2 ||
      b.filter((t) => t.text === strong.text && t.minConfidence >= 0.75)
        .length < 2
    )
      return [];
    if (
      ![...r.text].some(
        (c, j) =>
          c === "I" &&
          r.text.slice(0, j) + "T" + r.text.slice(j + 1) === strong.text,
      )
    )
      return [];
    return [
      {
        original: r.text,
        corrected: strong.text,
        confidence: 0.8,
        reason: "printed-letter",
      },
    ];
  });
}

// A low-resolution domain can corroborate a stylized wordmark. Keep
// alternate readings as evidence only and never infer a name from a URL alone.
async function domainWitness(image, lines) {
  const urls = lines.filter(
    (r) =>
      r.box[1] < 0.32 &&
      /^www\.[a-z]{6,24}\.[a-z]{2,4}\.[a-z]{2}$/i.test(r.text),
  );
  if (urls.length !== 1 || Math.max(image.width, image.height) > 1400)
    return null;
  const line = urls[0],
    [x, y, r, b] = line.box,
    w = image.width,
    h = image.height,
    H = (b - y) * h;
  if (H < 7 || H > 60 || line.minimumCharacterConfidence > 0.85) return null;
  const inputs = [];
  {
    const pad = 0.25;
    const left = Math.floor(x * w) - 1 - Math.ceil(H * pad),
      top = Math.floor(y * h) - Math.round(H * pad),
      width = Math.ceil(r * w) + Math.ceil(H * pad) - left,
      height = Math.round(H) - 1 + 2 * Math.round(H * pad);
    if (left < 0 || top < 0 || left + width > w || top + height > h)
      return null;
    for (const tilt of [0, -0.12, 0.12]) {
      const out = await sharp(image.data, {
        raw: { width: w, height: h, channels: 3 },
      })
        .extract({ left, top, width, height })
        .toColourspace("srgb")
        .resize(310, 48, { fit: "fill" })
        .normalize()

        .affine(
          [
            [1, tilt],
            [0, 1],
          ],
          { background: "white" },
        )
        .raw()
        .toBuffer({ resolveWithObject: true });
      inputs.push({
        width: out.info.width,
        height: 48,
        data: out.data,
        box: [
          [0, 0],
          [out.info.width, 0],
          [out.info.width, 48],
          [0, 48],
        ],
      });
    }
  }
  const readings = (await recognize(inputs, "latin"))
    .filter((t) => t.confidence >= 0.82)
    .map(({ text, confidence }) => ({ text, confidence }));
  return { original: line.text, readings };
}

// A damaged clock can change recognition of the adjacent day. Compare
// an enhanced timestamp with a date-only crop in the other alphabet.
// Retain the primary transcript and expose only a review suggestion.


async function isolatedCalendarDay(readings, images) {
  const candidates = readings
    .map(([best]) => best)
    .filter((l) => /^\d{1,2}\/\d{1,2}\/20\d\d +\d{1,2}:[6-9]\d/.test(l.text));
  if (candidates.length !== 1) return null;
  const line = candidates[0],
    cell = images.find((c) => c.box === line.box);
  if (!cell || cell.width < 150) return null;
  const original = line.text.split(" ")[0];
  const source = () =>
    sharp(cell.data, { raw: { width: cell.width, height: 48, channels: 3 } });
  const full = await source()
    .sharpen({ sigma: 3 })
    .linear(2, -140)
    .raw()
    .toBuffer();
  const width = Math.round((cell.width * original.length) / line.text.length);
  const data = await source()
    .extract({ left: 0, top: 0, width, height: 48 })
    .sharpen({ sigma: 1 })
    .raw()
    .toBuffer();
  const [a] = await recognize([{ ...cell, data: full }], "latin");
  const [b] = await recognize([{ ...cell, width, data }], "korean");
  if (
    !a ||
    !b ||
    a.confidence < 0.9 ||
    b.confidence < 0.94 ||
    b.minConfidence < 0.8 ||
    a.text.split(" ")[0] !== b.text ||
    !/^\d{1,2}\/\d{1,2}\/20\d\d$/.test(b.text)
  )
    return null;
  const [m, d, y] = b.text.split("/").map(Number),
    old = original.split("/");
  if (
    m < 1 ||
    m > 12 ||
    d <= 12 ||
    d > 31 ||
    +old[1] <= 12 ||
    +old[0] !== m ||
    +old[2] !== y ||
    original.length !== b.text.length ||
    [...original].filter((c, i) => c !== b.text[i]).length !== 1
  )
    return null;
  const day = new Date(Date.UTC(y, m - 1, d));
  if (day.getUTCMonth() !== m - 1 || day.getTime() > Date.now() + 86400000)
    return null;
  return {
    original,
    day: day.toISOString(),
    fullConfidence: a.confidence,
    cropConfidence: b.confidence,
  };
}

async function timestampSuggestion(cv, image, latin, lineImages) {
  const dates = latin.filter(l => /^\d{1,2}\/\d{1,2}\/\d{2}$/.test(l.text));
  if (dates.length !== 1) return null;
  const date = dates[0], box = date.box;
  const height = distance(box[0], box[3]);
  const clocks = latin.filter(l => /^\d{1,2}:\d{2} [AP]M$/i.test(l.text) &&
    l.box[0][0] >= box[1][0] && l.box[0][0]-box[1][0] < distance(box[0],box[1]) &&
    Math.abs(l.box[0][1]-box[1][1]) < height*.75);
  if (clocks.length !== 1) return null;
  const cell = lineImages.find(c => c.box === box);
  const enhance = (c,sigma) => sharp(c.data,{raw:{width:c.width,height:48,channels:3}})
    .sharpen({sigma}).linear(4,-405).raw().toBuffer();
  const [candidate] = await recognize([{...cell,data:await enhance(cell,1.6)}],"latin");
  if (!candidate || candidate.minConfidence < .7 || !/^\d{1,2}\/\d{1,2}\/\d{2}$/.test(candidate.text) ||
      candidate.text.slice(0,-1) !== date.text.slice(0,-1) || candidate.text === date.text) return null;
  const clock = clocks[0];
  const [joined] = await crops(cv,image,[[box[0],clock.box[1],clock.box[2],box[3]]],new Set());
  if (!joined) return null;
  const [witness] = await recognize([{...joined,data:await enhance(joined,1)}],"korean");
  return witness && witness.minConfidence >= .7 && witness.text === candidate.text+" "+clock.text
    ? {box,text:candidate.text} : null;
}

// Only revisit small price regions already in memory when a simple printed
// column disagrees with its subtotal. Arithmetic selects regions to inspect.
// Both recognizers must independently read the same replacement from pixels.
async function priceEvidence(image, lines) {
  const headings = lines.filter((l) => /^subtotal$/i.test(l.text));
  if (headings.length !== 1) return;
  const y = headings[0].box[1];
  const numbers = lines
    .filter((l) => /^\d{1,5}\.\d\d$/.test(l.text))
    .sort((a, b) => a.box[1] - b.box[1]);
  const near = numbers.filter((l) => Math.abs(l.box[1] - y) < 0.018);
  if (near.length !== 1) return;
  const subtotal = near[0];
  const prices = numbers.filter(
    (l) =>
      l.box[1] < subtotal.box[1] && Math.abs(l.box[2] - subtotal.box[2]) < 0.11,
  );
  if (prices.length < 3 || prices.length > 40) return;
  const cents = (s) => Math.round(Number(s) * 100);
  const delta =
    cents(subtotal.text) - prices.reduce((s, l) => s + cents(l.text), 0);
  if (!delta || Math.abs(delta) > 100) return;
  const candidates = prices.filter((l) => {
    const next = ((cents(l.text) + delta) / 100).toFixed(2);
    return (
      Number(next) > 0 &&
      next.length === l.text.length &&
      [...next].filter((c, i) => c !== l.text[i]).length === 1 &&
      prices.filter((p) => p.text === l.text).length === 1
    );
  });
  if (!candidates.length || candidates.length > 8) return;
  const crops = [];
  for (const line of candidates) {
    const [left, top, right, bottom] = line.box.map((v, i) =>
      Math.round(v * (i % 2 ? image.height : image.width)),
    );
    const width = right - left,
      height = bottom - top;
    if (height < 8 || width < height || width > height * 6) continue;
    const { data, info } = await sharp(image.data, {
      raw: { width: image.width, height: image.height, channels: 3 },
    })
      .extract({ left, top, width, height }).toColourspace("srgb")
      .resize({ height: 48 })
      .threshold(185)
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    crops.push({ data, width: info.width, box: line.box });
  }
  const first = await recognize(crops, "latin"),
    second = await recognize(crops, "korean");
  const matches = [];
  for (const line of candidates) {
    const a = first.find((l) => l.box === line.box),
      b = second.find((l) => l.box === line.box);
    if (
      !a ||
      !b ||
      a.text !== b.text ||
      !/^\d+\.\d\d$/.test(a.text) ||
      Math.min(a.confidence, b.confidence) < 0.65 ||
      Math.max(a.confidence, b.confidence) < 0.9 ||
      cents(a.text) - cents(line.text) !== delta
    )
      continue;
    matches.push({
      original: line.text,
      amount: a.text,
      box: line.box,
      confidence: Math.min(a.confidence, b.confidence),
      subtotal: subtotal.text,
      column: prices.map((l) => l.text),
    });
  }
  return matches.length === 1 ? matches[0] : undefined;
}

async function run(preview, timings) {
  const runtimeStarted = performance.now();
  // The vision runtime and the pinned model files initialize independently.
  const ready = cvModule.Mat ? Promise.resolve() : new Promise(resolve => {
    cvModule.onRuntimeInitialized = resolve;
  });
  // Detect and crop the page as soon as the detector is ready. The text
  // recognizers are independent and are first needed after cropping.
  const detector = getModel("detection");
  const models = Promise.allSettled([detector, getModel("latin"), getModel("korean")]).then(results => {
    if (timings) timings.modelInitMs = performance.now() - runtimeStarted;
    return results;
  });
  await Promise.all([
    ready.then(() => {
      if (timings) timings.runtimeInitMs = performance.now() - runtimeStarted;
    }),
    detector,
  ]);
  const cv = cvModule;
  const image = { ...preview, data: Buffer.from(preview.data.buffer, preview.data.byteOffset, preview.data.byteLength) };
  const ocrStarted = performance.now();
  if (timings) timings.threads = threads;
  let slenderBoxes = new Set();
  let boxes = await detect(cv, image, 1536, slenderBoxes);
  if (narrowDensePage(boxes,image)) {
    const refinedSlender = new Set();
    const refined = await detect(cv,image,1408,refinedSlender,2);
    if (widerColumn(boxes,refined,image)) {
      boxes=refined;
      slenderBoxes=refinedSlender;
    }
  } else if (fragmentedPage(boxes,image)) {
    const smallerSlender = new Set();
    const grouped = await detect(cv,image,736,smallerSlender);
    if (usableGrouping(boxes,grouped)) {
      boxes=grouped;
      slenderBoxes=smallerSlender;
    }
  }
  const lineImages = await crops(cv, image, boxes, slenderBoxes);
  const recognitionStarted = performance.now();
  if (timings) timings.detectionAndCropsMs = recognitionStarted - ocrStarted;
  // On cold workers the larger witness model may still be initializing.
  // Start Latin inference as soon as its own model and the crops are ready.
  const latin = await recognize(lineImages, "latin");
  // Only skip secondary recognition after the complete printed count,
  // subtotal, tax, tender and all extensions reconcile independently.
  const denseReview =
    latin.length >= 60
      ? await require("./receipt-dense-register.cjs")
          .denseRegister(image, latin, recognize, sharp)
          .catch(() => null)
      : null;
  if (denseReview) {
    const opticalLines = latin.map((line) => {
      const xs = line.box.map((p) => p[0] / image.width),
        ys = line.box.map((p) => p[1] / image.height);
      return {
        text: line.text,
        confidence: line.confidence,
        box: [
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ].map((n) => Math.max(0, Math.min(1, n))),
      };
    });
    if (timings) {
      timings.textRecognitionMs = performance.now() - recognitionStarted;
      timings.localOcrMs = performance.now() - ocrStarted;
    }
    return {
      engine: "ppocr-v5-local",
      language: "latin",
      text: rows(latin),
      opticalLines,
      denseReview,
    };
  }

  for (const model of await models) {
    if (model.status === "rejected") throw model.reason;
  }
  // A confident standalone number offers no useful script evidence. Keep it
  // for the selected recognizer, and check every box on any Korean signal.
  const dense = denseRegisterBoxes(latin);
  const recurring = new Set(recurringRegisterBoxes(latin));
  const parallel = parallelRegisterBoxes(latin);
  // Repeated high-confidence stock and price cells are already
  // independently visible twice. Keep both primary readings. Never
  // skip the contrast check for uncertain digits, dates or lone cells.
  const repeated = new Set();
  if (parallel.length) {
    const eligible = new Set(parallel);
    const seen = new Map();
    for (const line of latin) {
      if (!eligible.has(line.box) || line.minConfidence < .99) continue;
      const other = seen.get(line.text);
      if (other && Math.abs(other[0][0]-line.box[0][0]) > image.width*.25 &&
          Math.abs(other[0][1]-line.box[0][1]) < image.height*.04) {
        repeated.add(other);
        repeated.add(line.box);
      }
      seen.set(line.text,line.box);
    }
  }
  const barcodes = latin.filter(l=>/^\d{11,14}$/.test(l.text) && l.minConfidence>=.98 &&
    !l.weakDigits?.length && !l.characterAlternatives?.length);
  if (barcodes.length>=8 && latin.some(l=>/^SUBTOTAL$/i.test(l.text))) {
    for (const code of barcodes) repeated.add(code.box);
  }
  // A long English register with explicit settlement and item count is
  // strong script evidence. Reserve the second alphabet for the heading,
  // uncertain text and dates. Its normal Hangul recovery still applies.
  const registerText = latin.map(l=>l.text).join(" ");
  const inclusive = inclusiveRegisterBoxes(latin);
  const englishRegister = inclusive.length > 0 || (parallel.length || barcodes.length>=8) &&
    /\bTOTAL\b/i.test(registerText) && /\bTAX\b/i.test(registerText) &&
    /\bCHANGE\b/i.test(registerText) && /\b(?:ITEMS|SOLD|SUBTOTAL)\b/i.test(registerText);
  const clearEnglish = englishRegister ? latin.filter(l =>
    l.box[0][1] > image.height*.18 && l.confidence>=.92 &&
    !l.weakDigits?.length && !/[/:]|(?:19|20)\d\d/.test(l.text) &&
    /^[a-z0-9 .#%$&'*-]+$/i.test(l.text)
  ).map(l=>l.box) : [];
  const mirrored = mirroredRegisterLabels(latin, image.width, image.height);
  const deferredBoxes = new Set([...mirrored, ...clearEnglish, ...repeated, ...latin.filter(isClearNumericBox).map(line => line.box), ...recurring, ...dense, ...inclusive, ...parallel]);
  // Faint year strokes can disappear in the normalized crops. Enhance only
  // uncertain dates for the independent recognizer in the existing pass.
  const weakDates = new Map(latin.filter(line => line.weakDigits?.length &&
    /^\d{1,2}\/\d{1,2}\/\d{2}(?:\s+\d{1,2}:\d{2}\s*[AP]M)?$/i.test(line.text)).map(line => [line.box,line.text]));
  const witnessImages = await Promise.all(lineImages.map(async line => {
    const date = weakDates.get(line.box);
    if (!date) return line;
    const pixels = sharp(line.data, {raw:{width:line.width,height:48,channels:3}});
    const enhanced = date.includes(" ") ? pixels.sharpen({sigma:1.5}).normalise() : pixels.sharpen({sigma:1});
    return {...line, data:await enhanced.raw().toBuffer()};
  }));
  const korean = await recognize(witnessImages.filter(line => !deferredBoxes.has(line.box)), "korean");
  const hasKoreanText = line => !slenderBoxes.has(line.box) && line.confidence > 0.65 && /[가-힣]{2}/.test(line.text);
  if (deferredBoxes.size && korean.some(hasKoreanText)) {
    korean.push(...await recognize(lineImages.filter(line => deferredBoxes.has(line.box)), "korean"));
  }
  const score = (lines) =>
    lines.reduce(
      (sum, l) => sum + l.confidence * Math.min(30, l.text.length),
      0,
    ) /
    Math.max(
      1,
      lines.reduce((sum, l) => sum + Math.min(30, l.text.length), 0),
    );
  const hangul = korean.filter(hasKoreanText).length;
  const language = hangul >= 3 ? "korean" : "latin";
  const first = language === "korean" ? korean : latin;
  const witnesses = language === "latin" ? korean : latin;
  const independentByBox = new Map(witnesses.map(line => [line.box, line]));
  const skipContrast = new Set(first.filter(line => agreedWordLine(line, independentByBox.get(line.box))).map(line => line.box));
  // Keep the primary text. Skipping a crop adds no corroborating evidence.
  if (language === "latin") {
    for (const box of repeated) skipContrast.add(box);
    for (const box of mirrored) skipContrast.add(box);
    for (const box of redundantUnitBoxes(first, inclusive)) skipContrast.add(box);
    if (dense.length) for (const box of balancedRegisterBoxes(first)) skipContrast.add(box);
    for (const flag of repeatedTaxFlags(first, recurring)) skipContrast.add(flag.box);
  }
  // Only first-pass boxes are emitted below. An empty primary crop has
  // no candidate to compare against, so a second inference is discarded.
  const primaryBoxes = new Set(first.map(line => line.box));
  const alternativeImages = lineImages.filter(line => primaryBoxes.has(line.box) && !skipContrast.has(line.box));
  // Small register photos lose strokes in the cents and year. Use the
  // existing alternate recognition batch to enhance those cells only.
  const enhanceFigures = Math.max(image.width, image.height) <= 2048 &&
    first.some(line => /^servic/i.test(line.text.trim())) &&
    first.some(line => /^(?:total|tota[i!])\s+am/i.test(line.text.trim()));
  const numeric = new Set(first.filter(line => /^\d[\d.,:/ APMapm-]+$/.test(line.text.trim())).map(line => line.box));
  const enhanced = enhanceFigures ? await Promise.all(alternativeImages.map(async line => {
    if (!numeric.has(line.box)) return line;
    const pixels = sharp(line.data, {raw:{width:line.width,height:48,channels:3}});
    const isDate = weakDates.has(line.box) || latin.some(read => read.box === line.box && read.text.includes("/"));
    const contrast = isDate ? pixels.normalise().sharpen({sigma:1}) : pixels.sharpen({sigma:1.8,m1:2,m2:3}).normalise();
    return {...line,data:await contrast.raw().toBuffer()};
  })) : alternativeImages;
  const alternate = await recognize(enhanced, language, false);
  if (timings) timings.textRecognitionMs = performance.now() - recognitionStarted;
  const alternateByBox = new Map(alternate.map(line => [line.box, line]));
  const printedWords = new Map();
  for (const line of first) {
    if (line.confidence < 0.95) continue;
    for (const word of line.text.toLowerCase().split(/\s+/)) {
      if (!/^[a-z]{4,}$/.test(word)) continue;
      if (!printedWords.has(word)) printedWords.set(word, new Set());
      printedWords.get(word).add(line.box);
    }
  }
  const itemWordCorrections = [];
  const dateCorrections = [];
  const reversed = language === "latin" ? await reversedRegisterDate(first,lineImages).catch(()=>null) : null;
  const timestamp = language === "latin" ? await timestampSuggestion(cv,image,latin,lineImages) : null;
  const readings = first.map((line) => {
    const other = alternateByBox.get(line.box);
    const best = other?.confidence > line.confidence ? other : line;
    const runnerUp = best === line ? other : line;
    const witness = independentByBox.get(line.box);
    return [best, runnerUp, witness];
  });
  const pairs =
    language === "latin"
      ? pageInitialConfusions(readings, printedWords)
      : new Set();
  // Keep location evidence separate from numeric alternatives used for money and dates.
  const headingWitnesses = readings
    .flatMap(([best, , witness]) =>
      /^[A-Za-z &'-]{8,56}, *[A-Z]{2}$/.test(best.text) &&
      witness?.confidence >= 0.9 &&
      /^[A-Za-z1 &'-]{8,60}, *[A-Z]{2}$/.test(witness.text) &&
      witness.text !== best.text
        ? [
            {
              original: best.text,
              text: witness.text,
              confidence: witness.confidence,
            },
          ]
        : [],
    )
    .slice(0, 6);
  const glyphStart = performance.now();
  const calendarReview=language==="latin" ? await isolatedCalendarDay(readings,lineImages).catch(()=>null) : null;
  const productGlyphs = language === "latin"
    ? await widenedProductHints(readings, lineImages).catch(() => [])
    : [];
  if (timings) timings.textRecognitionMs += performance.now() - glyphStart;
  const lines = readings.map(([best, runnerUp, witness]) => {
    // A letter in the year is invalid. Use a full timestamp from the
    // independent recognizer only when every other character agrees.
    const malformedYear =
      /^\d{1,2}\/\d{1,2}\/\db \d{1,2}:\d{2} [AP]M$/i.test(best.text) &&
      runnerUp?.text === best.text &&
      witness?.text === best.text.replace(/b /i, "6 ") &&
      witness.confidence >= 0.95 &&
      witness.minConfidence >= 0.8;
    const date = malformedYear
      ? { ...witness, weakDigits: [], dateDigitsCorroborated: true }
      : strongerDateReading(best, runnerUp, witness);
    if (date) {
      dateCorrections.push({
        original: best.text,
        corrected: date.text,
        box: best.box,
        primaryConfidence: best.confidence,
        witnessConfidence: date.confidence,
      });
      return { ...date, alternatives: [] };
    }
    const agreed = corroborateWords(
      best,
      runnerUp,
      language === "latin" ? witness : null,
      printedWords,
    );
    const supported =
      agreed === best
        ? supportedInitial(best, [runnerUp, witness], pairs)
        : agreed;
    if (supported !== best && best.confidence >= 0.5) {
      itemWordCorrections.push({
        original: best.text.trim(),
        corrected: supported.text.trim(),
        confidence: supported.confidence,
        reason: agreed === best ? "same-page-initial" : "word-corroboration",
      });
    }
    return {
      ...best,
      dateYearSuggested: suggestedDateYear(best, runnerUp, witness),
      dateDigitsCorroborated: corroboratedTimestamp(best, runnerUp, witness),
      alternatives: [runnerUp, witness]
        .filter(
          (candidate) =>
            candidate &&
            /\d/.test(best.text) &&
            candidate.text.trim() !== best.text.trim() &&
            (candidate === runnerUp ||
              (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(best.text) &&
                candidate.minConfidence >= 0.85 &&
                candidate.text.replace(/\d/g, "#") ===
                  best.text.replace(/\d/g, "#")) ||
              (/^\d+\.\d{2}$/.test(best.text) &&
                /^\d+\.\d{2}$/.test(candidate.text) &&
                best.minConfidence < 0.75 &&
                candidate.confidence >= 0.8 &&
                candidate.text.length === best.text.length &&
                [...best.text].filter((ch, i) => ch !== candidate.text[i])
                  .length === 1) ||
              (candidate.minConfidence >= 0.93 &&
                best.minConfidence < 0.85 &&
                best.text.replace(/\d/g, "#") ===
                  candidate.text.replace(/\d/g, "#"))),
        )
        .map((candidate) => ({
          text: candidate.text,
          confidence: candidate.confidence,
        })),
    };
  });
  // Narrow single digits often sit by themselves in a quantity column.
  // Discard punctuation and uncertain readings from these extra contours.
  const readable = lines.filter(line => slenderBoxes.has(line.box)
    ? line.confidence >= 0.8 && /^[0-9]$/.test(line.text.trim())
    : line.confidence >= 0.5);
  const clamp = value => Math.max(0, Math.min(1, value));
  const opticalLines = readable.map(line => {
    // A faint time suffix need not invalidate a clearly printed date in the same box.
    const date = /(?<![\w./-])(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2}))(?![\w./-])/.exec(line.text);
    const x = line.box.map(point => point[0] / image.width);
    const y = line.box.map(point => point[1] / image.height);
    return {
      text: line.text,
      ...(reversed?.box === line.box ? {reversedDateRead:reversed.raw} : {}),
      ...(timestamp?.box === line.box ? {timestampSuggestion:timestamp.text} : {}),
      box: [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)].map(clamp),
      confidence: line.confidence,
      ...(line.dateYearSuggested ? {dateYearSuggested:true} : {}),
      ...(line.dateDigitsCorroborated ? {dateDigitsCorroborated:true} : {}),
      minimumCharacterConfidence: line.minConfidence,
      ...(date && line.weakDigits ? { dateDigitsClear: !line.weakDigits.some(index =>
        index >= date.index && index < date.index + date[0].length) } : {}),
      alternatives: line.alternatives,
      characterAlternatives: line.characterAlternatives,
    };
  });
  const text = rows(readable);
  // An optional crop failure must never discard the primary read.
  const correctedPrice = language === "latin"
    ? await priceEvidence(image, opticalLines).catch(() => undefined)
    : undefined;
  const domainReview = await domainWitness(image, opticalLines).catch(() => null);
  if (timings) timings.localOcrMs = performance.now() - ocrStarted;
  return {
    engine: "ppocr-v5-local",
    language,
    text,
    opticalLines,
    ...(domainReview ? { domainReview } : {}),
    ...(calendarReview ? {calendarReview}:{}),
    ...(correctedPrice ? { priceEvidence: correctedPrice } : {}),
    ...(headingWitnesses.length ? { headingWitnesses } : {}),
    ...(productGlyphs.length ? {productGlyphs} : {}),
    ...(itemWordCorrections.length ? { itemWordCorrections } : {}),
    ...(dateCorrections.length ? {dateCorrections} : {}),
    lines: lines.map(({weakDigits, ...line}) => line),
    confidence: score(lines),
  };
}
module.exports = { reversedDateCrop, mirroredRegisterLabels, redundantUnitBoxes, narrowDensePage, widerColumn, inclusiveRegisterBoxes, parallelRegisterBoxes, balancedRegisterBoxes, denseRegisterBoxes, repeatedTaxFlags, recurringRegisterBoxes, pageInitialConfusions, supportedInitial, fragmentedPage, usableGrouping, suggestedDateYear, corroboratedTimestamp, recognitionThreads, isClearNumericBox, run, rows, modelDictionary, tensor, corroborateWords, mostLikelyClass, agreedWordLine, strongerDateReading };
if (parentPort) {
  // Load the pinned models during upload assembly and image decoding.
  // run() reuses these promises and performs recognition only once.
  void Promise.allSettled(["detection", "latin", "korean"].map(getModel));
  parentPort.on("message", async (input) => {
    if (input.releaseModels) {
      // A warm-up may have started sessions which never received an image.
      const models = await Promise.allSettled(sessions.values());
      await Promise.allSettled(models.flatMap(model =>
        model.status === "fulfilled" ? [model.value.session.release()] : []));
      sessions.clear();
      parentPort.postMessage({ modelsReleased: true });
      return;
    }
    const timings = input.measure ? {} : undefined;
    try {
      parentPort.postMessage({ ok: true, result: await run(input.preview, timings), timings });
    } catch {
      parentPort.postMessage({ ok: false, timings });
    }
  });
}
