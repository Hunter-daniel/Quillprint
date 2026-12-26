import { Camera, explain } from './camera.js';
import { Cropper } from './cropper.js';
import { PENS } from './outline.js';
import { run } from './client.js';
import { CHARS } from './engine.js';
import { drawPage, drawGlyph, drawAlphabet, makeFont, usableVersions } from './writer.js';

const $ = (id) => document.getElementById(id);
const INKS = { 'Blue black': '#17233a', Black: '#111111', Royal: '#1f49a6', Oxblood: '#7c241c', Forest: '#1f5c45', Sepia: '#6b4423', Gold: '#c89b2c', White: '#f7f3e8' };
const MAX_PHOTO = 2600; // iPhones refuse very large canvases

const camera = new Camera($('video'));
const cropper = new Cropper($('crop-canvas'));
const state = { screen: 'home', photo: null, lines: null, set: null, pen: 'own', ink: INKS['Blue black'] };

// ---------- screens (the phone's Back button works)

function show(screen) {
  for (const el of document.querySelectorAll('.screen')) el.hidden = el.id !== screen;
  state.screen = screen;
  if (screen === 'camera') startCamera();
  else camera.stop();
  if (screen === 'crop') requestAnimationFrame(() => cropper.draw());
  if ($('letter').open) $('letter').close();
  scrollTo(0, 0);
}

function go(screen, replace = false) {
  history[replace ? 'replaceState' : 'pushState']({ screen }, '');
  show(screen);
}

addEventListener('popstate', (event) => {
  const screen = event.state?.screen ?? 'home';
  const missing = (screen === 'crop' && !state.photo) || (screen === 'check' && !state.lines) || (screen === 'result' && !state.set);
  show(missing ? 'home' : screen);
});
for (const button of document.querySelectorAll('[data-back]')) button.onclick = () => history.back();

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 7000);
}
$('toast').onclick = () => ($('toast').hidden = true);

function report({ text, fraction }) {
  $('busy-text').textContent = text;
  if (fraction === undefined) $('busy-bar').removeAttribute('value');
  else $('busy-bar').value = fraction;
}

async function busy(text, task) {
  report({ text });
  $('busy').hidden = false;
  $('toast').hidden = true;
  try {
    return await task();
  } catch (error) {
    toast(error.message || String(error));
    return null;
  } finally {
    $('busy').hidden = true;
  }
}

// ---------- camera and photos

async function startCamera() {
  $('camera-error').hidden = true;
  $('camera-wait').hidden = false;
  $('guide').hidden = false;
  $('shutter').disabled = true;
  $('torch').hidden = true;
  try {
    if (!(await camera.start())) return;
    $('camera-wait').hidden = true;
    $('shutter').disabled = false;
    $('torch').hidden = !camera.hasTorch;
    $('torch').setAttribute('aria-pressed', 'false');
  } catch (error) {
    if (state.screen !== 'camera') return;
    // play() rejects with AbortError when a newer start() replaced this one
    if (error.name === 'AbortError' && camera.stream) return;
    const [title, help] = explain(error);
    $('camera-error-title').textContent = title;
    $('camera-error-help').textContent = help;
    $('camera-error').hidden = false;
    $('camera-wait').hidden = true;
    $('guide').hidden = true;
  }
}

document.addEventListener('visibilitychange', () => {
  if (state.screen !== 'camera') return;
  if (document.hidden) camera.stop();
  else startCamera();
});

$('open-camera').onclick = () => go('camera');
$('camera-retry').onclick = startCamera;
$('torch').onclick = async () => {
  const on = $('torch').getAttribute('aria-pressed') !== 'true';
  try {
    await camera.setTorch(on);
    $('torch').setAttribute('aria-pressed', String(on));
  } catch {
    toast('The light isn’t available on this camera.');
  }
};
$('shutter').onclick = () => {
  const shot = camera.capture($('guide'));
  if (!shot) return toast('The camera is still starting. Try again in a second.');
  state.photo = shot.canvas;
  cropper.set(shot.canvas, shot.box);
  go('crop');
};

for (const id of ['file-gallery', 'file-camera', 'file-fallback']) {
  $(id).onchange = async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const k = Math.min(1, MAX_PHOTO / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * k);
      canvas.height = Math.round(img.naturalHeight * k);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      state.photo = canvas;
      cropper.set(canvas);
      go('crop');
    } catch {
      toast('That photo couldn’t be opened. Try a JPEG or PNG, or a screenshot of it.');
    } finally {
      URL.revokeObjectURL(url);
    }
  };
}

// ---------- crop, read, build

$('crop-rotate').onclick = () => cropper.rotate();
$('crop-done').onclick = async () => {
  const lines = await busy('Getting ready', () => {
    const { data, width, height } = cropper.result();
    return run('read', { data, width, height }, report, [data.buffer]);
  });
  if (!lines) return;
  state.lines = lines;
  $('check-lines').replaceChildren(...lines.map(lineEditor));
  go('check');
};

function lineEditor(line, i) {
  const box = document.createElement('div');
  box.className = 'line';
  const canvas = document.createElement('canvas');
  canvas.width = line.w;
  canvas.height = line.h;
  const g = canvas.getContext('2d');
  const pixels = g.createImageData(line.w, line.h);
  line.ink.forEach((v, k) => pixels.data.set([23, 35, 58, v * 255], 4 * k));
  g.putImageData(pixels, 0, 0);
  const input = document.createElement('input');
  Object.assign(input, { type: 'text', value: line.text, placeholder: 'Type what this line says', spellcheck: false, autocomplete: 'off' });
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('aria-label', `Text of line ${i + 1}`);
  box.append(canvas, input);
  return box;
}

$('check-done').onclick = async () => {
  const texts = [...$('check-lines').querySelectorAll('input')].map((input) => input.value);
  if (!texts.some((t) => /[A-Za-z]/.test(t))) return toast('Type the words in the photo first.');
  document.activeElement?.blur();
  const set = await busy('Cutting out your letters', () => run('build', texts, report));
  if (!set) return;
  state.set = set;
  state.pen = 'own';
  selectTab('alphabet');
  go('result');
  render();
};

$('restart').onclick = () => go('home');

// ---------- result

function render() {
  for (const button of $('pens').children) button.setAttribute('aria-pressed', String(button.dataset.pen === state.pen));
  renderGrids();
  renderPage();
}

function renderGrids() {
  const { glyphs } = state.set;
  const all = [...CHARS]; // not Object.keys, which lists digit keys first
  const tileInk = state.ink === INKS.White ? INKS['Blue black'] : state.ink;
  for (const [id, chars] of [['grid-lower', all.slice(0, 26)], ['grid-upper', all.slice(26, 52)], ['grid-other', all.slice(52)]]) {
    $(id).replaceChildren(...chars.map((c) => {
      const glyph = glyphs[c];
      const mine = glyph.own.some((o) => o.use);
      const tile = document.createElement('button');
      tile.className = mine ? 'tile mine' : 'tile';
      tile.dataset.char = c;
      tile.setAttribute('aria-label', `${c}, ${mine ? 'written by you' : 'predicted'}`);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 144;
      drawGlyph(canvas, usableVersions(glyph)[0], tileInk, true);
      const label = document.createElement('span');
      label.textContent = c;
      tile.append(canvas, label);
      tile.onclick = () => openLetter(c);
      return tile;
    }));
  }
  const written = all.slice(0, 52).filter((c) => glyphs[c].own.some((o) => o.use)).length;
  $('summary').textContent = `${written} from your photo, ${52 - written} predicted`;
}

function openLetter(c) {
  const glyph = state.set.glyphs[c];
  $('letter-title').textContent = `The character “${c}”`;
  const card = (version) => {
    const el = document.createElement('label');
    el.className = 'version';
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 220;
    drawGlyph(canvas, version, INKS['Blue black'], true);
    el.append(canvas);
    return el;
  };
  const cards = glyph.own.map((version) => {
    const el = card(version);
    const box = document.createElement('input');
    Object.assign(box, { type: 'checkbox', checked: version.use, disabled: !version.ok });
    box.dataset.id = version.id;
    el.append(box, version.ok ? ' Your letter' : ' Too unclear');
    return el;
  });
  const made = card(glyph.made);
  made.append('Predicted');
  $('versions').replaceChildren(...cards, made);
  $('letter').showModal();
}

$('letter-done').onclick = async () => {
  $('letter').close();
  const boxes = [...$('versions').querySelectorAll('input:not(:disabled)')];
  const edit = new Map(boxes.map((b) => [Number(b.dataset.id), b.checked]));
  const own = Object.values(state.set.glyphs).flatMap((g) => g.own);
  if (own.every((o) => !edit.has(o.id) || edit.get(o.id) === o.use)) return;
  const excluded = own.filter((o) => o.ok && !(edit.get(o.id) ?? o.use)).map((o) => o.id);
  const set = await busy('Studying your style', () => run('predict', { excluded, pen: state.pen }, report));
  if (set) {
    state.set = set;
    render();
  }
};

for (const [key, { name }] of Object.entries(PENS)) {
  const button = document.createElement('button');
  button.textContent = name;
  button.dataset.pen = key;
  button.onclick = async () => {
    if (key === state.pen) return;
    const set = await busy(`Switching to ${name.toLowerCase()}`, () => run('pen', key, report));
    if (!set) return;
    state.set = set;
    state.pen = key;
    render();
  };
  $('pens').append(button);
}

for (const [name, color] of Object.entries(INKS)) {
  const button = document.createElement('button');
  button.style.background = color;
  button.setAttribute('aria-label', name);
  button.setAttribute('aria-pressed', String(color === state.ink));
  button.onclick = () => {
    state.ink = color;
    for (const other of $('inks').children) other.setAttribute('aria-pressed', String(other === button));
    render();
  };
  $('inks').append(button);
}

function selectTab(tab) {
  for (const name of ['alphabet', 'write']) {
    $(`tab-${name}`).setAttribute('aria-selected', String(name === tab));
    $(`panel-${name}`).hidden = name !== tab;
  }
}
$('tab-alphabet').onclick = () => selectTab('alphabet');
$('tab-write').onclick = () => {
  selectTab('write');
  renderPage();
};

let frame;
function renderPage() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    if (!state.set) return;
    drawPage($('page'), state.set, $('text').value, {
      size: Number($('size').value),
      slant: Number($('slant').value) / 100,
      wobble: Number($('wobble').value) / 100,
      paper: $('paper').value,
      ink: state.ink,
    });
  });
}
for (const id of ['text', 'size', 'slant', 'wobble', 'paper']) $(id).addEventListener('input', renderPage);

// ---------- saving

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function saveImage(canvas, name) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return toast('The image is too big to save. Try less text or a smaller size.');
  const file = new File([blob], name, { type: 'image/png' });
  // On phones the share sheet is the only route to the photo library.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  download(blob, name);
}

$('save-page').onclick = () => saveImage($('page'), 'handwriting.png');
$('save-alphabet').onclick = () => {
  saveImage(drawAlphabet(state.set, state.ink === INKS.White ? INKS['Blue black'] : state.ink), 'my-alphabet.png');
};
$('save-font').onclick = async () => {
  const blob = await busy('Making your font', () => makeFont(state.set, 'My Handwriting', Number($('slant').value) / 100));
  if (blob) download(blob, 'MyHandwriting.otf');
};

history.replaceState({ screen: 'home' }, '');
