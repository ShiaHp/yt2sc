"""Trạng thái lưu trong SQLite để mọi bước đều chạy tiếp được sau khi bị ngắt."""
import json
import sqlite3
from datetime import datetime, timezone

from .config import DB_PATH, ensure_home

SCHEMA = """
CREATE TABLE IF NOT EXISTS playlists (
    yt_id           TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    ord             INTEGER NOT NULL,
    track_count     INTEGER NOT NULL DEFAULT 0,
    target          TEXT NOT NULL,          -- 'playlist' | 'likes' (tự tính theo số bài)
    target_override TEXT,                   -- 'playlist' | 'likes' | 'skip' (người dùng chọn)
    sc_playlist_id  INTEGER,
    sc_synced_count INTEGER
);
CREATE TABLE IF NOT EXISTS tracks (
    playlist_id TEXT NOT NULL,
    position    INTEGER NOT NULL,
    key         TEXT NOT NULL,
    video_id    TEXT,
    title       TEXT NOT NULL,
    artists     TEXT NOT NULL,              -- JSON list
    album       TEXT,
    duration    INTEGER,                    -- giây
    video_type  TEXT,
    PRIMARY KEY (playlist_id, position)
);
CREATE INDEX IF NOT EXISTS tracks_key ON tracks(key);
CREATE TABLE IF NOT EXISTS matches (
    key         TEXT PRIMARY KEY,
    status      TEXT NOT NULL,              -- ok | review | notfound | manual | skip | error
    sc_id       INTEGER,
    sc_url      TEXT,
    sc_title    TEXT,
    sc_user     TEXT,
    sc_duration INTEGER,                    -- giây
    score       REAL,
    reason      TEXT,
    candidates  TEXT,                       -- JSON list
    updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS likes (
    sc_id    INTEGER PRIMARY KEY,
    liked_at TEXT NOT NULL
);
"""

PLAYLIST_LIMIT = 500


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect(path=None) -> sqlite3.Connection:
    if path is None:
        ensure_home()
        path = DB_PATH
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    return conn


def effective_target(row) -> str:
    return row["target_override"] or row["target"]


def track_key(video_id, title, artists) -> str:
    if video_id:
        return video_id
    return "noid:" + " & ".join(artists).lower() + "|" + title.lower()


def save_playlist(conn, yt_id, title, ord_, tracks) -> None:
    target = "playlist" if len(tracks) <= PLAYLIST_LIMIT else "likes"
    conn.execute(
        """INSERT INTO playlists (yt_id, title, ord, track_count, target)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(yt_id) DO UPDATE SET title=excluded.title, ord=excluded.ord,
               track_count=excluded.track_count, target=excluded.target""",
        (yt_id, title, ord_, len(tracks), target),
    )
    conn.execute("DELETE FROM tracks WHERE playlist_id = ?", (yt_id,))
    conn.executemany(
        """INSERT INTO tracks (playlist_id, position, key, video_id, title, artists, album, duration, video_type)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [
            (
                yt_id,
                i,
                track_key(t["video_id"], t["title"], t["artists"]),
                t["video_id"],
                t["title"],
                json.dumps(t["artists"], ensure_ascii=False),
                t["album"],
                t["duration"],
                t["video_type"],
            )
            for i, t in enumerate(tracks)
        ],
    )
    conn.commit()


def save_match(conn, key, status, best=None, score=None, reason=None, candidates=None) -> None:
    best = best or {}
    conn.execute(
        """INSERT INTO matches (key, status, sc_id, sc_url, sc_title, sc_user, sc_duration, score, reason, candidates, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET status=excluded.status, sc_id=excluded.sc_id, sc_url=excluded.sc_url,
               sc_title=excluded.sc_title, sc_user=excluded.sc_user, sc_duration=excluded.sc_duration,
               score=excluded.score, reason=excluded.reason, candidates=excluded.candidates,
               updated_at=excluded.updated_at""",
        (
            key,
            status,
            best.get("id"),
            best.get("url"),
            best.get("title"),
            best.get("user"),
            best.get("duration"),
            score,
            reason,
            json.dumps(candidates or [], ensure_ascii=False),
            now(),
        ),
    )
    conn.commit()


def active_playlists(conn):
    return [
        r
        for r in conn.execute("SELECT * FROM playlists ORDER BY ord")
        if effective_target(r) != "skip"
    ]


def find_playlist(conn, ref):
    """ref = số thứ tự trong lệnh `playlists` hoặc ID playlist YouTube."""
    rows = conn.execute("SELECT * FROM playlists ORDER BY ord").fetchall()
    if ref.isdigit() and 1 <= int(ref) <= len(rows):
        return rows[int(ref) - 1]
    for r in rows:
        if r["yt_id"] == ref:
            return r
    return None
