// Pixel helpers. An "image" is {w, h, d: Float32Array}, row-major.

export const image = (w, h) => ({ w, h, d: new Float32Array(w * h) });
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function median(values) {
  return quantile(values, 0.5);
}

export function quantile(values, q) {
  if (!values.length) return 0;
  const s = Float64Array.from(values).sort();
  const p = q * (s.length - 1);
  const i = Math.floor(p);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (p - i) : s[i];
}

/** Bilinear lookup with pixel centres at +0.5; `outside` is used beyond the edge. */
export function sample(im, x, y, outside = 0) {
  if (x < 0 || y < 0 || x > im.w || y > im.h) return outside;
  const u = clamp(x - 0.5, 0, im.w - 1);
  const v = clamp(y - 0.5, 0, im.h - 1);
  const x0 = u | 0;
  const y0 = v | 0;
  const x1 = Math.min(x0 + 1, im.w - 1);
  const y1 = Math.min(y0 + 1, im.h - 1);
  const a = u - x0;
  const b = v - y0;
  const { d, w } = im;
  return (d[y0 * w + x0] * (1 - a) + d[y0 * w + x1] * a) * (1 - b) +
         (d[y1 * w + x0] * (1 - a) + d[y1 * w + x1] * a) * b;
}

/**
 * Resample the window starting at (ox, oy), where one output pixel is (sx, sy)
 * source pixels. Averages sub-samples when shrinking so thin strokes survive.
 */
export function resample(src, w, h, ox, oy, sx, sy, outside = 0) {
  const out = image(w, h);
  const nx = clamp(Math.ceil(sx), 1, 8);
  const ny = clamp(Math.ceil(sy), 1, 8);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let total = 0;
      for (let j = 0; j < ny; j++) {
        const v = oy + (y + (j + 0.5) / ny) * sy;
        for (let i = 0; i < nx; i++) total += sample(src, ox + (x + (i + 0.5) / nx) * sx, v, outside);
      }
      out.d[y * w + x] = total / (nx * ny);
    }
  }
  return out;
}

/** Separable triangle blur, close enough to a Gaussian for small radii. */
export function blur(im, radius) {
  const kernel = [];
  for (let i = -radius; i <= radius; i++) kernel.push((radius + 1 - Math.abs(i)) / (radius + 1) ** 2);
  const { w, h } = im;
  const tmp = image(w, h);
  const out = image(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let t = 0;
      for (let k = -radius; k <= radius; k++) t += im.d[y * w + clamp(x + k, 0, w - 1)] * kernel[k + radius];
      tmp.d[y * w + x] = t;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let t = 0;
      for (let k = -radius; k <= radius; k++) t += tmp.d[clamp(y + k, 0, h - 1) * w + x] * kernel[k + radius];
      out.d[y * w + x] = t;
    }
  }
  return out;
}

/** 8-connected components of pixels above `threshold`. */
export function components(im, threshold = 0.5) {
  const { w, h, d } = im;
  const seen = new Uint8Array(w * h);
  const found = [];
  for (let start = 0; start < d.length; start++) {
    if (seen[start] || d[start] <= threshold) continue;
    const px = [start];
    seen[start] = 1;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, sumY = 0;
    for (let n = 0; n < px.length; n++) {
      const p = px[n];
      const x = p % w;
      const y = (p - x) / w;
      sumY += y;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y >= y1) y1 = y + 1;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const q = ny * w + nx;
          if (!seen[q] && d[q] > threshold) {
            seen[q] = 1;
            px.push(q);
          }
        }
      }
    }
    found.push({ px, x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cy: sumY / px.length });
  }
  return found;
}

export function bounds(im, threshold = 0.5) {
  let x0 = im.w, y0 = im.h, x1 = 0, y1 = 0;
  for (let y = 0; y < im.h; y++) {
    for (let x = 0; x < im.w; x++) {
      if (im.d[y * im.w + x] > threshold) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x + 1);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y + 1);
      }
    }
  }
  return x1 ? { x0, y0, x1, y1 } : null;
}
