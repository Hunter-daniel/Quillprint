// The whole pipeline. No DOM in here, so it runs in a worker or in Node.
import { image, clamp, median, quantile, sample, resample, blur, components, bounds } from './image.js';
import { findLines, PhotoError } from './page.js';
import { trace, applyPen, strokes } from './outline.js';
import { readLibrary, rankStyles, inkGlyph, medianMetrics, samplePoints, stylePoints, distance } from './style.js';

// These must match training/common.py
export const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,!?\'"-:;&@()/';
const FRAME = 64;
const BASELINE = 43;
const XH = 15;
const HI = 4; // outlines are traced on a 4x finer grid than the networks use
const SEG = 80;

const STRETCH = [1, 1.4, 1.9]; // handwriting reads far better slightly widened
const MAX_READ_WIDTH = 3200;
const MAX_SAMPLES = 36; // glyphs used to judge style

export const normalise = (text) => text.replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-');

export class Engine {
  /**
   * @param ort onnxruntime module
   * @param load async (file) => Uint8Array
   */
  constructor(ort, load) {
    this.ort = ort;
    this.load = load;
    this.sessions = {};
    this.lines = [];
    this.samples = [];
  }

  session(name) {
    if (!this.sessions[name]) {
      this.sessions[name] = this.load(`${name}.onnx`)
        .then((bytes) => this.ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }))
        .catch((error) => {
          delete this.sessions[name]; // allow a retry after a dropped connection
          throw error;
        });
    }
    return this.sessions[name];
  }

  tensor(data, dims) {
    return new this.ort.Tensor(data instanceof BigInt64Array ? 'int64' : 'float32', data, dims);
  }

  async read(rgba) {
    const images = findLines(rgba);
    this.alphabet ??= JSON.parse(new TextDecoder().decode(await this.load('reader.json')));
    this.lines = [];
    for (const ink of images) {
      const readings = [];
      for (const stretch of STRETCH) readings.push(await this.recognise(ink, stretch));
      const best = readings.reduce((a, b) => (b.score > a.score ? b : a));
      this.lines.push({ ink, readings, text: best.text.replace(/\s+/g, ' ').trim(), score: best.score });
    }
    return this.lines.map(({ ink, text, score }) => ({ w: ink.w, h: ink.h, ink: Float32Array.from(ink.d), text, score }));
  }

  async recognise(ink, stretch) {
    const session = await this.session('reader');
    const pad = Math.ceil(0.06 * ink.h) + 1;
    const sy = (ink.h + 2 * pad) / 48;
    const w = clamp(Math.ceil(((ink.w + 2 * pad) / sy) * stretch), 48, MAX_READ_WIDTH);
    const sx = (ink.w + 2 * pad) / w;
    const small = resample(ink, w, 48, -pad, -pad, sx, sy);
    const input = new Float32Array(3 * 48 * w);
    for (let i = 0; i < w * 48; i++) {
      const v = 1 - 2 * small.d[i];
      input[i] = input[i + w * 48] = input[i + 2 * w * 48] = v;
    }
    const result = await session.run({ x: this.tensor(input, [1, 3, 48, w]) });
    const output = result[session.outputNames[0]];
    const [, steps, classes] = output.dims;

    const space = classes - 1;
    const logp = new Float32Array(steps * classes);
    let text = '';
    let previous = 0;
    let sum = 0;
    let n = 0;
    for (let t = 0; t < steps; t++) {
      const row = output.data.subarray(t * classes, (t + 1) * classes);
      let max = 0;
      for (let c = 1; c < classes; c++) if (row[c] > row[max]) max = c;
      let total = 0;
      for (const v of row) total += Math.exp(v - row[max]);
      for (let c = 0; c < classes; c++) logp[t * classes + c] = row[c] - row[max] - Math.log(total);
      if (max && max !== previous) {
        text += this.alphabet[max];
        if (max !== space) {
          sum += 1 / total;
          n++;
        }
      }
      previous = max;
      // When aligning, a space is just another blank.
      logp[t * classes] = Math.log(Math.exp(logp[t * classes]) + Math.exp(logp[t * classes + space]));
    }
    const score = n ? sum / n + 0.002 * Math.min(n, 30) : 0;
    return { logp, steps, classes, text, score, pad, stretch, step: (ink.w + 2 * pad) / steps };
  }

  /** Forced CTC alignment: where is each character of the confirmed text? */
  align(reading, chars) {
    const { logp, steps, classes } = reading;
    const target = chars.map((c) => this.alphabet.indexOf(c));
    const states = 2 * chars.length + 1;
    const label = (s) => (s % 2 ? target[(s - 1) / 2] : 0);
    let prev = new Float64Array(states).fill(-Infinity);
    prev[0] = logp[0];
    prev[1] = logp[target[0]];
    const from = new Uint8Array(steps * states);

    for (let t = 1; t < steps; t++) {
      const cur = new Float64Array(states).fill(-Infinity);
      for (let s = 0; s < states; s++) {
        let best = prev[s];
        let back = 0;
        if (s >= 1 && prev[s - 1] > best) {
          best = prev[s - 1];
          back = 1;
        }
        if (s >= 2 && s % 2 && target[(s - 1) / 2] !== target[(s - 3) / 2] && prev[s - 2] > best) {
          best = prev[s - 2];
          back = 2;
        }
        cur[s] = best + logp[t * classes + label(s)];
        from[t * states + s] = back;
      }
      prev = cur;
    }

    let s = prev[states - 1] >= prev[states - 2] ? states - 1 : states - 2;
    if (!Number.isFinite(prev[s])) return null;
    const score = prev[s] / steps;
    const spans = chars.map(() => ({ a: steps, b: 0, p: 0 }));
    for (let t = steps - 1; t >= 0; t--) {
      if (s % 2) {
        const span = spans[(s - 1) / 2];
        span.a = Math.min(span.a, t);
        span.b = Math.max(span.b, t);
        span.p = Math.max(span.p, Math.exp(logp[t * classes + label(s)]));
      }
      if (t) s -= from[t * states + s];
    }
    return { score, at: spans.map(({ a, b, p }) => ({ x: ((a + b) / 2 + 0.5) * reading.step - reading.pad, p })) };
  }

  /** @param texts the confirmed text of each line ('' skips a line) */
  async build(texts, progress = () => {}) {
    this.samples = [];
    this.lineInfo = [];
    for (let i = 0; i < this.lines.length; i++) {
      progress('Cutting out your letters', i / this.lines.length);
      await this.cutLine(this.lines[i], normalise(texts[i] ?? '').trim());
    }
    if (!this.samples.some((s) => s.ok && /[A-Za-z]/.test(s.c))) {
      throw new PhotoError('I couldn’t find any letters to learn from. Check the text, or retake the photo.');
    }
    return this.predict([], progress);
  }

  async cutLine(line, text) {
    const chars = [];
    const words = [];
    let word = 0;
    for (const c of text) {
      if (c === ' ') word++;
      else if (this.alphabet.includes(c)) {
        chars.push(c);
        words.push(word);
      }
    }
    if (!chars.length) return;

    let aligned = null;
    for (const reading of line.readings) {
      const result = this.align(reading, chars);
      if (result && (!aligned || result.score > aligned.score)) aligned = result;
    }
    aligned ??= this.align(await this.recognise(line.ink, 4), chars);
    if (!aligned) throw new PhotoError(`“${text}” is too long for that line of writing. Check the text.`);

    const { ink } = line;
    const n = chars.length;
    const span = 1.7 * ink.h;
    const scale = span / SEG;
    const cy = ink.h / 2;
    const xs = aligned.at.map((a) => a.x);
    const idOf = (i) => (i < 0 || i >= n ? CHARS.length : Math.max(-1, CHARS.indexOf(chars[i])));
    const session = await this.session('cutter');
    const masks = [];
    const bases = [];
    const xlines = [];

    for (let start = 0; start < n; start += 8) {
      const count = Math.min(8, n - start);
      const input = new Float32Array(count * 3 * SEG * SEG);
      const ids = new BigInt64Array(count * 3);
      for (let j = 0; j < count; j++) {
        const k = start + j;
        const offset = j * 3 * SEG * SEG;
        input.set(resample(ink, SEG, SEG, xs[k] - span / 2, cy - span / 2, scale, scale).d, offset);
        for (let x = 0; x < SEG; x++) {
          const bump = (at) => Math.exp(-0.5 * ((x + 0.5 - at) / 2.2) ** 2);
          const mine = bump(SEG / 2);
          let others = 0;
          for (let o = 0; o < n; o++) if (o !== k) others = Math.max(others, bump(SEG / 2 + (xs[o] - xs[k]) / scale));
          for (let y = 0; y < SEG; y++) {
            input[offset + SEG * SEG + y * SEG + x] = mine;
            input[offset + 2 * SEG * SEG + y * SEG + x] = others;
          }
        }
        [k, k - 1, k + 1].forEach((q, m) => {
          const id = idOf(q);
          ids[3 * j + m] = BigInt(id < 0 ? CHARS.length : id);
        });
      }
      const out = await session.run({ x: this.tensor(input, [count, 3, SEG, SEG]), c: this.tensor(ids, [count, 3]) });
      for (let j = 0; j < count; j++) {
        masks.push({ w: SEG, h: SEG, d: out.mask.data.slice(j * SEG * SEG, (j + 1) * SEG * SEG) });
        bases.push(cy + out.lines.data[2 * j] * span);
        xlines.push(cy + out.lines.data[2 * j + 1] * span);
      }
    }

    // Each window guesses the baseline; fit one robust straight line through the guesses.
    const slopes = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) if (xs[j] - xs[i] > ink.h) slopes.push((bases[j] - bases[i]) / (xs[j] - xs[i]));
    }
    const slope = slopes.length >= 3 ? clamp(median(slopes), -0.08, 0.08) : 0;
    const base = median(bases.map((b, i) => b - slope * xs[i]));
    const xh = clamp(median(bases.map((b, i) => b - xlines[i])), 0.15 * ink.h, 1.2 * ink.h);

    // Hand every ink pixel to the window that claims it (two, where letters overlap).
    const first = new Float32Array(ink.d.length).fill(-99);
    const claims = masks.map((mask, k) => {
      const left = Math.max(0, Math.floor(xs[k] - span / 2));
      const right = Math.min(ink.w, Math.ceil(xs[k] + span / 2));
      const region = image(Math.max(0, right - left), ink.h);
      for (let y = 0; y < ink.h; y++) {
        for (let x = left; x < right; x++) {
          const i = y * ink.w + x;
          if (ink.d[i] <= 0.02) continue;
          const v = sample(mask, (x + 0.5 - xs[k] + span / 2) / scale, (y + 0.5 - cy + span / 2) / scale, -99);
          region.d[y * region.w + x - left] = v;
          first[i] = Math.max(first[i], v);
        }
      }
      return { left, region };
    });

    const boxes = [];
    claims.forEach(({ left, region }, k) => {
      const glyph = image(region.w, ink.h);
      for (let y = 0; y < ink.h; y++) {
        for (let x = 0; x < region.w; x++) {
          const v = ink.d[y * ink.w + x + left];
          if (v <= 0.02) continue;
          const logit = region.d[y * region.w + x];
          // Fade out rather than cut where this claim loses to a neighbour's.
          const own = clamp((logit + 0.7) / 1.4, 0, 1) * clamp((logit - first[y * ink.w + x + left] + 3.5) / 2, 0, 1);
          glyph.d[y * region.w + x] = v * own;
        }
      }
      const parts = components(glyph);
      const largest = Math.max(0, ...parts.map((p) => p.px.length));
      const dotted = 'ij!?:;"%'.includes(chars[k]);
      for (const part of parts) {
        if (part.px.length >= largest * (dotted ? 0.03 : 0.1)) continue;
        for (const p of part.px) {
          for (const q of [p, p - 1, p + 1, p - glyph.w, p + glyph.w]) if (q >= 0 && q < glyph.d.length) glyph.d[q] = 0;
        }
      }
      const box = bounds(glyph);
      boxes.push(box && { x0: box.x0 + left, x1: box.x1 + left });
      const id = CHARS.indexOf(chars[k]);
      if (!box || id < 0) return;

      const unit = xh / (XH * HI); // line pixels per outline pixel
      const mid = (box.x0 + box.x1) / 2;
      const baseHere = base + slope * (mid + left);
      const size = FRAME * HI;
      const raster = blur(resample(glyph, size, size, mid - (size / 2) * unit, baseHere - BASELINE * HI * unit, unit, unit), 2);
      if (!bounds(raster)) return;

      const width = (box.x1 - box.x0) / xh;
      const tall = (box.y1 - box.y0) / xh;
      const small = ".,'\"-:;".includes(chars[k]);
      const ok = aligned.at[k].p > 0.03 && width < 4.2 && (small || (Math.max(width, tall) > 0.4 && tall > 0.25));
      this.samples.push({ id: this.samples.length, c: chars[k], char: id, raster, p: aligned.at[k].p, ok, stroke: strokeWidth(raster) });
    });

    const pairs = [];
    for (let k = 1; k < n; k++) {
      if (boxes[k] && boxes[k - 1]) {
        pairs.push({ a: chars[k - 1], b: chars[k], space: words[k] !== words[k - 1], gap: (boxes[k].x0 - boxes[k - 1].x1) / xh });
      }
    }
    this.lineInfo.push({ pairs });
  }

  async loadStyles() {
    if (this.styles) return;
    const [strokeData, info, relate] = await Promise.all(['strokes.bin', 'strokes.json', 'relate.bin'].map((f) => this.load(f)));
    this.relate = Array.from(new Int8Array(relate.buffer, relate.byteOffset, relate.byteLength), (v) => v / 16);
    this.styles = readLibrary(strokeData, JSON.parse(new TextDecoder().decode(info)), CHARS.length);
  }

  /**
   * @param excluded ids of samples the user rejected
   * @param allow which library styles may be used (for testing on unseen hands)
   */
  async predict(excluded, progress = () => {}, allow = undefined) {
    await this.loadStyles();
    const off = new Set(excluded);
    const good = this.samples.filter((s) => s.ok && !off.has(s.id)).sort((a, b) => b.p - a.p);
    if (!good.length) throw new PhotoError('Keep at least one of your own letters.');

    // One of each character first, then repeats.
    const seen = new Set();
    const chosen = good.filter((s) => !seen.has(s.c) && seen.add(s.c));
    for (const s of good) if (!chosen.includes(s)) chosen.push(s);
    chosen.length = Math.min(chosen.length, MAX_SAMPLES);

    progress('Studying your style', 0);
    for (const s of chosen) s.points ??= samplePoints(strokes(s.raster), s.raster.w / 2, BASELINE * HI);
    const ranked = rankStyles(this.styles, this.relate, chosen, CHARS.length, allow);

    this.stroke = median(good.map((s) => s.stroke));
    this.drawn = [];
    this.metrics = [];
    for (let c = 0; c < CHARS.length; c++) {
      if (c % 8 === 0) progress('Drawing the letters you didn’t write', c / CHARS.length);
      this.drawn.push(inkGlyph(ranked[c][0], c, clamp(this.stroke, 3, 22)));
      this.metrics.push(medianMetrics(ranked, c));
    }
    // Lead with the cleanest example of each letter: confidently read and shaped like that letter.
    for (const s of this.samples) {
      s.points ??= samplePoints(strokes(s.raster), s.raster.w / 2, BASELINE * HI);
      let odd = 1;
      for (const { style, t } of ranked[s.char].slice(0, 8)) {
        const model = stylePoints(style, s.char);
        if (model && s.points) odd = Math.min(odd, distance(model, s.points, t));
      }
      s.quality = 0.15 * s.p - odd;
    }
    this.off = off;
    this.setSpacing();
    return this.glyphs();
  }

  setSpacing() {
    const letters = [];
    const spaces = [];
    for (const { pairs } of this.lineInfo) {
      for (const { a, b, space, gap } of pairs) {
        const i = CHARS.indexOf(a);
        const j = CHARS.indexOf(b);
        if (i < 0 || j < 0) continue;
        (space ? spaces : letters).push(gap - this.metrics[i][2] - this.metrics[j][1]);
      }
    }
    this.track = letters.length >= 2 ? clamp(0.8 * median(letters), -0.12, 0.5) : 0; // isolated letters need more room than joined ones
    this.space = spaces.length ? clamp(quantile(spaces, 0.5) - this.track, 0.45, 1.8) : 0.8;
  }

  glyphs(pen = 'own') {
    const unit = XH * HI;
    const outline = (raster) => {
      const base = raster.base ?? BASELINE * HI;
      const im = applyPen(raster, pen, this.stroke);
      const loops = trace(im);
      let x0 = Infinity;
      let x1 = -Infinity;
      for (const loop of loops) {
        for (const [x] of loop) {
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
        }
      }
      if (!loops.length) x0 = x1 = 0;
      return { width: (x1 - x0) / unit, loops: loops.map((l) => l.map(([x, y]) => [(x - x0) / unit, (y - base) / unit])) };
    };
    const glyphs = {};
    [...CHARS].forEach((c, i) => {
      const own = this.samples
        .filter((s) => s.c === c)
        .sort((a, b) => b.ok - a.ok || b.quality - a.quality)
        .map((s) => ({ id: s.id, use: s.ok && !this.off.has(s.id), ok: s.ok, ...outline(s.raster) }));
      glyphs[c] = { lsb: this.metrics[i][1] + this.track / 2, rsb: this.metrics[i][2] + this.track / 2, own, made: outline(this.drawn[i]) };
    });
    return { glyphs, space: this.space };
  }
}

/** Mean stroke width = 2 * area / perimeter; total variation gives the perimeter. */
function strokeWidth(im) {
  const { w, h, d } = im;
  let area = 0;
  let edge = 0;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      area += d[i];
      edge += Math.hypot(d[i + 1] - d[i], d[i + w] - d[i]);
    }
  }
  return edge ? (2 * area) / edge : 0;
}
