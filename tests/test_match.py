import unittest

from yt2sc.match import clean_title, evaluate, extract_coverer, pick, queries, tags


def src(title, artists, duration):
    return {"title": title, "artists": artists, "duration": duration}


def cand(id_, title, user, duration, pub=""):
    return {"id": id_, "url": f"https://soundcloud.com/x/{id_}", "title": title, "user": user,
            "pub_artist": pub, "duration": duration}


class CleanTitle(unittest.TestCase):
    def test_strips_artist_and_noise(self):
        self.assertEqual(clean_title("Ed Sheeran - Shape of You [Official Video]", ["Ed Sheeran"]), "Shape of You")
        self.assertEqual(clean_title("Lạc Trôi | Official Music Video | Sơn Tùng M-TP", ["Sơn Tùng M-TP"]), "Lạc Trôi")
        self.assertEqual(clean_title("Blinding Lights (feat. X)", ["The Weeknd"]), "Blinding Lights")

    def test_keeps_title_only_part(self):
        self.assertEqual(clean_title("Live Forever", ["Oasis"]), "Live Forever")

    def test_coverer(self):
        self.assertEqual(extract_coverer("Hãy Trao Cho Anh (Cover by Hương Ly)"), "huong ly")
        self.assertEqual(extract_coverer("Perfect - Jane Doe Acoustic Cover"), "jane doe")
        self.assertEqual(extract_coverer("Perfect (Jane Doe cover)"), "jane doe")
        self.assertIsNone(extract_coverer("Perfect (Acoustic Cover)"))

    def test_tags(self):
        self.assertEqual(tags("Song (Sped Up)"), {"speed"})
        self.assertEqual(tags("Alive"), set())


class Evaluate(unittest.TestCase):
    def test_official_upload_ok(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(evaluate(s, cand(1, "Shape of You", "Ed Sheeran", 234))[0], "ok")

    def test_reupload_ok(self):
        s = src("Lạc Trôi", ["Sơn Tùng M-TP"], 233)
        c = cand(2, "Sơn Tùng M-TP - Lạc Trôi (Official)", "nhac viet 247", 235)
        self.assertEqual(evaluate(s, c)[0], "ok")

    def test_vevo_channel_artist(self):
        s = src("Ed Sheeran - Shape of You (Official Music Video)", ["EdSheeranVEVO"], 263)
        self.assertEqual(evaluate(s, cand(3, "Shape of You", "Ed Sheeran", 264))[0], "ok")

    def test_rejects_cover_for_original(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(evaluate(s, cand(4, "Shape of You (Cover)", "someone", 234))[0], "reject")

    def test_rejects_remix_and_nightcore(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(evaluate(s, cand(5, "Ed Sheeran - Shape of You (Remix)", "dj", 234))[0], "reject")
        self.assertEqual(evaluate(s, cand(6, "Nightcore - Shape of You", "nc", 200))[0], "reject")

    def test_rejects_far_duration(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(evaluate(s, cand(7, "Shape of You", "Ed Sheeran", 300))[0], "reject")

    def test_cover_same_person_ok(self):
        s = src("Hãy Trao Cho Anh (Cover by Hương Ly)", ["Hương Ly"], 250)
        c = cand(8, "Hãy Trao Cho Anh - Hương Ly Cover", "Huong Ly", 251)
        self.assertEqual(evaluate(s, c)[0], "ok")

    def test_cover_by_coverer_without_cover_word(self):
        s = src("Perfect (Jane Doe cover)", ["Jane Doe"], 260)
        self.assertEqual(evaluate(s, cand(9, "Perfect", "Jane Doe", 261))[0], "ok")

    def test_cover_other_person_rejected(self):
        s = src("Hãy Trao Cho Anh (Cover by Hương Ly)", ["Hương Ly"], 250)
        c = cand(10, "Hãy Trao Cho Anh (Cover)", "Minh Anh", 250)
        self.assertEqual(evaluate(s, c)[0], "reject")

    def test_cover_original_rejected(self):
        s = src("Hãy Trao Cho Anh (Cover by Hương Ly)", ["Hương Ly"], 250)
        c = cand(11, "Hãy Trao Cho Anh", "Sơn Tùng M-TP", 250)
        self.assertEqual(evaluate(s, c)[0], "reject")

    def test_unknown_uploader_exact_title_goes_review(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(evaluate(s, cand(12, "Shape of You", "user839201", 234))[0], "review")

    def test_live_vs_studio_review(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(evaluate(s, cand(13, "Shape of You (Live)", "Ed Sheeran", 238))[0], "review")

    def test_short_artist_name(self):
        s = src("Dynamite", ["BTS"], 199)
        self.assertEqual(evaluate(s, cand(14, "BTS - Dynamite", "kpop daily", 199))[0], "ok")
        self.assertEqual(evaluate(s, cand(15, "Dynamite", "Taio Cruz", 203))[0], "reject")  # khác bài

    def test_mix_variants_rejected(self):
        s = src("Ngày Mai Người Ta Lấy Chồng", ["Thành Đạt"], 296)
        c = cand(16, "Ngày Mai Người Ta Lấy Chồng(Drill Mix) - Thành Đạt", "AMAJ7ING", 290)
        self.assertEqual(evaluate(s, c)[0], "reject")
        c = cand(17, "Ngày Mai Người Ta Lấy Chồng (Vinahouse) - Thành Đạt", "dj", 296)
        self.assertEqual(evaluate(s, c)[0], "reject")

    def test_edit_and_named_mix_rejected(self):
        s = src("See Tình", ["Hoàng Thùy Linh"], 185)
        self.assertEqual(evaluate(s, cand(20, "Hoang Thuy Linh - SEE TINH (LARRIA EDIT)", "LARRIA", 182))[0], "reject")
        s = src("Waiting For You", ["MONO"], 265)
        self.assertEqual(evaluate(s, cand(21, "Waiting For You - Mono (Retro Mix)", "k", 268))[0], "reject")
        self.assertEqual(evaluate(s, cand(22, "MONO - Waiting For You (Radio Edit)", "MONO", 265))[0], "ok")

    def test_lofi_far_duration_rejected(self):
        s = src("Ngày Mai Người Ta Lấy Chồng", ["Thành Đạt"], 296)
        c = cand(23, "Ngày Mai Người Ta Lấy Chồng Lofi - Thành Đạt", "Sim", 341)
        self.assertEqual(evaluate(s, c)[0], "reject")

    def test_cover_named_other_coverer_rejected(self):
        s = src("Perfect (Cover by Boyce Avenue)", ["Boyce Avenue"], 258)
        c = cand(18, "Perfect Ed Sheeran - Drum Cover By Mina Makar (Boyce Avenue Acoustic Cover)", "Mina Makar", 258)
        self.assertEqual(evaluate(s, c)[0], "reject")

    def test_mv_rip_longer_goes_review(self):
        s = src("Lạc Trôi", ["Sơn Tùng M-TP"], 233)
        c = cand(19, "LẠC TRÔI - OFFICIAL MUSIC VIDEO - SƠN TÙNG M - TP", "Lê Nhẫn", 272)
        self.assertEqual(evaluate(s, c)[0], "review")


class Pick(unittest.TestCase):
    def test_prefers_ok_over_review(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        status, best, *_ = pick(s, [
            cand(1, "Shape of You", "random", 234),
            cand(2, "Shape of You (Remix)", "Ed Sheeran", 234),
            cand(3, "Ed Sheeran - Shape of You", "uploader", 236),
        ])
        self.assertEqual((status, best["id"]), ("ok", 3))

    def test_notfound(self):
        s = src("Shape of You", ["Ed Sheeran"], 234)
        self.assertEqual(pick(s, [cand(1, "Something Else", "x", 100)])[0], "notfound")

    def test_queries(self):
        self.assertEqual(queries(src("Shape of You", ["Ed Sheeran"], 1)), ["Ed Sheeran Shape of You", "Shape of You"])
        q = queries(src("Hãy Trao Cho Anh (Cover by Hương Ly)", ["Hương Ly"], 1))
        self.assertEqual(q[0], "Hãy Trao Cho Anh huong ly cover")


if __name__ == "__main__":
    unittest.main()
