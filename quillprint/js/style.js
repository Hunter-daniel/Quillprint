// Predicts the letters someone didn't write, from the ones they did.
//
// models/strokes.bin holds pen strokes for a few hundred hands. Each is fitted to the
// writer (width, slant, ascender and descender height) and scored on the letters they
// wrote. models/relate.bin is learned: for every character, how much each observed
// character says about how it will look.
import { image, clamp, median } from './image.js';

const UNIT = 60; // pixels per x-height
const CENTRE = 128;
const BASE = 172;
export const POINTS = 26; // points compared per glyph
const FAR = 28; // cap on one point's error, so a stray stroke can't dominate

/** Evenly spaced points along strokes, as x from the ink centre and height above the baseline. */
export function samplePoints(strokes, centreX = CENTRE, baseY = BASE) {
  const segments = [];
  let total = 0;
  for (const s of strokes) {
    for (let i = 0; i + 1 < s.length; i++) {
      const len = Math.hypot(s[i + 1][0] - s[i][0], s[i + 1][1] - s[i][1]) + 0.01;
      segments.push({ a: s[i], b: s[i + 1], at: total, len });
      total += len;
    }
  }
  if (!segments.length) return null;
  const out = new Float32Array(2 * POINTS);
  let j = 0;
  for (let k = 0; k < POINTS; k++) {
    const want = ((k + 0.5) / POINTS) * total;
    while (j + 1 < segments.length && segments[j].at + segments[j].len < want) j++;
    const { a, b, at, len } = segments[j];
    const t = clamp((want - at) / len, 0, 1);
    out[2 * k] = a[0] + t * (b[0] - a[0]) - centreX;
    out[2 * k + 1] = baseY - a[1] - t * (b[1] - a[1]);
  }
  return out;
}

const height = (y, t) => (y < 0 ? y * t.down : y > UNIT ? UNIT + (y - UNIT) * t.up : y);

function move(source, t, out) {
  for (let i = 0; i < source.length; i += 2) {
    out[i] = t.wide * source[i] + t.lean * (source[i + 1] - UNIT / 2);
    out[i + 1] = height(source[i + 1], t);
  }
}

function nearest(points, x, y) {
  let best = Infinity;
  let at = 0;
  for (let j = 0; j < points.length; j += 2) {
    const dx = points[j] - x;
    const dy = points[j + 1] - y;
    const d = dx * dx + dy * dy;
    if (d < best) {
      best = d;
      at = j;
    }
  }
  return at;
}

const moved = new Float32Array(2 * POINTS);

/** Global transform taking one style onto the writer's glyphs, by a small ICP. */
export function fitStyle(pairs, rounds = 3) {
  let t = { wide: 1, lean: 0, up: 1, down: 1 };
  for (let round = 0; round < rounds; round++) {
    let xx = 0, xs = 0, ss = 0, xX = 0, sX = 0, upA = 0, upB = 0, downA = 0, downB = 0, n = 0;
    for (const [from, to] of pairs) {
      move(from, t, moved);
      let mx = 0, ms = 0, mX = 0, gx = 0, gs = 0, gg = 0, gX = 0, gh = 0, m = 0;
      const add = (i, j) => {
        const x = from[i];
        const y = from[i + 1];
        const X = to[j];
        const Y = to[j + 1];
        if (Math.abs(moved[i + 1] - Y) > 70) return;
        const s = y - UNIT / 2;
        mx += x; ms += s; mX += X; gx += x * x; gs += x * s; gg += s * s; gX += x * X; gh += s * X; m++;
        if (y > UNIT + 6) {
          upA += (y - UNIT) ** 2;
          upB += (y - UNIT) * (Y - UNIT);
        } else if (y < -6) {
          downA += y * y;
          downB += y * Y;
        }
      };
      for (let i = 0; i < from.length; i += 2) add(i, nearest(to, moved[i], moved[i + 1]));
      for (let j = 0; j < to.length; j += 2) add(nearest(moved, to[j], to[j + 1]), j);
      if (!m) continue;
      // Centred per glyph, since each letter sits at its own x.
      xx += gx - (mx * mx) / m;
      xs += gs - (mx * ms) / m;
      ss += gg - (ms * ms) / m;
      xX += gX - (mx * mX) / m;
      sX += gh - (ms * mX) / m;
      n += m;
    }
    // Ridge priors pull towards "unchanged" when there is little evidence.
    const p = 40 * Math.sqrt(n);
    const A = xx + p;
    const C = ss + p;
    const X = xX + p;
    const det = A * C - xs * xs;
    t = {
      wide: clamp((X * C - xs * sX) / det, 0.72, 1.5),
      lean: clamp((A * sX - xs * X) / det, -0.45, 0.45),
      up: clamp((upB + 9000) / (upA + 9000), 0.65, 1.45),
      down: clamp((downB + 9000) / (downA + 9000), 0.65, 1.45),
    };
  }
  return t;
}

/** Symmetric chamfer distance after the fit, in x-heights. */
export function distance(from, to, t) {
  move(from, t, moved);
  let dx = 0, dy = 0;
  for (let i = 0; i < from.length; i += 2) {
    dx += to[i] - moved[i];
    dy += to[i + 1] - moved[i + 1];
  }
  dx = clamp(dx / POINTS, -10, 10);
  dy = clamp(dy / POINTS, -5, 5); // handwriting bounces on the baseline
  for (let i = 0; i < from.length; i += 2) {
    moved[i] += dx;
    moved[i + 1] += dy;
  }
  let sum = 0;
  for (const [a, b] of [[moved, to], [to, moved]]) {
    for (let i = 0; i < a.length; i += 2) {
      const j = nearest(b, a[i], a[i + 1]);
      sum += Math.min(FAR, Math.hypot(a[i] - b[j], a[i + 1] - b[j + 1]));
    }
  }
  return sum / (2 * POINTS * UNIT);
}

export function readLibrary(bytes, info, count) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const styles = [];
  let at = 0;
  while (at < bytes.byteLength) {
    const end = at + 4 + 6 * count + view.getUint32(at, true);
    at += 4;
    const metrics = [];
    for (let i = 0; i < count; i++) {
      metrics.push([0, 2, 4].map((o) => view.getInt16(at + o, true) / 4 / UNIT));
      at += 6;
    }
    const glyphs = [];
    for (let i = 0; i < count; i++) {
      const strokes = [];
      for (let s = bytes[at++]; s > 0; s--) {
        const points = [];
        for (let p = bytes[at++]; p > 0; p--) {
          points.push([bytes[at], bytes[at + 1], bytes[at + 2] / 4]);
          at += 3;
        }
        strokes.push(points);
      }
      glyphs.push(strokes);
    }
    at = end;
    styles.push({ metrics, glyphs, width: info.widths[styles.length], points: new Array(count) });
  }
  return styles;
}

export function stylePoints(style, char) {
  if (style.points[char] === undefined) style.points[char] = samplePoints(style.glyphs[char]);
  return style.points[char];
}

/**
 * @param observed [{char, points}]
 * @returns per character, the styles ranked best first, each with its fitted transform
 */
export function rankStyles(styles, relate, observed, count, allow = () => true) {
  const seen = observed.filter((o) => o.char < 62 && o.points); // punctuation says little about style
  const use = seen.length ? seen : observed.filter((o) => o.points);

  const fitted = [];
  styles.forEach((style, index) => {
    if (!allow(index)) return;
    const pairs = [];
    const chars = [];
    for (const o of use) {
      const points = stylePoints(style, o.char);
      if (!points) continue;
      pairs.push([points, o.points]);
      chars.push(o.char);
    }
    const t = fitStyle(pairs);
    // Several examples of one letter count once, at their average.
    const byChar = new Map();
    pairs.forEach(([a, b], k) => byChar.set(chars[k], [...(byChar.get(chars[k]) ?? []), distance(a, b, t)]));
    const errors = [...byChar].map(([char, d]) => [char, d.reduce((p, q) => p + q, 0) / d.length]);
    fitted.push({ style, index, t, errors });
  });

  const distinct = [...new Set(use.map((o) => o.char))];
  const ranked = [];
  for (let c = 0; c < count; c++) {
    const logits = distinct.map((o) => relate[c * count + o]);
    const top = Math.max(...logits);
    const weight = new Map(distinct.map((o, k) => [o, Math.exp(logits[k] - top)]));
    const scored = fitted.map(({ style, index, t, errors }) => {
      let sum = 0;
      let total = 0;
      for (const [char, error] of errors) {
        sum += weight.get(char) * error;
        total += weight.get(char);
      }
      return { style, index, t, score: total ? sum / total : Infinity };
    });
    ranked.push(scored.sort((a, b) => a.score - b.score));
  }
  return ranked;
}

/** Draw one library glyph in the writer's proportions and pen. */
export function inkGlyph({ style, t }, char, pen) {
  const size = { w: 400, h: 360, base: 240 };
  const im = image(size.w, size.h);
  const field = new Float32Array(im.d.length).fill(-99);

  for (const stroke of style.glyphs[char]) {
    const points = stroke.map(([x, y, w]) => {
      const X = x - CENTRE;
      const Y = BASE - y;
      // Keep some of the style's pressure variation, at the writer's weight.
      const pressure = clamp(w / style.width, 0.3, 2.2);
      return [size.w / 2 + t.wide * X + t.lean * (Y - UNIT / 2), size.base - height(Y, t), Math.max(1.3, (pen / 2) * (1 + 0.55 * (pressure - 1)))];
    });
    for (let i = 0; i + 1 < points.length; i++) {
      const [ax, ay, ar] = points[i];
      const [bx, by, br] = points[i + 1];
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy || 1;
      const reach = Math.max(ar, br) + 2;
      const y1 = Math.min(size.h, Math.max(ay, by) + reach);
      const x1 = Math.min(size.w, Math.max(ax, bx) + reach);
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - reach)); y < y1; y++) {
        for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - reach)); x < x1; x++) {
          const s = clamp(((x + 0.5 - ax) * vx + (y + 0.5 - ay) * vy) / len2, 0, 1);
          const d = ar + (br - ar) * s - Math.hypot(x + 0.5 - ax - s * vx, y + 0.5 - ay - s * vy);
          const k = y * size.w + x;
          if (d > field[k]) field[k] = d;
        }
      }
    }
  }
  for (let k = 0; k < field.length; k++) im.d[k] = clamp(0.5 + field[k] / 2, 0, 1);
  im.base = size.base;
  return im;
}

export function medianMetrics(ranked, char) {
  const best = ranked[char].slice(0, 5);
  return [0, 1, 2].map((k) => median(best.map(({ style, t }) => style.metrics[char][k] * t.wide)));
}
