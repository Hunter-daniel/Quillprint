import * as ort from '../lib/ort.wasm.min.mjs';
import { Engine } from './engine.js';
import { PhotoError } from './page.js';

ort.env.wasm.wasmPaths = new URL('../lib/', import.meta.url).href;
ort.env.wasm.numThreads = 1; // GitHub Pages can't send the headers threads need
ort.env.logLevel = 'error';

let job = 0;
const progress = (text, fraction) => postMessage({ job, progress: { text, fraction } });

async function load(file) {
  const response = await fetch(new URL(`../models/${file}`, import.meta.url));
  if (!response.ok) throw new Error(`Couldn’t download models/${file} (${response.status}). Was the whole folder uploaded?`);
  if (!response.body) return new Uint8Array(await response.arrayBuffer());

  const reader = response.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    progress(`First-time setup: ${(got / 1e6).toFixed(1)} MB downloaded`);
  }
  const all = new Uint8Array(got);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

const engine = new Engine(ort, load);
const actions = {
  read: (rgba) => {
    progress('Reading your handwriting');
    return engine.read(rgba);
  },
  build: (texts) => engine.build(texts, progress),
  predict: ({ excluded, pen }) => engine.predict(excluded, progress).then(() => engine.glyphs(pen)),
  pen: (pen) => engine.glyphs(pen),
};

let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    job = data.job;
    try {
      postMessage({ job, result: await actions[data.action](data.arg) });
    } catch (error) {
      console.error(error);
      postMessage({ job, error: error instanceof PhotoError ? error.message : `Something went wrong: ${error.message ?? error}` });
    }
  });
};
postMessage({ ready: true });
