// SoundCloud client (api-v2, the website's internal API). Every request runs in a soundcloud.com tab.
import { getCookie, runIn, scFetchInPage, scPageInfoInPage } from "./pages.js";
import { simplify } from "./sctrack.js";
import { sleep } from "./sleep.js";

export { simplify };

const API = "https://api-v2.soundcloud.com";

export class ScError extends Error {}

async function scrapeClientId() {
  const html = await (await fetch("https://soundcloud.com/")).text();
  const scripts = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  for (const url of scripts.reverse()) {
    const js = await (await fetch(url)).text();
    const m = js.match(/client_id\s*[:=]\s*"([a-zA-Z0-9]{32})"/) || js.match(/client_id=([a-zA-Z0-9]{32})/);
    if (m) return m[1];
  }
  throw new ScError("Could not find SoundCloud's client_id");
}

export class SoundCloud {
  /**
   * onBlocked({kind: 'captcha'|'login', url, message}) -> Promise: the UI shows a notice and
   * resolves when the user clicks "Continue" (after solving the captcha / signing in again).
   */
  constructor({ log = () => {}, onBlocked } = {}) {
    this.log = log;
    this.onBlocked = onBlocked || (async (b) => { throw new ScError(b.message); });
    this.last = 0;
    this.token = null;
    this.clientId = null;
    this.appVersion = null;
  }

  async init(force = false) {
    if (this.token && this.clientId && !force) return;
    this.token = await getCookie("https://soundcloud.com", "oauth_token");
    const info = (await runIn("sc", scPageInfoInPage)) || {};
    this.appVersion = info.appVersion;
    this.clientId = info.clientId || (force || !this.clientId ? await scrapeClientId() : this.clientId);
  }

  async throttle(interval) {
    const wait = this.last + interval * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
  }

  async request(method, path, { params = {}, body, interval = 0.8 } = {}) {
    await this.init();
    let backoff = 30;
    let refreshed = false;
    for (let attempt = 0; attempt < 15; attempt++) {
      if (!this.token) {
        await this.onBlocked({ kind: "login", message: "Not signed in to soundcloud.com (or the session expired). Sign in in the SoundCloud tab, then click Continue." });
        await this.init(true);
        continue;
      }
      await this.throttle(interval);
      const q = new URLSearchParams({ ...params, client_id: this.clientId, app_locale: "en" });
      if (this.appVersion) q.set("app_version", this.appVersion);
      const res = await runIn("sc", scFetchInPage, [{ method, url: `${API}${path}?${q}`, body }, this.token]);
      const status = res?.status ?? 0;
      if (status >= 200 && status < 300) return res.json;

      const text = res?.error || "";
      if (status === 0 || status === 429 || status >= 500) {
        const ra = Number(res?.retryAfter);
        const wait = ra > 0 ? ra : backoff;
        this.log(`SoundCloud returned ${status || "a network error"}, retrying in ${wait}s`);
        await sleep(wait * 1000);
        backoff = Math.min(backoff * 2, 900);
        continue;
      }
      if (status === 403 && /captcha-delivery|datadome/i.test(text)) {
        const url = (res.json && res.json.url) || (text.match(/https:\/\/[^"]*captcha-delivery[^"]*/) || [])[0];
        await this.onBlocked({ kind: "captcha", url, message: "SoundCloud wants a verification (captcha). Open the SoundCloud tab, reload it, solve the captcha if shown, then click Continue." });
        continue;
      }
      if (status === 401) {
        if (!refreshed) {
          refreshed = true;
          await this.init(true); // new cookie or new client_id
          continue;
        }
        await this.onBlocked({ kind: "login", message: "SoundCloud says you are signed out (401). Sign in again in the SoundCloud tab, then click Continue." });
        await this.init(true);
        refreshed = false;
        continue;
      }
      throw new ScError(`${method} ${path} → ${status}: ${text.slice(0, 200)}`);
    }
    throw new ScError(`${method} ${path}: out of retries`);
  }

  me() {
    return this.request("GET", "/me");
  }
  async searchTracks(q, limit = 20) {
    const data = await this.request("GET", "/search/tracks", { params: { q, limit, offset: 0 } });
    return (data?.collection || []).filter((t) => t.kind === "track").map(simplify);
  }
  resolve(url) {
    return this.request("GET", "/resolve", { params: { url } });
  }
  getPlaylist(id) {
    return this.request("GET", `/playlists/${id}`);
  }
  createPlaylist(title, trackIds, sharing = "private") {
    return this.request("POST", "/playlists", { body: { playlist: { title, sharing, tracks: trackIds } }, interval: 3 });
  }
  setPlaylistTracks(id, trackIds) {
    return this.request("PUT", `/playlists/${id}`, { body: { playlist: { tracks: trackIds } }, interval: 3 });
  }
  deletePlaylist(id) {
    return this.request("DELETE", `/playlists/${id}`, { interval: 3 });
  }
  like(userId, trackId, interval = 2) {
    return this.request("PUT", `/users/${userId}/track_likes/${trackId}`, { interval });
  }
  unlike(userId, trackId) {
    return this.request("DELETE", `/users/${userId}/track_likes/${trackId}`, { interval: 2 });
  }
}
