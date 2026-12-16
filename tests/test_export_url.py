import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

from yt2sc import cli, db, yt


class ParseId(unittest.TestCase):
    def test_links(self):
        pid = "PLabcDEF123_-xyz"
        for ref in [
            f"https://music.youtube.com/playlist?list={pid}",
            f"https://music.youtube.com/playlist?list={pid}&si=abc",
            f"https://www.youtube.com/watch?v=dQw4w9WgXcQ&list={pid}&index=3",
            f"https://youtu.be/dQw4w9WgXcQ?list={pid}",
            f"https://music.youtube.com/browse/VL{pid}?list={pid}",
            pid,
            f"VL{pid}",
            f"  {pid}\n",
        ]:
            self.assertEqual(yt.parse_playlist_id(ref), pid, ref)

    def test_rejects(self):
        for ref in ["https://music.youtube.com/playlist?list=LM", "https://music.youtube.com/", "not a link!"]:
            with self.assertRaises(ValueError):
                yt.parse_playlist_id(ref)


def ytm_track(i):
    return {"videoId": f"vid{i:05d}", "title": f"Song {i}", "artists": [{"name": f"Artist {i}"}],
            "album": {"name": "A"}, "duration_seconds": 200, "videoType": "MUSIC_VIDEO_TYPE_ATV"}


class FakeAnon:
    """Giống YTMusic() không đăng nhập: playlist riêng tư -> lỗi."""
    def get_playlist(self, pid, limit=None):
        if pid == "PLprivate":
            raise KeyError("contents")
        n = {"PLsmall": 3, "PLbig": 640}[pid]
        return {"title": f"Title {pid}", "trackCount": n + (1 if pid == "PLsmall" else 0),
                "tracks": [ytm_track(i) for i in range(n)]}


class ExportUrl(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.db_path = os.path.join(self.tmp, "state.db")
        self.patches = [
            mock.patch("yt2sc.db.DB_PATH", self.db_path),
            mock.patch("yt2sc.yt.client", side_effect=lambda auth=True: self.assertFalse(auth) or FakeAnon()),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def test_urls_and_file(self):
        links = os.path.join(self.tmp, "links.txt")
        with open(links, "w") as f:
            f.write("# playlist của mình\nhttps://music.youtube.com/playlist?list=PLbig&si=x\n\n")
        out = io.StringIO()
        with redirect_stdout(out):
            cli.main(["export", "--url", "https://music.youtube.com/playlist?list=PLsmall", "--file", links])
        conn = db.connect(self.db_path)
        rows = {r["yt_id"]: r for r in conn.execute("SELECT * FROM playlists")}
        self.assertEqual(rows["PLsmall"]["track_count"], 3)
        self.assertEqual(db.effective_target(rows["PLsmall"]), "playlist")
        self.assertEqual(db.effective_target(rows["PLbig"]), "likes")  # > 500 -> Likes
        self.assertIn("YT báo 4 bài", out.getvalue())

        with redirect_stdout(io.StringIO()):  # export lại không nhân đôi bài
            cli.main(["export", "--url", "PLsmall"])
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM tracks WHERE playlist_id='PLsmall'").fetchone()[0], 3)

    def test_private_playlist_reports_and_continues(self):
        out = io.StringIO()
        with redirect_stdout(out), self.assertRaises(SystemExit):
            cli.main(["export", "--url", "PLprivate", "PLsmall"])
        self.assertIn("Không công khai (Unlisted)", out.getvalue())
        conn = db.connect(self.db_path)
        self.assertEqual([r[0] for r in conn.execute("SELECT yt_id FROM playlists")], ["PLsmall"])


if __name__ == "__main__":
    unittest.main()
