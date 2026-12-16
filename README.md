# yt2sc: YouTube Music → SoundCloud

CLI chuyển playlist YouTube Music sang SoundCloud, không giới hạn số bài.

- Playlist ≤ 500 bài → tạo playlist riêng tư cùng tên trên SoundCloud (giữ thứ tự).
- Playlist > 500 bài (SoundCloud giới hạn 500/playlist) → **Like** từng bài.
- Mọi bước lưu trạng thái trong `~/.yt2sc/state.db`: Ctrl-C bất cứ lúc nào, chạy lại sẽ làm tiếp.

Quy tắc khớp bài:

| Trên YT Music | Nhận trên SoundCloud | Bỏ |
|---|---|---|
| Bài gốc | Bản chính thức, hoặc reupload có đúng tên bài + ca sĩ + thời lượng (±6s) | cover, remix/edit/mix, nightcore, sped up, slowed, karaoke, beat, nonstop… |
| Cover | Chỉ bản của **đúng người cover đó** | Bản gốc, cover của người khác |
| Không có bản phù hợp | — | Bỏ qua, ghi `notfound` |

Những bài gần đúng (bản live/acoustic, MV dài hơn 15–45s, người đăng lạ) được để `review` để bạn tự quyết.

## Cài đặt (Mac / Linux, Python ≥ 3.9)

```bash
cd ~/yt2sc
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

Mỗi lần mở terminal mới: `source ~/yt2sc/.venv/bin/activate`.

Nếu báo lỗi `CERTIFICATE_VERIFY_FAILED` khi tới music.youtube.com: mạng công ty đang chặn/kiểm tra HTTPS. Chạy ở mạng nhà hoặc 4G.

## 1. Đăng nhập SoundCloud

`yt2sc setup-sc`
1. Mở https://soundcloud.com (đã đăng nhập) → DevTools (F12) → **Application** (Firefox: **Storage**) → Cookies → `https://soundcloud.com`.
2. Copy giá trị cookie `oauth_token`, dán vào terminal (không hiện ký tự khi gõ).

Token lưu trong `~/.yt2sc/` với quyền chỉ chủ máy đọc được. Token có quyền như mật khẩu: đừng chia sẻ thư mục này.
Nếu sau này báo lỗi 401, đăng nhập lại SoundCloud trên web rồi chạy lại `setup-sc`.

## 2. Lấy danh sách bài từ YouTube Music

### Cách A: từ link playlist (không cần đăng nhập YouTube)

1. Trên YouTube Music, đổi từng playlist sang **Không công khai (Unlisted)**: mở playlist → ⋮ → Chỉnh sửa playlist → Quyền riêng tư.
2. Copy link playlist (Chia sẻ → Sao chép đường liên kết), dán vào một file, mỗi dòng một link:

   ```text
   # playlists.txt  (dòng bắt đầu bằng # là ghi chú)
   https://music.youtube.com/playlist?list=PLxxxxxxxxxxxx
   https://music.youtube.com/playlist?list=PLyyyyyyyyyyyy
   ```

3. Chạy:

   ```bash
   yt2sc export --file playlists.txt
   # hoặc vài link: yt2sc export --url "<link 1>" "<link 2>"
   ```

Xong bước match (hoặc cả import) thì đổi playlist về **Riêng tư** được. Nhớ đặt link trong dấu ngoặc kép vì link có `&`.
"Liked Music" không đặt Unlisted được: muốn chuyển nó thì dùng cách B.

### Cách B: cả thư viện (cần header trình duyệt)

`yt2sc setup-yt`: mở https://music.youtube.com (đã đăng nhập) → DevTools → **Network** → bấm Library → chọn request **POST** `/youtubei/v1/browse`
→ copy toàn bộ **Request Headers**, dán vào terminal, Enter, Ctrl-D. Sau đó:

```bash
yt2sc export          # tất cả playlist ("Liked Music" mặc định skip; thêm --include-liked nếu muốn)
```

### Chọn đích cho từng playlist

```bash
yt2sc playlists       # xem đích: ≤ 500 bài -> playlist, > 500 bài -> likes
yt2sc target 3 skip   # không chuyển playlist số 3
yt2sc target 5 likes  # đẩy playlist số 5 vào Likes thay vì tạo playlist
```

## 3. Tìm bài trên SoundCloud

```bash
yt2sc match --limit 30   # thử 30 bài trước, xem kết quả có hợp lý không
yt2sc match              # chạy hết (5k bài ≈ 1.5–3 giờ). Ctrl-C rồi chạy lại để làm tiếp
yt2sc status
```

Mỗi dòng in ra: ✅ khớp, ⚠️ cần duyệt, ❌ không tìm thấy.

## 4. Duyệt bài nghi ngờ (không bắt buộc)

```bash
yt2sc review-export review.csv     # các bài review + notfound
# mở bằng Excel / Numbers / Google Sheets, điền cột "decision":
#   ok       = nhận bài ở sc_url
#   skip     = bỏ
#   2 / 3    = chọn alt2 / alt3
#   https://soundcloud.com/...  = dùng đúng bài này
#   để trống = giữ nguyên
yt2sc review-import review.csv
```

Chỉ bài `ok` và bài bạn đã duyệt mới được đẩy lên SoundCloud; bài `review` không tự động thêm.

## 5. Đẩy lên SoundCloud

```bash
yt2sc selftest                 # tạo -> thêm bài -> xoá một playlist riêng tư để chắc API còn chạy
yt2sc import                   # dry-run: chỉ in ra sẽ làm gì
yt2sc import --go --playlist 1 # chạy thật với 1 playlist, mở SoundCloud kiểm tra
yt2sc import --go              # chạy hết (Likes: 2s/bài, ~5k bài ≈ 3 giờ)
```

Tuỳ chọn: `--public` (playlist công khai), `--only playlist|likes`, `--like-interval 3` (chậm hơn nếu bị chặn).
Chạy lại `import --go` không tạo trùng playlist và không like lại bài đã like.

## Lưu ý

- SoundCloud không có API công khai cho việc này; tool dùng API nội bộ mà web soundcloud.com đang dùng, với token của chính bạn. Nếu SoundCloud đổi API, `selftest` sẽ báo lỗi.
- Khi bị giới hạn tốc độ (HTTP 429) tool tự chờ rồi thử lại. Nếu bị chặn lâu, dừng và chạy tiếp hôm sau.
- Like được thực hiện theo thứ tự ngược để bài đầu playlist nằm trên cùng trong Likes.

## Test

```bash
python3 -m unittest discover -s tests -t .
```
