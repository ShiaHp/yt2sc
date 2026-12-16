"""yt2sc: chuyển playlist YouTube Music sang SoundCloud.

Thứ tự: setup-sc -> export --url/--file (hoặc setup-yt -> export) -> playlists/target -> match -> review-export/review-import
        -> selftest -> import --dry-run -> import --go
"""
import argparse
import getpass
import json
import sys

from . import db, importer, match, review, yt
from .config import HOME, load_config, save_config
from .sc import SoundCloud, SoundCloudError, fetch_client_id

ICON = {"ok": "✅", "review": "⚠️ ", "notfound": "❌", "error": "💥"}


def sc_client(min_interval=0.8):
    cfg = load_config()
    if not cfg.get("oauth_token"):
        raise SystemExit("Chưa đăng nhập SoundCloud. Chạy: yt2sc setup-sc")

    def remember(new_id):
        c = load_config()
        c["client_id"] = new_id
        save_config(c)

    client_id = cfg.get("client_id") or fetch_client_id()
    return SoundCloud(cfg["oauth_token"], client_id, min_interval=min_interval, on_new_client_id=remember)


# ---------------------------------------------------------------- setup
def cmd_setup_yt(args):
    yt.setup_auth()
    pls = yt.list_playlists(yt.client())
    print(f"OK, thấy {len(pls)} playlist trong thư viện.")


def cmd_setup_sc(args):
    print(
        "Mở soundcloud.com (đã đăng nhập) -> DevTools -> Application/Storage -> Cookies -> https://soundcloud.com\n"
        "-> copy giá trị cookie 'oauth_token' (dạng 2-xxxxxx-xxxxxxxx-xxxxxxxxxxxx)."
    )
    token = getpass.getpass("oauth_token (không hiện khi gõ): ").strip()
    if token.lower().startswith("oauth "):
        token = token[6:].strip()
    print("Đang lấy client_id của web SoundCloud...")
    client_id = fetch_client_id()
    me = SoundCloud(token, client_id).me()
    save_config({**load_config(), "oauth_token": token, "client_id": client_id})
    print(f"OK, đăng nhập là: {me.get('username')} ({me.get('permalink_url')})")


# ---------------------------------------------------------------- export
def _store(conn, pid, title, tracks, include_liked=False):
    existing = conn.execute("SELECT ord FROM playlists WHERE yt_id = ?", (pid,)).fetchone()
    ord_ = existing["ord"] if existing else conn.execute("SELECT COALESCE(MAX(ord), 0) + 1 FROM playlists").fetchone()[0]
    db.save_playlist(conn, pid, title, ord_, tracks)
    if pid == "LM" and not existing and not include_liked:
        conn.execute("UPDATE playlists SET target_override = 'skip' WHERE yt_id = 'LM'")
        conn.commit()


def _read_refs(args):
    refs = list(args.url or [])
    if args.file:
        with open(args.file, encoding="utf-8") as f:
            refs += [ln.strip() for ln in f if ln.strip() and not ln.lstrip().startswith("#")]
    return refs


def cmd_export(args):
    conn = db.connect()
    refs = _read_refs(args)
    if refs:
        client = yt.client(auth=False)
        total = done = 0
        for ref in refs:
            try:
                p = yt.get_playlist_by_url(client, ref)
            except ValueError as e:
                print(f"  ! {e}")
                continue
            _store(conn, p["id"], p["title"], p["tracks"])
            done += 1
            total += len(p["tracks"])
            warn = ""
            if p["count"] and len(p["tracks"]) < p["count"]:
                warn = f"  (YT báo {p['count']} bài; thiếu bài thường là bài đã bị gỡ/ẩn)"
            print(f"  {p['title']}: {len(p['tracks'])} bài{warn}")
        print(f"\nĐã lưu {done}/{len(refs)} playlist, {total} bài. Xem lại: yt2sc playlists")
        if done < len(refs):
            sys.exit(1)
        return

    client = yt.client()
    pls = yt.list_playlists(client)
    if args.playlist:
        wanted = set(args.playlist)
        pls = [p for p in pls if p["id"] in wanted or p["title"] in wanted]
    total = 0
    for p in pls:
        tracks = yt.get_tracks(client, p["id"])
        _store(conn, p["id"], p["title"], tracks, args.include_liked)
        total += len(tracks)
        print(f"  {p['title']}: {len(tracks)} bài")
    print(f"\nĐã lưu {len(pls)} playlist, {total} bài. Xem lại: yt2sc playlists")


def cmd_playlists(args):
    conn = db.connect()
    rows = conn.execute("SELECT * FROM playlists ORDER BY ord").fetchall()
    if not rows:
        print("Chưa có gì. Chạy: yt2sc export")
        return
    print(f"{'#':>3}  {'đích':<8} {'bài':>5} {'khớp':>5}  tên  (id)")
    for i, r in enumerate(rows, 1):
        n_ok = len(importer.matched_ids(conn, r["yt_id"]))
        tgt = db.effective_target(r) + ("*" if r["target_override"] else "")
        print(f"{i:>3}  {tgt:<8} {r['track_count']:>5} {n_ok:>5}  {r['title']}  ({r['yt_id']})")
    print("\n* = bạn tự chọn. Đổi bằng: yt2sc target <#|id> playlist|likes|skip|auto")


def cmd_target(args):
    conn = db.connect()
    for ref in args.refs:
        pl = db.find_playlist(conn, ref)
        if not pl:
            print(f"Không thấy playlist '{ref}'")
            continue
        if args.target == "playlist" and pl["track_count"] > db.PLAYLIST_LIMIT:
            print(f"! '{pl['title']}' có {pl['track_count']} bài > {db.PLAYLIST_LIMIT}: SoundCloud sẽ chỉ nhận {db.PLAYLIST_LIMIT} bài đầu")
        val = None if args.target == "auto" else args.target
        conn.execute("UPDATE playlists SET target_override = ? WHERE yt_id = ?", (val, pl["yt_id"]))
        conn.commit()
        print(f"{pl['title']} -> {args.target}")


# ---------------------------------------------------------------- match
def cmd_match(args):
    conn = db.connect()
    sc = sc_client(min_interval=args.interval)
    retry = set(args.retry or [])
    only = db.find_playlist(conn, args.playlist) if args.playlist else None
    if args.playlist and not only:
        raise SystemExit(f"Không thấy playlist '{args.playlist}'")
    seen, todo = set(), []
    for pl in db.active_playlists(conn):
        if only and pl["yt_id"] != only["yt_id"]:
            continue
        for t in conn.execute("SELECT * FROM tracks WHERE playlist_id = ? ORDER BY position", (pl["yt_id"],)):
            if t["key"] in seen:
                continue
            seen.add(t["key"])
            m = conn.execute("SELECT status FROM matches WHERE key = ?", (t["key"],)).fetchone()
            if m is None or m["status"] in retry:
                todo.append(t)
    if args.limit:
        todo = todo[: args.limit]
    print(f"Cần tìm {len(todo)} bài (đã có kết quả thì bỏ qua). Ctrl-C để dừng, chạy lại sẽ làm tiếp.\n")
    stats = {}
    try:
        for n, t in enumerate(todo, 1):
            src = {"title": t["title"], "artists": json.loads(t["artists"]), "duration": t["duration"]}
            label = f"{', '.join(src['artists'])} - {src['title']}"
            try:
                status, best, score, reason, top = match.match_track(sc, src)
            except SoundCloudError as e:
                status, best, score, reason, top = "error", None, None, str(e)[:200], []
            db.save_match(conn, t["key"], status, best, score, reason, top)
            stats[status] = stats.get(status, 0) + 1
            right = f"{best['user']} - {best['title']} ({score})" if best else reason
            print(f"[{n}/{len(todo)}] {ICON[status]} {label}  →  {right}")
    except KeyboardInterrupt:
        print("\nDừng. Chạy lại `yt2sc match` để làm tiếp.")
    print("\nKết quả lần chạy này:", ", ".join(f"{k}={v}" for k, v in sorted(stats.items())) or "không có")


# ---------------------------------------------------------------- review
def cmd_review_export(args):
    conn = db.connect()
    statuses = args.status or ["review", "notfound", "error"]
    n = review.export_csv(conn, args.file, statuses)
    print(f"Đã ghi {n} dòng ({', '.join(statuses)}) vào {args.file}\n{review.HELP}")


def cmd_review_import(args):
    conn = db.connect()
    counts = review.import_csv(conn, sc_client(), args.file)
    print(", ".join(f"{k}={v}" for k, v in counts.items()))


# ---------------------------------------------------------------- import
def cmd_selftest(args):
    """Thử tạo -> sửa -> xoá một playlist riêng tư để chắc endpoint còn đúng trước khi chạy thật."""
    sc = sc_client()
    me = sc.me()
    print(f"1. /me OK: {me.get('username')}")
    found = sc.search_tracks("lofi hip hop", limit=5)
    ids = [t["id"] for t in found[:2]]
    if len(ids) < 2:
        raise SystemExit("Tìm kiếm không trả về đủ bài để test")
    print(f"2. search OK ({len(found)} kết quả)")
    pl = sc.create_playlist("yt2sc selftest (xoá được)", ids[:1], "private")
    print(f"3. tạo playlist OK: {pl.get('permalink_url')}")
    try:
        sc.set_playlist_tracks(pl["id"], ids)
        got = sc.get_playlist(pl["id"])
        n = len(got.get("tracks") or [])
        print(f"4. thêm bài OK: playlist có {n} bài (mong đợi 2)")
    finally:
        sc.delete_playlist(pl["id"])
        print("5. xoá playlist test OK")
    if args.likes:
        tid = ids[0]
        already = conn_has_like(tid)
        sc.like(me["id"], tid)
        print("6. like OK")
        if not already:
            sc.unlike(me["id"], tid)
            print("7. bỏ like OK")
    print("\nTất cả OK.")


def conn_has_like(tid):
    conn = db.connect()
    return conn.execute("SELECT 1 FROM likes WHERE sc_id = ?", (tid,)).fetchone() is not None


def cmd_import(args):
    conn = db.connect()
    pl = db.find_playlist(conn, args.playlist) if args.playlist else None
    if args.playlist and not pl:
        raise SystemExit(f"Không thấy playlist '{args.playlist}'")
    dry = not args.go
    if dry:
        print("(dry-run: chưa thay đổi gì trên SoundCloud. Thêm --go để chạy thật)\n")
    try:
        importer.run(conn, sc_client(), dry_run=dry, sharing="public" if args.public else "private",
                     only=args.only, playlist=pl, like_interval=args.like_interval)
    except KeyboardInterrupt:
        print("\nDừng. Chạy lại cùng lệnh để làm tiếp.")


def cmd_status(args):
    conn = db.connect()
    print(f"Dữ liệu: {HOME}")
    n_pl = len(db.active_playlists(conn))
    n_keys = conn.execute(
        """SELECT COUNT(DISTINCT t.key) FROM tracks t JOIN playlists p ON p.yt_id = t.playlist_id
           WHERE COALESCE(p.target_override, '') != 'skip'"""
    ).fetchone()[0]
    print(f"Playlist đang chuyển: {n_pl}, bài (không trùng): {n_keys}")
    for r in conn.execute("SELECT status, COUNT(*) n FROM matches GROUP BY status ORDER BY n DESC"):
        print(f"  {r['status']:<9} {r['n']}")
    print(f"Đã like: {conn.execute('SELECT COUNT(*) FROM likes').fetchone()[0]}")


# ---------------------------------------------------------------- main
def main(argv=None):
    p = argparse.ArgumentParser(prog="yt2sc", description="Chuyển playlist YouTube Music sang SoundCloud")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("setup-yt", help="đăng nhập YouTube Music (dán request headers)").set_defaults(fn=cmd_setup_yt)
    sub.add_parser("setup-sc", help="đăng nhập SoundCloud (dán cookie oauth_token)").set_defaults(fn=cmd_setup_sc)

    s = sub.add_parser("export", help="tải danh sách bài từ YouTube Music về máy")
    s.add_argument("--url", nargs="*", help="link playlist Công khai/Không công khai (không cần đăng nhập)")
    s.add_argument("--file", help="file text, mỗi dòng một link playlist (dòng # là ghi chú)")
    s.add_argument("--playlist", nargs="*", help="(cần setup-yt) chỉ lấy các playlist này trong thư viện (ID hoặc tên)")
    s.add_argument("--include-liked", action="store_true", help="chuyển cả 'Liked Music' (mặc định skip)")
    s.set_defaults(fn=cmd_export)

    sub.add_parser("playlists", help="xem playlist và đích (playlist/likes/skip)").set_defaults(fn=cmd_playlists)

    s = sub.add_parser("target", help="đổi đích của playlist")
    s.add_argument("refs", nargs="+", metavar="#|id")
    s.add_argument("target", choices=["playlist", "likes", "skip", "auto"])
    s.set_defaults(fn=cmd_target)

    s = sub.add_parser("match", help="tìm từng bài trên SoundCloud")
    s.add_argument("--limit", type=int, help="chỉ tìm N bài (để thử)")
    s.add_argument("--playlist", help="chỉ một playlist (# hoặc id)")
    s.add_argument("--retry", nargs="*", choices=["notfound", "review", "error"], help="tìm lại các bài có trạng thái này")
    s.add_argument("--interval", type=float, default=0.8, help="giây tối thiểu giữa 2 request (mặc định 0.8)")
    s.set_defaults(fn=cmd_match)

    s = sub.add_parser("review-export", help="xuất CSV các bài cần duyệt")
    s.add_argument("file")
    s.add_argument("--status", nargs="*", choices=["ok", "review", "notfound", "manual", "skip", "error"])
    s.set_defaults(fn=cmd_review_export)

    s = sub.add_parser("review-import", help="nạp lại CSV đã duyệt")
    s.add_argument("file")
    s.set_defaults(fn=cmd_review_import)

    s = sub.add_parser("selftest", help="thử tạo/sửa/xoá một playlist riêng tư trên SoundCloud")
    s.add_argument("--likes", action="store_true", help="thử cả like rồi bỏ like")
    s.set_defaults(fn=cmd_selftest)

    s = sub.add_parser("import", help="đẩy lên SoundCloud (mặc định dry-run)")
    s.add_argument("--go", action="store_true", help="chạy thật")
    s.add_argument("--only", choices=["playlist", "likes"])
    s.add_argument("--playlist", help="chỉ một playlist (# hoặc id)")
    s.add_argument("--public", action="store_true", help="tạo playlist công khai (mặc định riêng tư)")
    s.add_argument("--like-interval", type=float, default=2.0, help="giây giữa 2 lượt like (mặc định 2)")
    s.set_defaults(fn=cmd_import)

    sub.add_parser("status", help="tổng kết tiến độ").set_defaults(fn=cmd_status)

    args = p.parse_args(argv)
    try:
        args.fn(args)
    except SoundCloudError as e:
        sys.exit(f"Lỗi SoundCloud: {e}")


if __name__ == "__main__":
    main()
