"""Đọc playlist YouTube Music qua ytmusicapi (đăng nhập bằng header copy từ trình duyệt)."""
from .config import YT_AUTH_PATH, ensure_home

SKIP_IDS = {"SE"}  # "Episodes for later" (podcast)


def setup_auth() -> None:
    import os

    import ytmusicapi

    ensure_home()
    setup = getattr(ytmusicapi, "setup_browser", None) or ytmusicapi.setup
    print(
        "Dán toàn bộ 'Request Headers' của một request POST tới music.youtube.com/youtubei/v1/browse,\n"
        "rồi nhấn Enter, sau đó Ctrl-D (Mac/Linux) để kết thúc.\n"
    )
    setup(filepath=str(YT_AUTH_PATH))
    os.chmod(YT_AUTH_PATH, 0o600)
    print(f"Đã lưu header vào {YT_AUTH_PATH}")


def client():
    from ytmusicapi import YTMusic

    if not YT_AUTH_PATH.exists():
        raise SystemExit("Chưa đăng nhập YouTube Music. Chạy: yt2sc setup-yt")
    return YTMusic(str(YT_AUTH_PATH))


def _track(t) -> dict:
    artists = [a["name"] for a in (t.get("artists") or []) if a and a.get("name")]
    album = t.get("album")
    return {
        "video_id": t.get("videoId"),
        "title": t.get("title") or "",
        "artists": artists,
        "album": album.get("name") if isinstance(album, dict) else None,
        "duration": t.get("duration_seconds"),
        "video_type": t.get("videoType"),
    }


def list_playlists(yt) -> list:
    out = []
    for p in yt.get_library_playlists(limit=None):
        pid = p.get("playlistId")
        if not pid or pid in SKIP_IDS:
            continue
        out.append({"id": pid, "title": p.get("title") or pid, "count": p.get("count")})
    return out


def get_tracks(yt, playlist_id) -> list:
    if playlist_id == "LM":
        data = yt.get_liked_songs(limit=None)
    else:
        data = yt.get_playlist(playlist_id, limit=None)
    return [_track(t) for t in (data.get("tracks") or []) if t.get("title")]
