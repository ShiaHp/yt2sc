// State lives in the extension's IndexedDB: close the tab or restart, then pick up where you left off.
const DB_NAME = "yt2sc";
const STORES = { playlists: "id", tracks: "pid", matches: "key", likes: "scId", kv: "k" };

let dbp = null;
function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(STORES)) {
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
  });
}

export const put = (store, value) => tx(store, "readwrite", (s) => s.put(value));
export const putMany = (store, values) => tx(store, "readwrite", (s) => values.forEach((v) => s.put(v)));
export const getAll = (store) => tx(store, "readonly", (s) => s.getAll());
export const clear = (store) => tx(store, "readwrite", (s) => s.clear());

/** Load the whole state into memory (5k tracks is only a few MB). */
export async function loadState() {
  const [playlists, tracks, matches, likes, kv] = await Promise.all(Object.keys(STORES).map(getAll));
  return {
    playlists: new Map(playlists.map((p) => [p.id, p])),
    tracks: new Map(tracks.map((t) => [t.pid, t.list])),
    matches: new Map(matches.map((m) => [m.key, m])),
    likes: new Set(likes.map((l) => l.scId)),
    settings: Object.fromEntries(kv.map((x) => [x.k, x.v])),
  };
}

export const savePlaylist = (p) => put("playlists", p);
export const saveTracks = (pid, list) => put("tracks", { pid, list });
export const saveMatch = (m) => put("matches", m);
export const saveLike = (scId) => put("likes", { scId, at: new Date().toISOString() });
export const saveSetting = (k, v) => put("kv", { k, v });

export async function exportAll() {
  const out = {};
  for (const s of Object.keys(STORES)) out[s] = await getAll(s);
  return { app: "yt2sc", version: 1, exportedAt: new Date().toISOString(), ...out };
}

export async function importAll(data) {
  if (data?.app !== "yt2sc") throw new Error("This file is not a yt2sc backup");
  for (const s of Object.keys(STORES)) {
    await clear(s);
    await putMany(s, data[s] || []);
  }
}

export async function wipe() {
  for (const s of Object.keys(STORES)) await clear(s);
}
export const deleteMatch = (key) => tx("matches", "readwrite", (s) => s.delete(key));
