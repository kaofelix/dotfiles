// References: what the focused agent's session pointed at, in a drawer over the terminals. It finds the agent's session
// log (Claude Code, pi, Codex) from the process in the focused terminal, reads it as it grows, and lists the pull request
// and issue links the session mentions, other links, and files the agent edited or read. Links show as written; nothing
// is looked up. The layout floats it
// with a peek, so only the state icons show until it's hovered. Pure logic is in model.js.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { exec, hc, theme, focused, agents, nextCommand, layout, checking, home } from "herdr";
import { CHUNK, splitChunk, newAcc, ingestLine, view, linkParts, fileParts, appOf, pendingMeta, metaQuery, metaOf } from "./model.js";

const ICON = (n) => "mods/references/icons/" + n + ".svg";
const POLL_MS = 3000, LOCATE_MS = 15000;
const MAX_LINKS = 100, MAX_FILES = 200, MAX_ROUNDS = 40;

// Prints the session file of the agent with this pid (and cwd), or nothing.
const LOCATE = [
  'app="$1"; pid="$2"; cwd="$3"',
  'case "$app" in',
  'claude)',
  '  f="$HOME/.claude/sessions/$pid.json"; [ -r "$f" ] || exit 0',
  '  id=$(sed -n \'s/.*"sessionId": *"\\([^"]*\\)".*/\\1/p\' "$f" | head -n 1); [ -n "$id" ] || exit 0',
  '  ls -t "$HOME"/.claude/projects/*/"$id".jsonl 2>/dev/null | head -n 1 ;;',
  'pi)',
  '  f="$HOME/.pi/agent/herdr-sessions/$pid.json"',
  '  if [ -r "$f" ]; then sed -n \'s/.*"sessionFile": *"\\([^"]*\\)".*/\\1/p\' "$f" | head -n 1; exit 0; fi',
  '  slug="--$(printf %s "${cwd#/}" | tr / -)--"',
  '  ls -t "$HOME/.pi/agent/sessions/$slug"/*.jsonl 2>/dev/null | head -n 1 ;;',
  'codex)',
  '  for p in "$pid" $(pgrep -P "$pid" 2>/dev/null); do',
  '    s=$(lsof -p "$p" -Fn 2>/dev/null | sed -n \'s/^n\\(.*rollout-.*\\.jsonl\\)$/\\1/p\' | head -n 1)',
  '    [ -n "$s" ] && { echo "$s"; exit 0; }',
  '  done',
  '  for f in $(find "$HOME/.codex/sessions" -name "rollout-*.jsonl" -mtime -7 2>/dev/null | sort -r | head -n 200); do',
  '    h=$(head -c 6000 "$f")',
  '    case "$h" in *\'"subagent"\'*) continue ;; esac',
  '    case "$h" in *"\\"cwd\\":\\"$cwd\\""*) echo "$f"; exit 0 ;; esac',
  '  done ;;',
  'esac',
].join("\n");
const SIZE = 'wc -c < "$1"';
const READ = 'tail -c +"$1" "$2" | head -c "$3"';
const LINE_LEN = 'tail -c +"$1" "$2" | LC_ALL=C awk \'NR==1{print length($0)+1; exit}\'';
// gh often lives where the app's PATH doesn't look.
const GH = 'for d in "$HOME/.local/share/mise/shims" "$HOME/.asdf/shims" "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin; do [ -x "$d/gh" ] && PATH="$d:$PATH"; done; exec gh api graphql -f query="$1"';
const META_BATCH = 40, STUCK_MS = 120000;
const within = (cx, p, ms, what) => Promise.race([p, cx.sleep(ms).then(() => { throw new Error(what + " took over " + ms / 1000 + " s"); })]);

const sh = (script, args, on) => exec("sh", ["-c", script, "sh", ...args], { on: on ?? undefined, timeout: 60000 });

// It lives in the side panel's stack (`panel-body`, beside Files): it reads only while that shows it.
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = find(child, id); if (f) return f; }
  return null;
}
function shown() {
  const root = layout();
  return !find(root, "panel")?.hidden && find(root, "panel-body")?.active === "refs";
}

const machineOf = (address) => address.includes("/") ? address.slice(0, address.indexOf("/")) : null;

export default class References extends View {
  init(_props, cx) {
    this.target = null;
    this.sessions = new Map(); // address -> { app, machine, pid, cwd, path, offset, acc, located, error }
    this.meta = new Map(); // ref key -> { title, state, at } | { missing, at }
    this.inflight = new Map(); // address -> when its refresh started
    this.copied = null;
    this.scroll = ScrollHandle.new();
    this.rowCount = 0;
    localStorage.removeItem("debug");
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch { this.collapsed = new Set(); }
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "top") this.scroll.scroll_to_item(0);
        else if (c === "bottom") this.scroll.scroll_to_item(Math.max(0, this.rowCount - 1));
        else if (c === "reload" && this.target) { this.sessions.delete(this.target); this.tick(cx); }
        cx.notify();
      }
    });
    if (checking()) return;
    cx.timer.every(POLL_MS, (cx) => this.tick(cx));
  }

  // The focused terminal's agent; with a shell focused, the agent last shown in the same tab, else that tab's first.
  pick() {
    const f = focused();
    if (!f) return null;
    const list = agents().filter(a => appOf(a.app));
    return list.find(a => a.address === f.terminal)
      ?? list.find(a => a.address === this.target && a.tab === f.tab)
      ?? list.find(a => a.tab === f.tab) ?? null;
  }

  // Each poll works out the agent itself (not only when the panel renders), and each agent has its own work in flight,
  // so switching to another agent doesn't wait for the last one's read or lookup. Work stuck past STUCK_MS is let go.
  // From render (`rendering`), the new target needs no notify: that render already shows it, and GPUI forbids cx.notify() there.
  tick(cx, rendering = false) {
    if (checking() || !shown()) return;
    const a = this.pick(), address = a?.address ?? null;
    if (address !== this.target) { this.target = address; if (!rendering) cx.notify(); }
    if (!a) return;
    const since = this.inflight.get(address);
    if (since && Date.now() - since < STUCK_MS) return;
    this.inflight.set(address, Date.now());
    cx.spawn(async (cx) => {
      try { await this.refresh(a, cx); }
      catch (e) { console.warn("references: " + (e?.message ?? e)); }
      finally { this.inflight.delete(address); }
      cx.notify();
    });
  }

  async refresh(a, cx) {
    const app = appOf(a.app), machine = machineOf(a.address);
    let s = this.sessions.get(a.address);
    if (!s || s.app !== app || Date.now() - s.located > LOCATE_MS) {
      const g = await within(cx, hc(["get", a.address, "--json"]), 20000, "hc get");
      let t = null;
      try { t = JSON.parse(g.stdout); } catch { /* below */ }
      const pid = t?.foreground?.pid, cwd = t?.foreground?.cwd ?? t?.cwd ?? null;
      if (!pid) { this.sessions.set(a.address, { ...(s ?? {}), app, machine, located: Date.now(), error: "Can't see the agent's process" }); return; }
      const path = (await sh(LOCATE, [app, String(pid), cwd ?? ""], machine)).stdout.trim().split("\n")[0] || null;
      if (!s || s.path !== path || s.pid !== pid) s = { app, machine, pid, cwd, path, offset: 0, acc: newAcc() };
      Object.assign(s, { located: Date.now(), cwd, error: path ? null : "No session file found yet" });
      this.sessions.set(a.address, s);
    }
    if (!s.path) return;
    await this.read(s, cx);
    await this.fetchMeta(view(s.acc), cx);
  }

  // Titles and states for the GitHub refs shown, in one query per batch. On failure (no gh, offline) rows stay as they are
  // and it is tried again on the next recheck.
  async fetchMeta(v, cx) {
    const now = Date.now();
    const want = pendingMeta([...v.prs, ...v.issues], this.meta, now).slice(0, META_BATCH);
    const { query, plan } = metaQuery(want);
    if (!query) return;
    for (const r of want) if (!this.meta.has(r.key)) this.meta.set(r.key, { pending: true, at: now });
    const r = await exec("sh", ["-c", GH, "sh", query], { timeout: 30000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* below */ }
    const got = metaOf(json, plan, now);
    for (const [k, v2] of got) this.meta.set(k, v2);
    if (!got.size) {
      console.warn("references: gh: " + (r.stderr || "no answer").trim().split("\n")[0]);
      for (const p of plan) if (this.meta.get(p.key)?.pending) this.meta.set(p.key, { state: "open", at: now }); // asked again in RECHECK_MS
    }
    cx.notify();
  }

  // Reads what the session gained since last time, in pieces, so a 50 MB log fills in as it goes.
  async read(s, cx) {
    const size = Number((await sh(SIZE, [s.path], s.machine)).stdout.trim());
    if (!Number.isFinite(size)) return;
    if (size < s.offset) { s.offset = 0; s.acc = newAcc(); }
    for (let round = 0; s.offset < size && round < MAX_ROUNDS; round++) {
      s.loading = true;
      const r = await sh(READ, [String(s.offset + 1), s.path, String(CHUNK)], s.machine);
      const { lines, bytes, giant } = splitChunk(r.stdout, CHUNK);
      for (const line of lines) ingestLine(s.acc, s.app, line);
      if (bytes) s.offset += bytes;
      else if (giant) {
        const n = Number((await sh(LINE_LEN, [String(s.offset + 1), s.path], s.machine)).stdout.trim());
        if (!n) break;
        s.offset += n;
      } else break; // the last line is still being written
      cx.notify();
    }
    s.loading = false;
  }

  stateLook(kind, state, t) {
    if (kind === "pr") return ({ open: ["pr-open", t.ansi2], draft: ["pr-draft", t.dim], merged: ["pr-merged", t.ansi5], closed: ["pr-closed", t.ansi1] })[state] ?? ["pr-open", t.muted];
    return ({ open: ["issue-open", t.ansi2], completed: ["issue-closed", t.ansi5], not_planned: ["issue-skip", t.dim], duplicate: ["issue-skip", t.dim] })[state] ?? ["issue-open", t.muted];
  }

  toggle(id, cx) {
    if (this.collapsed.has(id)) this.collapsed.delete(id); else this.collapsed.add(id);
    localStorage.setItem("collapsed", JSON.stringify([...this.collapsed]));
    cx.notify();
  }

  render(cx) {
    const a = this.pick();
    const t = theme();
    if ((a?.address ?? null) !== this.target) this.tick(cx, true);
    // Like the Files and GitHub panels: a bordered column under a one-line header.
    const head = (detail, tip) => h_flex().id("refs-head").h(31).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().text_size(13).child("References"))
      .child(div().id("refs-detail").flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(detail)
        .when(Boolean(tip), (e) => e.tooltip(tip)));
    const frame = (detail, tip, ...children) => v_flex().id("references").size_full().min_h(0).overflow_hidden().bg(t.background)
      .border_l(1).border_color(t.border).text_color(t.foreground).text_size(12).child(head(detail, tip)).children(children);
    if (!a) return frame("", null, div().p(14).text_color(t.dim).child("No agent in this tab. Focus a pane running Claude Code, pi or Codex."));
    const s = this.sessions.get(a.address);
    const v = s?.acc ? view(s.acc) : null;
    const cwd = s?.acc?.cwd ?? s?.cwd ?? null;

    const row = (id, main, icon, color, opts = {}) => {
      let el = h_flex().id(id).w_full().flex_none().gap(8).px(10).py(3).items_center()
        .child(div().flex_1().min_w(0).child(main))
        .child(svg(icon).size(14).flex_none().text_color(color));
      if (opts.tooltip) el = el.tooltip(opts.tooltip);
      if (opts.click) el = el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click(opts.click);
      if (opts.drag) el = el.drag_paths(opts.drag.paths, { on: opts.drag.on });
      return el;
    };
    const lines = (top, bottom, topColor = t.foreground) => v_flex().min_w(0)
      .child(div().truncate().text_color(topColor).child(top))
      .when(Boolean(bottom), (e) => e.child(div().truncate().text_xs().text_color(t.dim).child(bottom)));
    // A section's header: its icon, name and count, and a chevron that folds it. Sections after the first get room above.
    let sections = 0;
    const section = (id, label, n, children, icon) => {
      const open = !this.collapsed.has(id);
      const title = h_flex().gap(6).items_center()
        .child(svg(ICON(icon)).size(13).flex_none().text_color(t.muted))
        .child(div().font_medium().text_color(t.muted).child(label))
        .child(div().text_xs().text_color(t.dim).child(String(n)));
      const header = row("sec-" + id, title, ICON(open ? "chevron-down" : "chevron-right"), t.dim, { click: (_e, cx) => this.toggle(id, cx) })
        .py(5).mt(sections++ ? 12 : 2);
      // Items start under the section's name, past its icon (row padding 10 + icon 13 + gap 6), so they read as its children.
      return [header, ...(open ? children.map((c) => c.pl(29)) : [])];
    };

    const body = [];
    if (!v) body.push(row("note", div().text_color(t.dim).child(s?.error ?? "Looking for the session…"), ICON("link"), t.dim));
    else {
      if (s?.error) body.push(row("note", div().text_color(t.dim).child(s.error), ICON("link"), t.dim));
      const ref = (r) => {
        const mark = r.forge === "gitlab" && r.kind === "pr" ? "!" : "#";
        const meta = this.meta.get(r.key), num = mark + r.number, where = r.repo + (r.forge === "github" ? "" : " · " + r.host);
        const [icon, color] = this.stateLook(r.kind, meta?.state, t);
        // The number leads the title on one line so the two read together; the state shows only as the icon.
        const main = v_flex().min_w(0)
          .child(h_flex().min_w(0).gap(6)
            .child(div().flex_none().text_color(t.dim).child(meta?.title ? num : where + num))
            .when(Boolean(meta?.title), (e) => e.child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(meta.title))))
          .when(Boolean(meta?.title), (e) => e.child(div().truncate().text_xs().text_color(t.dim).child(where)));
        return row("ref-" + r.key, main, ICON(icon), color,
          { tooltip: (meta?.title ? meta.title + "\n" : "") + r.url, click: (_e, cx) => cx.open_url(r.url) });
      };
      if (v.prs.length) body.push(section("prs", "Pull requests", v.prs.length, v.prs.map(ref), "pr-open"));
      if (v.issues.length) body.push(section("issues", "Issues", v.issues.length, v.issues.map(ref), "issue-open"));
      if (v.links.length) body.push(section("links", "Links", v.links.length, v.links.slice(0, MAX_LINKS).map((l, i) => {
        const { host, rest } = linkParts(l.url);
        return row("link-" + i, h_flex().min_w(0).child(div().flex_none().text_color(t.foreground).child(host)).child(div().truncate().text_color(t.dim).child(rest)),
          ICON("link"), t.muted, { tooltip: l.url, click: (_e, cx) => cx.open_url(l.url) });
      }), "link"));
      const files = [...v.edited.map(f => ({ ...f, op: "edit" })), ...v.read.map(f => ({ ...f, op: "read" }))];
      if (files.length) {
        const shown = files.slice(0, MAX_FILES).map((f) => {
          const { name, dir } = fileParts(f.path, cwd, s?.machine ? null : home());
          const full = f.path.startsWith("~") && !s?.machine ? home() + f.path.slice(1) : f.path;
          const copied = this.copied === f.path;
          return row("file-" + f.path, lines(name, copied ? "copied path" : dir || null, f.op === "edit" ? t.foreground : t.muted),
            ICON(f.op === "edit" ? "edit" : "file"), f.op === "edit" ? t.ansi3 : t.dim,
            { tooltip: full + (f.op === "edit" ? " (edited)" : " (read)") + " · click copies, drag into a terminal", drag: { paths: [full], on: s?.machine ?? null },
              click: (_e, cx) => { cx.write_to_clipboard(full); this.copied = f.path; cx.notify(); } });
        });
        if (files.length > MAX_FILES) shown.push(row("files-more", div().text_color(t.dim).child("+" + (files.length - MAX_FILES) + " more"), ICON("file"), t.dim));
        body.push(section("files", "Files · " + v.edited.length + " edited", files.length, shown, "file"));
      }
      if (!body.length) body.push(row("empty", div().text_color(t.dim).child("Nothing yet"), ICON("link"), t.dim));
    }
    const flat = body.flat();
    this.rowCount = flat.length;
    const detail = [a.program?.name ?? a.app, a.tab_name || null, s?.loading ? "reading…" : null].filter(Boolean).join(" · ");
    return frame(detail, s?.path ?? null, v_flex().id("refs-list").flex_1().min_h(0).w_full().py(4).overflow_y_scrollbar().track_scroll(this.scroll).children(flat));
  }
}
