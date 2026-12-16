# yt2sc: YouTube Music → SoundCloud (Chrome extension)

Move YouTube Music playlists to SoundCloud with no track limit, through a step-by-step UI with progress bars.

- **No tokens or cookies to copy**: the extension uses the YouTube Music and SoundCloud logins already in your Chrome.
- Reads **private** playlists and **Liked Music** too.
- Playlists with up to 500 tracks → a playlist with the same name on SoundCloud (private by default), in the same order.
- Playlists with more than 500 tracks (SoundCloud allows 500 per playlist) → each track is **liked**. You can change
  this per playlist.
- Progress is saved in the browser: pause, close the tab, reopen and continue. Running again never creates duplicate
  playlists or re-likes tracks.

## Screenshots

Taken with **demo data** (not a real account):

| 1. Pick playlists | 2. Match |
|---|---|
| ![Pick playlists](docs/1-playlists.png) | ![Match](docs/2-match.png) |
| **3. Review uncertain matches** | **4. Push to SoundCloud** |
| ![Review](docs/3-review.png) | ![Push](docs/4-push.png) |

## Matching rules

| On YouTube Music | Accepted on SoundCloud | Rejected |
|---|---|---|
| Original song | The official upload, or a reupload with the same title + artist + duration (±6 s) | covers, remix/edit/mix, nightcore, sped up, slowed, karaoke, instrumentals, nonstop mixes… |
| Cover | Only the cover by **the same performer** | The original, covers by other people |
| No good version | | Skipped (❌) |

Near misses (live/acoustic versions, music-video rips 15–45 s longer, unknown uploaders) go to ⚠️ **To review**:
listen and pick in the UI.

### Japanese music

- Japanese version words are recognised: 歌ってみた / カバー / 弾いてみた and `ver.<name>` (covers), inst / インスト /
  オフボーカル / カラオケ (instrumentals), TV size / TVサイズ (anime short versions), THE FIRST TAKE / ライブ (live),
  dubs and other-language versions, `+5%` speed changes.
- Full-width text and 「」『』 title quotes are normalised (`ドライフラワー／優里`, `YOASOBI「夜に駆ける」`, `ＫＩＮＧ`).
- Kana titles and names are also compared in romaji (`うっせぇわ` ↔ `Usseewa`). Kanji are not romanised.
- A leading `【other name】` on a SoundCloud title (`【Yugo Asuma】うっせぇわ`) usually means someone else's cover: it
  goes to review instead of being accepted.
- Many Japanese uploads on SoundCloud are covers that never say "cover". Tick **only auto-accept uploads by the
  artist** in step 2 to send every reupload to review; you then approve the right ones by ear.

Vietnamese titles are handled too (diacritics are folded for comparison, and version words such as "beat gốc" or
"tone nam/nữ" are recognised).

## Install (Chrome, Edge, Brave; macOS / Linux / Windows)

1. Get the code: `git clone https://github.com/ShiaHp/yt2sc.git` (or download the zip and unpack it).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `yt2sc/extension` folder.
4. Pin the yt2sc icon to the toolbar and click it to open the yt2sc page.

Be signed in to https://music.youtube.com and https://soundcloud.com in that Chrome. The extension opens both sites
as pinned tabs (if they are not open yet) and runs its requests there. **Keep those two pinned tabs open** while a
task runs.

## Use

1. **Playlists**: click *Load playlists from your library* (or paste any playlist link), tick the playlists you want,
   adjust the *Target* column, then click *Load tracks of selected playlists*.
2. **Match**: click *Start matching*. About 1–2 seconds per track (5,000 tracks ≈ 1.5–3 hours). Pause or stop at any
   time; click again to continue.
3. **Review**: go through ⚠️ / ❌ tracks: ▶ to listen, *Choose* another candidate, *Skip this track*, or paste a
   SoundCloud link you found yourself. Only ✅ and 👍 tracks are pushed.
4. **Push to SoundCloud**: click *Test first* (creates and deletes a private test playlist), then *Start pushing*.
   Likes are 2 seconds apart by default (5,000 tracks ≈ 3 hours).

If SoundCloud asks for a verification (captcha) or your session expires, the running task **pauses** and a yellow
notice appears: click *Open SoundCloud tab*, solve the captcha or sign in again, then click *Continue*.

For long runs, keep the yt2sc page in its own window. **Back up data** at the bottom of the page exports everything to
a `.json` file (use *Restore…* on another machine).

## Layout

```
extension/
  manifest.json, background.js   icon click → opens app.html
  app.html, app.css, app.js       the 4-step UI
  lib/match.js, lib/fuzz.js       matching rules, rapidfuzz-style string similarity
  lib/ytparse.js                  parses YouTube Music's internal JSON (youtubei/v1/browse)
  lib/yt.js, lib/sc.js            YouTube Music / SoundCloud clients
  lib/pages.js                    runs requests inside real music.youtube.com / soundcloud.com tabs
  lib/jobs.js                     the steps: load, match, review, push (pause / resume)
  lib/db.js                       state storage (IndexedDB)
test-js/                          tests (Node 18+, nothing to install): npm test
```

The earlier Python CLI is in the git history (commit `a117d2b`).

## Notes

- The extension uses the internal web APIs of YouTube Music and SoundCloud (there is no public API for this). If
  either site changes its structure, `lib/ytparse.js` or `lib/sc.js` may need an update.
- YouTube Music is only read. Changes happen only on SoundCloud, after you click *Start* and confirm.
