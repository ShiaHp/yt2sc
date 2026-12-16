import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTitle, evaluate, extractCoverer, pick, queries, tags } from "../extension/lib/match.js";
import { partialRatio, ratio, tokenSetRatio, tokenSortRatio } from "../extension/lib/fuzz.js";

const src = (title, artists, duration) => ({ title, artists, duration });
const cand = (id, title, user, duration, pubArtist = "") => ({ id, url: `https://soundcloud.com/x/${id}`, title, user, pubArtist, duration });
const st = (s, c) => evaluate(s, c).status;

test("fuzz matches rapidfuzz", () => {
  assert.equal(ratio("abc", "abc"), 100);
  assert.equal(Math.round(ratio("this is a test", "this is a test!")), 97);
  assert.equal(partialRatio("sheeran", "edsheeranofficial"), 100);
  assert.equal(tokenSortRatio("b a", "a b"), 100);
  assert.equal(tokenSetRatio("shape of you", "shape of you ed sheeran"), 100);
  assert.equal(tokenSetRatio("", "x"), 0);
});

test("cleanTitle", () => {
  assert.equal(cleanTitle("Ed Sheeran - Shape of You [Official Video]", ["Ed Sheeran"]), "Shape of You");
  assert.equal(cleanTitle("Lạc Trôi | Official Music Video | Sơn Tùng M-TP", ["Sơn Tùng M-TP"]), "Lạc Trôi");
  assert.equal(cleanTitle("Blinding Lights (feat. X)", ["The Weeknd"]), "Blinding Lights");
  assert.equal(cleanTitle("Live Forever", ["Oasis"]), "Live Forever");
});

test("extractCoverer", () => {
  assert.equal(extractCoverer("Hãy Trao Cho Anh (Cover by Hương Ly)"), "huong ly");
  assert.equal(extractCoverer("Perfect - Jane Doe Acoustic Cover"), "jane doe");
  assert.equal(extractCoverer("Perfect (Jane Doe cover)"), "jane doe");
  assert.equal(extractCoverer("Perfect (Acoustic Cover)"), null);
});

test("tags", () => {
  assert.deepEqual([...tags("Song (Sped Up)")], ["speed"]);
  assert.deepEqual([...tags("Alive")], []);
});

test("official upload / reupload / VEVO channel", () => {
  assert.equal(st(src("Shape of You", ["Ed Sheeran"], 234), cand(1, "Shape of You", "Ed Sheeran", 234)), "ok");
  assert.equal(st(src("Lạc Trôi", ["Sơn Tùng M-TP"], 233), cand(2, "Sơn Tùng M-TP - Lạc Trôi (Official)", "nhac viet 247", 235)), "ok");
  assert.equal(st(src("Ed Sheeran - Shape of You (Official Music Video)", ["EdSheeranVEVO"], 263), cand(3, "Shape of You", "Ed Sheeran", 264)), "ok");
});

test("rejects cover / remix / nightcore / wrong duration", () => {
  const s = src("Shape of You", ["Ed Sheeran"], 234);
  assert.equal(st(s, cand(4, "Shape of You (Cover)", "someone", 234)), "reject");
  assert.equal(st(s, cand(5, "Ed Sheeran - Shape of You (Remix)", "dj", 234)), "reject");
  assert.equal(st(s, cand(6, "Nightcore - Shape of You", "nc", 200)), "reject");
  assert.equal(st(s, cand(7, "Shape of You", "Ed Sheeran", 300)), "reject");
});

test("cover: same performer accepted, others rejected", () => {
  const s = src("Hãy Trao Cho Anh (Cover by Hương Ly)", ["Hương Ly"], 250);
  assert.equal(st(s, cand(8, "Hãy Trao Cho Anh - Hương Ly Cover", "Huong Ly", 251)), "ok");
  assert.equal(st(s, cand(10, "Hãy Trao Cho Anh (Cover)", "Minh Anh", 250)), "reject");
  assert.equal(st(s, cand(11, "Hãy Trao Cho Anh", "Sơn Tùng M-TP", 250)), "reject");
  assert.equal(st(src("Perfect (Jane Doe cover)", ["Jane Doe"], 260), cand(9, "Perfect", "Jane Doe", 261)), "ok");
  const s2 = src("Perfect (Cover by Boyce Avenue)", ["Boyce Avenue"], 258);
  assert.equal(st(s2, cand(18, "Perfect Ed Sheeran - Drum Cover By Mina Makar (Boyce Avenue Acoustic Cover)", "Mina Makar", 258)), "reject");
});

test("review: unknown uploader, live version, longer MV rip", () => {
  const s = src("Shape of You", ["Ed Sheeran"], 234);
  assert.equal(st(s, cand(12, "Shape of You", "user839201", 234)), "review");
  assert.equal(st(s, cand(13, "Shape of You (Live)", "Ed Sheeran", 238)), "review");
  assert.equal(st(src("Lạc Trôi", ["Sơn Tùng M-TP"], 233), cand(19, "LẠC TRÔI - OFFICIAL MUSIC VIDEO - SƠN TÙNG M - TP", "Lê Nhẫn", 272)), "review");
  assert.equal(st(src("Em Của Ngày Hôm Qua", ["Sơn Tùng M-TP"], 223), cand(24, "Em của ngày hôm qua - The voice 2015 - Sơn Tùng M-TP", "We Love MTP", 221)), "review");
});

test("short artist names", () => {
  const s = src("Dynamite", ["BTS"], 199);
  assert.equal(st(s, cand(14, "BTS - Dynamite", "kpop daily", 199)), "ok");
  assert.equal(st(s, cand(15, "Dynamite", "Taio Cruz", 203)), "reject");
});

test("mix / edit / lofi variants", () => {
  const s = src("Ngày Mai Người Ta Lấy Chồng", ["Thành Đạt"], 296);
  assert.equal(st(s, cand(16, "Ngày Mai Người Ta Lấy Chồng(Drill Mix) - Thành Đạt", "AMAJ7ING", 290)), "reject");
  assert.equal(st(s, cand(17, "Ngày Mai Người Ta Lấy Chồng (Vinahouse) - Thành Đạt", "dj", 296)), "reject");
  assert.equal(st(s, cand(23, "Ngày Mai Người Ta Lấy Chồng Lofi - Thành Đạt", "Sim", 341)), "reject");
  assert.equal(st(src("See Tình", ["Hoàng Thùy Linh"], 185), cand(20, "Hoang Thuy Linh - SEE TINH (LARRIA EDIT)", "LARRIA", 182)), "reject");
  const w = src("Waiting For You", ["MONO"], 265);
  assert.equal(st(w, cand(21, "Waiting For You - Mono (Retro Mix)", "k", 268)), "reject");
  assert.equal(st(w, cand(22, "MONO - Waiting For You (Radio Edit)", "MONO", 265)), "ok");
});

test("pick + queries", () => {
  const s = src("Shape of You", ["Ed Sheeran"], 234);
  const r = pick(s, [cand(1, "Shape of You", "random", 234), cand(2, "Shape of You (Remix)", "Ed Sheeran", 234), cand(3, "Ed Sheeran - Shape of You", "uploader", 236)]);
  assert.equal(r.status, "ok");
  assert.equal(r.best.id, 3);
  assert.equal(pick(s, [cand(1, "Something Else", "x", 100)]).status, "notfound");
  assert.deepEqual(queries(s), ["Ed Sheeran Shape of You", "Shape of You"]);
  assert.equal(queries(src("Hãy Trao Cho Anh (Cover by Hương Ly)", ["Hương Ly"], 1))[0], "Hãy Trao Cho Anh huong ly cover");
});
