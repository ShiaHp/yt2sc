// Timers run in a Web Worker so Chrome does not slow them down when the extension tab is in the
// background (timers on hidden pages can be throttled to once a minute after 5 minutes).
const worker = new Worker(new URL("./sleep-worker.js", import.meta.url));
const waiting = new Map();
let seq = 0;
worker.onmessage = (e) => {
  const done = waiting.get(e.data.id);
  waiting.delete(e.data.id);
  if (done) done();
};

export function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    worker.postMessage({ id, ms });
  });
}
