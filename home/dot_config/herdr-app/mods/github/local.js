// Where pull requests are open on this machine: local clones and the terminal panes on their branches.
import { exec, openOverlay, checking, panes, spaces, run } from "herdr";
import { repoFromRemotes, workPlaces } from "./model.js";

// Methods of the pane (mixed into it).
export const localMethods = {
  // Local clones, for "Review diff": each open terminal folder's git root and GitHub remote (upstream before origin).
  // Folders are asked once; a clone in the shown space wins over one elsewhere.
  scanCheckouts(cx) {
    const sp = spaces(), shownSpace = sp.find(x => x.active)?.id, todo = [];
    for (const p of panes()) {
      if (!p.cwd) continue;
      const space = sp.find(x => x.tabs?.some(t => t.id === p.tab));
      const on = space?.machine ?? null, key = (on ?? "") + "|" + p.cwd;
      if (this.probed.has(key)) continue;
      this.probed.add(key); todo.push({ cwd: p.cwd, on, here: space?.id === shownSpace });
    }
    if (!todo.length || checking()) return;
    cx.spawn(async (cx) => {
      for (const { cwd, on, here } of todo.slice(0, 40)) {
        const [root, remotes] = await Promise.all([
          exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { on, timeout: 5000 }).catch(() => null),
          exec("git", ["-C", cwd, "remote", "-v"], { on, timeout: 5000 }).catch(() => null)]);
        if (root?.code !== 0 || remotes?.code !== 0) continue;
        const repo = repoFromRemotes(remotes.stdout.split("\n").filter(l => l.includes("(fetch)")));
        if (repo) this.folderRepos.set((on ?? "") + "|" + cwd, repo);
        if (repo && (here || !this.checkouts.has(repo))) this.checkouts.set(repo, { root: root.stdout.trim(), on });
      }
      cx.notify();
    });
  },

  // Every terminal pane with a folder on a known repository and branch, from Herdr's live panes (branches update as
  // they're switched) and the remotes scanned once per folder.
  places() {
    const sp = spaces(), out = [];
    for (const p of panes()) {
      if (!p.cwd || !p.branch || p.mod) continue;
      const space = sp.find(x => x.tabs?.some(t => t.id === p.tab)), tab = space?.tabs.find(t => t.id === p.tab);
      const repo = this.folderRepos.get((space?.machine ?? "") + "|" + p.cwd);
      if (!repo || !space) continue;
      out.push({ repo, branch: p.branch, pane: p.pane, tab: p.tab, space: space.id, spaceName: space.name, tabName: tab?.name ?? "", tabIndex: tab?.index ?? 0,
        status: p.status ?? "idle", focused: p.focused, active: space.active && Boolean(tab?.active), changedAt: tab?.changed_at ?? 0, machine: space.machine });
    }
    return out;
  },

  workPlaces(item) { return workPlaces(item, this.places()); },

  // Show that space and tab, and focus the pane there.
  jump(place) {
    run("space.select", { id: place.space });
    run("tab.select", { id: place.tab });
    run("pane.focus", { pane: place.panes?.[0] ?? place.pane });
  },

  placeLabel(p) { return p.spaceName + (p.tabName && p.tabName !== p.spaceName && !/^\d+$/.test(p.tabName) ? " · " + p.tabName : ""); },

  statusColor(status, t) { return { blocked: t.blocked, done: t.done, working: t.working }[status] ?? t.dim; },

  // A pull request with a local clone open in some terminal can be reviewed in the Changes dialog, as pr-picker does.
  canReview(item) { return item?.kind === "pr" && this.checkouts.has(item.repo); },

  review(item) {
    if (!this.canReview(item)) return;
    const c = this.checkouts.get(item.repo);
    openOverlay({ mod: "changes-panel", kind: "dialog", modal: true, width: 0.94, height: 0.92, props: { repo: c.root, machine: c.on, pr: item.number } });
  },
};
