"""Chạy cả luồng export -> match -> review CSV -> import với YT và SoundCloud giả (không gọi mạng)."""
import csv
import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

_tmp = tempfile.mkdtemp()
os.environ["YT2SC_HOME"] = _tmp

from yt2sc import cli, db  # noqa: E402

SMALL = [("Shape of You", "Ed Sheeran", 234), ("Lạc Trôi", "Sơn Tùng M-TP", 233), ("Bài Không Có", "Ai Đó", 200)]
BIG = [(f"Song {i}", f"Artist {i}", 180) for i in range(520)]


def yt_track(i, title, artist, dur):
    return {"videoId": f"v{abs(hash(title)) % 10**8}", "title": title, "artists": [{"name": artist}],
            "album": None, "duration_seconds": dur, "videoType": "MUSIC_VIDEO_TYPE_ATV"}


class FakeYT:
    def get_library_playlists(self, limit=None):
        return [{"playlistId": "PL1", "title": "Nhỏ", "count": 3}, {"playlistId": "PL2", "title": "To", "count": 520}]

    def get_playlist(self, pid, limit=None):
        rows = SMALL if pid == "PL1" else BIG
        return {"tracks": [yt_track(i, *r) for i, r in enumerate(rows)]}


class FakeSC:
    def __init__(self):
        self.playlists, self.liked, self.next_id = {}, [], 1000

    def me(self):
        return {"id": 42, "username": "tester"}

    def search_tracks(self, q, limit=20):
        out = []
        for i, (title, artist, dur) in enumerate(SMALL[:2] + BIG):
            if title.lower() in q.lower():
                out.append({"id": i + 1, "url": f"https://soundcloud.com/a/{i}", "title": title,
                            "user": artist, "pub_artist": "", "duration": dur})
        if "Shape" in q:  # một bản cover để chắc nó bị loại
            out.append({"id": 999, "url": "u", "title": "Shape of You (Cover)", "user": "x", "pub_artist": "", "duration": 234})
        if "Bài Không Có" in q:  # chỉ có bản tên giống, người đăng lạ -> review
            out.append({"id": 777, "url": "https://soundcloud.com/z/777", "title": "Bài Không Có", "user": "random1",
                        "pub_artist": "", "duration": 200})
        return out

    def create_playlist(self, title, ids, sharing):
        self.next_id += 1
        self.playlists[self.next_id] = {"title": title, "tracks": list(ids), "sharing": sharing}
        return {"id": self.next_id, "permalink_url": f"https://soundcloud.com/tester/sets/{self.next_id}"}

    def set_playlist_tracks(self, pid, ids):
        self.playlists[pid]["tracks"] = list(ids)

    def like(self, uid, tid, interval=2.0):
        self.liked.append(tid)

    def resolve(self, url):
        return {"kind": "track", "id": 555, "permalink_url": url, "title": "x", "user": {"username": "y"}, "full_duration": 1000}


class Flow(unittest.TestCase):
    def test_full_flow(self):
        sc = FakeSC()
        out = io.StringIO()
        with mock.patch("yt2sc.yt.client", return_value=FakeYT()), \
             mock.patch("yt2sc.cli.sc_client", return_value=sc), redirect_stdout(out):
            cli.main(["export"])
            conn = db.connect()
            targets = {r["yt_id"]: db.effective_target(r) for r in conn.execute("SELECT * FROM playlists")}
            self.assertEqual(targets, {"PL1": "playlist", "PL2": "likes"})

            cli.main(["match"])
            st = dict(conn.execute("SELECT status, COUNT(*) FROM matches GROUP BY status").fetchall())
            self.assertEqual(st, {"ok": 522, "review": 1})

            cli.main(["match"])  # chạy lại: không tìm lại gì
            self.assertIn("Cần tìm 0 bài", out.getvalue())

            path = os.path.join(_tmp, "review.csv")
            cli.main(["review-export", path])
            with open(path, encoding="utf-8-sig") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual([r["yt_title"] for r in rows], ["Bài Không Có"])
            rows[0]["decision"] = "ok"
            with open(path, "w", newline="", encoding="utf-8-sig") as f:
                w = csv.DictWriter(f, fieldnames=rows[0].keys())
                w.writeheader()
                w.writerows(rows)
            cli.main(["review-import", path])

            cli.main(["import"])  # dry-run
            self.assertEqual(sc.playlists, {})
            self.assertEqual(sc.liked, [])

            cli.main(["import", "--go"])
            (pl,) = sc.playlists.values()
            self.assertEqual(pl["tracks"], [1, 2, 777])  # đúng thứ tự, bỏ cover 999
            self.assertEqual(pl["sharing"], "private")
            self.assertEqual(len(sc.liked), 520)
            self.assertEqual(sc.liked[0], 520 + 2)  # like ngược: bài cuối trước

            cli.main(["import", "--go"])  # chạy lại: không tạo playlist mới, không like lại
            self.assertEqual(len(sc.playlists), 1)
            self.assertEqual(len(sc.liked), 520)


if __name__ == "__main__":
    unittest.main()
