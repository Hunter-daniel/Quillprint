// Promise wrapper round the worker.
let worker;
let nextJob = 0;
const waiting = new Map();

function start() {
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const job = waiting.get(data.job);
    if (!job) return;
    if (data.progress) return job.progress?.(data.progress);
    waiting.delete(data.job);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve(data.result);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    for (const job of waiting.values()) {
      job.reject(new Error('The handwriting engine couldn’t run. Reload the page, or update your browser (iPhone needs iOS 16.4 or newer).'));
    }
    waiting.clear();
    worker.terminate();
    worker = null;
  };
}

export function run(action, arg, progress, transfer = []) {
  if (!worker) start();
  return new Promise((resolve, reject) => {
    const job = ++nextJob;
    waiting.set(job, { resolve, reject, progress });
    worker.postMessage({ job, action, arg }, transfer);
  });
}
