// What has been read from Gmail, remembered in this browser (IndexedDB) so a second visit does not read it again.
// Nothing here leaves the device, and Disconnect wipes it. Every call fails soft: with no storage the app just reads from Google.
const NAME = 'trip-recap';
const KV = 'kv';
let opening;
function db() {
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(KV);
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return opening;
}
const run = async (mode, work, fallback) => {
  const d = await db();
  if (!d) return fallback;
  return new Promise((resolve) => {
    try {
      const tx = d.transaction(KV, mode);
      const out = work(tx.objectStore(KV));
      tx.oncomplete = () => resolve(out.value ?? fallback);
      tx.onerror = tx.onabort = () => resolve(fallback);
    } catch { resolve(fallback); }
  });
};

export const get = (key) => run('readonly', (s) => { const out = {}; s.get(key).onsuccess = (e) => { out.value = e.target.result; }; return out; }, undefined);
/** keys -> Map of the ones that are stored. */
export const getMany = (keys) => run('readonly', (s) => {
  const out = { value: new Map() };
  for (const k of keys) s.get(k).onsuccess = (e) => { if (e.target.result !== undefined) out.value.set(k, e.target.result); };
  return out;
}, new Map());
export const set = (key, value) => run('readwrite', (s) => { s.put(value, key); return {}; });
export const setMany = (entries) => run('readwrite', (s) => { for (const [k, v] of entries) s.put(v, k); return {}; });
let epoch = 0;
/** Wipes everything, and cuts off every handle given out before now. */
export const clear = () => { epoch++; return run('readwrite', (s) => { s.clear(); return {}; }); };
/**
 * Access for one signed-in spell. After clear(), a handle from before reads nothing and writes nothing,
 * so reading that was still in the air when the user disconnected cannot put mail back.
 */
export function handle() {
  const mine = epoch;
  const live = () => mine === epoch;
  return {
    get: async (key) => (live() ? get(key) : undefined),
    getMany: async (keys) => (live() ? getMany(keys) : new Map()),
    set: async (key, value) => { if (live()) await set(key, value); },
    setMany: async (entries) => { if (live()) await setMany(entries); },
  };
}
