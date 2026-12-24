---
name: simplify
description: "Run a four-angle cleanup of changed code (reuse, simplification, efficiency, and altitude), then apply behavior-preserving fixes. Use when the user explicitly invokes simplify or requests this parallel cleanup workflow; ordinary refactoring belongs to safe-refactoring."
---

# Simplify

Review one change through four independent lenses, then let the lead apply
accepted fixes. Improve design while preserving observable behavior; leave
correctness bugs for a separate bug-fix task.

## 1. Bound the change

Read `git status` and the applicable project instructions. Honor an explicit
PR, commit range, branch, or file target. Otherwise inspect the branch diff
against its upstream merge-base plus staged and unstaged changes. If upstream
is absent, use the project's base branch or explain a `HEAD~1` fallback; ask
when the choice would materially change scope. Inspect relevant untracked
files explicitly: Git diffs omit their contents.

Capture a stable diff and relevant untracked contents in a scratch directory
(`mktemp -d`). Record the baseline status and exact scope so existing user work
is distinguishable from cleanup edits. Give all reviewers the same snapshot
and repository path; they may read surrounding code to validate candidates.
Keep the working tree unchanged until all four reports arrive. If it changes
externally during review, reconcile the snapshot before applying findings.

Complete when the review snapshot, target, and write boundary are explicit.

## 2. Review four angles

Load `hc-subagents` and run `hc --skill` for delegation policy and current CLI
syntax. An explicit request for this workflow authorizes the lead to start
four read-only reviewers, not the reviewers to delegate further. Loading this
skill incidentally grants no delegation authority; confirm before launching
if the user has not requested the workflow.

Use four instances of the `cleanup-reviewer` template from `hc templates`,
started in background mode with distinct names and the task in each launch.
If the template is missing, use an interactive Pi command with the same
read-only role and an explicitly selected `gpt-6.1-sol` model; report an
unavailable model rather than silently substituting one.

Brief each reviewer with its role, the parent's literal reporting address,
read-only authority, no further delegation, snapshot path, repository path,
user intent, and exactly one angle below. Request `hc send <parent-address>`
when done or stuck. Do not forward the lead's orchestration instructions as
child authority. Launch all four before waiting; use `hc wait` to collect them.

- **Reuse:** Find new code that duplicates functionality already present.
  Search shared utilities and adjacent modules; name the existing helper and
  show that its contract fits. Avoid introducing abstractions for hypothetical
  future reuse.
- **Simplification:** Find unnecessary complexity introduced by the change:
  redundant or derivable state, near-duplicate logic, deep nesting, or dead
  code. Name a simpler equivalent without trading clarity for compactness.
- **Efficiency:** Find concrete wasted work: redundant computation or I/O,
  unnecessarily sequential independent operations, blocking startup/hot-path
  work, or demonstrably excessive retained state. Name the cheaper equivalent
  and check ordering, side effects, and lifetime semantics before proposing it.
- **Altitude:** Find symptom patches or special cases better addressed by a
  simpler change to the underlying mechanism. Name that mechanism and the
  replacement. Keep broader redesigns as out-of-scope suggestions.

Each report must identify the reviewed scope and provide either no findings
or findings with file, line, one-line summary, concrete cost, and a specific
behavior-preserving alternative. Reviewers inspect only; the lead owns edits.

If hc, the agent runtime, or delegation authority is unavailable, perform all
four angles inline only when the user permits that fallback. Clearly disclose
single-pass or partial coverage; never call it a completed four-agent review.

Complete when all four actual reports are collected, or a blocker/authorized
fallback is explicit. Do not infer findings from launch or completion status.

## 3. Adjudicate and apply

Verify findings against the current code and deduplicate by location or
mechanism. Accept only concrete improvements within the agreed scope. Skip
false positives, speculative generalization, behavior changes, and changes
well outside the target; retain a short reason for each skip. Record incidental
bugs separately rather than folding them into cleanup.

Load `safe-refactoring` before production edits: establish a relevant green
baseline, make one coherent structural change at a time, and recheck it. For
styling or declarative configuration, use targeted rendering or comparison
instead. The lead is the only writer; preserve unrelated user changes.
Committing, pushing, and other external effects require separate authorization.

Complete when every finding is accepted, skipped with a reason, or explicitly
blocked, and every applied change preserves the relevant baseline.

## 4. Verify and finish

Inspect the final diff against the recorded starting state. Run the project's
required checks and account for every cleanup edit, unintended behavior change,
and verification gap. Follow `hc-subagents` cleanup policy for terminals this
run created; preserve any promised for user follow-up.

Summarize the four angles actually reviewed, changes made, skipped findings,
checks and remaining uncertainty, plus any terminals left running. State when
no cleanup was warranted. A successful review does not require an edit.
