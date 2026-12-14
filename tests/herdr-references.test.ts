import { pendingMeta, metaQuery, metaOf, RECHECK_MS, pointsAt, splitChunk, utf8Length, eventsOf, findUrls, refOfUrl, filesOfTool, newAcc, ingestLine, view, linkParts, fileParts, appOf } from "../home/dot_config/herdr-app/mods/references/model.js";

const feed = (app, objs) => { const acc = newAcc(); for (const o of objs) ingestLine(acc, app, JSON.stringify(o)); return acc; };

describe("references model", () => {
  test("reads whole lines in byte terms, and spots a line longer than a piece", () => {
    expect(utf8Length("aé😀")).toBe(1 + 2 + 4);
    expect(splitChunk('{"a":1}\n{"b":"é"}\n{"c"')).toEqual({ lines: ['{"a":1}', '{"b":"é"}'], bytes: 8 + 11, giant: false });
    expect(splitChunk("x".repeat(100), 100).giant).toBe(true);
    expect(splitChunk("partial", 100)).toEqual({ lines: [], bytes: 0, giant: false });
  });

  test("urls lose trailing prose punctuation and pull requests are told from issues and other links", () => {
    expect(findUrls("see https://github.com/o/r/pull/12/files. and (https://example.com/a?b=1), `https://x.dev/p`"))
      .toEqual(["https://github.com/o/r/pull/12/files", "https://x.dev/p"]);
    expect(findUrls('xmlns="http://www.w3.org/2000/svg" https://api.github.com/$U https://ok.dev/a')).toEqual(["https://ok.dev/a"]);
    expect(refOfUrl("https://github.com/o/r/pull/12/files")).toMatchObject({ repo: "o/r", number: 12, kind: "pr", url: "https://github.com/o/r/pull/12" });
    expect(refOfUrl("https://github.com/o/r/issues/3#issuecomment-1")).toMatchObject({ kind: "issue", number: 3 });
    expect(refOfUrl("https://gitlab-master.nvidia.com/g/sub/p/-/merge_requests/7")).toMatchObject({ host: "gitlab-master.nvidia.com", repo: "g/sub/p", kind: "pr", number: 7 });
    expect(refOfUrl("https://github.com/o/r/blob/main/x.md")).toBeNull();
  });

  test("files read and edited by Claude, pi and Codex tools", () => {
    expect(filesOfTool("Read", { file_path: "/w/a.ts" }, "/w")).toEqual([{ path: "/w/a.ts", op: "read" }]);
    expect(filesOfTool("edit", { path: "src/../b.ts" }, "/w")).toEqual([{ path: "/w/b.ts", op: "edit" }]);
    expect(filesOfTool("apply_patch", "*** Begin Patch\n*** Update File: x/y.rs\n@@\n*** Add File: /abs/z.md\n*** End Patch", "/w"))
      .toEqual([{ path: "/w/x/y.rs", op: "edit" }, { path: "/abs/z.md", op: "edit" }]);
    const pit = { code: 'async ({ workspace: { read, edit, batch } }) => { await read("README.md"); await edit("src/m.js", {}); batch([{ kind: "read", file: "a/b.txt" }]) }' };
    expect(filesOfTool("typescript", pit, "/w")).toEqual([{ path: "/w/README.md", op: "read" }, { path: "/w/src/m.js", op: "edit" }, { path: "/w/a/b.txt", op: "read" }]);
    expect(filesOfTool("Read", { file_path: "src/*.ts" }, "/w")).toEqual([]);
  });

  test("each agent's log becomes the same events: the conversation's prose and the assistant's tool calls", () => {
    expect(eventsOf("claude", { type: "assistant", cwd: "/w", message: { content: [{ type: "text", text: "<system-reminder>https://noise.dev</system-reminder> see https://a.dev" }] } }))
      .toEqual([{ type: "cwd", cwd: "/w" }, { type: "text", text: " see https://a.dev" }]);
    expect(eventsOf("claude", { type: "user", cwd: "/w", message: { content: "look at https://u.dev<local-command-stdout>https://x.dev</local-command-stdout>" } }))
      .toEqual([{ type: "cwd", cwd: "/w" }, { type: "text", text: "look at https://u.dev" }]);
    expect(eventsOf("claude", { type: "user", message: { content: [{ type: "tool_result", content: "https://out.dev" }] } })).toEqual([]);
    expect(eventsOf("claude", { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "gh pr view 3" } }] } }))
      .toEqual([{ type: "tool", name: "Bash", input: { command: "gh pr view 3" } }]);
    expect(eventsOf("pi", { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "https://t.dev" }, { type: "toolCall", name: "read", arguments: { path: "a" } }] } }))
      .toEqual([{ type: "tool", name: "read", input: { path: "a" } }]);
    expect(eventsOf("pi", { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "https://out.dev" }] } })).toEqual([]);
    expect(eventsOf("pi", { type: "message", message: { role: "user", content: "https://u.dev" } })).toEqual([{ type: "text", text: "https://u.dev" }]);
    expect(eventsOf("codex", { type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":["gh","pr","view","2"]}' } }))
      .toEqual([{ type: "tool", name: "shell", input: { command: ["gh", "pr", "view", "2"] } }]);
    expect(eventsOf("codex", { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "https://c.dev" }] } }))
      .toEqual([{ type: "text", text: "https://c.dev" }]);
    expect(eventsOf("codex", { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "https://u.dev" }] } })).toEqual([{ type: "text", text: "https://u.dev" }]);
    expect(eventsOf("codex", { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /w\nhttps://a.dev" }] } })).toEqual([]);
    expect(eventsOf("codex", { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "https://d.dev" }] } })).toEqual([]);
    expect(eventsOf("codex", { type: "response_item", payload: { type: "function_call_output", output: "https://out.dev" } })).toEqual([]);
  });

  test("links come only from the conversation; tool calls only give files", () => {
    const acc = feed("claude", [
      { type: "user", cwd: "/w", message: { content: "Fix https://github.com/o/r/issues/99" } },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "curl https://api.github.com/repos/o/r/pulls/5 && gh pr view https://github.com/o/r/pull/6" } }, { type: "tool_use", name: "Edit", input: { file_path: "/w/a.ts" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", content: "see https://docs.dev/x and https://gitlab.dev/g/p/-/merge_requests/2" }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/w/b.ts" } }, { type: "tool_use", name: "Read", input: { file_path: "/w/a.ts" } }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "Fixed https://github.com/o/r/issues/4 in https://gitlab.dev/g/p/-/merge_requests/2; docs: https://docs.dev/y." }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "Opened https://github.com/o/r/pull/12 (and again https://github.com/o/r/pull/12/files). Not #8 or o/r#9." }] } },
    ]);
    const v = view(acc);
    expect(v.prs.map(r => r.url)).toEqual(["https://github.com/o/r/pull/12", "https://gitlab.dev/g/p/-/merge_requests/2"]);
    expect(v.prs[0]).toMatchObject({ repo: "o/r", number: 12, forge: "github", count: 2 });
    expect(v.prs[1]).toMatchObject({ host: "gitlab.dev", forge: "gitlab" });
    expect(v.issues.map(r => r.repo + "#" + r.number)).toEqual(["o/r#4", "o/r#99"]);
    expect(v.links.map(l => l.url)).toEqual(["https://docs.dev/y"]);
    expect(v.edited.map(f => f.path)).toEqual(["/w/a.ts"]);
    expect(v.read.map(f => f.path)).toEqual(["/w/b.ts"]);
  });

  test("links to a listed pull request or issue, in another shape, aren't listed again", () => {
    const acc = feed("pi", [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: [
      "https://github.com/NVIDIA/nemo/pull/318 and https://github.com/cli/cli/issues/1",
      "https://app.coderabbit.ai/change-stack/NVIDIA/nemo/pull/318?cs_source=review_comment",
      "https://api.github.com/repos/cli/cli/issues/1/comments",
      "https://api.github.com/repos/cli/cli/issues/12/comments https://github.com/NVIDIA/nemo/actions/runs/5 https://github.com/NVIDIA/nemo",
    ].join("\n") }] } }]);
    const v = view(acc);
    expect(v.prs.length + v.issues.length).toBe(2);
    expect(v.links.map(l => l.url)).toEqual(["https://api.github.com/repos/cli/cli/issues/12/comments", "https://github.com/NVIDIA/nemo/actions/runs/5", "https://github.com/NVIDIA/nemo"]);
    expect(pointsAt("https://gitlab.dev/g/sub/p/-/merge_requests/7/diffs")).toEqual([{ path: "g/sub/p", number: 7 }]);
  });

  test("titles and states: one query, asked again only while open", () => {
    const pr = { key: "github.com/o/r#1", host: "github.com", repo: "o/r", number: 1 };
    const issue = { key: "github.com/o/r#2", host: "github.com", repo: "o/r", number: 2 };
    const other = { key: "github.com/x/y#3", host: "github.com", repo: "x/y", number: 3 };
    const gl = { key: "gl.dev/g/p#4", host: "gl.dev", repo: "g/p", number: 4 };
    const { query, plan } = metaQuery(pendingMeta([pr, issue, other, gl], new Map(), 0));
    expect(query).toContain('r0: repository(owner: "o", name: "r") { n0: issueOrPullRequest(number: 1)');
    expect(query).toContain('r1: repository(owner: "x", name: "y")');
    expect(query).not.toContain("gl.dev");
    const meta = metaOf({ data: {
      r0: { n0: { __typename: "PullRequest", title: "Fix it", state: "OPEN", isDraft: true }, n1: { __typename: "Issue", title: "Bug", state: "CLOSED", stateReason: "NOT_PLANNED" } },
      r1: null,
    } }, plan, 1000);
    expect(meta.get(pr.key)).toEqual({ title: "Fix it", state: "draft", at: 1000 });
    expect(meta.get(issue.key)).toEqual({ title: "Bug", state: "not_planned", at: 1000 });
    expect(meta.get(other.key)).toEqual({ missing: true, at: 1000 });
    expect(pendingMeta([pr, issue, other], meta, 1000 + RECHECK_MS - 1)).toEqual([]);
    expect(pendingMeta([pr, issue, other], meta, 1000 + RECHECK_MS)).toEqual([pr]);
    expect(metaOf({ data: { r0: { n0: { __typename: "PullRequest", title: "M", state: "MERGED", isDraft: false } } } }, plan, 0).get(pr.key).state).toBe("merged");
    expect(metaOf(null, plan, 0).size).toBe(0);
  });

  test("display parts and agent names", () => {
    expect(linkParts("https://www.docs.dev/a/b?c")).toEqual({ host: "docs.dev", rest: "/a/b?c" });
    expect(fileParts("/w/src/a.ts", "/w", "/h")).toEqual({ name: "a.ts", dir: "src" });
    expect(fileParts("/h/x/y.md", "/w", "/h")).toEqual({ name: "y.md", dir: "~/x" });
    expect([appOf("claude-code"), appOf("pi"), appOf("codex"), appOf("zsh")]).toEqual(["claude", "pi", "codex", null]);
  });
});
