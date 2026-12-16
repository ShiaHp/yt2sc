// Đọc YouTube Music bằng phiên đăng nhập trong tab music.youtube.com.
import { getCookie, runIn, ytInnertubeInPage, ytStatusInPage } from "./pages.js";
import { parseContinuationPage, parseLibrary, parsePlaylistPage } from "./ytparse.js";

const MAX_PAGES = 200; // 200 trang x 100 bài: đủ cho playlist 20k bài

export class YtMusic {
  async status() {
    return (await runIn("yt", ytStatusInPage)) || { loggedIn: false };
  }

  async browse(body, query = "") {
    const sapisid =
      (await getCookie("https://music.youtube.com", "SAPISID")) ||
      (await getCookie("https://music.youtube.com", "__Secure-3PAPISID"));
    const res = await runIn("yt", ytInnertubeInPage, ["browse", body, query, sapisid]);
    if (!res || res.status !== 200) {
      throw new Error(`YouTube Music trả ${res?.status ?? "?"}: ${(res?.error || "").slice(0, 200)}`);
    }
    return res.json;
  }

  next(cont) {
    if (cont.kind === "command") return this.browse({ continuation: cont.token });
    const t = encodeURIComponent(cont.token);
    return this.browse({}, `&ctoken=${t}&continuation=${t}&type=next`);
  }

  async libraryPlaylists() {
    const st = await this.status();
    if (!st.loggedIn) throw new Error("Chưa đăng nhập music.youtube.com trong Chrome này");
    let page = parseLibrary(await this.browse({ browseId: "FEmusic_liked_playlists" }));
    const out = new Map(page.playlists.map((p) => [p.id, p]));
    const seen = new Set();
    for (let i = 0; page.continuation && i < 50 && !seen.has(page.continuation.token); i++) {
      seen.add(page.continuation.token);
      page = parseLibrary(await this.next(page.continuation));
      for (const p of page.playlists) if (!out.has(p.id)) out.set(p.id, p);
    }
    return [...out.values()];
  }

  async playlist(id, onProgress = () => {}) {
    const first = parsePlaylistPage(await this.browse({ browseId: `VL${id}` }));
    const tracks = [...first.tracks];
    onProgress(tracks.length, first.count);
    let cont = first.continuation;
    const seen = new Set();
    for (let i = 0; cont && i < MAX_PAGES && !seen.has(cont.token); i++) {
      seen.add(cont.token);
      const page = parseContinuationPage(await this.next(cont));
      if (!page.tracks.length) break;
      tracks.push(...page.tracks);
      onProgress(tracks.length, first.count);
      cont = page.continuation;
    }
    return { id, title: first.title || id, count: first.count, tracks };
  }
}
