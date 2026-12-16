// So khớp một bài YouTube Music với kết quả tìm kiếm SoundCloud.
//
// Quy tắc (đã chốt):
// - Bản gốc hoặc reupload đều được, miễn tên bài, ca sĩ và thời lượng khớp.
// - Bài gốc mà SoundCloud chỉ có bản cover/remix/nightcore/... thì bỏ.
// - Bài trên YT là cover: chỉ nhận đúng người cover đó; người khác cover thì bỏ.
// - Không có bản nào đạt thì "notfound" (không thêm gì).
import { partialRatio, ratio, tokenSetRatio, tokenSortRatio } from "./fuzz.js";

// Thẻ "phiên bản": khác nhau giữa nguồn và ứng viên nghĩa là khác bài.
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
const SOFT = ["live", "acoustic", "lofi", "piano"]; // lệch -> tối đa là "review"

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

// Tên bài "trần": bỏ phần trong ngoặc, feat., tên ca sĩ đứng trước dấu gạch, chữ official video.
// Giữ nguyên dấu để dùng làm từ khoá tìm kiếm.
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
    // "Tên bài - Nguyễn Văn A Cover" -> bỏ phần chứa thẻ phiên bản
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

// Tên người cover trong tiêu đề: "Hay Trao Cho Anh (Cover by Huong Ly)" -> "huong ly".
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

// Mức độ "người này" xuất hiện ở ứng viên: username, artist (publisher) hoặc trong tiêu đề.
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
    // tên ca sĩ nằm trong username dài hơn ("edsheeranofficial"), không nhận chiều ngược lại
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
    if (sTags.has(t) !== cTags.has(t)) return { status: "reject", score: 0, reason: `khác phiên bản (${t})` };
  }
  const srcCover = sTags.has("cover");
  if (cTags.has("cover") && !srcCover) return { status: "reject", score: 0, reason: "ứng viên là bản cover" };

  const srcCore = cleanTitle(src.title, src.artists);
  const candCore = cleanTitle(cand.title, [cand.user, cand.pubArtist, ...src.artists]);
  const t = titleSim(srcCore, candCore);

  let a;
  if (srcCover) {
    const coverer = extractCoverer(src.title);
    const names = coverer ? [coverer] : src.artists;
    a = Math.max(0, ...names.filter(Boolean).map((n) => nameMatch(n, cand)));
    if (a < 85) return { status: "reject", score: 0, reason: "khác người cover" };
    // Ứng viên ghi rõ người cover ("... Cover by Mina Makar") thì người đó phải trùng.
    const candCoverer = extractCoverer(cand.title);
    if (candCoverer && !names.some((n) => n && tokenSortRatio(normArtist(n), candCoverer) >= 85)) {
      return { status: "reject", score: 0, reason: `khác người cover (${candCoverer})` };
    }
  } else {
    a = Math.max(0, ...src.artists.filter(Boolean).map((n) => nameMatch(n, cand)));
  }

  let d = null;
  let dscore = 50;
  if (src.duration && cand.duration) {
    d = Math.abs(src.duration - cand.duration);
    if (d > 45) return { status: "reject", score: 0, reason: `lệch ${d}s` };
    dscore = d <= 2 ? 100 : Math.max(0, 100 - (d - 2) * 8);
  }

  const score = Math.round((0.5 * t + 0.3 * a + 0.2 * dscore) * 10) / 10;
  const softMismatch = !setEq(only(sTags, SOFT), only(cTags, SOFT));

  if (t >= 90 && a >= 80 && d !== null && d <= 6 && !softMismatch) return { status: "ok", score, reason: "" };
  if (d !== null && d > 15) {
    // Lệch 15–45s: thường là bản rip từ MV có intro/outro. Chỉ review khi tên + ca sĩ rất khớp.
    if (t >= 90 && a >= 80 && !softMismatch) return { status: "review", score, reason: `lệch ${d}s (có thể là bản MV)` };
    return { status: "reject", score: 0, reason: `lệch ${d}s` };
  }
  if ((t >= 75 && a >= 60) || (t >= 95 && d !== null && d <= 2)) {
    const why = [];
    if (softMismatch) why.push("khác bản live/acoustic/lofi/piano");
    if (d === null) why.push("không có thời lượng");
    else if (d > 6) why.push(`lệch ${d}s`);
    if (t < 90) why.push(`tên giống ${r0(t)}%`);
    if (a < 80) why.push(`ca sĩ giống ${r0(a)}%`);
    return { status: "review", score, reason: why.join(", ") };
  }
  return { status: "reject", score, reason: `tên ${r0(t)}%, ca sĩ ${r0(a)}%` };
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

// Chấm điểm cả danh sách -> { status, best, score, reason, top } (top = 5 ứng viên tốt nhất).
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
  if (!scored.length) return { status: "notfound", best: null, score: null, reason: "không có ứng viên đạt", top: [] };
  const best = scored[0];
  return { status: best.status, best, score: best.score, reason: best.reason, top: scored.slice(0, 5) };
}

// Tìm trên SoundCloud, dừng sớm khi đã có kết quả "ok".
export async function matchTrack(search, src) {
  const pool = [];
  for (const q of queries(src)) {
    pool.push(...(await search(q)));
    if (pick(src, pool).status === "ok") break;
  }
  return pick(src, pool);
}
