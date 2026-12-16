// Match one YouTube Music track against SoundCloud search results.
//
// Rules (agreed with the user):
// - The original or a reupload is fine, as long as title, artist and duration match.
// - For an original, cover/remix/nightcore/... versions on SoundCloud are rejected.
// - For a cover on YT: only accept the same performer's cover; other covers are rejected.
// - Nothing good enough -> "notfound" (nothing is added).
import { partialRatio, ratio, tokenSetRatio, tokenSortRatio } from "./fuzz.js";
import { romajiVariant } from "./kana.js";

// Version tags: a difference between source and candidate means a different recording.
// Japanese words have no \b around them: \b does not work next to CJK characters.
const VER_WORDS = "full|tv|short|long|original|album|single|ballad|acoustic|piano|live|english|eng|jp|japanese|remaster(?:ed)?|radio|edit|movie|game|anime|inst|instrumental|off|mv|pv";
export const TAGS = {
  cover: new RegExp(
    String.raw`\bcover(ed|s)?\b|歌ってみた|うたってみた|カバー|弾いてみた|叩いてみた|演奏してみた` +
      // "ver.Sou" = Sou's version; "TV ver." / "Full ver." are not covers
      String.raw`|\bver\.\s*(?!(?:${VER_WORDS})\b)[a-z]`,
  ),
  lang: new RegExp(
    String.raw`\b(english|eng|russian|rus|spanish|korean|thai|chinese|indonesian|french|german)\b` +
      String.raw`(?!\s*(sub|subs|subtitles?|lyrics|translation|romaji))|英語版|\bnotadub\b|\bdub(bed)?\b`,
  ),
  remix: new RegExp(
    String.raw`\bremix(ed)?\b|\brmx\b|\bflip\b|\bbootleg\b|\brework\b|\bremake\b|\bvinahouse\b|\bvinahey\b` +
      String.raw`|\b(vip|drill|club|house|deep|edm|trap|dance|tiktok|dj)\s+(version|ver)\b` +
      String.raw`|\b(?!original\b|radio\b|album\b|single\b|extended\b|clean\b|explicit\b)\w+\s+(mix|edit)\b` +
      String.raw`|\bnonstop\b|\bnst\b|リミックス|アレンジ|\barrange(d)?\b`,
  ),
  nightcore: /\bnightcore\b/,
  speed: /\bsped\s*up\b|\bspeed\s*up\b|[+-]\s*\d+\s*%|倍速/,
  slowed: /\bslowed\b|\breverb\b/,
  karaoke: /\bkaraoke\b|\bbeat\s+(goc|chuan|karaoke)\b|\btone\s+(nam|nu)\b|カラオケ/,
  instrumental: /\binstrumental\b|\binst\b|\boff\s*vocal\b|インスト|オフボーカル|伴奏|\bmusic\s*box\b|オルゴール/,
  short: /\btv\s*(size|ver|version|edit)\b|tvサイズ|tv版|\bshort\s*(ver|version)\b|ショートver/,
  "8d": /\b8d\b/,
  mashup: /\bmash\s*-?\s*up\b/,
  live: /\blive\b|\bconcert\b|\bperformance\b|\bthe voice\b|\bliveshow\b|\bin session\b|\b(the )?first take\b|ライブ|生歌/,
  acoustic: /\bacoustic\b|アコースティック|弾き語り/,
  lofi: /\blo\s*-?\s*fi\b/,
  piano: /\bpiano\b|ピアノ/,
};
const HARD = ["remix", "nightcore", "speed", "slowed", "karaoke", "instrumental", "short", "lang", "8d", "mashup"];
const SOFT = ["live", "acoustic", "lofi", "piano"]; // mismatch -> "review" at best

const BRACKET = /[([{【〔〈《]([^)\]}】〕〉》]*)[)\]}】〕〉》]/gu;
// 「」『』 quote the song title in Japanese ("YOASOBI「夜に駆ける」"): keep what is inside.
const QUOTE = /[「『]([^」』]*)[」』]/gu;
const FEAT = /\s(feat\.?|ft\.?|featuring|with)\s[^([\-–—|]*/giu;
const PART_SPLIT = /\s+[-–—|/]\s+|\s*\|\s*/u;
const NOISE_PHRASE =
  /\bofficial\s+(music\s+)?(video|audio|mv|lyrics?\s+video|visualizer)\b|\b(lyrics?\s+video|m\/?v)\b/giu;
const ARTIST_SUFFIX = /\s*(-\s*topic|vevo|official( channel)?|channel|tv|music)$/;
const STATUS_RANK = { ok: 0, review: 1 };

// Lowercase, full-width -> normal width, accents dropped from Latin letters only
// (Japanese dakuten stay: テーゼ must not become テーセ).
export function fold(s) {
  return (s || "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFKD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase();
}

// Full-width slashes/bars become separators; other full-width forms become normal ASCII.
const widen = (s) => (s || "").replace(/／/g, " / ").replace(/｜/g, " | ").normalize("NFKC");

export function norm(s) {
  return fold(s)
    .replace(/[^\p{L}\p{N}\s_]/gu, " ")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const normArtist = (s) => norm(s).replace(ARTIST_SUFFIX, "").trim();

export function tags(title) {
  const f = fold(widen(title)).replace(/[_#]/g, " "); // "#COVER_IT" -> " cover it"
  return new Set(Object.keys(TAGS).filter((k) => TAGS[k].test(f)));
}

const setEq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const only = (set, keys) => new Set([...set].filter((k) => keys.includes(k)));

// Bare title: drop bracketed parts, feat., the artist name before a dash, "official video".
// Keeps diacritics so it can be used as a search query.
export function cleanTitle(title, artists) {
  let s = widen(title).replace(BRACKET, " ").replace(QUOTE, " $1 ").replace(NOISE_PHRASE, " ").replace(FEAT, " ");
  const parts = s
    .split(PART_SPLIT)
    .map((p) => (p || "").trim())
    .filter(Boolean);
  const names = artists.filter(Boolean).map(normArtist).filter(Boolean);
  const isArtist = (p) => {
    const n = norm(p);
    return names.some((a) => ratio(n, a) >= 88 || tokenSortRatio(n, a) >= 90);
  };
  let kept = parts.filter((p) => !isArtist(p));
  if (kept.length > 1) {
    // "Song Title - Jane Doe Cover" -> drop the part that carries a version tag
    const untagged = kept.filter((p) => tags(p).size === 0);
    kept = untagged.length ? untagged : kept;
  }
  s = (kept.length ? kept : parts).join(" ");
  s = s.replace(/\s+/g, " ").replace(/^[\s\-–—|]+|[\s\-–—|]+$/g, "");
  return s || widen(title).trim();
}

const COVERER_PATTERNS = [
  /cover(?:ed)?\s+by\s+([^()[\]|\-–—]+)/,
  /[([]\s*([^()[\]]+?)\s+cover\s*[)\]]/,
  /(?:^|[-–—|])\s*([^()[\]|\-–—]+?)\s+cover\b/,
  /\bcover\s*[:\-–—]\s*([^()[\]|]+)/,
];
const INSTRUMENT = /\b(acoustic|piano|guitar|violin|live|official|full|band|vocal|nam|nu)\b/g;

// Cover performer named in a title: "Hay Trao Cho Anh (Cover by Huong Ly)" -> "huong ly".
export function extractCoverer(title) {
  const f = fold(widen(title));
  const ver = f.match(new RegExp(String.raw`\bver\.\s*(?!(?:${VER_WORDS})\b)(?<who>[a-z][^()[\]|/【】]*)`));
  if (ver) return norm(ver.groups.who);
  if (TAGS.cover.test(f) && / \/ /.test(f)) {
    // 【歌ってみた】KING / 星街すいせい -> the name after the last " / "
    const last = norm(f.split(" / ").pop().replace(BRACKET, " "));
    if (last && !TAGS.cover.test(last)) return last;
  }
  for (const rx of COVERER_PATTERNS) {
    const m = f.match(rx);
    if (m) {
      const name = norm(m[1].replace(INSTRUMENT, " "));
      if (name.replace(/ /g, "").length >= 2 && !["a", "the", "my", "ban"].includes(name)) return name;
    }
  }
  return null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// How strongly this person shows up in a candidate: username, publisher artist or title.
// How strongly a name matches the uploader (username or publisher artist).
export function uploaderMatch(name, cand) {
  const n = normArtist(name);
  if (!n) return 0;
  const n2 = n.replace(/ /g, "");
  let best = 0;
  for (const field of [cand.user, cand.pubArtist]) {
    const u = normArtist(field || "");
    if (!u) continue;
    const u2 = u.replace(/ /g, "");
    best = Math.max(best, ratio(n2, u2));
    // artist name inside a longer username ("edsheeranofficial"); not the other way round
    if (n2.length >= 4 && u2.length >= n2.length) best = Math.max(best, partialRatio(n2, u2));
  }
  return best;
}

export function nameMatch(name, cand) {
  const n = normArtist(name);
  if (!n) return 0;
  const n2 = n.replace(/ /g, "");
  let best = uploaderMatch(name, cand);
  const t = norm(cand.title);
  if (n2.length >= 4) best = Math.max(best, partialRatio(n, t));
  else if (new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}($|[^\\p{L}\\p{N}])`, "u").test(t)) best = 100;
  return best;
}

export function titleSim(srcCore, candCore) {
  const a = norm(srcCore);
  const b = norm(candCore);
  if (!a || !b) return 0;
  return Math.max(tokenSortRatio(a, b), Math.min(a.length, b.length) >= 4 ? tokenSetRatio(a, b) : 0);
}

const r0 = (x) => Math.round(x);

// -> { status: ok | review | reject, score, reason }
// The name plus its romaji form when it is written in kana ("うっせぇわ" -> "usseewa").
const withRomaji = (xs) => xs.filter(Boolean).flatMap((x) => [x, romajiVariant(x)]).filter(Boolean);

// "【Yugo Asuma】うっせぇわ": a leading 【name】 that is not the artist often marks someone else's cover.
const LEAD_NOISE = /mv|pv|official|lyric|歌詞|字幕|中文|full|hd|高音質|公式|audio|video|新曲|ost|op|ed|anime|アニメ/i;
function leadingName(title) {
  const m = widen(title).match(/^\s*[【[]([^】\]]+)[】\]]/);
  return m && !LEAD_NOISE.test(m[1]) ? m[1].trim() : null;
}

/**
 * opts.strict: only auto-accept uploads by the artist (or, for a cover, by the performer);
 * reuploads by anyone else go to review.
 */
export function evaluate(src, cand, opts = {}) {
  const sTags = tags(src.title);
  const cTags = tags(cand.title);
  for (const t of HARD) {
    if (sTags.has(t) !== cTags.has(t)) return { status: "reject", score: 0, reason: `different version (${t})` };
  }
  const srcCover = sTags.has("cover");
  if (cTags.has("cover") && !srcCover) return { status: "reject", score: 0, reason: "candidate is a cover" };

  const srcCore = cleanTitle(src.title, src.artists);
  const candCore = cleanTitle(cand.title, [cand.user, cand.pubArtist, ...src.artists]);
  const t = Math.max(...withRomaji([srcCore]).map((v) => titleSim(v, candCore)));

  let a;
  let names;
  if (srcCover) {
    const coverer = extractCoverer(src.title);
    names = coverer ? [coverer] : src.artists;
    a = Math.max(0, ...withRomaji(names).map((n) => nameMatch(n, cand)));
    if (a < 85) return { status: "reject", score: 0, reason: "different cover performer" };
    // A candidate that names its cover performer ("... Cover by Mina Makar") must name the same one.
    const candCoverer = extractCoverer(cand.title);
    if (candCoverer && !names.some((n) => n && tokenSortRatio(normArtist(n), candCoverer) >= 85)) {
      return { status: "reject", score: 0, reason: `different cover performer (${candCoverer})` };
    }
  } else {
    names = src.artists;
    a = Math.max(0, ...withRomaji(names).map((n) => nameMatch(n, cand)));
  }

  // Reasons that cap an otherwise good match at "review".
  const caps = [];
  const lead = !srcCover && leadingName(cand.title);
  if (lead && Math.max(0, ...withRomaji(names).map((n) => nameMatch(n, { user: lead, pubArtist: "", title: lead }))) < 80) {
    caps.push(`maybe a cover by ${lead}`);
  }
  if (opts.strict && Math.max(0, ...withRomaji(names).map((n) => uploaderMatch(n, cand))) < 85) {
    caps.push("reupload (not the artist's own upload)");
  }

  let d = null;
  let dscore = 50;
  if (src.duration && cand.duration) {
    d = Math.abs(src.duration - cand.duration);
    if (d > 45) return { status: "reject", score: 0, reason: `${d}s longer/shorter` };
    dscore = d <= 2 ? 100 : Math.max(0, 100 - (d - 2) * 8);
  }

  const score = Math.round((0.5 * t + 0.3 * a + 0.2 * dscore) * 10) / 10;
  const softMismatch = !setEq(only(sTags, SOFT), only(cTags, SOFT));

  if (t >= 90 && a >= 80 && d !== null && d <= 6 && !softMismatch) {
    return caps.length ? { status: "review", score, reason: caps.join(", ") } : { status: "ok", score, reason: "" };
  }
  if (d !== null && d > 15) {
    // 15–45s off: usually a music-video rip with intro/outro. Review only if title and artist match well.
    if (t >= 90 && a >= 80 && !softMismatch) return { status: "review", score, reason: `${d}s off (maybe a music-video rip)` };
    return { status: "reject", score: 0, reason: `${d}s off` };
  }
  if ((t >= 75 && a >= 60) || (t >= 95 && d !== null && d <= 2)) {
    const why = [...caps];
    if (softMismatch) why.push("live/acoustic/lofi/piano version differs");
    if (d === null) why.push("no duration");
    else if (d > 6) why.push(`${d}s off`);
    if (t < 90) why.push(`title ${r0(t)}%`);
    if (a < 80) why.push(`artist ${r0(a)}%`);
    return { status: "review", score, reason: why.join(", ") };
  }
  return { status: "reject", score, reason: `title ${r0(t)}%, artist ${r0(a)}%` };
}

export function queries(src) {
  const core = cleanTitle(src.title, src.artists);
  const artist = src.artists[0] || "";
  let qs;
  if (tags(src.title).has("cover")) {
    const who = extractCoverer(src.title) || artist;
    qs = [`${core} ${who} cover`, `${who} ${core}`, core];
  } else {
    qs = [`${artist} ${core}`, core];
  }
  const romaji = romajiVariant(core);
  if (romaji) qs.push(`${romajiVariant(artist) || artist} ${romaji}`);
  const out = [];
  for (let q of qs) {
    q = q.replace(/\s+/g, " ").trim();
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

// Score all candidates -> { status, best, score, reason, top } (top = best 5).
export function pick(src, candidates, opts = {}) {
  const scored = [];
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const e = evaluate(src, c, opts);
    if (e.status !== "reject") scored.push({ ...c, ...e });
  }
  scored.sort((x, y) => STATUS_RANK[x.status] - STATUS_RANK[y.status] || y.score - x.score);
  if (!scored.length) return { status: "notfound", best: null, score: null, reason: "no acceptable candidate", top: [] };
  const best = scored[0];
  return { status: best.status, best, score: best.score, reason: best.reason, top: scored.slice(0, 5) };
}

// Search SoundCloud, stopping early once there is an "ok" result.
export async function matchTrack(search, src, opts = {}) {
  const pool = [];
  for (const q of queries(src)) {
    pool.push(...(await search(q)));
    if (pick(src, pool, opts).status === "ok") break;
  }
  return pick(src, pool, opts);
}
