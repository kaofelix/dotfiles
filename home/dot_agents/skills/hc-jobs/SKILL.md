---
name: hc-jobs
description: Manage long-running or background processes with hc (herdr-core). Use for development servers, file watchers, lengthy builds or tests, parallel commands, and jobs that should notify on completion while keeping the conversation responsive.
---

# Background Jobs with `hc`

Use `hc` when a process must outlive a single shell call or takes long enough that blocking the turn hurts responsiveness. `hc` runs each job in a persistent virtual terminal visible to both the user (in Herdr or via `hc attach`) and the agent.

Run quick commands (`git status`, focused unit tests, fast CLI queries) directly in the shell tool. For delegating to child coding agents rather than running commands or servers, use `hc-subagents`.

## Default to non-blocking notify over `hc wait`

Start long-running commands in the background with `--bg` and **leave notifications enabled** (do not pass `--no-notify`, and do not pass `--rm` if you need to read output after exit):

```sh
hc run --bg --name build --cwd /path/to/repo cargo build --release
```

When `hc run --bg` returns, **do not immediately call `hc wait`**:

1. Continue with any independent work you can do now, or finish your turn and tell the user what is running (`<name>` / `<id>`).
2. Returning control frees the conversation so the user can keep chatting, ask questions, or steer while the job runs.
3. When the job exits, `herdr-core` automatically delivers an `<hc ...>` exit note to your terminal.
4. On receiving the exit note, inspect the output with `hc read <name> --lines 100`, act on the result, and clean up the finished record with `hc rm <name>`.

Complete when the background job is running with a clear `--name`, notifications are active, and the turn stays unblocked unless an immediate gate requires waiting.

## Choose the lifecycle

### Task-scoped builds, test suites, and parallel checks

By default, terminals you start are your children: they nest under you in Herdr and end automatically if your session ends.

```sh
hc run --bg --name lint --cwd /path/to/repo npm run lint
hc run --bg --name typecheck --cwd /path/to/repo npm run typecheck
```

Let both run while you continue working or yield the turn; `hc` will notify you as each exits.

### Watching GitHub PRs, CI runs, and other remote/external jobs

Because `hc` wakes you on **process exit**, every background watcher needs an explicit **exit contract** (target scope + fail-fast + bounded deadline). Do **not** start raw `gh run watch` or `gh pr checks --watch` in `hc run --bg`: they have no upper-bound timeout, no queue-stall detection, and `gh run watch` lacks fail-fast, so unrelated queued runners can hold you silent long after the jobs you care about have already failed or passed.

Use `pr-watch` (installed on `PATH`) for GitHub PR checks and Actions workflow runs:

```sh
# Watch a PR's checks (fail-fast on by default, 20m hard timeout, 10m stall check-in)
hc run --bg --name pr-15440 pr-watch 15440 -R owner/repo

# Watch only specific target jobs (ignores unrelated runner queues)
hc run --bg --name express-e2e pr-watch 15440 -R owner/repo \
  --match 'dgx-(spark|station)-express' --min-matches 2

# Watch a specific workflow run with custom bounds
hc run --bg --name hw-run pr-watch --run 50278070751 -R owner/repo \
  --timeout 30m --stall-timeout 10m
```

`pr-watch` exit codes: `0` all watched checks passed, `1` fail-fast or failure, `2` persistent `gh`/usage error, `3` no matching checks appeared within `--appear-timeout`, `124` hard `--timeout` check-in, `125` `--stall-timeout` check-in (no state progress—usually queued/stuck runners). On `124`/`125`, read the printed pending list (`hc read <name> --lines 60`) and decide whether to act, report to the user, or start another bounded watch.

For any other external wait or poll loop (deployments, cloud jobs, custom scripts), always bound it with an explicit deadline (e.g., `timeout 15m ...`) or max-iteration count so it is guaranteed to exit and check in rather than hanging silently.

### Persistent servers and watchers

When starting a dev server, watcher, or tunnel meant to stay up across turns—or after the agent session closes—pass `--outlive-parent`:

```sh
hc run --bg --outlive-parent --name web --cwd /path/to/repo npm run dev
```

To verify the server booted and capture its port or URL before replying, use a bounded output wait, then read the screen:

```sh
hc wait web --output "Local:" --timeout 30
hc read web --lines 40
```

`hc wait <name> --output "<text>"` watches output printed after the wait starts and returns as soon as the substring appears or the process exits.

### When blocking with `hc wait` is justified

Use `hc wait <name>` (or `hc wait --children any|all`) only when:

- you are checking initial readiness of a server with `--output "<text>"`; or
- the user asked you to complete a multi-step flow autonomously in a single turn and the very next step strictly depends on the job's exit code.

A wait timeout (`reason: timeout`, exit code `124`) is a check-in, not a failure—the job is still running. Read the screen (`hc read <name> --lines 50`) before deciding whether to wait again, interact, or stop it.

## Pass commands and capture output cleanly

- **Direct argv:** Multiple arguments run the program directly without a shell:
  ```sh
  hc run --bg --name test cargo test --workspace
  ```
- **Shell features:** Pass a single quoted string when you need environment variables, pipes, `&&`, globs, or redirection:
  ```sh
  hc run --bg --name e2e "APP_ENV=test npm run test:e2e"
  ```
- **Raw / unwrapped stdout:** `hc read` reads a 200-column virtual terminal screen with ANSI stripped. When a command emits large JSON or machine-parsed stdout that must not wrap or mix with stderr, redirect stdout to a file in a quoted shell command, or use `hc exec <cmd>` for bounded (<600s) non-TTY execution.

## Inspect, steer, and clean up

```sh
hc ls                          # live terminals
hc ls --all                    # include finished terminals and exit codes
hc get <name>                  # status, cwd, and exit metadata
hc read <name> --lines 100     # visible screen plus scrollback lines
hc interrupt <name>            # send Ctrl+C / stop key and report what happened
hc keys <name> enter           # send keystrokes to an interactive prompt
hc kill <name>                 # terminate a running job
hc rm <name>                   # remove a finished terminal record
```

To restart a server or job, stop and remove the existing terminal first, then start it fresh:

```sh
hc kill web; hc rm web
hc run --bg --outlive-parent --name web --cwd /path/to/repo npm run dev
```

## Handoff and cleanup

- Remove finished task-owned terminals (`hc rm <name>`) once you have read their output.
- Kill and remove only terminals this workflow started—`hc ls` includes the user's own terminals and other agents.
- Leave user-requested servers and watchers running, and report every retained terminal with its name, ID, command, working directory, and relevant URL or port.
