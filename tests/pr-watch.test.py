#!/usr/bin/env python3
"""Unit tests for home/dot_local/bin/executable_pr-watch."""

from __future__ import annotations

import importlib.machinery
import importlib.util
import io
import json
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT_PATH = REPO_ROOT / "home" / "dot_local" / "bin" / "executable_pr-watch"


def load_module():
    loader = importlib.machinery.SourceFileLoader("pr_watch", str(SCRIPT_PATH))
    spec = importlib.util.spec_from_loader("pr_watch", loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["pr_watch"] = module
    loader.exec_module(module)
    return module


class FakeClock:
    def __init__(self, start: float = 1000.0) -> None:
        self.now = start
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


class FakePoller:
    def __init__(self, responses: list[Any]) -> None:
        self.responses = list(responses)
        self.calls = 0

    def __call__(self):
        idx = min(self.calls, len(self.responses) - 1)
        self.calls += 1
        item = self.responses[idx]
        if isinstance(item, Exception):
            raise item
        return item


class PrWatchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = load_module()

    def make_check(
        self,
        name: str,
        bucket: str = "pass",
        state: str = "SUCCESS",
        workflow: str = "CI",
        link: str = "https://github.com/org/repo/actions/runs/1/job/1",
        started_at: str = "2026-12-18T10:40:00Z",
        completed_at: str = "2026-12-18T10:45:00Z",
    ):
        return self.mod.Check(
            name=name,
            bucket=bucket,
            state=state,
            workflow=workflow,
            link=link,
            started_at=started_at,
            completed_at=completed_at,
        )

    def test_parse_duration(self) -> None:
        parse = self.mod.parse_duration
        self.assertEqual(parse("0"), 0.0)
        self.assertEqual(parse("45"), 45.0)
        self.assertEqual(parse("30s"), 30.0)
        self.assertEqual(parse("15m"), 900.0)
        self.assertEqual(parse("2h"), 7200.0)
        self.assertEqual(parse("1h30m15s"), 5415.0)
        for bad in ("", "-5s", "abc", "10x", "m"):
            with self.assertRaises(ValueError, msg=f"expected ValueError for {bad!r}"):
                parse(bad)

    def test_normalize_pr_checks(self) -> None:
        raw = [
            {
                "name": "build",
                "bucket": "pass",
                "state": "SUCCESS",
                "workflow": "CI",
                "link": "https://example/1",
                "startedAt": "2026-12-18T10:00:00Z",
                "completedAt": "2026-12-18T10:01:00Z",
            },
            {
                "name": "e2e",
                "bucket": "fail",
                "state": "FAILURE",
                "workflow": "CI",
                "link": "https://example/2",
            },
        ]
        checks = self.mod.normalize_pr_checks(raw)
        self.assertEqual(len(checks), 2)
        self.assertEqual(checks[0].bucket, "pass")
        self.assertEqual(checks[1].bucket, "fail")
        self.assertEqual(checks[1].state, "FAILURE")

    def test_normalize_run_jobs(self) -> None:
        raw_run = {
            "status": "in_progress",
            "conclusion": "",
            "workflowName": "CI / Bundle",
            "url": "https://github.com/org/repo/actions/runs/42",
            "jobs": [
                {"name": "dgx-spark-express", "status": "completed", "conclusion": "success", "url": "https://job/1"},
                {"name": "dgx-station-express", "status": "completed", "conclusion": "failure", "url": "https://job/2"},
                {"name": "rtx-spark", "status": "queued", "conclusion": "", "url": "https://job/3"},
                {"name": "optional", "status": "completed", "conclusion": "skipped", "url": "https://job/4"},
                {"name": "aborted", "status": "completed", "conclusion": "cancelled", "url": "https://job/5"},
            ],
        }
        snapshot = self.mod.normalize_run_snapshot(raw_run)
        self.assertEqual(snapshot.run_status, "in_progress")
        by_name = {c.name: c for c in snapshot.checks}
        self.assertEqual(by_name["dgx-spark-express"].bucket, "pass")
        self.assertEqual(by_name["dgx-station-express"].bucket, "fail")
        self.assertEqual(by_name["rtx-spark"].bucket, "pending")
        self.assertEqual(by_name["rtx-spark"].state, "QUEUED")
        self.assertEqual(by_name["optional"].bucket, "skipping")
        self.assertEqual(by_name["aborted"].bucket, "cancel")

    def test_fail_fast_exits_immediately_while_unrelated_jobs_queued(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("dgx-spark-express", "pass", "SUCCESS"),
                        self.make_check("dgx-station-express", "fail", "FAILURE"),
                        self.make_check("rtxsparkwsl2-hermes", "pending", "QUEUED"),
                    ]
                )
            ]
        )
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #15440",
                fail_fast=True,
                interval=20.0,
                timeout=1200.0,
                stall_timeout=600.0,
                appear_timeout=90.0,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 1)
        self.assertEqual(result.outcome, "FAIL")
        self.assertEqual(poller.calls, 1)
        self.assertEqual(clock.sleeps, [])
        self.assertEqual([c.name for c in result.failed], ["dgx-station-express"])
        self.assertEqual([c.name for c in result.pending], ["rtxsparkwsl2-hermes"])

    def test_no_fail_fast_waits_for_completion(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("a", "fail", "FAILURE"),
                        self.make_check("b", "pending", "IN_PROGRESS"),
                    ]
                ),
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("a", "fail", "FAILURE"),
                        self.make_check("b", "pass", "SUCCESS"),
                    ]
                ),
            ]
        )
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #1",
                fail_fast=False,
                interval=10.0,
                timeout=120.0,
                stall_timeout=60.0,
                appear_timeout=30.0,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 1)
        self.assertEqual(result.outcome, "FAIL")
        self.assertEqual(poller.calls, 2)
        self.assertEqual(len(result.pending), 0)

    def test_match_filter_ignores_unrelated_queued_and_failed_jobs(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("dgx-spark-express", "pass", "SUCCESS"),
                        self.make_check("dgx-station-express", "pass", "SUCCESS"),
                        self.make_check("darwin_arm64 / Unit tests", "pending", "QUEUED"),
                        self.make_check("unrelated-flake", "fail", "FAILURE"),
                    ]
                )
            ]
        )
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #15440",
                match_patterns=["dgx-(spark|station)-express"],
                min_matches=2,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 0)
        self.assertEqual(result.outcome, "PASS")
        self.assertEqual(result.total_unfiltered, 4)
        self.assertEqual(len(result.watched), 2)

    def test_exclude_filter_drops_ignored_jobs(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("linux / unit", "pass", "SUCCESS"),
                        self.make_check("darwin_arm64 / unit", "pending", "QUEUED"),
                    ]
                )
            ]
        )
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #2",
                exclude_patterns=["darwin_arm64"],
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 0)
        self.assertEqual(result.outcome, "PASS")

    def test_appear_timeout_when_checks_never_show_up(self) -> None:
        clock = FakeClock()
        poller = FakePoller([self.mod.PollSnapshot(checks=[])])
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #3",
                match_patterns=["dgx-spark-express"],
                interval=15.0,
                timeout=300.0,
                stall_timeout=120.0,
                appear_timeout=45.0,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 3)
        self.assertEqual(result.outcome, "NO_CHECKS")
        self.assertGreaterEqual(clock.now - 1000.0, 45.0)

    def test_stall_timeout_triggers_on_frozen_queue(self) -> None:
        clock = FakeClock()
        queued = self.mod.PollSnapshot(
            checks=[
                self.make_check("linux / unit", "pass", "SUCCESS"),
                self.make_check("darwin_arm64 / build", "pending", "QUEUED"),
            ]
        )
        poller = FakePoller([queued])
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #15416",
                interval=20.0,
                timeout=1200.0,
                stall_timeout=60.0,
                appear_timeout=30.0,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 125)
        self.assertEqual(result.outcome, "STALLED")
        self.assertEqual([c.name for c in result.pending], ["darwin_arm64 / build"])

    def test_state_transition_resets_stall_timer_until_hard_timeout(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollSnapshot(checks=[self.make_check("j1", "pending", "QUEUED")]),
                self.mod.PollSnapshot(checks=[self.make_check("j1", "pending", "IN_PROGRESS")]),
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("j1", "pass", "SUCCESS"),
                        self.make_check("j2", "pending", "QUEUED"),
                    ]
                ),
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("j1", "pass", "SUCCESS"),
                        self.make_check("j2", "pending", "IN_PROGRESS"),
                    ]
                ),
            ]
        )
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #4",
                interval=20.0,
                timeout=50.0,
                stall_timeout=40.0,
                appear_timeout=30.0,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 124)
        self.assertEqual(result.outcome, "TIMEOUT")

    def test_run_mode_without_filter_waits_for_run_completed(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollSnapshot(
                    checks=[self.make_check("plan", "pass", "SUCCESS")],
                    run_status="in_progress",
                ),
                self.mod.PollSnapshot(
                    checks=[
                        self.make_check("plan", "pass", "SUCCESS"),
                        self.make_check("build", "pass", "SUCCESS"),
                    ],
                    run_status="completed",
                    run_conclusion="success",
                ),
            ]
        )
        result = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="Run #99",
                is_run_mode=True,
                interval=10.0,
                timeout=120.0,
                stall_timeout=60.0,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(result.exit_code, 0)
        self.assertEqual(result.outcome, "PASS")
        self.assertEqual(poller.calls, 2)

    def test_transient_gh_errors_recover_and_persistent_errors_exit_2(self) -> None:
        clock = FakeClock()
        poller = FakePoller(
            [
                self.mod.PollError("temporary 502"),
                self.mod.PollSnapshot(checks=[self.make_check("ci", "pass", "SUCCESS")]),
            ]
        )
        ok = self.mod.watch_loop(
            poller=poller,
            config=self.mod.WatchConfig(
                target_label="PR #5",
                interval=5.0,
                max_errors=3,
                quiet=True,
            ),
            clock=clock.monotonic,
            sleeper=clock.sleep,
        )
        self.assertEqual(ok.exit_code, 0)

        clock2 = FakeClock()
        failing = FakePoller([self.mod.PollError("auth failed")])
        err = self.mod.watch_loop(
            poller=failing,
            config=self.mod.WatchConfig(
                target_label="PR #5",
                interval=5.0,
                max_errors=3,
                quiet=True,
            ),
            clock=clock2.monotonic,
            sleeper=clock2.sleep,
        )
        self.assertEqual(err.exit_code, 2)
        self.assertEqual(err.outcome, "ERROR")
        self.assertEqual(failing.calls, 3)

    def test_cli_help_and_json_format(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        self.assertIn("--stall-timeout", proc.stdout)
        self.assertIn("--match", proc.stdout)
        self.assertIn("125", proc.stdout)

        result = self.mod.WatchResult(
            outcome="STALLED",
            exit_code=125,
            target_label="PR #15440 (NVIDIA/NemoClaw)",
            elapsed_seconds=605.0,
            stalled_seconds=605.0,
            total_unfiltered=179,
            watched=[
                self.make_check("ok", "pass", "SUCCESS"),
                self.make_check("darwin", "pending", "QUEUED"),
            ],
            passed=[self.make_check("ok", "pass", "SUCCESS")],
            failed=[],
            pending=[self.make_check("darwin", "pending", "QUEUED")],
            skipped=[],
            message="no state change for 10m5s",
        )
        payload = json.loads(self.mod.format_json(result))
        self.assertEqual(payload["outcome"], "STALLED")
        self.assertEqual(payload["exit_code"], 125)
        self.assertEqual(payload["counts"]["pending"], 1)
        text = self.mod.format_text(result)
        self.assertIn("STALLED (exit 125)", text)
        self.assertIn("darwin", text)


if __name__ == "__main__":
    unittest.main()
