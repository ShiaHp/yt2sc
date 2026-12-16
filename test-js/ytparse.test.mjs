import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseContinuationPage,
  parseDuration,
  parseLibrary,
  parsePlaylistPage,
  parsePlaylistRef,
  trackKey,
} from "../extension/lib/ytparse.js";

// Fixtures follow the youtubei/v1/browse structure (trimmed).
const pageType = (t) => ({
  browseEndpoint: {
    browseId: "x",
    browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: t } },
  },
});
const row = (vid, title, artistRuns, dur, album, videoType = "MUSIC_VIDEO_TYPE_ATV") => ({
  musicResponsiveListItemRenderer: {
    playlistItemData: { videoId: vid },
    overlay: {
      musicItemThumbnailOverlayRenderer: {
        content: {
          musicPlayButtonRenderer: {
            playNavigationEndpoint: {
              watchEndpoint: {
                videoId: vid,
                watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: videoType } },
              },
            },
          },
        },
      },
    },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: artistRuns } } },
      {
        musicResponsiveListItemFlexColumnRenderer: {
          text: album ? { runs: [{ text: album, navigationEndpoint: pageType("MUSIC_PAGE_TYPE_ALBUM") }] } : {},
        },
      },
    ],
    fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: { runs: [{ text: dur }] } } }],
  },
});
const artist = (name) => ({ text: name, navigationEndpoint: pageType("MUSIC_PAGE_TYPE_ARTIST") });

const firstPage = {
  header: {
    musicResponsiveHeaderRenderer: {
      title: { runs: [{ text: "Nhạc chill" }] },
      secondSubtitle: { runs: [{ text: "1.234 bài hát" }, { text: " • " }, { text: "5+ giờ" }] },
    },
  },
  contents: {
    twoColumnBrowseResultsRenderer: {
      secondaryContents: {
        sectionListRenderer: {
          contents: [
            {
              musicPlaylistShelfRenderer: {
                contents: [
                  row("v1", "Shape of You", [artist("Ed Sheeran")], "3:54", "÷"),
                  row("v2", "Lạc Trôi", [artist("Sơn Tùng M-TP"), { text: " & " }, artist("Triple D")], "3:53"),
                  row("v3", "Perfect (Jane Doe Cover)", [{ text: "Jane Doe Music" }, { text: " • " }, { text: "1,2 Tr lượt xem" }], "4:20", null, "MUSIC_VIDEO_TYPE_UGC"),
                  { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "TOKEN2" } } } },
                ],
              },
            },
          ],
          // "Suggestions" shelf below: must not be read
          continuations: [{ nextContinuationData: { continuation: "SUGGESTIONS" } }],
        },
      },
    },
  },
};

const nextPage = {
  onResponseReceivedActions: [
    {
      appendContinuationItemsAction: {
        continuationItems: [row("v4", "Blinding Lights", [artist("The Weeknd")], "3:20", "After Hours")],
      },
    },
  ],
};

test("first playlist page", () => {
  const p = parsePlaylistPage(firstPage);
  assert.equal(p.title, "Nhạc chill");
  assert.equal(p.count, 1234);
  assert.deepEqual(p.continuation, { kind: "command", token: "TOKEN2" });
  assert.equal(p.tracks.length, 3);
  assert.deepEqual(p.tracks[0], {
    videoId: "v1", title: "Shape of You", artists: ["Ed Sheeran"], album: "÷", duration: 234,
    videoType: "MUSIC_VIDEO_TYPE_ATV", available: true,
  });
  assert.deepEqual(p.tracks[1].artists, ["Sơn Tùng M-TP", "Triple D"]);
  assert.deepEqual(p.tracks[2].artists, ["Jane Doe Music"]); // view count dropped
  assert.equal(p.tracks[2].videoType, "MUSIC_VIDEO_TYPE_UGC");
});

test("next page, last page", () => {
  const p = parseContinuationPage(nextPage);
  assert.equal(p.tracks.length, 1);
  assert.equal(p.tracks[0].album, "After Hours");
  assert.equal(p.continuation, null);
  const old = parseContinuationPage({
    continuationContents: {
      musicPlaylistShelfContinuation: {
        contents: [row("v5", "X", [artist("Y")], "1:02:03")],
        continuations: [{ nextContinuationData: { continuation: "OLD" } }],
      },
    },
  });
  assert.equal(old.tracks[0].duration, 3723);
  assert.deepEqual(old.continuation, { kind: "ctoken", token: "OLD" });
});

test("library", () => {
  const two = (id, title, sub) => ({
    musicTwoRowItemRenderer: {
      title: { runs: [{ text: title }] },
      subtitle: { runs: [{ text: sub }] },
      navigationEndpoint: { browseEndpoint: { browseId: id } },
    },
  });
  const lib = parseLibrary({
    contents: { gridRenderer: { items: [two("FEmusic_new", "Playlist mới", ""), two("VLLM", "Liked Music", "Tự động tạo"), two("VLPLabc", "Chill", "Lucas • 412 bài hát"), two("MPREb_1", "Album", "")] } },
  });
  assert.deepEqual(lib.playlists, [
    { id: "LM", title: "Liked Music", count: null },
    { id: "PLabc", title: "Chill", count: 412 },
  ]);
});

test("playlist links", () => {
  assert.equal(parsePlaylistRef("https://music.youtube.com/playlist?list=PLabc_-1&si=x"), "PLabc_-1");
  assert.equal(parsePlaylistRef("https://www.youtube.com/watch?v=abc&list=PLx1"), "PLx1");
  assert.equal(parsePlaylistRef("VLPLx1"), "PLx1");
  assert.throws(() => parsePlaylistRef("https://music.youtube.com/playlist?list=RDRPUC3Fad9&playnext=1"), /Mix/);
  assert.throws(() => parsePlaylistRef("hello world"));
});

test("helpers", () => {
  assert.equal(parseDuration("3:05"), 185);
  assert.equal(parseDuration(""), null);
  assert.equal(trackKey({ videoId: null, title: "A", artists: ["B", "C"] }), "noid:b & c|a");
});
