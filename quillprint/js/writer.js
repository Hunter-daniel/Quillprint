// Typesetting in the person's hand, plus font export.
import { drawLoops } from './outline.js';
import { CHARS, normalise } from './engine.js';

const LINE_HEIGHT = 3.6; // in x-heights

export function usableVersions(glyph) {
  const mine = glyph.own.filter((o) => o.use);
  return mine.length ? mine : [glyph.made];
}

function wobbleFor(index, salt) {
  const s = Math.sin(index * 91.7 + salt * 37.3) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

/** Word-wrap text. All lengths are in x-heights. */
export function layout(set, text, width) {
  const lines = [];
  const count = {};
  let n = 0;
  for (const paragraph of normalise(text).split('\n')) {
    let line = { items: [], w: 0 };
    for (const word of paragraph.split(' ')) {
      let items = [];
      let x = 0;
      const commit = () => {
        if (line.w && line.w + x > width) {
          lines.push(line);
          line = { items: [], w: 0 };
        }
        for (const item of items) line.items.push({ ...item, x: item.x + line.w });
        line.w += x;
        items = [];
        x = 0;
      };
      for (const c of word) {
        const g = set.glyphs[c];
        if (!g) continue;
        const options = usableVersions(g);
        count[c] = (count[c] ?? -1) + 1;
        const v = options[count[c] % Math.min(options.length, 3)]; // rotate the best few
        const advance = Math.max(0.15, g.lsb + v.width + g.rsb);
        if (x && x + advance > width) commit(); // one word wider than the page
        items.push({ v, x: x + g.lsb, n: n++ });
        x += advance;
      }
      commit();
      line.w += set.space;
    }
    lines.push(line);
  }
  return lines;
}

export function drawPage(canvas, set, text, options) {
  const { size, slant, ink, paper, wobble, width = 1080 } = options;
  const margin = Math.max(64, size * 1.4);
  const lines = layout(set, text, (width - 2 * margin) / size);
  const gap = LINE_HEIGHT * size;
  canvas.width = width;
  canvas.height = Math.min(9000, Math.ceil(2 * margin + gap * Math.max(1, lines.length)));
  const g = canvas.getContext('2d');
  const top = margin + 2.2 * size;

  const backgrounds = { cream: '#f8f1df', white: '#ffffff', lined: '#fffef8', night: '#17233a' };
  if (backgrounds[paper]) {
    g.fillStyle = backgrounds[paper];
    g.fillRect(0, 0, width, canvas.height);
  }
  if (paper === 'lined') {
    g.fillStyle = '#b9cbe6';
    for (let y = top; y < canvas.height; y += gap) g.fillRect(0, y, width, 2);
    g.fillStyle = '#e8a0a0';
    g.fillRect(margin * 0.65, 0, 2, canvas.height);
  }

  const path = new Path2D();
  lines.forEach((line, row) => {
    for (const { v, x, n } of line.items) {
      const dy = wobble * wobbleFor(n, 1) * 0.06;
      const scale = 1 + wobble * wobbleFor(n, 2) * 0.045;
      const lean = slant + wobble * wobbleFor(n, 3) * 0.035;
      drawLoops(path, v.loops, ([px, py]) => [margin + size * (x + (px - py * lean) * scale), top + row * gap + size * (dy + py * scale)]);
    }
  });
  g.fillStyle = ink;
  g.fill(path);
}

export function drawGlyph(canvas, version, color, guides = false) {
  const g = canvas.getContext('2d');
  const { width: W, height: H } = canvas;
  g.clearRect(0, 0, W, H);
  let top = -2.5;
  let bottom = 0.9;
  for (const loop of version.loops) {
    for (const [, y] of loop) {
      top = Math.min(top, y - 0.1);
      bottom = Math.max(bottom, y + 0.1);
    }
  }
  const k = Math.min(H / (bottom - top), (W * 0.94) / Math.max(version.width, 0.1));
  const base = (H - (bottom - top) * k) / 2 - top * k;
  if (guides) {
    g.fillStyle = 'rgba(40, 60, 100, .12)';
    g.fillRect(0, base, W, 2);
    g.fillRect(0, base - k, W, 2);
  }
  const path = new Path2D();
  drawLoops(path, version.loops, ([x, y]) => [W / 2 + (x - version.width / 2) * k, base + y * k]);
  g.fillStyle = color;
  g.fill(path);
}

export function drawAlphabet(set, ink) {
  const canvas = document.createElement('canvas');
  const all = [...CHARS]; // not Object.keys, which lists digit keys first
  const groups = [all.slice(0, 26), all.slice(26, 52), all.slice(52)];
  const cell = 150;
  const cols = 7;
  canvas.width = cols * cell;
  canvas.height = groups.reduce((rows, group) => rows + Math.ceil(group.length / cols), 0) * cell;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  const tile = document.createElement('canvas');
  tile.width = tile.height = cell - 16;
  let row = 0;
  for (const group of groups) {
    group.forEach((c, i) => {
      drawGlyph(tile, usableVersions(set.glyphs[c])[0], ink, true);
      g.drawImage(tile, (i % cols) * cell + 8, (row + Math.floor(i / cols)) * cell + 8);
    });
    row += Math.ceil(group.length / cols);
  }
  return canvas;
}

export async function makeFont(set, name, slant) {
  const { default: opentype } = await import('../lib/opentype.module.js');
  const unit = 420; // font units per x-height
  const glyphs = [
    new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 500, path: new opentype.Path() }),
    new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: Math.round(set.space * unit), path: new opentype.Path() }),
  ];
  for (const c of CHARS) {
    const g = set.glyphs[c];
    const v = usableVersions(g)[0];
    const path = new opentype.Path();
    drawLoops(path, v.loops, ([x, y]) => [Math.round((g.lsb + x - y * slant) * unit), Math.round(-y * unit)]);
    glyphs.push(new opentype.Glyph({
      name: /[A-Za-z]/.test(c) ? c : `uni${c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}`,
      unicode: c.charCodeAt(0),
      advanceWidth: Math.max(60, Math.round((g.lsb + v.width + g.rsb) * unit)),
      path,
    }));
  }
  const font = new opentype.Font({ familyName: name, styleName: 'Regular', unitsPerEm: 1000, ascender: 1050, descender: -450, glyphs,
    license: 'SIL Open Font License 1.1. Contains shapes adapted from open-licensed fonts; see THIRD_PARTY_NOTICES.txt in Quillprint.', licenseURL: 'https://openfontlicense.org' });
  return new Blob([font.toArrayBuffer()], { type: 'font/otf' });
}
