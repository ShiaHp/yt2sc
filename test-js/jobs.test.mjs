import assert from "node:assert/strict";
import { test } from "node:test";
import { Runner, Stopped, addPlaylistByRef, decide, loadLibrary, loadTracks, matchAll, pushAll, pushPlan, target, todoTracks } from "../extension/lib/jobs.js";

const SMALL = [["Shape of You", "Ed Sheeran", 234], ["Lạc Trôi", "Sơn Tùng M-TP", 233], ["Bài Không Có", "Ai Đó", 200]];
const BIG = Array.from({ length: 520 }, (_, i) => [`Song ${i}`, `Artist ${i}`, 180]);
const ytTrack = ([title, artist, duration], i) => ({ videoId: `v-${title}`, title, artists: [artist], album: null, duration, videoType: "ATV", available: true });

class FakeYT {
  async libraryPlaylists() {
    return [{ id: "LM", title: "Liked Music", count: 900 }, { id: "PL1", title: "Small", count: 3 }, { id: "PL2", title: "Big", count: 520 }];
  }
  async playlist(id, onProgress = () => {}) {
    const rows = id === "PL1" || id === "PLlink" ? SMALL : BIG;
    onProgress(rows.length, rows.length);
    return { id, title: id === "PLlink" ? "From link" : null, count: rows.length, tracks: rows.map(ytTrack) };
  }
}

class FakeSC {
  constructor() { this.playlists = new Map(); this.liked = []; this.nextId = 1000; this.puts = 0; }
  async me() { return { id: 42, username: "tester" }; }
  async searchTracks(q) {
    const out = [];
    [...SMALL.slice(0, 2), ...BIG].forEach(([title, artist, duration], i) => {
      if (q.toLowerCase().includes(title.toLowerCase())) out.push({ id: i + 1, url: `https://soundcloud.com/a/${i}`, title, user: artist, pubArtist: "", duration });
    });
    if (q.includes("Shape")) out.push({ id: 999, url: "u", title: "Shape of You (Cover)", user: "x", pubArtist: "", duration: 234 });
    if (q.includes("Bài Không Có")) out.push({ id: 777, url: "https://soundcloud.com/z/777", title: "Bài Không Có", user: "random1", pubArtist: "", duration: 200 });
    return out;
  }
  async createPlaylist(title, ids, sharing) { const id = ++this.nextId; this.playlists.set(id, { title, tracks: [...ids], sharing }); return { id, permalink_url: `https://soundcloud.com/t/sets/${id}` }; }
  async setPlaylistTracks(id, ids) { this.puts++; this.playlists.get(id).tracks = [...ids]; }
  async like(uid, tid) { this.liked.push(tid); }
  async resolve(url) { return { kind: "track", id: 555, permalink_url: url, title: "Pasted", user: { username: "y" }, full_duration: 200000 }; }
}

function makeCtx() {
  const saved = { playlists: 0, matches: 0, likes: 0 };
  return {
    state: { playlists: new Map(), tracks: new Map(), matches: new Map(), likes: new Set() },
    persist: { savePlaylist: () => saved.playlists++, saveTracks: () => {}, saveMatch: () => saved.matches++, saveLike: () => saved.likes++, deleteMatch: () => {} },
    yt: new FakeYT(), sc: new FakeSC(), emit: () => {}, saved,
  };
}

test("full flow: library -> match -> review -> push -> run again", async () => {
  const ctx = makeCtx();
  await loadLibrary(ctx);
  assert.equal(ctx.state.playlists.get("LM").selected, false); // Liked Music unselected by default
  await loadTracks(ctx, new Runner());
  assert.deepEqual([...ctx.state.playlists.values()].map(target), ["skip", "playlist", "likes"]);

  await matchAll(ctx, new Runner());
  const count = (s) => [...ctx.state.matches.values()].filter((m) => m.status === s).length;
  assert.deepEqual([count("ok"), count("review"), count("notfound")], [522, 1, 0]);
  assert.equal(todoTracks(ctx.state).length, 0); // running again finds nothing left to do

  const reviewKey = [...ctx.state.matches.values()].find((m) => m.status === "review").key;
  await decide(ctx, reviewKey, "accept");
  assert.equal(ctx.state.matches.get(reviewKey).status, "manual");

  await pushAll(ctx, new Runner(), { sharing: "private" });
  const [pl] = ctx.sc.playlists.values();
  assert.deepEqual(pl.tracks, [1, 2, 777]); // in order, without cover 999
  assert.equal(pl.sharing, "private");
  assert.equal(ctx.sc.liked.length, 520);
  assert.equal(ctx.sc.liked[0], 522); // liked in reverse: last track first

  await pushAll(ctx, new Runner()); // again: no new playlist, no re-likes
  assert.equal(ctx.sc.playlists.size, 1);
  assert.equal(ctx.sc.liked.length, 520);
  assert.ok(pushPlan(ctx.state).every((x) => x.done === x.ids.length));
});

test("playlist > 100 tracks: create, then add 100 at a time", async () => {
  const ctx = makeCtx();
  await loadLibrary(ctx);
  await loadTracks(ctx, new Runner());
  ctx.state.playlists.get("PL2").targetOverride = "playlist"; // 520 tracks -> only 500 kept
  await matchAll(ctx, new Runner());
  await pushAll(ctx, new Runner());
  const big = [...ctx.sc.playlists.values()].find((p) => p.title === "Big");
  assert.equal(big.tracks.length, 500);
  assert.equal(ctx.sc.liked.length, 0);
});

test("add playlist by link, choose another candidate, paste a link", async () => {
  const ctx = makeCtx();
  const p = await addPlaylistByRef(ctx, "https://music.youtube.com/playlist?list=PLlink&si=abc");
  assert.equal(p.title, "From link");
  assert.equal(p.trackCount, 3);
  await assert.rejects(addPlaylistByRef(ctx, "https://music.youtube.com/playlist?list=RDabc"), /Mix/);
  await matchAll(ctx, new Runner());
  const key = "v-Shape of You";
  const m = await decide(ctx, key, "link", "https://soundcloud.com/y/pasted");
  assert.equal(m.best.id, 555);
  assert.equal(m.status, "manual");
  await decide(ctx, key, "skip");
  assert.equal(ctx.state.matches.get(key).status, "skip");
  await decide(ctx, key, "research");
  assert.equal(todoTracks(ctx.state).length, 1);
});

test("pause / resume / stop", async () => {
  const ctx = makeCtx();
  await loadLibrary(ctx);
  await loadTracks(ctx, new Runner());
  const runner = new Runner();
  let seen = 0;
  ctx.emit = (ev) => {
    if (ev !== "match-item") return;
    seen++;
    if (seen === 5) runner.pause();
    if (seen === 10) runner.stop();
  };
  const job = matchAll(ctx, runner);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ctx.state.matches.size, 5); // paused after track 5
  runner.resume();
  await assert.rejects(job, Stopped);
  assert.equal(ctx.state.matches.size, 10); // stopped after track 10
  await matchAll(ctx, new Runner()); // run again: continues with the rest
  assert.equal(ctx.state.matches.size, 523);
});
