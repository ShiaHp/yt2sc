"""So khớp một bài YouTube Music với kết quả tìm kiếm SoundCloud.

Quy tắc (đã chốt với người dùng):
- Bản gốc hoặc reupload đều được, miễn tên bài, ca sĩ và thời lượng khớp.
- Bài gốc mà SoundCloud chỉ có bản cover/remix/nightcore/... thì bỏ.
- Bài trên YT là cover: chỉ nhận đúng người cover đó; người khác cover thì bỏ.
- Không có bản nào đạt thì để "notfound" (không thêm gì).
"""
import re
import unicodedata

from rapidfuzz import fuzz

# Thẻ "phiên bản": khác nhau giữa nguồn và ứng viên nghĩa là khác bài.
TAGS = {
    "cover": r"\bcover(ed|s)?\b",
    "remix": (
        r"\bremix(ed)?\b|\brmx\b|\bflip\b|\bbootleg\b|\brework\b|\bremake\b|\bvinahouse\b|\bvinahey\b"
        r"|\b(vip|drill|club|house|deep|edm|trap|dance|tiktok|dj)\s+(version|ver)\b"
        r"|\b(?!original\b|radio\b|album\b|single\b|extended\b|clean\b|explicit\b)\w+\s+(mix|edit)\b"
        r"|\bnonstop\b|\bnst\b"
    ),
    "nightcore": r"\bnightcore\b",
    "speed": r"\bsped\s*up\b|\bspeed\s*up\b",
    "slowed": r"\bslowed\b|\breverb\b",
    "karaoke": r"\bkaraoke\b|\bbeat\s+(goc|chuan|karaoke)\b|\btone\s+(nam|nu)\b",
    "instrumental": r"\binstrumental\b|\boff\s*vocal\b",
    "8d": r"\b8d\b",
    "mashup": r"\bmash\s*-?\s*up\b",
    "live": r"\blive\b|\bconcert\b|\bperformance\b|\bthe voice\b|\bliveshow\b|\bin session\b",
    "acoustic": r"\bacoustic\b",
    "lofi": r"\blo\s*-?\s*fi\b",
    "piano": r"\bpiano\b",
}
HARD = {"remix", "nightcore", "speed", "slowed", "karaoke", "instrumental", "8d", "mashup"}
SOFT = {"live", "acoustic", "lofi", "piano"}  # lệch -> tối đa là "review"

BRACKET = re.compile(r"[\(\[\{【「]([^\)\]\}】」]*)[\)\]\}】」]")
FEAT = re.compile(r"\s(feat\.?|ft\.?|featuring|with)\s[^\(\[\-–—|]*", re.I)
PART_SPLIT = re.compile(r"\s+[-–—|/]\s+|\s*\|\s*")
NOISE_PHRASE = re.compile(
    r"\bofficial\s+(music\s+)?(video|audio|mv|lyrics?\s+video|visualizer)\b|\b(lyrics?\s+video|m/?v)\b",
    re.I,
)
ARTIST_SUFFIX = re.compile(r"\s*(-\s*topic|vevo|official( channel)?|channel|tv|music)$")

STATUS_RANK = {"ok": 0, "review": 1}


def fold(s: str) -> str:
    """Bỏ dấu (tiếng Việt và các ngôn ngữ Latin khác), chữ thường."""
    s = (s or "").replace("đ", "d").replace("Đ", "D")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.lower()


def norm(s: str) -> str:
    s = re.sub(r"[^\w\s]", " ", fold(s))
    return re.sub(r"\s+", " ", s.replace("_", " ")).strip()


def norm_artist(s: str) -> str:
    return ARTIST_SUFFIX.sub("", norm(s)).strip()


def tags(title: str) -> set:
    f = fold(title)
    return {name for name, rx in TAGS.items() if re.search(rx, f)}


def clean_title(title: str, artists) -> str:
    """Tên bài "trần": bỏ phần trong ngoặc, feat., tên ca sĩ đứng trước dấu gạch, chữ official video.
    Giữ nguyên dấu để dùng làm từ khoá tìm kiếm."""
    s = BRACKET.sub(" ", title or "")
    s = NOISE_PHRASE.sub(" ", s)
    s = FEAT.sub(" ", s)
    parts = [p.strip() for p in PART_SPLIT.split(s) if p and p.strip()]
    names = [norm_artist(a) for a in artists if a and norm_artist(a)]

    def is_artist(p):
        n = norm(p)
        return any(fuzz.ratio(n, a) >= 88 or fuzz.token_sort_ratio(n, a) >= 90 for a in names)

    kept = [p for p in parts if not is_artist(p)]
    if len(kept) > 1:
        # "Tên bài - Nguyễn Văn A Cover" -> bỏ phần chứa thẻ phiên bản
        untagged = [p for p in kept if not tags(p)]
        kept = untagged or kept
    s = " ".join(kept or parts)
    return re.sub(r"\s+", " ", s).strip(" -–—|") or (title or "").strip()


_COVERER_PATTERNS = [
    r"cover(?:ed)?\s+by\s+([^()\[\]|\-–—]+)",
    r"[\(\[]\s*([^()\[\]]+?)\s+cover\s*[\)\]]",
    r"(?:^|[-–—|])\s*([^()\[\]|\-–—]+?)\s+cover\b",
    r"\bcover\s*[:\-–—]\s*([^()\[\]|]+)",
]
_INSTRUMENT = re.compile(r"\b(acoustic|piano|guitar|violin|live|official|full|band|vocal|nam|nu)\b")


def extract_coverer(title: str):
    """Tên người cover trong tiêu đề, ví dụ "Hay Trao Cho Anh (Cover by Huong Ly)" -> "huong ly"."""
    f = fold(title)
    for rx in _COVERER_PATTERNS:
        m = re.search(rx, f)
        if m:
            name = norm(_INSTRUMENT.sub(" ", m.group(1)))
            if len(name.replace(" ", "")) >= 2 and name not in {"a", "the", "my", "ban"}:
                return name
    return None


def name_match(name: str, cand: dict) -> float:
    """Mức độ "người này" xuất hiện ở ứng viên: username, artist (publisher) hoặc trong tiêu đề."""
    n = norm_artist(name)
    if not n:
        return 0.0
    n2 = n.replace(" ", "")
    best = 0.0
    for field in (cand.get("user"), cand.get("pub_artist")):
        u = norm_artist(field or "")
        if not u:
            continue
        u2 = u.replace(" ", "")
        best = max(best, fuzz.ratio(n2, u2))
        # tên ca sĩ nằm trong username dài hơn ("edsheeranofficial"), không nhận chiều ngược lại
        if len(n2) >= 4 and len(u2) >= len(n2):
            best = max(best, fuzz.partial_ratio(n2, u2))
    t = norm(cand.get("title"))
    if len(n2) >= 4:
        best = max(best, fuzz.partial_ratio(n, t))
    elif re.search(rf"\b{re.escape(n)}\b", t):
        best = 100.0
    return best


def title_sim(src_core: str, cand_core: str) -> float:
    a, b = norm(src_core), norm(cand_core)
    if not a or not b:
        return 0.0
    return max(fuzz.token_sort_ratio(a, b), fuzz.token_set_ratio(a, b) if min(len(a), len(b)) >= 4 else 0)


def evaluate(src: dict, cand: dict):
    """Trả về (status, score, reason). status: ok | review | reject."""
    s_tags, c_tags = tags(src["title"]), tags(cand["title"])
    for t in HARD:
        if (t in s_tags) != (t in c_tags):
            return "reject", 0.0, f"khác phiên bản ({t})"

    src_cover = "cover" in s_tags
    if "cover" in c_tags and not src_cover:
        return "reject", 0.0, "ứng viên là bản cover"

    src_core = clean_title(src["title"], src["artists"])
    cand_core = clean_title(cand["title"], [cand.get("user"), cand.get("pub_artist")] + list(src["artists"]))
    t = title_sim(src_core, cand_core)

    if src_cover:
        coverer = extract_coverer(src["title"])
        names = [coverer] if coverer else src["artists"]
        a = max((name_match(n, cand) for n in names if n), default=0.0)
        if a < 85:
            return "reject", 0.0, "khác người cover"
        # Ứng viên ghi rõ người cover ("... Cover by Mina Makar") thì người đó phải trùng.
        cand_coverer = extract_coverer(cand["title"])
        if cand_coverer and not any(
            n and fuzz.token_sort_ratio(norm_artist(n), cand_coverer) >= 85 for n in names
        ):
            return "reject", 0.0, f"khác người cover ({cand_coverer})"
    else:
        a = max((name_match(n, cand) for n in src["artists"] if n), default=0.0)

    d = None
    if src.get("duration") and cand.get("duration"):
        d = abs(src["duration"] - cand["duration"])
        if d > 45:
            return "reject", 0.0, f"lệch {d}s"
        dscore = 100.0 if d <= 2 else max(0.0, 100 - (d - 2) * 8)
    else:
        dscore = 50.0

    score = round(0.5 * t + 0.3 * a + 0.2 * dscore, 1)
    soft_mismatch = (s_tags & SOFT) != (c_tags & SOFT)

    if t >= 90 and a >= 80 and d is not None and d <= 6 and not soft_mismatch:
        return "ok", score, ""
    if d is not None and d > 15:
        # Lệch 15–45s: thường là bản rip từ MV có đoạn intro/outro. Chỉ đưa vào review khi tên + ca sĩ rất khớp.
        if t >= 90 and a >= 80 and not soft_mismatch:
            return "review", score, f"lệch {d}s (có thể là bản MV)"
        return "reject", 0.0, f"lệch {d}s"
    if (t >= 75 and a >= 60) or (t >= 95 and d is not None and d <= 2):
        why = []
        if soft_mismatch:
            why.append("khác bản live/acoustic/lofi/piano")
        if d is None:
            why.append("không có thời lượng")
        elif d > 6:
            why.append(f"lệch {d}s")
        if t < 90:
            why.append(f"tên giống {t:.0f}%")
        if a < 80:
            why.append(f"ca sĩ giống {a:.0f}%")
        return "review", score, ", ".join(why)
    return "reject", score, f"tên {t:.0f}%, ca sĩ {a:.0f}%"


def queries(src: dict) -> list:
    core = clean_title(src["title"], src["artists"])
    artist = src["artists"][0] if src["artists"] else ""
    if "cover" in tags(src["title"]):
        coverer = extract_coverer(src["title"])
        who = coverer or artist
        qs = [f"{core} {who} cover", f"{who} {core}", core]
    else:
        qs = [f"{artist} {core}".strip(), core]
    out = []
    for q in qs:
        q = re.sub(r"\s+", " ", q).strip()
        if q and q not in out:
            out.append(q)
    return out


def pick(src: dict, candidates: list):
    """Chấm điểm cả danh sách; trả về (status, best, score, reason, top) với top = 5 ứng viên tốt nhất."""
    scored = []
    seen = set()
    for c in candidates:
        if c["id"] in seen:
            continue
        seen.add(c["id"])
        status, score, reason = evaluate(src, c)
        if status != "reject":
            scored.append({**c, "status": status, "score": score, "reason": reason})
    scored.sort(key=lambda c: (STATUS_RANK[c["status"]], -c["score"]))
    if not scored:
        return "notfound", None, None, "không có ứng viên đạt", []
    best = scored[0]
    return best["status"], best, best["score"], best["reason"], scored[:5]


def match_track(sc, src: dict):
    """Tìm trên SoundCloud, dừng sớm khi đã có kết quả 'ok'."""
    pool = []
    for q in queries(src):
        pool.extend(sc.search_tracks(q, limit=20))
        status, *_ = pick(src, pool)
        if status == "ok":
            break
    return pick(src, pool)
