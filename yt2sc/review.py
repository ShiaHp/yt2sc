"""Xuất/nhập file CSV để người dùng duyệt các bài nghi ngờ hoặc không tìm thấy."""
import csv
import json

from .db import save_match
from .sc import simplify

COLUMNS = [
    "key", "playlists", "yt_artist", "yt_title", "yt_dur",
    "status", "score", "reason",
    "sc_url", "sc_user", "sc_title", "sc_dur",
    "alt2_url", "alt2_title", "alt3_url", "alt3_title",
    "decision",
]

HELP = (
    "Cột decision: để trống = giữ nguyên | ok = nhận sc_url | skip = bỏ bài này | "
    "2 hoặc 3 = chọn alt2/alt3 | dán link soundcloud.com/... = dùng bài đó"
)


def _fmt(sec):
    return f"{sec // 60}:{sec % 60:02d}" if sec else ""


def export_csv(conn, path, statuses) -> int:
    marks = ",".join("?" * len(statuses))
    rows = conn.execute(
        f"""SELECT m.*, t.title AS yt_title, t.artists AS yt_artists, t.duration AS yt_dur,
                   GROUP_CONCAT(DISTINCT p.title) AS playlists, MIN(p.ord * 100000 + t.position) AS o
            FROM matches m
            JOIN tracks t ON t.key = m.key
            JOIN playlists p ON p.yt_id = t.playlist_id
            WHERE m.status IN ({marks}) AND COALESCE(p.target_override, '') != 'skip'
            GROUP BY m.key ORDER BY o""",
        statuses,
    ).fetchall()
    with open(path, "w", newline="", encoding="utf-8-sig") as f:  # BOM để Excel hiện đúng tiếng Việt
        w = csv.writer(f)
        w.writerow(COLUMNS)
        for r in rows:
            alts = json.loads(r["candidates"] or "[]")[1:3]
            alts += [{}] * (2 - len(alts))
            w.writerow([
                r["key"], r["playlists"], ", ".join(json.loads(r["yt_artists"])), r["yt_title"], _fmt(r["yt_dur"]),
                r["status"], r["score"] or "", r["reason"] or "",
                r["sc_url"] or "", r["sc_user"] or "", r["sc_title"] or "", _fmt(r["sc_duration"]),
                alts[0].get("url", ""), alts[0].get("title", ""), alts[1].get("url", ""), alts[1].get("title", ""),
                "",
            ])
    return len(rows)


def import_csv(conn, sc, path) -> dict:
    counts = {"ok": 0, "skip": 0, "alt": 0, "url": 0, "unchanged": 0, "errors": 0}
    with open(path, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            decision = (row.get("decision") or "").strip()
            key = row["key"]
            m = conn.execute("SELECT * FROM matches WHERE key = ?", (key,)).fetchone()
            if not m or not decision:
                counts["unchanged"] += 1
                continue
            cands = json.loads(m["candidates"] or "[]")
            d = decision.lower()
            try:
                if d == "ok":
                    if not m["sc_id"]:
                        raise ValueError("không có sc_url để nhận")
                    best = {k: m["sc_" + k] for k in ("id", "url", "title", "user", "duration")}
                    save_match(conn, key, "manual", best, m["score"], "duyệt tay", cands)
                    counts["ok"] += 1
                elif d == "skip":
                    save_match(conn, key, "skip", None, None, "bỏ qua (duyệt tay)", cands)
                    counts["skip"] += 1
                elif d in ("2", "3"):
                    i = int(d) - 1
                    if i >= len(cands):
                        raise ValueError(f"không có ứng viên {d}")
                    save_match(conn, key, "manual", cands[i], cands[i].get("score"), "duyệt tay", cands)
                    counts["alt"] += 1
                elif "soundcloud.com/" in d:
                    obj = sc.resolve(decision)
                    if not obj or obj.get("kind") != "track":
                        raise ValueError("link không phải một bài (track)")
                    save_match(conn, key, "manual", simplify(obj), None, "link dán tay", cands)
                    counts["url"] += 1
                else:
                    raise ValueError(f"không hiểu decision '{decision}'")
            except Exception as e:  # báo lỗi từng dòng, không dừng cả file
                counts["errors"] += 1
                print(f"  ! {row.get('yt_artist')} - {row.get('yt_title')}: {e}")
    return counts
