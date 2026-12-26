// Photo -> clean, straightened lines of ink.
import { image, clamp, quantile, sample, resample, blur, components, bounds } from './image.js';

const MAX_LINES = 8;

export class PhotoError extends Error {}

/** Ink coverage (0..1), corrected for shadows and uneven lighting. */
export function extractInk({ data, width: w, height: h }) {
  const grey = image(w, h);
  for (let i = 0; i < w * h; i++) {
    const a = data[4 * i + 3] / 255;
    grey.d[i] = (0.299 * data[4 * i] + 0.587 * data[4 * i + 1] + 0.114 * data[4 * i + 2]) * a + 255 * (1 - a);
  }

  // Chalkboards and white-on-dark screenshots: the paper is the median tone.
  const some = [];
  for (let i = 0; i < grey.d.length; i += 53) some.push(grey.d[i]);
  const low = quantile(some, 0.02);
  const mid = quantile(some, 0.5);
  const high = quantile(some, 0.99);
  if (mid < 110 && high - mid > 1.5 * (mid - low)) {
    for (let i = 0; i < grey.d.length; i++) grey.d[i] = 255 - grey.d[i];
  }

  // Paper brightness: bright percentile in overlapping cells, then smoothed.
  const cell = Math.max(8, Math.round(Math.max(w, h) / 50));
  const bw = Math.ceil(w / cell);
  const bh = Math.ceil(h / cell);
  let paper = image(bw, bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const values = [];
      for (let y = Math.max(0, (by - 1) * cell); y < Math.min(h, (by + 2) * cell); y += 3) {
        for (let x = Math.max(0, (bx - 1) * cell); x < Math.min(w, (bx + 2) * cell); x += 3) values.push(grey.d[y * w + x]);
      }
      paper.d[by * bw + bx] = quantile(values, 0.85);
    }
  }
  paper = blur(paper, 1);

  const dark = image(w, h);
  for (let y = 0; y < h; y++) {
    const by = clamp((y + 0.5) / cell, 0, bh);
    for (let x = 0; x < w; x++) {
      const p = sample(paper, clamp((x + 0.5) / cell, 0, bw), by);
      dark.d[y * w + x] = clamp(1 - grey.d[y * w + x] / Math.max(p, 1), 0, 1);
    }
  }

  // Otsu over everything that is not plainly paper.
  const hist = new Float64Array(100);
  let count = 0;
  let sum = 0;
  for (const v of dark.d) {
    if (v < 0.07) continue;
    const b = Math.min(99, (v * 100) | 0);
    hist[b]++;
    count++;
    sum += b;
  }
  if (count < 30) throw new PhotoError('I can’t see any writing there. Try darker ink or more light.');
  let below = 0, belowSum = 0, best = -1, split = 20;
  for (let b = 0; b < 100; b++) {
    below += hist[b];
    belowSum += b * hist[b];
    if (!below || below === count) continue;
    const score = below * (count - below) * (belowSum / below - (sum - belowSum) / (count - below)) ** 2;
    if (score > best) {
      best = score;
      split = b + 1;
    }
  }
  const t = clamp((split / 100) * 0.88, 0.12, 0.5);
  const ink = image(w, h);
  for (let i = 0; i < ink.d.length; i++) ink.d[i] = clamp(0.5 + (dark.d[i] - t) / (0.7 * t), 0, 1);
  return ink;
}

/** Remove long straight rules (notebook lines, margins), keeping strokes that cross them. */
export function removeRules(ink) {
  for (const vertical of [false, true]) {
    const { w, h, d } = ink;
    const along = vertical ? h : w;
    const across = vertical ? w : h;
    const at = (a, b) => (vertical ? a * w + b : b * w + a);
    const step = Math.max(1, Math.floor(along / 350));
    const rules = [];

    for (let deg = -10; deg <= 10; deg += 0.25) {
      const slope = Math.tan((deg * Math.PI) / 180);
      const hits = new Uint16Array(across);
      let n = 0;
      for (let a = 0; a < along; a += step) {
        n++;
        const shift = slope * (a - along / 2);
        for (let b = 0; b < across; b++) {
          if (d[at(a, b)] <= 0.5) continue;
          const offset = Math.round(b - shift);
          if (offset >= 0 && offset < across) hits[offset]++;
        }
      }
      // A rule spans most of the picture. Text never does at one exact offset.
      const need = n * (vertical ? 0.8 : 0.66);
      const beside = Math.max(8, Math.round(along * 0.012));
      for (let b = 0; b < across; b++) {
        if (hits[b] <= need) continue;
        // A rule is narrow. A row of heavy joined-up writing is dense above or below as well.
        const near = Math.max(b >= beside ? hits[b - beside] : 0, b + beside < across ? hits[b + beside] : 0);
        if (near < 0.62 * hits[b]) rules.push({ b, slope, score: hits[b] });
      }
    }
    rules.sort((p, q) => q.score - p.score);

    const gap = Math.max(6, across * 0.02);
    const chosen = [];
    for (const r of rules) {
      if (chosen.length < 30 && chosen.every((c) => Math.abs(c.b - r.b) > gap)) chosen.push(r);
    }

    for (const rule of chosen) {
      const runs = [];
      for (let a = 0; a < along; a++) {
        const mid = Math.round(rule.b + rule.slope * (a - along / 2));
        let b = -1;
        for (const o of [0, -1, 1, -2, 2]) {
          if (mid + o >= 0 && mid + o < across && d[at(a, mid + o)] > 0.5) {
            b = mid + o;
            break;
          }
        }
        if (b < 0) continue;
        let from = b;
        let to = b + 1;
        while (from > 0 && d[at(a, from - 1)] > 0.5) from--;
        while (to < across && d[at(a, to)] > 0.5) to++;
        runs.push([a, from, to]);
      }
      const thin = quantile(runs.map(([, from, to]) => to - from), 0.4) * 1.8 + 1;
      for (const [a, from, to] of runs) {
        if (to - from > thin) continue; // a pen stroke is crossing here
        for (let b = Math.max(0, from - 1); b < Math.min(across, to + 1); b++) d[at(a, b)] = 0;
      }
    }
  }
}

/** Angle at which the horizontal projection is sharpest. */
function skewAngle(ink, limit) {
  const points = [];
  for (let y = 0; y < ink.h; y++) {
    for (let x = 0; x < ink.w; x++) if (ink.d[y * ink.w + x] > 0.5) points.push(x, y);
  }
  const stride = 2 * Math.max(1, Math.floor(points.length / 2 / 15000));
  const size = ink.w + ink.h;
  const score = (deg) => {
    const s = Math.sin((deg * Math.PI) / 180);
    const c = Math.cos((deg * Math.PI) / 180);
    const rows = new Float32Array(2 * size);
    for (let i = 0; i < points.length; i += stride) rows[Math.round(points[i + 1] * c - points[i] * s + size)]++;
    let total = 0;
    for (let i = 1; i < rows.length - 1; i++) total += (rows[i - 1] + rows[i] + rows[i + 1]) ** 2;
    return total * (1 - 0.002 * Math.abs(deg)); // prefer straight when undecided
  };
  let best = 0;
  let top = score(0);
  const search = (centre, reach, step) => {
    for (let a = centre - reach; a <= centre + reach; a += step) {
      const v = score(a);
      if (v > top) {
        top = v;
        best = a;
      }
    }
  };
  search(0, limit, 1);
  search(best, 1, 0.2);
  return best;
}

function rotate(im, deg) {
  if (Math.abs(deg) < 0.15) return im;
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  const w = Math.ceil(Math.abs(im.w * c) + Math.abs(im.h * s));
  const h = Math.ceil(Math.abs(im.w * s) + Math.abs(im.h * c));
  const out = image(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x + 0.5 - w / 2;
      const v = y + 0.5 - h / 2;
      out.d[y * w + x] = sample(im, u * c - v * s + im.w / 2, u * s + v * c + im.h / 2);
    }
  }
  return out;
}

function removeJunk(ink) {
  const { w, h, d } = ink;
  const all = components(ink);
  const keep = [];
  for (const c of all) {
    if (c.px.length < 5) continue;
    if (c.x0 < 2 || c.y0 < 2 || c.x1 > w - 2 || c.y1 > h - 2) {
      // A tight crop clips real words, so only drop what hugs the border: shadows and desk edges.
      let sides = 0;
      let ends = 0;
      for (const p of c.px) {
        const x = p % w;
        if (x === 0 || x === w - 1) sides++;
        if (p < w || p >= w * (h - 1)) ends++;
      }
      if (sides > 0.3 * h || ends > 0.25 * w) continue; // long run along the border
      if (sides > 4 && sides > 0.6 * c.h) continue; // a shape sliced by the left or right edge
      if (ends > 4 && c.h < 0.15 * h && ends > 0.6 * c.w) continue; // slivers of the next line
    }
    keep.push(c);
  }
  if (!keep.length) return null;

  const typical = quantile(keep.flatMap((c) => Array(Math.ceil(c.px.length / 20)).fill(c.h)), 0.5);
  const speck = Math.max(5, (typical * 0.07) ** 2);
  const mask = new Uint8Array(w * h);
  const kept = keep.filter((c) => c.px.length >= speck);
  for (const c of kept) {
    for (const p of c.px) {
      const x = p % w;
      const y = (p - x) / w;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) mask[ny * w + nx] = 1;
      }
    }
  }
  for (let i = 0; i < d.length; i++) if (!mask[i]) d[i] = 0;
  return kept.length ? typical : null;
}

function splitLines(ink, typical) {
  const { w, h } = ink;
  const comps = components(ink);
  const profile = new Float32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) profile[y] += ink.d[y * w + x];

  const radius = Math.max(2, Math.round(typical * 0.22));
  const smooth = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    for (let k = -2 * radius; k <= 2 * radius; k++) {
      if (y + k >= 0 && y + k < h) smooth[y] += profile[y + k] * Math.exp(-0.5 * (k / radius) ** 2);
    }
  }

  let max = 0;
  for (const v of smooth) max = Math.max(max, v);
  let peaks = [];
  for (let y = 0; y < h; y++) {
    if (smooth[y] > 0.12 * max && (!y || smooth[y] >= smooth[y - 1]) && (y === h - 1 || smooth[y] > smooth[y + 1])) peaks.push(y);
  }

  // Two peaks are two lines only with a real valley between them.
  const valley = (a, b) => {
    let at = a;
    for (let y = a; y <= b; y++) if (smooth[y] < smooth[at]) at = y;
    return at;
  };
  for (let i = 0; i + 1 < peaks.length; ) {
    const a = peaks[i];
    const b = peaks[i + 1];
    if (smooth[valley(a, b)] > 0.5 * Math.min(smooth[a], smooth[b]) || b - a < 0.8 * typical) {
      peaks.splice(smooth[a] >= smooth[b] ? i + 1 : i, 1);
      if (i) i--;
    } else i++;
  }
  if (!peaks.length) return [];
  const cuts = peaks.slice(1).map((p, i) => valley(peaks[i], p));
  const lines = peaks.map(() => image(w, h));
  const lineAt = (y) => cuts.filter((c) => c <= y).length;

  for (const c of comps) {
    // Only a shape reaching both lines' centres is cut (touching descender and ascender).
    const crosses = peaks.filter((p) => c.y0 < p && c.y1 > p).length > 1;
    const home = lineAt(c.cy);
    for (const p of c.px) {
      const line = lines[crosses ? lineAt(Math.floor(p / w)) : home];
      line.d[p] = ink.d[p];
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q >= 0 && q < ink.d.length && ink.d[q] <= 0.5) line.d[q] = ink.d[q];
      }
    }
  }
  return lines;
}

/** @returns tightly cropped ink images, top line first */
export function findLines(rgba) {
  let ink = extractInk(rgba);
  removeRules(ink);
  let typical = removeJunk(ink);
  if (!typical) throw new PhotoError('I can’t see any writing there. Crop closer to the sentence.');
  ink = rotate(ink, skewAngle(ink, 20));

  const lines = [];
  for (let line of splitLines(ink, typical)) {
    let box = bounds(line);
    if (!box) continue;
    line = trim(line, box);
    if (line.w > 3 * line.h) {
      line = rotate(line, skewAngle(line, 4));
      box = bounds(line);
      if (!box) continue;
      line = trim(line, box);
    }
    if (line.h >= 8 && line.w >= 8) lines.push(line);
  }
  const tallest = Math.max(0, ...lines.map((l) => l.h));
  const good = lines.filter((l) => l.h >= 0.25 * tallest);
  if (!good.length) throw new PhotoError('The writing is too small to read. Move closer and try again.');
  if (good.length > MAX_LINES) throw new PhotoError(`That looks like ${good.length} lines. Crop to just one sentence.`);
  return good;
}

function trim(im, b) {
  return resample(im, b.x1 - b.x0 + 4, b.y1 - b.y0 + 4, b.x0 - 2, b.y0 - 2, 1, 1);
}
