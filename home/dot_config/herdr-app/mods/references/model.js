// Pure references logic: turning an agent's session log (Claude Code, pi, Codex JSONL) into pull requests and issues
// (full URLs only, shown as they are: nothing is looked up), other links and files it read or edited. No herdr imports, so tests load it directly.

export const CHUNK = 4000000;

// Bytes of a string as UTF-8, to keep a byte offset into the session file while reading it in pieces.
export function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// The complete lines of a piece read at some offset, and how many bytes they took. A piece without any newline that
// filled the request is one line longer than the piece (`giant`): the caller skips it.
export function splitChunk(text, requested = CHUNK) {
  const end = text.lastIndexOf("\n");
  if (end < 0) return { lines: [], bytes: 0, giant: utf8Length(text) >= requested - 4 };
  const part = text.slice(0, end + 1);
  return { lines: part.slice(0, -1).split("\n"), bytes: utf8Length(part), giant: false };
}

const NOISE = /<(system-reminder|environment_context|user_instructions|app-context|permissions instructions|skill|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr)\b[^>]*>[\s\S]*?<\/\1>/g;
const clean = (s) => String(s ?? "").replace(NOISE, "");
const textOf = (content) => typeof content === "string" ? content : Array.isArray(content)
  ? content.map(c => typeof c === "string" ? c : typeof c?.text === "string" ? c.text : typeof c?.content === "string" ? c.content : "").join("\n") : "";

// Every string inside a tool's input, so URLs and paths aren't glued to JSON escapes.
export function stringsOf(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) stringsOf(x, out);
  return out;
}

// One session line as events: { type: "cwd", cwd } | { type: "text", text } (the conversation: what the person and the
// assistant wrote, outside tool calls and without injected context; the only place links are taken from) |
// { type: "tool", name, input } (for the files it read and edited). What tools printed is skipped.
export function eventsOf(app, o) {
  if (!o || typeof o !== "object") return [];
  if (app === "pi") return piEvents(o);
  if (app === "codex") return codexEvents(o);
  return claudeEvents(o);
}

function piEvents(o) {
  if (o.type === "session") return o.cwd ? [{ type: "cwd", cwd: o.cwd }] : [];
  if (o.type !== "message" || !o.message) return [];
  const m = o.message;
  if (m.role === "user") return [{ type: "text", text: clean(textOf(m.content)) }];
  if (m.role !== "assistant") return [];
  return (Array.isArray(m.content) ? m.content : [m.content]).flatMap(c =>
    typeof c === "string" ? [{ type: "text", text: c }]
      : c?.type === "text" ? [{ type: "text", text: String(c.text ?? "") }]
      : c?.type === "toolCall" ? [{ type: "tool", name: c.name, input: c.arguments ?? {} }] : []);
}

function claudeEvents(o) {
  if (o.type !== "user" && o.type !== "assistant") return [];
  const out = o.cwd ? [{ type: "cwd", cwd: o.cwd }] : [];
  if (o.isMeta) return out;
  const c = o.message?.content;
  if (typeof c === "string") { out.push({ type: "text", text: clean(c) }); return out; }
  // A user line holding tool_result blocks is tool output, not the person: only text blocks count.
  for (const b of Array.isArray(c) ? c : []) {
    if (b?.type === "text") out.push({ type: "text", text: clean(b.text) });
    else if (b?.type === "tool_use" && o.type === "assistant") out.push({ type: "tool", name: b.name, input: b.input ?? {} });
  }
  return out;
}

function codexEvents(o) {
  const p = o.payload;
  if (o.type === "session_meta" || o.type === "turn_context") return p?.cwd ? [{ type: "cwd", cwd: p.cwd }] : [];
  if (o.type !== "response_item" || !p) return [];
  if (p.type === "message") {
    if (p.role !== "user" && p.role !== "assistant") return [];
    const text = clean(textOf(p.content));
    // Codex sends the AGENTS.md files as a user message.
    return /^\s*# AGENTS\.md instructions/.test(text) ? [] : [{ type: "text", text }];
  }
  if (p.type === "function_call") {
    let input = p.arguments;
    try { input = JSON.parse(p.arguments); } catch { /* kept as text */ }
    return [{ type: "tool", name: p.name, input }];
  }
  if (p.type === "custom_tool_call") return [{ type: "tool", name: p.name, input: p.input ?? "" }];
  return [];
}

// XML namespaces and placeholder hosts are never something to open.
const JUNK = /^https?:\/\/(www\.w3\.org\/(1999|2000)\/|schemas\.|(www\.)?example\.(com|org)\b|[^\/]*\.(invalid|test)\b)/i;

// URLs, without the punctuation prose puts after them.
export function findUrls(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/https?:\/\/[^\s<>"'`\\\])}|^]+/g)) {
    let u = m[0];
    while (/[.,;:!?*_~]$/.test(u)) u = u.slice(0, -1);
    // A ( that opened inside the URL (Wikipedia) keeps its ).
    if (u.length > 10 && u.length < 400 && !/[$]|\{|%s/.test(u) && !JUNK.test(u)) out.push(u);
  }
  return out;
}

const lower = (s) => String(s ?? "").toLowerCase();
export const forgeOf = (host) => lower(host) === "github.com" ? "github" : "gitlab";
export const refKey = (host, repo, number) => lower(host) + "/" + lower(repo) + "#" + number;
export function refUrl(host, repo, number, kind) {
  if (forgeOf(host) === "github") return `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`;
  return `https://${host}/${repo}/-/${kind === "pr" ? "merge_requests" : "issues"}/${number}`;
}

// A pull request, merge request or issue URL (any of its sub-pages), or null.
export function refOfUrl(url) {
  let m = String(url).match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)/i);
  if (m) { const kind = m[2] === "pull" ? "pr" : "issue"; return { host: "github.com", repo: m[1], number: Number(m[3]), kind, url: refUrl("github.com", m[1], m[3], kind) }; }
  m = String(url).match(/^https?:\/\/([\w.-]+(?::\d+)?)\/([\w.-]+(?:\/[\w.-]+)+)\/-\/(merge_requests|issues)\/(\d+)/);
  if (m) { const kind = m[3] === "issues" ? "issue" : "pr"; return { host: m[1], repo: m[2], number: Number(m[4]), kind, url: refUrl(m[1], m[2], m[4], kind) }; }
  return null;
}

function joinPath(cwd, p) {
  const parts = [];
  for (const seg of ((p.startsWith("/") ? "" : (cwd ?? "") + "/") + p).split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop(); else parts.push(seg);
  }
  return "/" + parts.join("/");
}
export function normPath(p, cwd) {
  if (typeof p !== "string") return null;
  const s = p.trim();
  if (!s || s.length > 400 || /[*\n${}<>|]/.test(s) || /^[a-z]+:\/\//i.test(s)) return null;
  if (s.startsWith("~")) return s;
  if (!s.startsWith("/") && !cwd) return null;
  return joinPath(cwd, s);
}

// Files a tool call read or edited.
export function filesOfTool(name, input, cwd) {
  const n = lower(name), o = input && typeof input === "object" ? input : {}, out = [];
  const add = (p, op) => { const path = normPath(p, cwd); if (path) out.push({ path, op }); };
  if (n === "read" || n === "view") add(o.file_path ?? o.path, "read");
  else if (["edit", "write", "multiedit", "notebookedit", "str_replace_based_edit_tool"].includes(n)) add(o.file_path ?? o.path ?? o.notebook_path, "edit");
  const text = stringsOf(input).join("\n");
  if (n === "apply_patch" || text.includes("*** Begin Patch"))
    for (const m of text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) add(m[1].trim(), "edit");
  if (n === "typescript") {
    // Pit programs: workspace read/edit calls and batch entries with a literal path.
    for (const m of text.matchAll(/\b(read|edit|viewImage)\(\s*(["'`])([^"'`\n]+)\2/g)) add(m[3], m[1] === "edit" ? "edit" : "read");
    for (const m of text.matchAll(/kind:\s*["'](read|edit)["'][^}\n]*?file:\s*(["'`])([^"'`\n]+)\2/g)) add(m[3], m[1]);
  }
  return out;
}

export function newAcc() {
  return { cwd: null, seq: 0, links: new Map(), refs: new Map(), files: new Map() };
}

function addRef(acc, r, seq) {
  const key = refKey(r.host, r.repo, r.number), had = acc.refs.get(key);
  if (had) { had.count++; had.last = seq; return; }
  acc.refs.set(key, { key, host: lower(r.host), repo: r.repo, number: r.number, kind: r.kind, url: r.url, count: 1, last: seq });
}
function addLink(acc, url, seq) {
  const key = url.replace(/\/+$/, ""), had = acc.links.get(key);
  if (had) { had.count++; had.last = seq; return; }
  acc.links.set(key, { url, count: 1, last: seq });
}
function addFile(acc, { path, op }, seq) {
  const had = acc.files.get(path) ?? { path, read: 0, edit: 0, last: 0 };
  had[op]++; had.last = seq;
  acc.files.set(path, had);
}

function scanText(acc, text, seq) {
  if (!text) return;
  for (const url of findUrls(text)) { const r = refOfUrl(url); if (r) addRef(acc, r, seq); else addLink(acc, url, seq); }
}

export function apply(acc, ev) {
  if (ev.type === "cwd") { acc.cwd = ev.cwd; return; }
  const seq = ++acc.seq;
  if (ev.type === "text") { scanText(acc, ev.text, seq); return; }
  if (ev.type !== "tool") return;
  for (const f of filesOfTool(ev.name, ev.input, acc.cwd)) addFile(acc, f, seq);
}

// Lines that can't hold anything of interest, skipped before parsing (Claude's request logs run to megabytes).
const SKIP = ['{"type":"api-request', '{"type":"file-history-snapshot"', '{"type":"progress"', '{"type":"queue-operation"'];
export function ingestLine(acc, app, line) {
  if (!line || SKIP.some(p => line.startsWith(p))) return;
  let o;
  try { o = JSON.parse(line); } catch { return; }
  for (const ev of eventsOf(app, o)) apply(acc, ev);
}

// Titles and states: one GitHub GraphQL query (via gh) for a batch of pull requests and issues. A title is kept for the
// session; what's still open or a draft is asked again after RECHECK_MS, and nothing else is.
export const RECHECK_MS = 5 * 60 * 1000;

// GitHub refs to ask about now: never asked, or still open and last asked RECHECK_MS ago.
export function pendingMeta(refs, meta, now) {
  return refs.filter(r => forgeOf(r.host) === "github").filter(r => {
    const m = meta.get(r.key);
    return !m || (!m.missing && (m.state === "open" || m.state === "draft") && now - m.at >= RECHECK_MS);
  });
}

// One query for many refs: a repository alias per repository, a number alias per ref.
export function metaQuery(refs) {
  const repos = new Map();
  for (const r of refs) {
    const [owner, name] = r.repo.split("/");
    if (!/^[\w.-]+$/.test(owner ?? "") || !/^[\w.-]+$/.test(name ?? "")) continue;
    const k = lower(r.repo);
    if (!repos.has(k)) repos.set(k, { alias: "r" + repos.size, owner, name, refs: [] });
    repos.get(k).refs.push(r);
  }
  const plan = [], parts = [];
  for (const g of repos.values()) {
    const fields = g.refs.map((r, i) => {
      plan.push({ key: r.key, repo: g.alias, n: "n" + i });
      return `n${i}: issueOrPullRequest(number: ${r.number}) { __typename ... on PullRequest { title state isDraft } ... on Issue { title state stateReason } }`;
    });
    parts.push(`${g.alias}: repository(owner: "${g.owner}", name: "${g.name}") { ${fields.join(" ")} }`);
  }
  return { query: parts.length ? `query { ${parts.join(" ")} }` : null, plan };
}

function stateOf(node) {
  if (node.__typename === "PullRequest") return node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : node.isDraft ? "draft" : "open";
  if (node.state === "OPEN") return "open";
  return node.stateReason === "NOT_PLANNED" ? "not_planned" : node.stateReason === "DUPLICATE" ? "duplicate" : "completed";
}

// The query's answer (gh prints what it got even when some repositories fail) as key -> { title, state, at } or
// { missing, at } for what doesn't exist or isn't visible. Repositories missing from a failed answer stay unknown.
export function metaOf(json, plan, now) {
  const out = new Map(), data = json?.data;
  if (!data) return out;
  for (const p of plan) {
    if (!(p.repo in data)) continue;
    const node = data[p.repo]?.[p.n];
    out.set(p.key, node?.title ? { title: node.title, state: stateOf(node), at: now } : { missing: true, at: now });
  }
  return out;
}

const byLast = (a, b) => b.last - a.last;

// The repository paths and numbers a URL names, wherever they sit in it: api.github.com/repos/o/r/issues/1/comments and
// a review bot's .../o/r/pull/318 both name o/r 1 and o/r 318.
export function pointsAt(url) {
  const out = [];
  const path = String(url).toLowerCase().replace(/^[a-z]+:\/\/[^\/]*/, "").replace(/[?#].*$/, "");
  for (const m of path.matchAll(/\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?(?:pull|pulls|issues|merge_requests)\/(\d+)(?!\d)/g)) out.push({ path: m[1], number: Number(m[2]) });
  return out;
}

// A link that points at a listed pull request or issue (its API, a review bot's page) is already in that list.
function isRefLink(url, refs) {
  return pointsAt(url).some(p => refs.some(r => r.number === p.number && (p.path === lower(r.repo) || p.path.endsWith("/" + lower(r.repo)))));
}

// What the drawer shows: pull and merge requests, issues, other links, edited files, then read ones. Newest first.
export function view(acc) {
  const refs = [...acc.refs.values()].map(r => ({ ...r, forge: forgeOf(r.host) })).sort(byLast);
  const files = [...acc.files.values()].sort(byLast);
  const links = [...acc.links.values()].filter(l => !isRefLink(l.url, refs)).sort(byLast);
  return { prs: refs.filter(r => r.kind === "pr"), issues: refs.filter(r => r.kind === "issue"), links,
    edited: files.filter(f => f.edit > 0), read: files.filter(f => f.edit === 0) };
}

// "github.com/o/r/pull/3" -> { host: "github.com", rest: "/o/r/pull/3" } for a two-tone link row.
export function linkParts(url) {
  const m = String(url).match(/^https?:\/\/(?:www\.)?([^\/?#]+)(.*)$/);
  return m ? { host: m[1], rest: m[2] && m[2] !== "/" ? m[2] : "" } : { host: String(url), rest: "" };
}

// A file under the session's folder shows relative to it; others in full (home as ~).
export function fileParts(path, cwd, home) {
  let shown = path;
  if (cwd && path.startsWith(cwd.replace(/\/$/, "") + "/")) shown = path.slice(cwd.replace(/\/$/, "").length + 1);
  else if (home && path.startsWith(home + "/")) shown = "~" + path.slice(home.length);
  const at = shown.lastIndexOf("/");
  return { name: at < 0 ? shown : shown.slice(at + 1), dir: at < 0 ? "" : shown.slice(0, at) };
}

// The agent an address shows, as the session readers name it.
export function appOf(app) {
  const a = lower(app);
  if (a.startsWith("claude")) return "claude";
  if (a === "pi") return "pi";
  if (a.startsWith("codex")) return "codex";
  return null;
}
