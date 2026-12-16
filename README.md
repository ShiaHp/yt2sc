# yt2sc: YouTube Music → SoundCloud (extension Chrome)

Chuyển playlist YouTube Music sang SoundCloud, không giới hạn số bài, có giao diện và thanh tiến độ.

- **Không cần copy token/cookie**: extension dùng luôn phiên đăng nhập YouTube Music và SoundCloud trong Chrome của bạn.
- Đọc được cả playlist **Riêng tư** và **Liked Music**.
- Playlist ≤ 500 bài → tạo playlist (mặc định riêng tư) cùng tên trên SoundCloud, giữ thứ tự.
- Playlist > 500 bài (SoundCloud chỉ cho 500 bài/playlist) → **Like** từng bài. Đổi được cho từng playlist.
- Tiến độ lưu trong trình duyệt: tạm dừng, đóng tab, mở lại vẫn chạy tiếp; chạy lại không tạo trùng, không like lại.

## Giao diện

Ảnh chụp với **dữ liệu demo** (không phải tài khoản thật):

| 1. Chọn playlist | 2. Tìm bài |
|---|---|
| ![Chọn playlist](docs/1-playlist.png) | ![Tìm bài](docs/2-tim-bai.png) |
| **3. Duyệt bài nghi ngờ** | **4. Đẩy lên SoundCloud** |
| ![Duyệt](docs/3-duyet.png) | ![Đẩy lên](docs/4-day-len.png) |

## Quy tắc khớp bài

| Trên YT Music | Nhận trên SoundCloud | Bỏ |
|---|---|---|
| Bài gốc | Bản chính thức, hoặc reupload đúng tên bài + ca sĩ + thời lượng (±6s) | cover, remix/edit/mix, nightcore, sped up, slowed, karaoke, beat, nonstop… |
| Cover | Chỉ bản của **đúng người cover đó** | Bản gốc, cover của người khác |
| Không có bản phù hợp | | Bỏ qua (❌) |

Bài gần đúng (bản live/acoustic, MV dài hơn 15–45s, người đăng lạ) để ⚠️ **Cần duyệt**: bạn nghe thử và chọn trong UI.

## Cài đặt (Chrome, Edge, Brave; Mac / Linux / Windows)

1. Tải code: `git clone https://github.com/ShiaHp/yt2sc.git` (hoặc tải zip rồi giải nén).
2. Mở `chrome://extensions`, bật **Developer mode** (góc phải trên).
3. Bấm **Load unpacked** → chọn thư mục `yt2sc/extension`.
4. Ghim icon yt2sc lên thanh công cụ, bấm vào để mở trang yt2sc.

Đăng nhập sẵn https://music.youtube.com và https://soundcloud.com trong Chrome đó. Extension sẽ tự mở hai trang này thành
tab ghim (nếu chưa mở) và chạy request trong đó. **Đừng đóng hai tab ghim này** khi đang chạy.

## Dùng

1. **Playlist**: bấm *Tải danh sách playlist từ thư viện* (hoặc dán link playlist bất kỳ), chọn playlist, chỉnh cột *Đích*,
   rồi bấm *Tải bài của các playlist đã chọn*.
2. **Tìm bài**: bấm *Bắt đầu tìm*. Khoảng 1–2 giây/bài (5.000 bài ≈ 1,5–3 giờ). Có tạm dừng / dừng; bấm lại để làm tiếp.
3. **Duyệt**: xem các bài ⚠️ / ❌: bấm ▶ nghe thử, *Chọn* ứng viên khác, *Bỏ bài này*, hoặc dán link SoundCloud bạn tự tìm.
   Chỉ bài ✅ và 👍 được đẩy lên.
4. **Đẩy lên SoundCloud**: bấm *Kiểm tra trước* (tạo rồi xoá 1 playlist riêng tư để chắc mọi thứ chạy), rồi *Bắt đầu*.
   Like mặc định cách nhau 2 giây (5.000 bài ≈ 3 giờ).

Nếu SoundCloud đòi xác minh (captcha) hoặc hết phiên đăng nhập, việc đang chạy **tạm dừng** và hiện thông báo vàng:
bấm *Mở tab SoundCloud*, làm captcha / đăng nhập lại, rồi bấm *Tiếp tục*.

Nên để trang yt2sc ở một cửa sổ riêng trong lúc chạy lâu. Nút **Sao lưu** ở cuối trang xuất toàn bộ dữ liệu ra file
`.json` (chuyển sang máy khác thì *Khôi phục*).

## Cấu trúc

```
extension/
  manifest.json, background.js   bấm icon → mở app.html
  app.html, app.css, app.js       giao diện 4 bước
  lib/match.js, lib/fuzz.js       quy tắc khớp bài (port từ bản Python), so khớp chuỗi kiểu rapidfuzz
  lib/ytparse.js                  đọc JSON nội bộ của YouTube Music (youtubei/v1/browse)
  lib/yt.js, lib/sc.js            client YT Music / SoundCloud
  lib/pages.js                    chạy request trong tab music.youtube.com / soundcloud.com thật
  lib/jobs.js                     các bước: tải, tìm, duyệt, đẩy lên (tạm dừng / chạy tiếp)
  lib/db.js                       lưu trạng thái (IndexedDB)
test-js/                          test (Node 18+, không cần cài gì): npm test
```

Bản CLI Python cũ nằm trong lịch sử git (commit `a117d2b`).

## Lưu ý

- Extension dùng API nội bộ của web YouTube Music và SoundCloud (không có API công khai cho việc này). Nếu hai trang đổi
  cấu trúc, có thể phải cập nhật `lib/ytparse.js` / `lib/sc.js`.
- Chỉ đọc YouTube Music; mọi thay đổi chỉ xảy ra trên SoundCloud, sau khi bạn bấm *Bắt đầu* và xác nhận.
