"""Đẩy kết quả lên SoundCloud: playlist ≤ 500 bài -> playlist riêng, playlist > 500 bài -> Likes."""
from .db import PLAYLIST_LIMIT, active_playlists, effective_target, now

CHUNK = 100


def matched_ids(conn, yt_id) -> list:
    rows = conn.execute(
        """SELECT m.sc_id FROM tracks t JOIN matches m ON m.key = t.key
           WHERE t.playlist_id = ? AND m.status IN ('ok', 'manual') AND m.sc_id IS NOT NULL
           ORDER BY t.position""",
        (yt_id,),
    )
    out, seen = [], set()
    for (sc_id,) in rows:
        if sc_id not in seen:
            seen.add(sc_id)
            out.append(sc_id)
    return out


def push_playlist(conn, sc, pl, ids, sharing, dry_run):
    if len(ids) > PLAYLIST_LIMIT:
        print(f"   ! {len(ids)} bài > {PLAYLIST_LIMIT}, chỉ lấy {PLAYLIST_LIMIT} bài đầu")
        ids = ids[:PLAYLIST_LIMIT]
    if dry_run:
        action = "cập nhật" if pl["sc_playlist_id"] else "tạo"
        print(f"   [dry-run] sẽ {action} playlist ({sharing}) với {len(ids)} bài")
        return
    pid = pl["sc_playlist_id"]
    if not pid:
        created = sc.create_playlist(pl["title"], ids[:CHUNK], sharing)
        pid = created["id"]
        conn.execute("UPDATE playlists SET sc_playlist_id = ? WHERE yt_id = ?", (pid, pl["yt_id"]))
        conn.commit()
        print(f"   tạo playlist {created.get('permalink_url', pid)}")
    # PUT thay cả danh sách; tăng dần từng 100 bài để request không quá lớn.
    for end in range(CHUNK, len(ids) + CHUNK, CHUNK):
        part = ids[: min(end, len(ids))]
        sc.set_playlist_tracks(pid, part)
        print(f"   {len(part)}/{len(ids)} bài")
    conn.execute("UPDATE playlists SET sc_synced_count = ? WHERE yt_id = ?", (len(ids), pl["yt_id"]))
    conn.commit()


def push_likes(conn, sc, user_id, ids, interval, dry_run):
    done = {r[0] for r in conn.execute("SELECT sc_id FROM likes")}
    todo = [i for i in reversed(ids) if i not in done]  # like ngược để bài đầu playlist nằm trên cùng Likes
    if dry_run:
        print(f"   [dry-run] sẽ like {len(todo)} bài ({len(ids) - len(todo)} đã like trước đó)")
        return
    for n, tid in enumerate(todo, 1):
        sc.like(user_id, tid, interval=interval)
        conn.execute("INSERT OR IGNORE INTO likes (sc_id, liked_at) VALUES (?, ?)", (tid, now()))
        conn.commit()
        if n % 25 == 0 or n == len(todo):
            print(f"   liked {n}/{len(todo)}")


def run(conn, sc, dry_run=True, sharing="private", only=None, playlist=None, like_interval=2.0):
    me = sc.me()
    print(f"SoundCloud: {me.get('username')} (id {me['id']})")
    for pl in active_playlists(conn):
        if playlist and pl["yt_id"] != playlist["yt_id"]:
            continue
        target = effective_target(pl)
        if only and target != only:
            continue
        ids = matched_ids(conn, pl["yt_id"])
        print(f"\n▶ {pl['title']}: {len(ids)}/{pl['track_count']} bài đã khớp -> {target}")
        if not ids:
            continue
        if target == "playlist":
            push_playlist(conn, sc, pl, ids, sharing, dry_run)
        else:
            push_likes(conn, sc, me["id"], ids, like_interval, dry_run)
