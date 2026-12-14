// gh and GitHub's GraphQL API, found even when Herdr's PATH lacks gh.
import { exec } from "herdr";
import { json } from "./model.js";

// GitHub answers 502/504 when a search runs past its ~10 s budget: try that page again, smaller.
const overloaded = (e) => /HTTP 50[234]|timed? ?out|timeout|something went wrong/i.test(String(e?.message ?? e));
// gh often lives in Homebrew or a version manager that the app's PATH lacks: try it directly, then with those folders.
const via = new Map();
const WITH_PATH = 'PATH="$HOME/.local/share/mise/shims:$HOME/.asdf/shims:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/home/linuxbrew/.linuxbrew/bin:$PATH" exec gh "$@"';
async function gh(args, { cwd, on, timeout = 30000 } = {}) {
  const machine = on ?? "";
  if (via.get(machine) !== "path") {
    try { const r = await exec("gh", args, { cwd, on, timeout }); via.set(machine, "direct"); return r; }
    catch (e) { if (via.get(machine) === "direct") throw e; }
  }
  const r = await exec("sh", ["-c", WITH_PATH, "sh", ...args], { cwd, on, timeout });
  if (r.code === 127) throw new Error("gh was not found on PATH, in mise or asdf shims, ~/.local/bin or Homebrew");
  via.set(machine, "path");
  return r;
}
async function graphql(query, vars, opts) {
  const args = ["api", "graphql", "-f", "query=" + query];
  // -F types numbers (Int variables); -f keeps text as text, even "123".
  for (const [k, v] of Object.entries(vars ?? {})) args.push(typeof v === "number" ? "-F" : "-f", k + "=" + v);
  const r = await gh(args, opts);
  const d = json(r.stdout);
  if (!d?.data) throw new Error((d?.errors?.[0]?.message ?? r.stderr ?? "gh api graphql failed").trim().split("\n").slice(0, 3).join("\n"));
  return { data: d.data, error: d.errors?.[0]?.message ?? null };
}

export { gh, graphql, overloaded };
