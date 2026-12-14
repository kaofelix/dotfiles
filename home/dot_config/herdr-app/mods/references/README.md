# References

A side panel that lists what the focused agent's session pointed at, like the references pane in the Claude and ChatGPT
desktop apps.

- **Showing it:** the tab bar's **Refs** button (left of Files) or `cmd-shift-r` (`tabs-flat.refs`) opens it in the
  side panel, in place of Files or GitHub; pressing either again closes it. It shares the panel's remembered width and
  per-space open state. It reads the session only while shown.
- **Which agent:** the focused terminal's. With a shell focused, the agent last shown in the same tab, else the tab's first.
- **Where links come from:** only the conversation: what you and the assistant wrote. Tool calls, what tools printed,
  thinking, and context the agent injects (system reminders, AGENTS.md, environment and command output blocks) are skipped,
  so API calls and fetched pages don't show up. Tool calls are used only to list the files the agent read and edited.
- **Sections:**
  - **Pull requests** and **Issues**: GitHub pull request and issue URLs and GitLab merge request and issue URLs the
    session mentions, once each however often they come up. Only full links count: `#123` and `owner/repo#123` aren't
    guessed at. Each row shows the number then the title, the repository below, and the state as its icon (open, draft,
    merged, closed, completed, not planned); the tooltip has the full title and URL. Clicking a row opens it.
  - **Links**: every other URL, newest first (100 at most), apart from ones that point at a listed pull request or issue
    (its API URL, a review bot's page). XML namespaces and placeholder hosts are left out.
  - **Files**: Edited files come first (pencil), then read ones. Clicking a row copies its path;
    dragging it into a terminal pastes the path. Up to 200 are listed.
  Each section's header folds it, and which ones are folded is remembered.
- **Finding the session** (from the terminal's foreground pid, `hc get`):
  - Claude Code: `~/.claude/sessions/<pid>.json` gives `sessionId`, then `~/.claude/projects/*/<sessionId>.jsonl`.
  - pi: `~/.pi/agent/herdr-sessions/<pid>.json`, written by the `herdr-session-map` pi extension. Without it, the
    newest session in the folder is used.
  - Codex: the `rollout-*.jsonl` that the process (or a child) holds open, per `lsof`. Otherwise the newest non-subagent
    rollout from the last week with the same `cwd`.
  It is located again every 15 s, which catches `/new`, `/resume` and forks.
- **Reading:** while shown, every 3 s it reads only what the file gained, in 4 MB pieces (so a 50 MB log fills in gradually), with
  `tail -c`. Claude's request logs are skipped before parsing. Remote terminals are read on their machine (`exec` with `on`).
- **Titles and states** (GitHub only): one `gh api graphql` query per batch of 40, while the panel shows, for refs it
  hasn't asked about. Titles are kept; open and draft items are asked again every 5 minutes, merged and closed ones
  never. Without `gh` (looked up in the mise/asdf shims, `~/.local/bin` and Homebrew too) or access, rows show
  `owner/repo#N` and it tries again later. GitLab rows stay `owner/repo!N`.

Herdr can't make plain `#123` text clickable in terminals: link handlers only receive URLs and paths that Herdr
already detected. The drawer is the way to open them.

Pure logic is in `model.js` (`tests/herdr-references.test.ts`).
