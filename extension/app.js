import * as db from "./lib/db.js";
import * as jobs from "./lib/jobs.js";
import { ensureTab } from "./lib/pages.js";
import { SoundCloud } from "./lib/sc.js";
import { YtMusic } from "./lib/yt.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtDur = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");
const fmtEta = (sec) => {
  if (!isFinite(sec) || sec <= 0) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `còn khoảng ${h} giờ ${m} phút` : `còn khoảng ${Math.max(1, m)} phút`;
};
const ICON = { ok: "✅", review: "⚠️", notfound: "❌", error: "💥", manual: "👍", skip: "🚫" };

// ---------------------------------------------------------------- trạng thái
const state = await db.loadState();
const quiet = (p) => p?.catch?.((e) => console.error("lưu thất bại", e));
const persist = {
  savePlaylist: (p) => quiet(db.savePlaylist(p)),
  saveTracks: (pid, l) => quiet(db.saveTracks(pid, l)),
  saveMatch: (m) => quiet(db.saveMatch(m)),
  saveLike: (id) => quiet(db.saveLike(id)),
  deleteMatch: (k) => quiet(db.deleteMatch(k)),
};

let current = null; // job đang chạy: { name, runner }
let blocked = null; // { resolve, reject } khi SoundCloud cần captcha / đăng nhập lại

function onBlocked(info) {
  $("#banner-text").textContent = info.message;
  $("#banner").hidden = false;
  log(current?.name === "push" ? "push" : "match", `⏸ ${info.message}`, true);
  return new Promise((resolve, reject) => (blocked = { resolve, reject, info }));
}
function unblock(ok) {
  $("#banner").hidden = true;
  const b = blocked;
  blocked = null;
  if (b) ok ? b.resolve() : b.reject(new jobs.Stopped());
}

const yt = new YtMusic();
const sc = new SoundCloud({ log: (t) => log(current?.name || "match", t), onBlocked });
const ctx = { state, persist, yt, sc, emit };

// ---------------------------------------------------------------- tiện ích UI
function toast(text, ms = 4000) {
  const t = $("#toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

const LOG_MAX = 400;
function log(where, text, isErr = false, url = null) {
  const ol = $(`#${where === "push" ? "push" : "match"}-log`);
  if (!ol) return;
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  if (url) {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.textContent = " ↗";
    li.append(a);
  }
  if (isErr) li.className = "err";
  ol.prepend(li);
  while (ol.children.length > LOG_MAX) ol.lastChild.remove();
}

function trackIndex() {
  const idx = new Map();
  for (const p of jobs.ordered(state)) {
    if (!p.selected) continue;
    for (const t of state.tracks.get(p.id) || []) {
      if (!idx.has(t.key)) idx.set(t.key, { track: t, playlists: [] });
      const names = idx.get(t.key).playlists;
      if (!names.includes(p.title)) names.push(p.title);
    }
  }
  return idx;
}

function statusCounts(idx = trackIndex()) {
  const c = { total: idx.size, ok: 0, review: 0, notfound: 0, error: 0, manual: 0, skip: 0, todo: 0 };
  for (const key of idx.keys()) {
    const m = state.matches.get(key);
    if (m) c[m.status]++;
    else c.todo++;
  }
  return c;
}

// ---------------------------------------------------------------- điều khiển job
function renderControls() {
  for (const el of $$(".job-controls")) {
    const mine = current && current.name === el.dataset.job;
    el.innerHTML = mine
      ? `<button data-ctl="${current.runner.paused ? "resume" : "pause"}">${current.runner.paused ? "▶ Tiếp tục" : "⏸ Tạm dừng"}</button>
         <button data-ctl="stop" class="ghost">⏹ Dừng</button>`
      : "";
  }
  for (const b of $$("#btn-library, #btn-add-link, #btn-load, #btn-reload, #btn-match, #btn-push, #btn-selftest, #btn-wipe, #file-restore")) {
    b.disabled = !!current;
  }
}
document.addEventListener("click", (e) => {
  const ctl = e.target.closest("[data-ctl]")?.dataset.ctl;
  if (!ctl || !current) return;
  if (ctl === "pause") current.runner.pause();
  if (ctl === "resume") current.runner.resume();
  if (ctl === "stop") {
    current.runner.stop();
    if (blocked) unblock(false);
  }
  renderControls();
});

async function runJob(name, fn) {
  if (current) return toast("Đang chạy một việc khác, chờ xong hoặc bấm Dừng.");
  const runner = new jobs.Runner();
  current = { name, runner, started: Date.now() };
  renderControls();
  try {
    await fn(runner);
  } catch (e) {
    if (e instanceof jobs.Stopped) log(name, "⏹ Đã dừng. Bấm lại để làm tiếp.");
    else {
      console.error(e);
      log(name, `Lỗi: ${e.message || e}`, true);
      toast(`Lỗi: ${e.message || e}`, 8000);
    }
  } finally {
    current = null;
    renderControls();
    renderAll();
  }
}

// ---------------------------------------------------------------- sự kiện từ job
let matchStats = { t0: 0, n0: 0 };
function emit(ev, d) {
  if (ev === "load-progress") {
    $("#load-status").textContent = `(${d.i + 1}/${d.total}) ${d.playlist.title}: ${d.n}${d.count ? `/${d.count}` : ""} bài…`;
  } else if (ev === "load-playlist-done") {
    renderPlaylists();
  } else if (ev === "match-start") {
    matchStats = { t0: Date.now(), total: d.total };
    log("match", `Bắt đầu tìm ${d.total} bài`);
  } else if (ev === "match-item") {
    const { track: t, match: m } = d;
    const right = m.best ? `${m.best.user} – ${m.best.title} (${m.score})` : m.reason;
    log("match", `[${d.i + 1}/${d.total}] ${ICON[m.status]} ${t.artists.join(", ")} – ${t.title}  →  ${right}`, m.status === "error");
    const per = (Date.now() - matchStats.t0) / (d.i + 1) / 1000;
    $("#match-eta").textContent = fmtEta(per * (d.total - d.i - 1));
    if (d.i % 5 === 0 || d.i + 1 === d.total) renderMatchStats();
  } else if (ev === "match-done") {
    log("match", "Xong. Sang bước 3 để duyệt bài ⚠️ / ❌.");
    $("#match-eta").textContent = "";
  } else if (ev === "push-playlist") {
    log("push", `▶ ${d.playlist.title}: ${d.total} bài → ${d.target === "likes" ? "Likes" : "playlist"}`);
  } else if (ev === "push-progress") {
    const row = $(`#push-body tr[data-id="${CSS.escape(d.playlist.id)}"]`);
    if (row) row.querySelector(".prog").innerHTML = progressCell(d.done, d.total);
    if (d.playlist.scPlaylistUrl && row) row.querySelector(".link").innerHTML = scLink(d.playlist);
  } else if (ev === "push-done") {
    log("push", "Xong tất cả 🎉");
  } else if (ev === "log") {
    log(current?.name || "push", d.text, false, d.url);
  }
  renderNav();
}

// ---------------------------------------------------------------- 0. kết nối
async function checkConnections() {
  const ytPill = $("#yt-pill");
  const scPill = $("#sc-pill");
  ytPill.className = scPill.className = "pill";
  ytPill.textContent = "YT Music: đang kiểm tra…";
  scPill.textContent = "SoundCloud: đang kiểm tra…";
  const [y, s] = await Promise.allSettled([
    (async () => {
      await ensureTab("yt");
      return yt.status();
    })(),
    (async () => {
      await ensureTab("sc");
      await sc.init(true);
      if (!sc.token) throw new Error("chưa đăng nhập");
      return sc.me();
    })(),
  ]);
  if (y.status === "fulfilled" && y.value.loggedIn) {
    ytPill.textContent = "YT Music: đã đăng nhập ✓";
    ytPill.classList.add("ok");
  } else {
    const msg = y.reason?.message || "";
    ytPill.textContent = /error page|Cannot access|ERR_/i.test(msg)
      ? "YT Music: không mở được music.youtube.com (mạng chặn?)"
      : `YT Music: ${msg || "chưa đăng nhập"}`;
    ytPill.title = msg;
    ytPill.classList.add("bad");
  }
  if (s.status === "fulfilled") {
    scPill.textContent = `SoundCloud: ${s.value.username} ✓`;
    scPill.classList.add("ok");
  } else {
    const msg = s.reason?.message || "";
    scPill.textContent = /error page|Cannot access|ERR_/i.test(msg)
      ? "SoundCloud: không mở được soundcloud.com"
      : `SoundCloud: ${msg || "lỗi"}`;
    scPill.title = msg;
    scPill.classList.add("bad");
  }
}
$("#btn-check").onclick = () => checkConnections();

// ---------------------------------------------------------------- 1. playlist
function renderPlaylists() {
  const list = jobs.ordered(state);
  const body = $("#pl-body");
  if (!list.length) return;
  body.innerHTML = list
    .map((p) => {
      const n = jobs.matchedIds(state, p.id).length;
      const auto = (p.trackCount ?? p.count ?? 0) > jobs.LIMIT ? "likes" : "playlist";
      return `<tr data-id="${esc(p.id)}" class="${p.selected ? "" : "off"}">
        <td><input type="checkbox" class="pl-sel" ${p.selected ? "checked" : ""}></td>
        <td><a href="https://music.youtube.com/playlist?list=${esc(p.id)}" target="_blank">${esc(p.title)}</a></td>
        <td class="num">${p.trackCount ?? p.count ?? "?"}</td>
        <td>${p.loaded ? `✓ ${p.trackCount} bài` : '<span class="muted">chưa</span>'}</td>
        <td><select class="pl-target">
          <option value="" ${!p.targetOverride ? "selected" : ""}>Tự động (${auto === "likes" ? "Likes" : "Playlist"})</option>
          <option value="playlist" ${p.targetOverride === "playlist" ? "selected" : ""}>Playlist</option>
          <option value="likes" ${p.targetOverride === "likes" ? "selected" : ""}>Likes</option>
        </select></td>
        <td class="num">${p.loaded ? n : ""}</td>
      </tr>`;
    })
    .join("");
  $("#chk-all").checked = list.every((p) => p.selected);
}

$("#pl-body").addEventListener("change", (e) => {
  const tr = e.target.closest("tr[data-id]");
  if (!tr) return;
  const p = state.playlists.get(tr.dataset.id);
  if (e.target.classList.contains("pl-sel")) p.selected = e.target.checked;
  if (e.target.classList.contains("pl-target")) {
    p.targetOverride = e.target.value || null;
    if (p.targetOverride === "playlist" && (p.trackCount ?? p.count ?? 0) > jobs.LIMIT) {
      toast(`"${p.title}" có hơn ${jobs.LIMIT} bài: SoundCloud chỉ nhận ${jobs.LIMIT} bài đầu.`, 6000);
    }
  }
  persist.savePlaylist(p);
  renderAll();
});
$("#chk-all").onchange = (e) => {
  for (const p of state.playlists.values()) {
    p.selected = e.target.checked;
    persist.savePlaylist(p);
  }
  renderAll();
};

$("#btn-library").onclick = () =>
  runJob("load", async () => {
    $("#load-status").textContent = "Đang đọc thư viện…";
    const n = await jobs.loadLibrary(ctx);
    $("#load-status").textContent = `Thấy ${n} playlist. Chọn playlist rồi bấm "Tải bài".`;
    renderPlaylists();
  });

$("#btn-add-link").onclick = () =>
  runJob("load", async () => {
    const ref = $("#link-input").value.trim();
    if (!ref) return toast("Dán link playlist trước đã");
    $("#load-status").textContent = "Đang đọc playlist…";
    const p = await jobs.addPlaylistByRef(ctx, ref);
    $("#link-input").value = "";
    $("#load-status").textContent = `Đã thêm "${p.title}" (${p.trackCount} bài).`;
  });

const loadJob = (force) => () =>
  runJob("load", async (runner) => {
    const n = await jobs.loadTracks(ctx, runner, { force });
    $("#load-status").textContent = n ? `Đã tải bài của ${n} playlist. Sang bước 2.` : "Không có playlist nào cần tải (đã tải hết).";
  });
$("#btn-load").onclick = loadJob(false);
$("#btn-reload").onclick = loadJob(true);

// ---------------------------------------------------------------- 2. tìm bài
function renderMatchStats() {
  const c = statusCounts();
  const done = c.total - c.todo;
  $("#match-stats").innerHTML = [
    ["Tổng số bài", c.total],
    ["✅ Tự khớp", c.ok],
    ["⚠️ Cần duyệt", c.review],
    ["❌ Không thấy", c.notfound],
    ["👍 Đã duyệt", c.manual],
    ["💥 Lỗi", c.error],
    ["Còn lại", c.todo],
  ]
    .map(([k, v]) => `<div class="stat"><span class="muted">${k}</span><b>${v}</b></div>`)
    .join("");
  $("#match-bar").style.width = c.total ? `${(100 * done) / c.total}%` : "0";
}

$("#btn-match").onclick = () =>
  runJob("match", async (runner) => {
    if (!jobs.ordered(state).some((p) => p.selected && p.loaded)) throw new Error("Chưa tải bài của playlist nào (bước 1)");
    const retry = [];
    if ($("#retry-notfound").checked) retry.push("notfound");
    if ($("#retry-error").checked) retry.push("error");
    await ensureTab("sc");
    await jobs.matchAll(ctx, runner, { retry });
  });

// ---------------------------------------------------------------- 3. duyệt
const PAGE = 30;
let reviewFilter = "review";
let reviewPage = 0;

function candRow(key, c, i, chosen) {
  return `<div class="cand ${chosen ? "chosen" : ""}">
    <button class="small" data-act="choose" data-key="${esc(key)}" data-i="${i}" ${chosen ? "disabled" : ""}>${chosen ? "Đang chọn" : "Chọn"}</button>
    <div><a href="${esc(c.url)}" target="_blank" title="Nghe thử trên SoundCloud">▶</a>
      ${esc(c.user)} – ${esc(c.title)} <span class="muted">${fmtDur(c.duration)}</span>
      <div class="why">${c.status ? ICON[c.status] : ""} ${c.score ?? ""} ${esc(c.reason || "")}</div></div>
  </div>`;
}

function renderReview() {
  const idx = trackIndex();
  const q = $("#review-search").value.trim().toLowerCase();
  const rows = [];
  for (const [key, { track: t, playlists }] of idx) {
    const m = state.matches.get(key);
    if (!m || m.status !== reviewFilter) continue;
    if (q && !`${t.title} ${t.artists.join(" ")}`.toLowerCase().includes(q)) continue;
    rows.push({ key, t, playlists, m });
  }
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  reviewPage = Math.min(reviewPage, pages - 1);
  const slice = rows.slice(reviewPage * PAGE, (reviewPage + 1) * PAGE);
  $("#review-list").innerHTML = slice.length
    ? slice
        .map(({ key, t, playlists, m }) => {
          const cands = m.candidates || [];
          return `<div class="card">
            <div class="src">
              <b>${esc(t.title)}</b>
              <span>${esc(t.artists.join(", "))} <span class="muted">${fmtDur(t.duration)}</span></span>
              <div class="muted">${esc(playlists.join(", "))}
                ${t.videoId ? ` · <a href="https://music.youtube.com/watch?v=${esc(t.videoId)}" target="_blank">nghe trên YT</a>` : ""}</div>
              <div><span class="badge">${ICON[m.status]} ${esc(m.status)}</span></div>
            </div>
            <div>
              <div class="cands">${cands.length ? cands.map((c, i) => candRow(key, c, i, m.best?.id === c.id && ["ok", "manual"].includes(m.status))).join("") : `<span class="muted">${esc(m.reason || "Không có ứng viên")}</span>`}</div>
              <div class="actions">
                ${m.status === "review" && m.best ? `<button class="small primary" data-act="accept" data-key="${esc(key)}">Nhận bài đầu</button>` : ""}
                ${m.status !== "skip" ? `<button class="small" data-act="skip" data-key="${esc(key)}">Bỏ bài này</button>` : ""}
                <button class="small ghost" data-act="research" data-key="${esc(key)}" title="Xoá kết quả, bước 2 sẽ tìm lại">Tìm lại</button>
                <input class="small link" placeholder="dán link soundcloud.com/… nếu bạn tự tìm được" size="40" data-key="${esc(key)}">
                <button class="small" data-act="link" data-key="${esc(key)}">Dùng link</button>
              </div>
            </div>
          </div>`;
        })
        .join("")
    : `<p class="muted">Không có bài nào ở mục này.</p>`;
  $("#review-pager").innerHTML =
    pages > 1
      ? Array.from({ length: pages }, (_, i) => `<button class="small ${i === reviewPage ? "active" : ""}" data-page="${i}">${i + 1}</button>`).join("")
      : "";
  const c = statusCounts(idx);
  for (const b of $$("#review-filter button")) {
    const n = c[b.dataset.f] ?? 0;
    b.textContent = `${b.textContent.replace(/\s*\(\d+\)$/, "")} (${n})`;
  }
}

$("#review-filter").onclick = (e) => {
  const f = e.target.closest("button")?.dataset.f;
  if (!f) return;
  reviewFilter = f;
  reviewPage = 0;
  $$("#review-filter button").forEach((b) => b.classList.toggle("active", b.dataset.f === f));
  renderReview();
};
$("#review-search").oninput = () => {
  reviewPage = 0;
  renderReview();
};
$("#review-pager").onclick = (e) => {
  const p = e.target.closest("[data-page]")?.dataset.page;
  if (p == null) return;
  reviewPage = Number(p);
  renderReview();
  window.scrollTo({ top: 0 });
};
$("#review-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const key = b.dataset.key;
  b.disabled = true;
  try {
    if (b.dataset.act === "link") {
      const input = b.parentElement.querySelector("input.link");
      await ensureTab("sc");
      await jobs.decide(ctx, key, "link", input.value);
    } else {
      await jobs.decide(ctx, key, b.dataset.act, Number(b.dataset.i));
    }
    renderReview();
    renderNav();
  } catch (err) {
    toast(err.message || String(err), 6000);
    b.disabled = false;
  }
});

// ---------------------------------------------------------------- 4. đẩy lên
const progressCell = (done, total) =>
  `<span class="mini"><div style="width:${total ? (100 * done) / total : 0}%"></div></span> ${done}/${total}`;
const scLink = (p) => (p.scPlaylistUrl ? `<a href="${esc(p.scPlaylistUrl)}" target="_blank">mở playlist ↗</a>` : "");

function renderPush() {
  const plan = jobs.pushPlan(state);
  $("#push-body").innerHTML = plan.length
    ? plan
        .map(
          ({ playlist: p, target: t, ids, done }) => `<tr data-id="${esc(p.id)}">
        <td>${esc(p.title)}</td>
        <td>${t === "likes" ? "❤ Likes" : "Playlist"}</td>
        <td class="num">${ids.length} / ${p.trackCount}</td>
        <td class="prog">${progressCell(Math.min(done, ids.length), ids.length)}</td>
        <td class="link">${t === "likes" ? "" : scLink(p)}</td>
      </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" class="muted">Chưa có playlist nào đã tải bài và được chọn.</td></tr>`;
}

$("#btn-selftest").onclick = () =>
  runJob("push", async () => {
    await ensureTab("sc");
    await jobs.selftest(ctx, (t) => log("push", t));
    log("push", "Kiểm tra OK: có thể bắt đầu đẩy lên.");
    toast("Kiểm tra OK ✓");
  });

$("#btn-push").onclick = () => {
  const plan = jobs.pushPlan(state).filter((x) => x.ids.length);
  if (!plan.length) return toast("Chưa có bài nào đã khớp để đẩy lên");
  const nPl = plan.filter((x) => x.target === "playlist").length;
  const nLike = plan.filter((x) => x.target === "likes").reduce((a, x) => a + x.ids.filter((id) => !state.likes.has(id)).length, 0);
  const sharing = $("#opt-sharing").value;
  const msg = `Sẽ tạo/cập nhật ${nPl} playlist (${sharing === "private" ? "riêng tư" : "CÔNG KHAI"}) và like ${nLike} bài trên SoundCloud.\n\nBắt đầu?`;
  if (!confirm(msg)) return;
  runJob("push", async (runner) => {
    await ensureTab("sc");
    const likeInterval = Math.max(1, Number($("#opt-like-interval").value) || 2);
    await db.saveSetting("likeInterval", likeInterval);
    await db.saveSetting("sharing", sharing);
    renderPush();
    await jobs.pushAll(ctx, runner, { sharing, likeInterval });
  });
};

// ---------------------------------------------------------------- banner
$("#banner-continue").onclick = () => unblock(true);
$("#banner-stop").onclick = () => {
  current?.runner.stop();
  unblock(false);
  renderControls();
};
$("#banner-open").onclick = async () => {
  const id = await ensureTab("sc");
  if (blocked?.info.kind === "captcha") await chrome.tabs.reload(id);
  const tab = await chrome.tabs.update(id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
};

// ---------------------------------------------------------------- sao lưu
$("#btn-backup").onclick = async () => {
  const data = await db.exportAll();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = `yt2sc-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};
$("#file-restore").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f || !confirm("Thay toàn bộ dữ liệu hiện tại bằng bản sao lưu này?")) return;
  try {
    await db.importAll(JSON.parse(await f.text()));
    location.reload();
  } catch (err) {
    toast(err.message, 6000);
  }
};
$("#btn-wipe").onclick = async () => {
  if (!confirm("Xoá toàn bộ playlist, kết quả tìm và lịch sử like đã lưu trong extension? (Không đụng gì trên SoundCloud/YouTube)")) return;
  await db.wipe();
  location.reload();
};

// ---------------------------------------------------------------- điều hướng
function showStep(n) {
  $$(".steps button").forEach((b) => b.classList.toggle("active", b.dataset.step === String(n)));
  $$("section[data-panel]").forEach((s) => (s.hidden = s.dataset.panel !== String(n)));
  if (n === 2) renderMatchStats();
  if (n === 3) renderReview();
  if (n === 4) renderPush();
}
$(".steps").onclick = (e) => {
  const n = e.target.closest("[data-step]")?.dataset.step;
  if (n) showStep(Number(n));
};

function renderNav() {
  const sel = jobs.ordered(state).filter((p) => p.selected);
  $("#nav-1").textContent = sel.length ? `(${sel.length})` : "";
  const c = statusCounts();
  $("#nav-2").textContent = c.total ? `(${c.total - c.todo}/${c.total})` : "";
  $("#nav-3").textContent = c.review ? `(${c.review})` : "";
  const plan = jobs.pushPlan(state);
  const todo = plan.reduce((a, x) => a + x.ids.length, 0);
  const done = plan.reduce((a, x) => a + Math.min(x.done, x.ids.length), 0);
  $("#nav-4").textContent = todo ? `(${done}/${todo})` : "";
}

function renderAll() {
  renderPlaylists();
  renderMatchStats();
  if (!$('section[data-panel="3"]').hidden) renderReview();
  renderPush();
  renderNav();
}

// ---------------------------------------------------------------- khởi động
if (state.settings.sharing) $("#opt-sharing").value = state.settings.sharing;
if (state.settings.likeInterval) $("#opt-like-interval").value = state.settings.likeInterval;
renderAll();
renderControls();
window.addEventListener("beforeunload", (e) => {
  if (current) e.preventDefault(); // nhắc trước khi đóng tab khi đang chạy
});
checkConnections();
