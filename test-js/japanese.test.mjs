// Japanese titles, taken from real SoundCloud search results.
import assert from "node:assert/strict";
import { test } from "node:test";
import { romajiVariant, toRomaji } from "../extension/lib/kana.js";
import { cleanTitle, evaluate, extractCoverer, fold, queries, tags } from "../extension/lib/match.js";

const src = (title, artists, duration) => ({ title, artists, duration });
const cand = (id, title, user, duration, pubArtist = "") => ({ id, url: `https://soundcloud.com/x/${id}`, title, user, pubArtist, duration });
const st = (s, c, opts) => evaluate(s, c, opts).status;

test("kana -> romaji", () => {
  assert.equal(toRomaji("うっせぇわ"), "usseewa");
  assert.equal(toRomaji("アイドル"), "aidoru");
  assert.equal(toRomaji("きゃりーぱみゅぱみゅ"), "kyariipamyupamyu");
  assert.equal(toRomaji("しゃちょう"), "shachou");
  assert.equal(toRomaji("マッチ"), "matchi");
  assert.equal(romajiVariant("夜に駆ける"), null); // kanji: left alone
  assert.equal(romajiVariant("Lemon"), null);
});

test("normalisation keeps dakuten, widens full-width text", () => {
  assert.equal(fold("テーゼ"), "テーゼ");
  assert.equal(fold("ＫＩＮＧ"), "king");
  assert.equal(fold("𝐆𝐮𝐫𝐞𝐧𝐠𝐞"), "gurenge");
  assert.equal(fold("Lạc Trôi"), "lac troi");
  assert.equal(cleanTitle("【MV】夜に駆ける／YOASOBI", ["YOASOBI"]), "夜に駆ける");
  assert.equal(cleanTitle("『千本桜』（Full ver.）", ["黒うさP"]), "千本桜");
});

test("Japanese version tags", () => {
  assert.ok(tags("Lemon 歌ってみた ver.Sou").has("cover"));
  assert.ok(tags("ITZY Ryujin - Lemon | #COVER_IT").has("cover"));
  assert.ok(tags("夜に駆ける(inst)").has("instrumental"));
  assert.ok(tags("紅蓮華 (TV size)").has("short"));
  assert.ok(tags("Blue Bird +5%").has("speed"));
  assert.ok(tags("Ado USSEEWA rus (NotADub)").has("lang"));
  assert.ok(tags("Usseewa (THE FIRST TAKE)").has("live"));
  assert.ok(!tags("Lemon (TV ver.)").has("cover"));
  assert.ok(!tags("Lemon (English lyrics)").has("lang"));
});

test("cover performer in Japanese titles", () => {
  assert.equal(extractCoverer("Lemon 歌ってみた ver.Sou"), "sou");
  assert.equal(extractCoverer("【歌ってみた】KING / 星街すいせい"), "星街すいせい");
  assert.equal(extractCoverer("夜に駆ける (Covered by 星街すいせい)"), "星街すいせい");
});

test("rejects covers, inst, dubs, speed-ups for an original", () => {
  assert.equal(st(src("夜に駆ける", ["YOASOBI"], 261), cand(1, "YOASOBI 夜に駆ける(inst)", "YOASOBI", 262)), "reject");
  assert.equal(st(src("Lemon", ["米津玄師"], 255), cand(2, "【米津玄師】Lemon 歌ってみた ver.Sou", "megu", 255)), "reject");
  assert.equal(st(src("Lemon", ["米津玄師"], 255), cand(3, "ITZY Ryujin - Lemon (by. Kenshi Yonezu 米津玄師) | #COVER_IT", "영", 255)), "reject");
  assert.equal(st(src("Usseewa", ["Ado"], 204), cand(4, "Ado USSEEWA rus (NotADub)", "Hemech", 202)), "reject");
  assert.equal(st(src("Blue Bird", ["Ikimonogakari"], 217), cand(5, "Ikimono Gakari - Blue Bird +5%", "Deen", 208)), "reject");
});

test("accepts reuploads in either script", () => {
  assert.equal(st(src("紅蓮華", ["LiSA"], 239), cand(6, "紅蓮華 - LiSA", "綾恵梨＊", 238)), "ok");
  assert.equal(st(src("Lemon", ["Kenshi Yonezu"], 255), cand(7, "米津玄師 Kenshi Yonezu - Lemon", "ケビンさん", 254)), "ok");
  assert.equal(st(src("Gurenge", ["LiSA"], 239), cand(8, "𝐆𝐮𝐫𝐞𝐧𝐠𝐞 - 𝐋𝐢𝐬𝐚", "Makino", 237)), "ok");
  assert.equal(st(src("アイドル", ["YOASOBI"], 213), cand(9, "Aidoru - YOASOBI", "someone", 213)), "ok"); // via romaji
});

test("review: leading 【other name】, THE FIRST TAKE", () => {
  const e = evaluate(src("うっせぇわ", ["Ado"], 204), cand(10, "【Yugo Asuma】うっせぇわ (Usseewa) - Ado", "kura!!", 203));
  assert.equal(e.status, "review");
  assert.match(e.reason, /Yugo Asuma/);
  assert.equal(st(src("うっせぇわ", ["Ado"], 204), cand(11, "【MV】うっせぇわ - Ado", "x", 204)), "ok"); // 【MV】 is noise
  assert.equal(st(src("Usseewa", ["Ado"], 204), cand(12, "Usseewa (THE FIRST TAKE) - Ado", "glomik", 203)), "review");
});

test("strict mode: only the artist's own upload is auto-accepted", () => {
  const s = src("KICK BACK", ["米津玄師"], 193);
  const reup = cand(13, "KICK BACK (米津玄師)", "Airi Kanna", 195);
  assert.equal(st(s, reup), "ok");
  assert.equal(st(s, reup, { strict: true }), "review");
  assert.equal(st(src("アイドル", ["YOASOBI"], 213), cand(14, "アイドル", "YOASOBI", 213), { strict: true }), "ok");
  assert.equal(st(src("Lemon", ["米津玄師"], 255), cand(15, "Lemon", "Kenshi Yonezu", 255, "米津玄師"), { strict: true }), "ok"); // publisher artist
});

test("romaji query added for kana titles", () => {
  assert.deepEqual(queries(src("うっせぇわ", ["Ado"], 204)), ["Ado うっせぇわ", "うっせぇわ", "Ado usseewa"]);
});
