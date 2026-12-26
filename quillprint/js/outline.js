// Raster glyph -> smooth vector outlines, and calligraphy pen effects.
import { image, clamp, components } from './image.js';

/** Marching squares. Outer edges and holes wind in opposite directions. */
export function trace(im, level = 0.5) {
  const w = im.w + 2;
  const h = im.h + 2;
  const at = (x, y) => (x < 1 || y < 1 || x > im.w || y > im.h ? -1e-3 : im.d[(y - 1) * im.w + x - 1]);
  const next = new Map();
  const points = new Map();

  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const v = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
      const on = v.map((q) => q > level);
      if (on[0] === on[1] && on[1] === on[2] && on[2] === on[3]) continue;
      const corner = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
      const ids = [2 * (y * w + x), 2 * (y * w + x + 1) + 1, 2 * ((y + 1) * w + x), 2 * (y * w + x) + 1];
      const enters = [];
      const leaves = [];
      for (let e = 0; e < 4; e++) {
        const f = (e + 1) % 4;
        if (on[e] === on[f]) continue;
        const t = (level - v[e]) / (v[f] - v[e]);
        points.set(ids[e], [corner[e][0] + t * (corner[f][0] - corner[e][0]) - 0.5, corner[e][1] + t * (corner[f][1] - corner[e][1]) - 0.5]);
        (on[e] ? leaves : enters).push(e);
      }
      for (const e of enters) {
        // At a saddle, join to whichever exit comes first going round the cell.
        const out = leaves.reduce((a, b) => ((b - e + 4) % 4 < (a - e + 4) % 4 ? b : a));
        next.set(ids[e], ids[out]);
      }
    }
  }

  const loops = [];
  while (next.size) {
    const start = next.keys().next().value;
    const loop = [];
    let id = start;
    while (next.has(id)) {
      loop.push(points.get(id));
      const to = next.get(id);
      next.delete(id);
      id = to;
    }
    if (loop.length > 3 && Math.abs(area(loop)) > 6) loops.push(simplify(loop, 0.45));
  }
  return loops.filter((l) => l.length > 2);
}

function area(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a / 2;
}

/** Ramer–Douglas–Peucker for a closed loop. */
function simplify(p, tolerance) {
  let far = 0;
  let dist = -1;
  p.forEach((q, i) => {
    const d = Math.hypot(q[0] - p[0][0], q[1] - p[0][1]);
    if (d > dist) {
      dist = d;
      far = i;
    }
  });
  const ring = [...p, p[0]];
  const keep = new Set([0, far]);
  const stack = [[0, far], [far, p.length]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const dx = ring[b][0] - ring[a][0];
    const dy = ring[b][1] - ring[a][1];
    const len = Math.hypot(dx, dy) || 1;
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dx * (ring[i][1] - ring[a][1]) - dy * (ring[i][0] - ring[a][0])) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    // Long chords get extra points, otherwise the curve fit rounds off long strokes.
    if (at >= 0 && (worst > tolerance || (len > 14 && b - a > 4))) {
      keep.add(at);
      stack.push([a, at], [at, b]);
    }
  }
  return [...keep].sort((a, b) => a - b).map((i) => p[i]);
}

/** Closed quadratic curves through edge midpoints. `sink` is a Path2D or an opentype.Path. */
export function drawLoops(sink, loops, map) {
  const quad = sink.quadraticCurveTo ? 'quadraticCurveTo' : 'quadTo';
  for (const loop of loops) {
    const p = loop.map(map);
    const last = p[p.length - 1];
    sink.moveTo((last[0] + p[0][0]) / 2, (last[1] + p[0][1]) / 2);
    for (let i = 0; i < p.length; i++) {
      const n = p[(i + 1) % p.length];
      sink[quad](p[i][0], p[i][1], (p[i][0] + n[0]) / 2, (p[i][1] + n[1]) / 2);
    }
    if (sink.closePath) sink.closePath();
    else sink.close();
  }
}

/** Zhang–Suen thinning. */
function skeleton(im) {
  const w = im.w + 2;
  const h = im.h + 2;
  const b = new Uint8Array(w * h);
  let live = [];
  for (let y = 0; y < im.h; y++) {
    for (let x = 0; x < im.w; x++) {
      if (im.d[y * im.w + x] > 0.5) {
        b[(y + 1) * w + x + 1] = 1;
        live.push((y + 1) * w + x + 1);
      }
    }
  }
  const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
  for (let changed = true; changed; ) {
    changed = false;
    for (const pass of [0, 1]) {
      const gone = [];
      for (const p of live) {
        let n = 0;
        let turns = 0;
        for (let k = 0; k < 8; k++) {
          n += b[p + ring[k]];
          if (!b[p + ring[k]] && b[p + ring[(k + 1) % 8]]) turns++;
        }
        if (n < 2 || n > 6 || turns !== 1) continue;
        const N = b[p - w], E = b[p + 1], S = b[p + w], W = b[p - 1];
        if (pass ? (N && E && W) || (N && S && W) : (N && E && S) || (E && S && W)) continue;
        gone.push(p);
      }
      for (const p of gone) b[p] = 0;
      if (gone.length) {
        changed = true;
        live = live.filter((p) => b[p]);
      }
    }
  }
  return { b, w, live };
}

/** Split a skeleton into smoothed pen strokes. */
export function strokes(im) {
  const { b, w, live } = skeleton(im);
  const around = (p) => {
    const out = [];
    for (const o of [-w, 1, w, -1]) if (b[p + o]) out.push(p + o);
    // A diagonal is only a link when no straight neighbour already bridges it.
    for (const [o, a, c] of [[-w - 1, -w, -1], [-w + 1, -w, 1], [w - 1, w, -1], [w + 1, w, 1]]) {
      if (b[p + o] && !b[p + a] && !b[p + c]) out.push(p + o);
    }
    return out;
  };
  const links = new Map(live.map((p) => [p, around(p)]));
  const key = (p, q) => (p < q ? `${p},${q}` : `${q},${p}`);
  const used = new Set();
  const found = [];
  const walk = (start, first) => {
    const path = [start];
    let prev = start;
    let p = first;
    for (;;) {
      used.add(key(prev, p));
      path.push(p);
      const n = links.get(p);
      if (n.length !== 2) break;
      const q = n[0] === prev ? n[1] : n[0];
      if (used.has(key(p, q))) break;
      prev = p;
      p = q;
    }
    found.push(path);
  };
  for (const [p, n] of links) {
    if (!n.length) found.push([p, p]);
    if (n.length !== 2) for (const q of n) if (!used.has(key(p, q))) walk(p, q);
  }
  for (const [p, n] of links) for (const q of n) if (!used.has(key(p, q))) walk(p, q);

  return found.map((path) => {
    let pts = path.map((p) => [(p % w) - 0.5, Math.floor(p / w) - 0.5]);
    for (let round = 0; round < 5; round++) {
      pts = pts.map((q, i) => {
        if (!i || i === pts.length - 1) return q;
        return [0, 1].map((k) => (pts[i - 1][k] + 2 * q[k] + pts[i + 1][k]) / 4);
      });
    }
    const loose = (p) => links.get(p).length <= 1;
    pts.dot = path.length <= 9 && loose(path[0]) && loose(path[path.length - 1]); // i-dots, full stops
    return pts;
  });
}

export const PENS = {
  own: { name: 'My pen' },
  broad: { name: 'Broad nib', nib: [1.45, 0.22], angle: -40 },
  pointed: { name: 'Pointed pen', pressure: [0.22, 1.5] },
  brush: { name: 'Brush', pressure: [0.7, 1.9], nib: [1, 0.6], angle: -55 },
  fine: { name: 'Fine liner', nib: [0.55, 0.55] },
};

/**
 * Re-ink a glyph along its centre line by sweeping an elliptical nib.
 * @param stroke the writer's normal stroke width in raster pixels
 */
export function applyPen(im, penName, stroke) {
  const pen = PENS[penName];
  if (!pen?.nib && !pen?.pressure) return im;
  if (!components(im).length) return im;

  const base = clamp(stroke, 5, 20) / 2;
  const [major, minor] = pen.nib ?? [1, 1];
  const a = ((pen.angle ?? 0) * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const field = new Float32Array(im.w * im.h).fill(-99);

  for (const line of strokes(im)) {
    const size = line.map((_, i) => {
      if (line.dot) return (1.5 * base) / Math.sqrt(major * minor);
      if (!pen.pressure) return base;
      const p = line[Math.max(0, i - 3)];
      const q = line[Math.min(line.length - 1, i + 3)];
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      // Heavy on the slanted downstroke, hairline across it.
      const down = Math.abs(-0.25 * dx + 0.968 * dy) / (Math.hypot(dx, dy) || 1);
      const taper = line.length > 12 ? 0.55 + 0.45 * Math.min(1, i / 6, (line.length - 1 - i) / 6) : 1;
      return Math.max(1.1, base * (pen.pressure[0] + (pen.pressure[1] - pen.pressure[0]) * down ** 2.5) * taper);
    });
    for (let i = 0; i < line.length - 1; i++) sweep(line[i], line[i + 1], size[i], size[i + 1]);
  }

  function sweep(p, q, r0, r1) {
    const ax = Math.max(0.8, major * Math.max(r0, r1));
    const reach = Math.ceil(Math.max(ax, minor * Math.max(r0, r1)) + 2);
    // Work in nib space, where the ellipse is a circle of radius r.
    const toNib = (x, y) => [(x * cos + y * sin) / major, (-x * sin + y * cos) / minor];
    const [ux, uy] = toNib(q[0] - p[0], q[1] - p[1]);
    const len2 = ux * ux + uy * uy || 1;
    for (let y = Math.max(0, Math.floor(Math.min(p[1], q[1]) - reach)); y < Math.min(im.h, Math.max(p[1], q[1]) + reach); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(p[0], q[0]) - reach)); x < Math.min(im.w, Math.max(p[0], q[0]) + reach); x++) {
        const rx = x + 0.5 - p[0];
        const ry = y + 0.5 - p[1];
        const vx = (rx * cos + ry * sin) / major;
        const vy = (-rx * sin + ry * cos) / minor;
        const t = clamp((vx * ux + vy * uy) / len2, 0, 1);
        const d = (r0 + (r1 - r0) * t - Math.hypot(vx - t * ux, vy - t * uy)) * Math.max(minor, 0.4);
        const i = y * im.w + x;
        if (d > field[i]) field[i] = d;
      }
    }
  }

  const out = image(im.w, im.h);
  for (let i = 0; i < field.length; i++) out.d[i] = clamp(0.5 + field[i] / 2, 0, 1);
  return out;
}
