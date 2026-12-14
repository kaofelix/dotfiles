// What every GitHub pane shares on disk: results, opened items, milestones and prefs (see the README).
import { appHome, checking } from "herdr";
import { readFile, writeFile, readdir, mkdir, unlink } from "fs/promises";
import { isLoaded, json, serialize } from "./model.js";
import { AVATAR_DIR } from "./avatars.js";

// Results, opened items and prefs are kept in files every pane shares (localStorage is per pane, so a new pane would start
// empty): it opens with what was shown last and refreshes behind it.
const KEEP_RESULTS = 8, KEEP_DETAILS = 40;
const cacheDir = () => appHome() + "/cache/github";
const resultFile = (key) => cacheDir() + "/result-" + encodeURIComponent(key) + ".json";
async function readJson(path) { try { return json(await readFile(path, "utf8")); } catch { return null; } }
// One write per file at a time, the latest winning, so a slow write never lands after a newer one.
const writing = new Map();
function writeJson(path, value) {
  if (checking()) return;
  const text = JSON.stringify(value), busy = writing.get(path);
  if (busy) { busy.next = text; return; }
  const job = { next: null };
  writing.set(path, job);
  (async () => {
    try { await mkdir(cacheDir(), { recursive: true }); } catch { /* exists */ }
    for (let t = text; t != null; t = job.next, job.next = null) {
      try { await writeFile(path, t); } catch (e) { console.warn("github: cache: " + (e?.message ?? e)); }
    }
    writing.delete(path);
  })();
}

export { cacheDir, readJson, writeJson };

// Methods of the pane (mixed into it): restoring and saving what it shows.
export const storeMethods = {
  async restore() {
    const [prefs, details, names, ms, optional] = await Promise.all([readJson(cacheDir() + "/prefs.json"), readJson(cacheDir() + "/details.json"), readdir(cacheDir()).catch(() => []), readJson(cacheDir() + "/milestones.json"), readJson(cacheDir() + "/optional.json")]);
    if (Array.isArray(optional)) this.optional = new Map(optional);
    for (const n of await readdir(appHome() + "/" + AVATAR_DIR).catch(() => [])) if (n.endsWith(".png")) this.avatarState.set("file:" + n, "ready");
    for (const [k, v] of ms?.lists ?? []) this.milestones.set(k, { ...v, loading: false, error: null });
    for (const [k, v] of ms?.items ?? []) this.msItems.set(k, { ...v, subs: v.subs ? new Map(v.subs) : null, loading: false, error: null });
    if (prefs) { Object.assign(this.prefs, prefs); this.collapsed = new Set(this.prefs.collapsed ?? []); }
    if (Array.isArray(details)) this.details = new Map(details);
    const files = names.filter(n => n.startsWith("result-") && n.endsWith(".json"));
    const saved = await Promise.all(files.map(n => readJson(cacheDir() + "/" + n)));
    for (const x of saved) if (x?.key && x.result) this.saved.set(x.key, x);
  },

  savePrefs() { writeJson(cacheDir() + "/prefs.json", { ...this.prefs, collapsed: [...this.collapsed] }); },

  persist(key) {
    const e = this.cache.get(key);
    if (!e || !isLoaded(e.result)) return;
    writeJson(resultFile(key), { key, at: e.at, result: serialize(e.result) });
    if (checking()) return;
    // The oldest scope/state files beyond the limit go.
    (async () => {
      const names = (await readdir(cacheDir()).catch(() => [])).filter(n => n.startsWith("result-") && n.endsWith(".json"));
      if (names.length <= KEEP_RESULTS) return;
      const dated = await Promise.all(names.map(async n => ({ n, at: (await readJson(cacheDir() + "/" + n))?.at ?? 0 })));
      for (const { n } of dated.sort((a, b) => b.at - a.at).slice(KEEP_RESULTS)) await unlink(cacheDir() + "/" + n).catch(() => {});
    })();
  },

  // Milestones and the open work of those opened, so the tab shows them at once next time; a refresh follows.
  persistMilestones() {
    const keep = (m) => [...m.entries()].filter(([, v]) => v.list || v.issues).slice(-30).map(([k, v]) => [k, { ...v, subs: v.subs ? [...v.subs.entries()] : undefined, loading: undefined, error: undefined }]);
    writeJson(cacheDir() + "/milestones.json", { lists: keep(this.milestones), items: keep(this.msItems) });
  },

  persistDetails() {
    const entries = [...this.details.entries()].filter(([, d]) => d.detail).slice(-KEEP_DETAILS);
    writeJson(cacheDir() + "/details.json", entries);
  },
};
