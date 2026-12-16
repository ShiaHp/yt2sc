// Hẹn giờ chạy trong Web Worker: không bị Chrome làm chậm khi tab extension nằm dưới nền
// (timer ở trang ẩn có thể bị dồn lại còn 1 lần/phút sau 5 phút).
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
