// The steps: load playlists -> match tracks -> review -> push to SoundCloud.
// No direct chrome.* calls or timers: yt, sc, persist and emit come in through ctx, so this is testable.
import { matchTrack } from "./match.js";
import { simplify } from "./sctrack.js";
import { parsePlaylistRef, trackKey } from "./ytparse.js";

export const LIMIT = 500; // SoundCloud: at most 500 tracks per playlist
const CHUNK = 100;

export class Stopped extends Error {
  constructor() {
    super("Stopped");
  }
}

/** Pause / resume / stop a running job. */
export class Runner {
  constructor() {
    this.paused = false;
    this.stopped = false;
    this.wake = null;
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
    this.wake?.();
  }
  stop() {
    this.stopped = true;
    this.wake?.();
  }
  async gate() {
    while (this.paused && !this.stopped) await new Promise((r) => (this.wake = r));
    if (this.stopped) throw new Stopped();
  }
}

export function target(p) {
  if (!p.selected) return "skip";
  if (p.targetOverride) return p.targetOverride;
  return (p.trackCount ?? p.count ?? 0) > LIMIT ? "likes" : "playlist";
}

export const ordered = (state) => [...state.playlists.values()].sort((a, b) => a.ord - b.ord);
const active = (state) => ordered(state).filter((p) => p.selected && p.loaded);
const nextOrd = (state) => Math.max(0, ...[...state.playlists.values()].map((p) => p.ord)) + 1;

function upsertPlaylist(ctx, info, defaults) {
  const { state, persist } = ctx;
  let p = state.playlists.get(info.id);
  if (p) {
    p.title = info.title || p.title;
    if (info.count != null) p.count = info.count;
  } else {
    p = {
      id: info.id, title: info.title || info.id, count: info.count ?? null, ord: nextOrd(state),
      selected: true, targetOverride: null, loaded: false, trackCount: null,
      scPlaylistId: null, scPlaylistUrl: null, syncedCount: null, ...defaults,
    };
    state.playlists.set(p.id, p);
  }
  persist.savePlaylist(p);
  return p;
}

function storeTracks(ctx, p, data) {
  const list = data.tracks.map((t, pos) => ({ ...t, pos, key: trackKey(t) }));
  ctx.state.tracks.set(p.id, list);
  ctx.persist.saveTracks(p.id, list);
  Object.assign(p, { title: data.title || p.title, trackCount: list.length, loaded: true, loadedAt: new Date().toISOString() });
  if (data.count != null) p.count = data.count;
  ctx.persist.savePlaylist(p);
}

// ---------------------------------------------------------------- 1. playlists
export async function loadLibrary(ctx) {
  const list = await ctx.yt.libraryPlaylists();
  // "Liked Music" is unselected by default (usually huge); it can be ticked in the table.
  for (const info of list) upsertPlaylist(ctx, info, { selected: info.id !== "LM" });
  return list.length;
}

export async function addPlaylistByRef(ctx, ref) {
  const id = parsePlaylistRef(ref);
  const data = await ctx.yt.playlist(id);
  const p = upsertPlaylist(ctx, data, { selected: true });
  storeTracks(ctx, p, data);
  return p;
}

export async function loadTracks(ctx, runner, { force = false } = {}) {
  const todo = ordered(ctx.state).filter((p) => p.selected && (force || !p.loaded));
  for (let i = 0; i < todo.length; i++) {
    await runner.gate();
    const p = todo[i];
    ctx.emit("load-progress", { i, total: todo.length, playlist: p, n: 0 });
    const data = await ctx.yt.playlist(p.id, (n, count) =>
      ctx.emit("load-progress", { i, total: todo.length, playlist: p, n, count }),
    );
    storeTracks(ctx, p, data);
    ctx.emit("load-playlist-done", { playlist: p });
  }
  return todo.length;
}

// ---------------------------------------------------------------- 2. matching
/** Tracks still to match, without duplicates, in playlist order. */
export function todoTracks(state, retry = []) {
  const seen = new Set();
  const out = [];
  for (const p of active(state)) {
    for (const t of state.tracks.get(p.id) || []) {
      if (seen.has(t.key)) continue;
      seen.add(t.key);
      const m = state.matches.get(t.key);
      if (!m || retry.includes(m.status)) out.push(t);
    }
  }
  return out;
}

const slim = (c) =>
  c && { id: c.id, url: c.url, title: c.title, user: c.user, pubArtist: c.pubArtist, duration: c.duration,
    status: c.status, score: c.score, reason: c.reason };

function saveMatch(ctx, m) {
  m.updatedAt = new Date().toISOString();
  ctx.state.matches.set(m.key, m);
  ctx.persist.saveMatch(m);
  return m;
}

export async function matchAll(ctx, runner, { retry = [], strict = false } = {}) {
  const todo = todoTracks(ctx.state, retry);
  ctx.emit("match-start", { total: todo.length });
  for (let i = 0; i < todo.length; i++) {
    await runner.gate();
    const t = todo[i];
    const src = { title: t.title, artists: t.artists, duration: t.duration };
    let r;
    try {
      r = await matchTrack((q) => ctx.sc.searchTracks(q), src, { strict });
    } catch (e) {
      if (e instanceof Stopped) throw e;
      r = { status: "error", best: null, score: null, reason: String(e.message || e).slice(0, 200), top: [] };
    }
    const m = saveMatch(ctx, {
      key: t.key, status: r.status, best: slim(r.best), score: r.score, reason: r.reason, candidates: r.top.map(slim),
    });
    ctx.emit("match-item", { i, total: todo.length, track: t, match: m });
  }
  ctx.emit("match-done", {});
}

// ---------------------------------------------------------------- 3. review
export async function decide(ctx, key, action, arg) {
  const m = ctx.state.matches.get(key);
  if (!m) throw new Error("this track has not been matched yet");
  if (action === "accept") {
    if (!m.best) throw new Error("there is no candidate to accept");
    m.status = "manual";
  } else if (action === "choose") {
    const c = m.candidates[arg];
    if (!c) throw new Error("no such candidate");
    Object.assign(m, { best: c, score: c.score, status: "manual" });
  } else if (action === "skip") {
    m.status = "skip";
  } else if (action === "link") {
    if (!/soundcloud\.com\//.test(arg || "")) throw new Error("a soundcloud.com/... link is needed");
    const obj = await ctx.sc.resolve(arg.trim());
    if (obj?.kind !== "track") throw new Error("the link is not a track");
    const c = { ...simplify(obj), status: "manual", score: null, reason: "pasted link" };
    m.candidates = [c, ...m.candidates.filter((x) => x.id !== c.id)].slice(0, 6);
    Object.assign(m, { best: c, score: null, status: "manual" });
  } else if (action === "research") {
    ctx.state.matches.delete(key);
    ctx.persist.deleteMatch?.(key);
    return null;
  } else {
    throw new Error(`unknown action ${action}`);
  }
  return saveMatch(ctx, m);
}

// ---------------------------------------------------------------- 4. push
export function matchedIds(state, pid) {
  const out = [];
  const seen = new Set();
  for (const t of state.tracks.get(pid) || []) {
    const m = state.matches.get(t.key);
    const id = m && (m.status === "ok" || m.status === "manual") ? m.best?.id : null;
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

async function pushPlaylist(ctx, runner, p, ids, sharing) {
  const { sc, persist, emit } = ctx;
  if (ids.length > LIMIT) {
    emit("log", { text: `${p.title}: ${ids.length} tracks > ${LIMIT}, only the first ${LIMIT} are used` });
    ids = ids.slice(0, LIMIT);
  }
  let start = CHUNK;
  if (!p.scPlaylistId) {
    await runner.gate();
    const created = await sc.createPlaylist(p.title, ids.slice(0, CHUNK), sharing);
    Object.assign(p, { scPlaylistId: created.id, scPlaylistUrl: created.permalink_url || null });
    persist.savePlaylist(p);
    emit("log", { text: `Created playlist "${p.title}"`, url: p.scPlaylistUrl });
    start = CHUNK * 2;
    emit("push-progress", { playlist: p, done: Math.min(CHUNK, ids.length), total: ids.length });
  }
  // PUT replaces the whole list: grow it 100 tracks at a time so requests stay small.
  for (let end = start; end - CHUNK < ids.length; end += CHUNK) {
    await runner.gate();
    const part = ids.slice(0, Math.min(end, ids.length));
    await sc.setPlaylistTracks(p.scPlaylistId, part);
    emit("push-progress", { playlist: p, done: part.length, total: ids.length });
  }
  p.syncedCount = ids.length;
  persist.savePlaylist(p);
}

async function pushLikes(ctx, runner, p, userId, ids, interval) {
  const { sc, state, persist, emit } = ctx;
  // Like in reverse so the playlist's first track ends up on top of Likes.
  const todo = [...ids].reverse().filter((id) => !state.likes.has(id));
  const already = ids.length - todo.length;
  for (let i = 0; i < todo.length; i++) {
    await runner.gate();
    await sc.like(userId, todo[i], interval);
    state.likes.add(todo[i]);
    persist.saveLike(todo[i]);
    emit("push-progress", { playlist: p, done: already + i + 1, total: ids.length });
  }
}

export function pushPlan(state) {
  return ordered(state)
    .filter((p) => p.selected && p.loaded)
    .map((p) => {
      const ids = matchedIds(state, p.id);
      const tgt = target(p);
      const done = tgt === "likes" ? ids.filter((id) => state.likes.has(id)).length : p.syncedCount || 0;
      return { playlist: p, target: tgt, ids, done };
    });
}

export async function pushAll(ctx, runner, { sharing = "private", likeInterval = 2 } = {}) {
  const me = await ctx.sc.me();
  ctx.emit("log", { text: `SoundCloud: ${me.username}` });
  for (const { playlist: p, target: tgt, ids } of pushPlan(ctx.state)) {
    if (!ids.length) continue;
    ctx.emit("push-playlist", { playlist: p, target: tgt, total: ids.length });
    if (tgt === "playlist") {
      try {
        await pushPlaylist(ctx, runner, p, ids, sharing);
      } catch (e) {
        // the playlist was deleted on SoundCloud: create it again, once
        if (!(e instanceof Stopped) && /→ 404/.test(e.message) && p.scPlaylistId) {
          p.scPlaylistId = null;
          await pushPlaylist(ctx, runner, p, ids, sharing);
        } else throw e;
      }
    } else {
      await pushLikes(ctx, runner, p, me.id, ids, likeInterval);
    }
  }
  ctx.emit("push-done", {});
}

// ---------------------------------------------------------------- self-test
export async function selftest(ctx, log) {
  const { sc } = ctx;
  const me = await sc.me();
  log(`1. Signed in to SoundCloud as ${me.username}`);
  const found = await sc.searchTracks("lofi hip hop", 5);
  if (found.length < 2) throw new Error("Search did not return enough tracks to test with");
  log(`2. Search OK (${found.length} results)`);
  const ids = found.slice(0, 2).map((t) => t.id);
  const pl = await sc.createPlaylist("yt2sc self-test (safe to delete)", ids.slice(0, 1), "private");
  log("3. Created a private playlist");
  try {
    await sc.setPlaylistTracks(pl.id, ids);
    const got = await sc.getPlaylist(pl.id);
    const n = (got.tracks || []).length || got.track_count;
    if (n !== 2) throw new Error(`playlist has ${n} tracks, expected 2`);
    log("4. Added tracks to the playlist");
  } finally {
    await sc.deletePlaylist(pl.id);
    log("5. Deleted the test playlist");
  }
  return true;
}
