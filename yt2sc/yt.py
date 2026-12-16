"""Đọc playlist YouTube Music qua ytmusicapi: từ link (không cần đăng nhập) hoặc cả thư viện (cần header trình duyệt)."""
import re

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


def client(auth=True):
    from ytmusicapi import YTMusic

    if not auth:
        return YTMusic()  # không đăng nhập: đọc được playlist công khai / không công khai (unlisted)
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


def parse_playlist_id(ref: str) -> str:
    """Nhận link (music.youtube.com/playlist?list=..., youtube.com/watch?v=..&list=..., youtu.be/..?list=..) hoặc ID."""
    from urllib.parse import parse_qs, urlparse

    ref = ref.strip()
    if "list=" in ref:
        pid = (parse_qs(urlparse(ref).query).get("list") or [""])[0]
    else:
        pid = ref
    if pid.startswith("VL"):
        pid = pid[2:]
    if not re.fullmatch(r"[A-Za-z0-9_-]{2,}", pid or ""):
        raise ValueError(f"không đọc được ID playlist từ '{ref}'")
    if pid in ("LM", "LL", "WL"):
        raise ValueError("Liked Music / Watch later không đặt Unlisted được; cần đăng nhập (setup-yt)")
    return pid


def get_playlist_by_url(yt, ref) -> dict:
    """Đọc playlist không cần đăng nhập. Playlist phải là Công khai hoặc Không công khai."""
    pid = parse_playlist_id(ref)
    try:
        data = yt.get_playlist(pid, limit=None)
    except Exception as e:
        raise ValueError(
            f"không đọc được playlist {pid} ({e.__class__.__name__}: {str(e)[:120]}). "
            "Playlist có đang để Riêng tư không? Đổi sang Không công khai (Unlisted) rồi thử lại."
        ) from e
    tracks = [_track(t) for t in (data.get("tracks") or []) if t.get("title")]
    return {"id": pid, "title": data.get("title") or pid, "tracks": tracks, "count": data.get("trackCount")}


def get_tracks(yt, playlist_id) -> list:
    if playlist_id == "LM":
        data = yt.get_liked_songs(limit=None)
    else:
        data = yt.get_playlist(playlist_id, limit=None)
    return [_track(t) for t in (data.get("tracks") or []) if t.get("title")]
