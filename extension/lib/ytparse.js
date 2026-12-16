// Parse YouTube Music's internal JSON (youtubei/v1/browse).
// Does not follow a fixed path: walks the whole tree looking for renderer types,
// because YouTube often moves layouts around but rarely renames renderers.

export function* walk(node, key = null) {
  const stack = [[node, key]];
  while (stack.length) {
    const [n, k] = stack.pop();
    if (!n || typeof n !== "object") continue;
    yield [n, k];
    const entries = Array.isArray(n) ? n.map((v, i) => [i, v]) : Object.entries(n);
    for (let i = entries.length - 1; i >= 0; i--) stack.push([entries[i][1], entries[i][0]]);
  }
}

export function findAll(node, rendererName) {
  const out = [];
  for (const [n] of walk(node)) if (n && !Array.isArray(n) && n[rendererName]) out.push(n[rendererName]);
  return out;
}

const runsText = (t) => (t ? t.simpleText ?? (t.runs || []).map((r) => r.text).join("") : "");

export function parseDuration(s) {
  if (!s || !/^\d+(:\d+){0,2}$/.test(s.trim())) return null;
  return s
    .trim()
    .split(":")
    .reduce((acc, p) => acc * 60 + Number(p), 0);
}

// Paging token: new style (continuationCommand) or old style (nextContinuationData).
export function findContinuation(node) {
  for (const [n] of walk(node)) {
    if (Array.isArray(n)) continue;
    const cmd = n.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (cmd) return { kind: "command", token: cmd };
    const old = n.nextContinuationData?.continuation;
    if (old) return { kind: "ctoken", token: old };
  }
  return null;
}

function firstValue(node, key) {
  for (const [n] of walk(node)) if (!Array.isArray(n) && n[key] !== undefined) return n[key];
  return undefined;
}

// --- library: browseId FEmusic_liked_playlists ---
export function parseLibrary(resp) {
  const playlists = [];
  for (const item of findAll(resp, "musicTwoRowItemRenderer")) {
    const browseId = item.navigationEndpoint?.browseEndpoint?.browseId || "";
    if (!browseId.startsWith("VL")) continue; // skip "New playlist", albums, artists
    const sub = runsText(item.subtitle);
    const m = sub.replace(/[.,  ]/g, "").match(/(\d+)\s*(songs?|bài|tracks?|videos?)/i);
    playlists.push({ id: browseId.slice(2), title: runsText(item.title), count: m ? Number(m[1]) : null });
  }
  return { playlists, continuation: findContinuation(resp) };
}

// --- one track row ---
export function parseTrack(r) {
  const cols = (r.flexColumns || []).map((c) => c.musicResponsiveListItemFlexColumnRenderer?.text || {});
  const title = runsText(cols[0]);
  if (!title) return null;

  const runs = cols[1]?.runs || [];
  const cut = runs.findIndex((x) => /•/.test(x.text));
  const seg = cut >= 0 ? runs.slice(0, cut) : runs;
  let artists = seg
    .filter((x) => {
      const pt = x.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
        ?.browseEndpointContextMusicConfig?.pageType;
      return pt ? /ARTIST|USER_CHANNEL/.test(pt) : false;
    })
    .map((x) => x.text.trim());
  if (!artists.length) {
    // no artist links: take the text before "•" and split on comma / &
    artists = seg
      .map((x) => x.text)
      .join("")
      .split(/\s*(?:,|&)\s*/)
      .map((s) => s.trim())
      .filter((s) => s && !/^\d[\d.,]*\s*[KMB]?\s*(views|lượt xem)/i.test(s));
  }

  let album = null;
  for (const c of cols.slice(2)) {
    const run = (c.runs || [])[0];
    const pt = run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
      ?.browseEndpointContextMusicConfig?.pageType;
    if (pt === "MUSIC_PAGE_TYPE_ALBUM") album = run.text;
  }

  const fixed = (r.fixedColumns || [])[0]?.musicResponsiveListItemFixedColumnRenderer?.text;
  const videoId = r.playlistItemData?.videoId || firstValue(r, "watchEndpoint")?.videoId || null;
  return {
    videoId,
    title,
    artists,
    album,
    duration: parseDuration(runsText(fixed)),
    videoType: firstValue(r, "musicVideoType") || null,
    available: r.musicItemRendererDisplayPolicy !== "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT",
  };
}

function headerInfo(resp) {
  for (const [n, k] of walk(resp)) {
    if (typeof k === "string" && /HeaderRenderer$/.test(k) && n.title) {
      const text = [n.secondSubtitle, n.subtitle].map(runsText).join(" ").replace(/[.,  ]/g, "");
      const m = text.match(/(\d+)\s*(songs?|bài|tracks?|videos?)/i);
      return { title: runsText(n.title), count: m ? Number(m[1]) : null };
    }
  }
  return { title: null, count: null };
}

// --- first page of a playlist: browseId VL<id> ---
export function parsePlaylistPage(resp) {
  // Only tracks in the playlist's main shelf, not the "Suggestions" below it.
  const shelf = findAll(resp, "musicPlaylistShelfRenderer")[0] || findAll(resp, "musicShelfRenderer")[0] || resp;
  const tracks = findAll(shelf, "musicResponsiveListItemRenderer").map(parseTrack).filter(Boolean);
  return { ...headerInfo(resp), tracks, continuation: findContinuation(shelf) };
}

// --- following pages ---
export function parseContinuationPage(resp) {
  const container =
    resp.onResponseReceivedActions || resp.continuationContents || resp.onResponseReceivedEndpoints || resp;
  const tracks = findAll(container, "musicResponsiveListItemRenderer").map(parseTrack).filter(Boolean);
  return { tracks, continuation: findContinuation(container) };
}

export function trackKey(t) {
  return t.videoId || `noid:${t.artists.join(" & ").toLowerCase()}|${t.title.toLowerCase()}`;
}

// Accept a playlist link or ID: music.youtube.com/playlist?list=..., youtube.com/watch?..&list=..
export function parsePlaylistRef(ref) {
  ref = (ref || "").trim();
  let id = ref;
  const m = ref.match(/[?&]list=([^&#]+)/);
  if (m) id = decodeURIComponent(m[1]);
  if (id.startsWith("VL")) id = id.slice(2);
  if (!/^[A-Za-z0-9_-]{2,}$/.test(id)) throw new Error(`Cannot read a playlist ID from "${ref}"`);
  if (id.startsWith("RD")) throw new Error("This is an auto-generated Mix/Radio (list=RD…), not one of your playlists");
  return id;
}
