// Match one YouTube Music track against SoundCloud search results.
//
// Rules (agreed with the user):
// - The original or a reupload is fine, as long as title, artist and duration match.
// - For an original, cover/remix/nightcore/... versions on SoundCloud are rejected.
// - For a cover on YT: only accept the same performer's cover; other covers are rejected.
// - Nothing good enough -> "notfound" (nothing is added).
import { partialRatio, ratio, tokenSetRatio, tokenSortRatio } from "./fuzz.js";

// Version tags: a difference between source and candidate means a different recording.
export const TAGS = {
  cover: /\bcover(ed|s)?\b/,
  remix: new RegExp(
    String.raw`\bremix(ed)?\b|\brmx\b|\bflip\b|\bbootleg\b|\brework\b|\bremake\b|\bvinahouse\b|\bvinahey\b` +
      String.raw`|\b(vip|drill|club|house|deep|edm|trap|dance|tiktok|dj)\s+(version|ver)\b` +
      String.raw`|\b(?!original\b|radio\b|album\b|single\b|extended\b|clean\b|explicit\b)\w+\s+(mix|edit)\b` +
      String.raw`|\bnonstop\b|\bnst\b`,
  ),
  nightcore: /\bnightcore\b/,
  speed: /\bsped\s*up\b|\bspeed\s*up\b/,
  slowed: /\bslowed\b|\breverb\b/,
  karaoke: /\bkaraoke\b|\bbeat\s+(goc|chuan|karaoke)\b|\btone\s+(nam|nu)\b/,
  instrumental: /\binstrumental\b|\boff\s*vocal\b/,
  "8d": /\b8d\b/,
  mashup: /\bmash\s*-?\s*up\b/,
  live: /\blive\b|\bconcert\b|\bperformance\b|\bthe voice\b|\bliveshow\b|\bin session\b/,
  acoustic: /\bacoustic\b/,
  lofi: /\blo\s*-?\s*fi\b/,
  piano: /\bpiano\b/,
};
const HARD = ["remix", "nightcore", "speed", "slowed", "karaoke", "instrumental", "8d", "mashup"];
const SOFT = ["live", "acoustic", "lofi", "piano"]; // mismatch -> "review" at best

const BRACKET = /[([{【「]([^)\]}】」]*)[)\]}】」]/gu;
const FEAT = /\s(feat\.?|ft\.?|featuring|with)\s[^([\-–—|]*/giu;
const PART_SPLIT = /\s+[-–—|/]\s+|\s*\|\s*/u;
const NOISE_PHRASE =
  /\bofficial\s+(music\s+)?(video|audio|mv|lyrics?\s+video|visualizer)\b|\b(lyrics?\s+video|m\/?v)\b/giu;
const ARTIST_SUFFIX = /\s*(-\s*topic|vevo|official( channel)?|channel|tv|music)$/;
const STATUS_RANK = { ok: 0, review: 1 };

export function fold(s) {
  return (s || "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

export function norm(s) {
  return fold(s)
    .replace(/[^\p{L}\p{N}\s_]/gu, " ")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const normArtist = (s) => norm(s).replace(ARTIST_SUFFIX, "").trim();

export function tags(title) {
  const f = fold(title);
  return new Set(Object.keys(TAGS).filter((k) => TAGS[k].test(f)));
}

const setEq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const only = (set, keys) => new Set([...set].filter((k) => keys.includes(k)));

// Bare title: drop bracketed parts, feat., the artist name before a dash, "official video".
// Keeps diacritics so it can be used as a search query.
export function cleanTitle(title, artists) {
  let s = (title || "").replace(BRACKET, " ").replace(NOISE_PHRASE, " ").replace(FEAT, " ");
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
  return s || (title || "").trim();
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
  const f = fold(title);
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
export function nameMatch(name, cand) {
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
export function evaluate(src, cand) {
  const sTags = tags(src.title);
  const cTags = tags(cand.title);
  for (const t of HARD) {
    if (sTags.has(t) !== cTags.has(t)) return { status: "reject", score: 0, reason: `different version (${t})` };
  }
  const srcCover = sTags.has("cover");
  if (cTags.has("cover") && !srcCover) return { status: "reject", score: 0, reason: "candidate is a cover" };

  const srcCore = cleanTitle(src.title, src.artists);
  const candCore = cleanTitle(cand.title, [cand.user, cand.pubArtist, ...src.artists]);
  const t = titleSim(srcCore, candCore);

  let a;
  if (srcCover) {
    const coverer = extractCoverer(src.title);
    const names = coverer ? [coverer] : src.artists;
    a = Math.max(0, ...names.filter(Boolean).map((n) => nameMatch(n, cand)));
    if (a < 85) return { status: "reject", score: 0, reason: "different cover performer" };
    // A candidate that names its cover performer ("... Cover by Mina Makar") must name the same one.
    const candCoverer = extractCoverer(cand.title);
    if (candCoverer && !names.some((n) => n && tokenSortRatio(normArtist(n), candCoverer) >= 85)) {
      return { status: "reject", score: 0, reason: `different cover performer (${candCoverer})` };
    }
  } else {
    a = Math.max(0, ...src.artists.filter(Boolean).map((n) => nameMatch(n, cand)));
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

  if (t >= 90 && a >= 80 && d !== null && d <= 6 && !softMismatch) return { status: "ok", score, reason: "" };
  if (d !== null && d > 15) {
    // 15–45s off: usually a music-video rip with intro/outro. Review only if title and artist match well.
    if (t >= 90 && a >= 80 && !softMismatch) return { status: "review", score, reason: `${d}s off (maybe a music-video rip)` };
    return { status: "reject", score: 0, reason: `${d}s off` };
  }
  if ((t >= 75 && a >= 60) || (t >= 95 && d !== null && d <= 2)) {
    const why = [];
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
  const out = [];
  for (let q of qs) {
    q = q.replace(/\s+/g, " ").trim();
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

// Score all candidates -> { status, best, score, reason, top } (top = best 5).
export function pick(src, candidates) {
  const scored = [];
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const e = evaluate(src, c);
    if (e.status !== "reject") scored.push({ ...c, ...e });
  }
  scored.sort((x, y) => STATUS_RANK[x.status] - STATUS_RANK[y.status] || y.score - x.score);
  if (!scored.length) return { status: "notfound", best: null, score: null, reason: "no acceptable candidate", top: [] };
  const best = scored[0];
  return { status: best.status, best, score: best.score, reason: best.reason, top: scored.slice(0, 5) };
}

// Search SoundCloud, stopping early once there is an "ok" result.
export async function matchTrack(search, src) {
  const pool = [];
  for (const q of queries(src)) {
    pool.push(...(await search(q)));
    if (pick(src, pool).status === "ok") break;
  }
  return pick(src, pool);
}
