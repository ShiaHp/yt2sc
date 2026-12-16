"""Client SoundCloud dùng API nội bộ của web (api-v2) với oauth_token lấy từ cookie trình duyệt.

Đây không phải API công khai: endpoint có thể đổi. Chạy `yt2sc selftest` trước khi import.
"""
import re
import time

import requests

BASE = "https://api-v2.soundcloud.com"
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)


class SoundCloudError(Exception):
    pass


def fetch_client_id(session=None) -> str:
    """Lấy client_id công khai mà web soundcloud.com đang dùng (nằm trong file JS)."""
    s = session or requests.Session()
    html = s.get("https://soundcloud.com/", headers={"User-Agent": UA}, timeout=30).text
    scripts = re.findall(r'src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)"', html)
    for url in reversed(scripts):
        js = s.get(url, headers={"User-Agent": UA}, timeout=30).text
        m = re.search(r'client_id\s*[:=]\s*"([a-zA-Z0-9]{32})"', js) or re.search(
            r"client_id=([a-zA-Z0-9]{32})", js
        )
        if m:
            return m.group(1)
    raise SoundCloudError("Không tìm thấy client_id trên soundcloud.com")


def simplify(track: dict) -> dict:
    """Rút gọn object track của SoundCloud về những gì cần cho việc so khớp."""
    ms = track.get("full_duration") or track.get("duration") or 0
    pub = track.get("publisher_metadata") or {}
    return {
        "id": track["id"],
        "url": track.get("permalink_url"),
        "title": track.get("title") or "",
        "user": (track.get("user") or {}).get("username") or "",
        "pub_artist": pub.get("artist") or "",
        "duration": round(ms / 1000) if ms else None,
    }


class SoundCloud:
    def __init__(self, oauth_token, client_id, min_interval=0.8, on_new_client_id=None):
        self.token = oauth_token
        self.client_id = client_id
        self.min_interval = min_interval
        self.on_new_client_id = on_new_client_id
        self._last = 0.0
        self.s = requests.Session()
        self.s.headers.update(
            {
                "User-Agent": UA,
                "Authorization": f"OAuth {oauth_token}",
                "Origin": "https://soundcloud.com",
                "Referer": "https://soundcloud.com/",
                "Accept": "application/json, text/javascript, */*; q=0.1",
            }
        )

    def _throttle(self, interval):
        wait = self._last + interval - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self._last = time.monotonic()

    def request(self, method, path, params=None, json=None, interval=None, expect_json=True):
        url = path if path.startswith("http") else BASE + path
        refreshed = False
        backoff = 30
        for attempt in range(12):
            self._throttle(self.min_interval if interval is None else interval)
            p = dict(params or {})
            p["client_id"] = self.client_id
            try:
                r = self.s.request(method, url, params=p, json=json, timeout=30)
            except requests.RequestException as e:
                print(f"   ! lỗi mạng ({e.__class__.__name__}), thử lại sau {backoff}s")
                time.sleep(backoff)
                backoff = min(backoff * 2, 600)
                continue
            if r.status_code == 429 or r.status_code >= 500:
                retry_after = r.headers.get("Retry-After")
                wait = int(retry_after) if retry_after and retry_after.isdigit() else backoff
                print(f"   ! SoundCloud trả {r.status_code}, chờ {wait}s rồi thử lại (Ctrl-C để dừng, chạy lại sẽ làm tiếp)")
                time.sleep(wait)
                backoff = min(backoff * 2, 900)
                continue
            if r.status_code == 401 and not refreshed:
                # client_id có thể đã hết hạn; lấy cái mới rồi thử lại một lần.
                refreshed = True
                new_id = fetch_client_id(self.s)
                if new_id != self.client_id:
                    self.client_id = new_id
                    if self.on_new_client_id:
                        self.on_new_client_id(new_id)
                    continue
            if r.status_code >= 400:
                raise SoundCloudError(f"{method} {path} -> {r.status_code}: {r.text[:300]}")
            if not expect_json or not r.content:
                return None
            return r.json()
        raise SoundCloudError(f"{method} {path}: hết số lần thử lại")

    # --- đọc ---
    def me(self):
        return self.request("GET", "/me")

    def search_tracks(self, q, limit=20):
        data = self.request("GET", "/search/tracks", params={"q": q, "limit": limit, "offset": 0})
        return [simplify(t) for t in data.get("collection", []) if t.get("kind") == "track"]

    def resolve(self, url):
        return self.request("GET", "/resolve", params={"url": url})

    def get_playlist(self, playlist_id):
        return self.request("GET", f"/playlists/{playlist_id}")

    # --- ghi ---
    def create_playlist(self, title, track_ids, sharing="private"):
        body = {"playlist": {"title": title, "sharing": sharing, "tracks": list(track_ids)}}
        return self.request("POST", "/playlists", json=body, interval=3)

    def set_playlist_tracks(self, playlist_id, track_ids):
        body = {"playlist": {"tracks": list(track_ids)}}
        return self.request("PUT", f"/playlists/{playlist_id}", json=body, interval=3)

    def delete_playlist(self, playlist_id):
        return self.request("DELETE", f"/playlists/{playlist_id}", interval=3, expect_json=False)

    def like(self, user_id, track_id, interval=2.0):
        return self.request(
            "PUT", f"/users/{user_id}/track_likes/{track_id}", interval=interval, expect_json=False
        )

    def unlike(self, user_id, track_id):
        return self.request(
            "DELETE", f"/users/{user_id}/track_likes/{track_id}", interval=2, expect_json=False
        )
