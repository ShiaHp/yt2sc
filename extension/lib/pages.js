// Chạy request bên trong tab music.youtube.com / soundcloud.com thật (world MAIN),
// để dùng đúng phiên đăng nhập của trình duyệt và qua được lớp chống bot (DataDome).
// Các hàm *InPage bị chép nguyên văn vào trang: không được dùng biến bên ngoài.

const SITES = {
  yt: { match: "https://music.youtube.com/*", open: "https://music.youtube.com/library/playlists" },
  sc: { match: "https://soundcloud.com/*", open: "https://soundcloud.com/you/library" },
};
const tabIds = {};

async function waitLoaded(tabId, timeoutMs = 45000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === "complete") return t;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("tab tải quá lâu");
}

export async function ensureTab(site) {
  const def = SITES[site];
  if (tabIds[site]) {
    try {
      const t = await chrome.tabs.get(tabIds[site]);
      if (t.url?.startsWith(def.match.slice(0, -1)) && !t.discarded) return t.id;
    } catch {
      /* tab đã đóng */
    }
  }
  const found = await chrome.tabs.query({ url: def.match });
  let tab = found.find((t) => !t.discarded) || found[0];
  if (!tab) tab = await chrome.tabs.create({ url: def.open, active: false, pinned: true });
  else if (tab.discarded) await chrome.tabs.reload(tab.id);
  await waitLoaded(tab.id);
  await chrome.tabs.update(tab.id, { autoDiscardable: false });
  tabIds[site] = tab.id;
  return tab.id;
}

export async function runIn(site, func, args = []) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const tabId = await ensureTab(site);
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args });
      if (res?.result?.retry && attempt < 2) {
        await new Promise((r) => setTimeout(r, 2000)); // trang chưa sẵn sàng
        continue;
      }
      return res?.result;
    } catch (e) {
      delete tabIds[site]; // tab vừa bị đóng/chuyển trang: mở lại rồi thử tiếp
      if (attempt === 2) throw e;
    }
  }
}

export async function getCookie(url, name) {
  const c = await chrome.cookies.get({ url, name });
  return c ? c.value : null;
}

// ---------------------------------------------------------------- YouTube Music
export async function ytInnertubeInPage(endpoint, body, query, sapisid) {
  const yc = window.ytcfg;
  if (!yc || !yc.get || !yc.get("INNERTUBE_CONTEXT")) return { retry: true, error: "ytcfg chưa sẵn sàng" };
  const headers = {
    "Content-Type": "application/json",
    "X-Goog-AuthUser": String(yc.get("SESSION_INDEX") ?? 0),
    "X-Origin": location.origin,
    "X-Youtube-Client-Name": String(yc.get("INNERTUBE_CONTEXT_CLIENT_NAME") || 67),
    "X-Youtube-Client-Version": String(yc.get("INNERTUBE_CLIENT_VERSION") || ""),
  };
  const visitor = yc.get("VISITOR_DATA");
  if (visitor) headers["X-Goog-Visitor-Id"] = visitor;
  if (sapisid) {
    const ts = Math.floor(Date.now() / 1000);
    const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`${ts} ${sapisid} ${location.origin}`));
    const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    headers.Authorization = `SAPISIDHASH ${ts}_${hex}`;
  }
  const key = yc.get("INNERTUBE_API_KEY");
  const url = `/youtubei/v1/${endpoint}?prettyPrint=false${key ? `&key=${key}` : ""}${query || ""}`;
  try {
    const r = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ context: yc.get("INNERTUBE_CONTEXT"), ...body }),
    });
    const text = await r.text();
    return {
      status: r.status,
      loggedIn: !!yc.get("LOGGED_IN"),
      json: r.ok ? JSON.parse(text) : null,
      error: r.ok ? null : text.slice(0, 300),
    };
  } catch (e) {
    return { status: 0, error: String(e) };
  }
}

export async function ytStatusInPage() {
  const yc = window.ytcfg;
  if (!yc || !yc.get || !yc.get("INNERTUBE_CONTEXT")) return { retry: true };
  return { loggedIn: !!yc.get("LOGGED_IN") };
}

// ---------------------------------------------------------------- SoundCloud
export async function scFetchInPage(req, token) {
  const headers = { Accept: "application/json, text/javascript, */*; q=0.01" };
  if (token) headers.Authorization = `OAuth ${token}`;
  if (req.body) headers["Content-Type"] = "application/json";
  const go = (credentials) =>
    fetch(req.url, {
      method: req.method,
      headers,
      credentials,
      body: req.body ? JSON.stringify(req.body) : undefined,
    });
  let r;
  const mode = window.__yt2scCredentials || "include";
  try {
    r = await go(mode);
  } catch (e) {
    if (mode !== "include") return { status: 0, error: String(e) };
    try {
      r = await go("omit"); // server không cho gửi cookie qua CORS: thử không cookie
      window.__yt2scCredentials = "omit";
    } catch (e2) {
      return { status: 0, error: String(e2) };
    }
  }
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* không phải JSON */
  }
  return { status: r.status, json, error: r.ok ? null : text.slice(0, 500), retryAfter: r.headers.get("retry-after") };
}

export function scPageInfoInPage() {
  // client_id mà chính trang đang dùng (thấy trong các request đã gửi)
  for (const e of performance.getEntriesByType("resource")) {
    const m = e.name.match(/[?&]client_id=([A-Za-z0-9]{32})/);
    if (m) return { clientId: m[1], appVersion: window.__sc_version || null };
  }
  return { clientId: null, appVersion: window.__sc_version || null };
}
