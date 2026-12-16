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
  return h ? `about ${h} h ${m} min left` : `about ${Math.max(1, m)} min left`;
};
const ICON = { ok: "✅", review: "⚠️", notfound: "❌", error: "💥", manual: "👍", skip: "🚫" };

// ---------------------------------------------------------------- state
const state = await db.loadState();
const quiet = (p) => p?.catch?.((e) => console.error("save failed", e));
const persist = {
  savePlaylist: (p) => quiet(db.savePlaylist(p)),
  saveTracks: (pid, l) => quiet(db.saveTracks(pid, l)),
  saveMatch: (m) => quiet(db.saveMatch(m)),
  saveLike: (id) => quiet(db.saveLike(id)),
  deleteMatch: (k) => quiet(db.deleteMatch(k)),
};

let current = null; // running job: { name, runner }
let blocked = null; // { resolve, reject } while SoundCloud needs a captcha / new sign-in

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

// ---------------------------------------------------------------- UI helpers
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

// ---------------------------------------------------------------- job controls
function renderControls() {
  for (const el of $$(".job-controls")) {
    const mine = current && current.name === el.dataset.job;
    el.innerHTML = mine
      ? `<button data-ctl="${current.runner.paused ? "resume" : "pause"}">${current.runner.paused ? "▶ Resume" : "⏸ Pause"}</button>
         <button data-ctl="stop" class="ghost">⏹ Stop</button>`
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
  if (current) return toast("Another task is running. Wait for it or click Stop.");
  const runner = new jobs.Runner();
  current = { name, runner, started: Date.now() };
  renderControls();
  try {
    await fn(runner);
  } catch (e) {
    if (e instanceof jobs.Stopped) log(name, "⏹ Stopped. Click the button again to continue.");
    else {
      console.error(e);
      log(name, `Error: ${e.message || e}`, true);
      toast(`Error: ${e.message || e}`, 8000);
    }
  } finally {
    current = null;
    renderControls();
    renderAll();
  }
}

// ---------------------------------------------------------------- job events
let matchStats = { t0: 0, n0: 0 };
function emit(ev, d) {
  if (ev === "load-progress") {
    $("#load-status").textContent = `(${d.i + 1}/${d.total}) ${d.playlist.title}: ${d.n}${d.count ? `/${d.count}` : ""} tracks…`;
  } else if (ev === "load-playlist-done") {
    renderPlaylists();
  } else if (ev === "match-start") {
    matchStats = { t0: Date.now(), total: d.total };
    log("match", `Matching ${d.total} tracks`);
  } else if (ev === "match-item") {
    const { track: t, match: m } = d;
    const right = m.best ? `${m.best.user} – ${m.best.title} (${m.score})` : m.reason;
    log("match", `[${d.i + 1}/${d.total}] ${ICON[m.status]} ${t.artists.join(", ")} – ${t.title}  →  ${right}`, m.status === "error");
    const per = (Date.now() - matchStats.t0) / (d.i + 1) / 1000;
    $("#match-eta").textContent = fmtEta(per * (d.total - d.i - 1));
    if (d.i % 5 === 0 || d.i + 1 === d.total) renderMatchStats();
  } else if (ev === "match-done") {
    log("match", "Done. Go to step 3 to review ⚠️ / ❌ tracks.");
    $("#match-eta").textContent = "";
  } else if (ev === "push-playlist") {
    log("push", `▶ ${d.playlist.title}: ${d.total} tracks → ${d.target === "likes" ? "Likes" : "playlist"}`);
  } else if (ev === "push-progress") {
    const row = $(`#push-body tr[data-id="${CSS.escape(d.playlist.id)}"]`);
    if (row) row.querySelector(".prog").innerHTML = progressCell(d.done, d.total);
    if (d.playlist.scPlaylistUrl && row) row.querySelector(".link").innerHTML = scLink(d.playlist);
  } else if (ev === "push-done") {
    log("push", "All done 🎉");
  } else if (ev === "log") {
    log(current?.name || "push", d.text, false, d.url);
  }
  renderNav();
}

// ---------------------------------------------------------------- 0. connection
async function checkConnections() {
  const ytPill = $("#yt-pill");
  const scPill = $("#sc-pill");
  ytPill.className = scPill.className = "pill";
  ytPill.textContent = "YT Music: checking…";
  scPill.textContent = "SoundCloud: checking…";
  const [y, s] = await Promise.allSettled([
    (async () => {
      await ensureTab("yt");
      return yt.status();
    })(),
    (async () => {
      await ensureTab("sc");
      await sc.init(true);
      if (!sc.token) throw new Error("not signed in");
      return sc.me();
    })(),
  ]);
  if (y.status === "fulfilled" && y.value.loggedIn) {
    ytPill.textContent = "YT Music: signed in ✓";
    ytPill.classList.add("ok");
  } else {
    const msg = y.reason?.message || "";
    ytPill.textContent = /error page|Cannot access|ERR_/i.test(msg)
      ? "YT Music: cannot open music.youtube.com (blocked network?)"
      : `YT Music: ${msg || "not signed in"}`;
    ytPill.title = msg;
    ytPill.classList.add("bad");
  }
  if (s.status === "fulfilled") {
    scPill.textContent = `SoundCloud: ${s.value.username} ✓`;
    scPill.classList.add("ok");
  } else {
    const msg = s.reason?.message || "";
    scPill.textContent = /error page|Cannot access|ERR_/i.test(msg)
      ? "SoundCloud: cannot open soundcloud.com"
      : `SoundCloud: ${msg || "error"}`;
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
        <td>${p.loaded ? `✓ ${p.trackCount} tracks` : '<span class="muted">not yet</span>'}</td>
        <td><select class="pl-target">
          <option value="" ${!p.targetOverride ? "selected" : ""}>Auto (${auto === "likes" ? "Likes" : "Playlist"})</option>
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
      toast(`"${p.title}" has more than ${jobs.LIMIT} tracks: SoundCloud only takes the first ${jobs.LIMIT}.`, 6000);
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
    $("#load-status").textContent = "Reading your library…";
    const n = await jobs.loadLibrary(ctx);
    $("#load-status").textContent = `Found ${n} playlists. Tick the ones you want, then click "Load tracks".`;
    renderPlaylists();
  });

$("#btn-add-link").onclick = () =>
  runJob("load", async () => {
    const ref = $("#link-input").value.trim();
    if (!ref) return toast("Paste a playlist link first");
    $("#load-status").textContent = "Reading the playlist…";
    const p = await jobs.addPlaylistByRef(ctx, ref);
    $("#link-input").value = "";
    $("#load-status").textContent = `Added "${p.title}" (${p.trackCount} tracks).`;
  });

const loadJob = (force) => () =>
  runJob("load", async (runner) => {
    const n = await jobs.loadTracks(ctx, runner, { force });
    $("#load-status").textContent = n ? `Loaded tracks of ${n} playlists. Go to step 2.` : "Nothing to load (all selected playlists are loaded).";
  });
$("#btn-load").onclick = loadJob(false);
$("#btn-reload").onclick = loadJob(true);

// ---------------------------------------------------------------- 2. match
function renderMatchStats() {
  const c = statusCounts();
  const done = c.total - c.todo;
  $("#match-stats").innerHTML = [
    ["Total tracks", c.total],
    ["✅ Matched", c.ok],
    ["⚠️ To review", c.review],
    ["❌ Not found", c.notfound],
    ["👍 Approved", c.manual],
    ["💥 Errors", c.error],
    ["Remaining", c.todo],
  ]
    .map(([k, v]) => `<div class="stat"><span class="muted">${k}</span><b>${v}</b></div>`)
    .join("");
  $("#match-bar").style.width = c.total ? `${(100 * done) / c.total}%` : "0";
}

$("#btn-match").onclick = () =>
  runJob("match", async (runner) => {
    if (!jobs.ordered(state).some((p) => p.selected && p.loaded)) throw new Error("No playlist tracks loaded yet (step 1)");
    const retry = [];
    if ($("#retry-notfound").checked) retry.push("notfound");
    if ($("#retry-error").checked) retry.push("error");
    const strict = $("#opt-strict").checked;
    await db.saveSetting("strict", strict);
    await ensureTab("sc");
    await jobs.matchAll(ctx, runner, { retry, strict });
  });

// ---------------------------------------------------------------- 3. review
const PAGE = 30;
let reviewFilter = "review";
let reviewPage = 0;

function candRow(key, c, i, chosen) {
  return `<div class="cand ${chosen ? "chosen" : ""}">
    <button class="small" data-act="choose" data-key="${esc(key)}" data-i="${i}" ${chosen ? "disabled" : ""}>${chosen ? "Chosen" : "Choose"}</button>
    <div><a href="${esc(c.url)}" target="_blank" title="Listen on SoundCloud">▶</a>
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
                ${t.videoId ? ` · <a href="https://music.youtube.com/watch?v=${esc(t.videoId)}" target="_blank">listen on YT</a>` : ""}</div>
              <div><span class="badge">${ICON[m.status]} ${esc(m.status)}</span></div>
            </div>
            <div>
              <div class="cands">${cands.length ? cands.map((c, i) => candRow(key, c, i, m.best?.id === c.id && ["ok", "manual"].includes(m.status))).join("") : `<span class="muted">${esc(m.reason || "No candidates")}</span>`}</div>
              <div class="actions">
                ${m.status === "review" && m.best ? `<button class="small primary" data-act="accept" data-key="${esc(key)}">Accept top match</button>` : ""}
                ${m.status !== "skip" ? `<button class="small" data-act="skip" data-key="${esc(key)}">Skip this track</button>` : ""}
                <button class="small ghost" data-act="research" data-key="${esc(key)}" title="Clear the result so step 2 searches again">Search again</button>
                <input class="small link" placeholder="paste a soundcloud.com/… link if you found it yourself" size="40" data-key="${esc(key)}">
                <button class="small" data-act="link" data-key="${esc(key)}">Use link</button>
              </div>
            </div>
          </div>`;
        })
        .join("")
    : `<p class="muted">No tracks in this group.</p>`;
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

// ---------------------------------------------------------------- 4. push
const progressCell = (done, total) =>
  `<span class="mini"><div style="width:${total ? (100 * done) / total : 0}%"></div></span> ${done}/${total}`;
const scLink = (p) => (p.scPlaylistUrl ? `<a href="${esc(p.scPlaylistUrl)}" target="_blank">open playlist ↗</a>` : "");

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
    : `<tr><td colspan="5" class="muted">No selected playlist has loaded tracks yet.</td></tr>`;
}

$("#btn-selftest").onclick = () =>
  runJob("push", async () => {
    await ensureTab("sc");
    await jobs.selftest(ctx, (t) => log("push", t));
    log("push", "Test passed: you can start pushing.");
    toast("Test passed ✓");
  });

$("#btn-push").onclick = () => {
  const plan = jobs.pushPlan(state).filter((x) => x.ids.length);
  if (!plan.length) return toast("No matched tracks to push yet");
  const nPl = plan.filter((x) => x.target === "playlist").length;
  const nLike = plan.filter((x) => x.target === "likes").reduce((a, x) => a + x.ids.filter((id) => !state.likes.has(id)).length, 0);
  const sharing = $("#opt-sharing").value;
  const msg = `This will create/update ${nPl} playlists (${sharing === "private" ? "private" : "PUBLIC"}) and like ${nLike} tracks on SoundCloud.\n\nStart?`;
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

// ---------------------------------------------------------------- backup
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
  if (!f || !confirm("Replace all current data with this backup?")) return;
  try {
    await db.importAll(JSON.parse(await f.text()));
    location.reload();
  } catch (err) {
    toast(err.message, 6000);
  }
};
$("#btn-wipe").onclick = async () => {
  if (!confirm("Delete all playlists, match results and like history stored in the extension? (Nothing on SoundCloud/YouTube is touched.)")) return;
  await db.wipe();
  location.reload();
};

// ---------------------------------------------------------------- navigation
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

// ---------------------------------------------------------------- start-up
if (state.settings.sharing) $("#opt-sharing").value = state.settings.sharing;
$("#opt-strict").checked = !!state.settings.strict;
if (state.settings.likeInterval) $("#opt-like-interval").value = state.settings.likeInterval;
renderAll();
renderControls();
window.addEventListener("beforeunload", (e) => {
  if (current) e.preventDefault(); // warn before closing the tab while a job runs
});
checkConnections();
