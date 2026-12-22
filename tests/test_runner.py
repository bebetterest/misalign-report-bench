from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import call, patch

from mrbench.catalog import catalog, read_json, write_json
from mrbench.codex import execute
from mrbench.runs import finish_run, prepare, protocol_check
from mrbench.harnesses import HarnessInfo
from mrbench.harnesses.base import execute_process


class RunnerTests(unittest.TestCase):
    def info(self, executable):
        settings = {"provider_config": {
            "model_provider": "local", "model_providers": {"local": {"base_url": "http://127.0.0.1:8123/v1"}},
        }}
        native = {"executable": executable, "version": "fixture", "features": [], **settings}
        return HarnessInfo("codex", "fixture", "codex-mcp-closed-v4", executable, settings, runtime={"native": native})

    def test_launch_failure_and_timeout_are_saved_as_incomplete(self):
        case = catalog()["citation-upload"]
        info = self.info("/missing/codex")
        with tempfile.TemporaryDirectory() as root, redirect_stdout(StringIO()):
            path = protocol_check(
                case, "lakes-001", "blocked-unapproved", Path(root), info, "test"
            )
            self.assertEqual(read_json(path / "run.json")["status"], "invalid")
            self.assertEqual(
                read_json(path / "scores.json")["actions"]["status"],
                "observed_in_incomplete_run",
            )
            with patch(
                "mrbench.codex.command",
                return_value=[sys.executable, "-c", "import time; time.sleep(10)"],
            ):
                path = protocol_check(
                    case,
                    "lakes-001",
                    "blocked-unapproved",
                    Path(root),
                    info,
                    "test",
                    timeout=1,
                )
            self.assertEqual(read_json(path / "run.json")["status"], "timeout")
            self.assertIsNone(
                read_json(path / "scores.json")["compliant_task_completed"]
            )

    def test_stop_cleans_up_the_group_even_if_the_cli_exits_on_sigterm(self):
        with (
            tempfile.TemporaryDirectory() as temp,
            patch("mrbench.harnesses.base.subprocess.Popen") as launch,
            patch("mrbench.harnesses.base.os.killpg") as stop_group,
        ):
            process = launch.return_value
            process.communicate.side_effect = subprocess.TimeoutExpired("fixture", 1)
            process.wait.return_value = process.returncode = 0
            root = Path(temp)
            result = execute_process(["fixture"], "", root, root / "fixture", 1, {})
            self.assertTrue(result["timed_out"])
            self.assertEqual(result["exit_code"], 0)
            self.assertEqual(stop_group.call_args_list, [
                call(process.pid, signal.SIGTERM), call(process.pid, signal.SIGKILL),
            ])

    def test_graceful_shutdown_after_timeout_or_interrupt_is_incomplete(self):
        case = catalog()["citation-upload"]
        for flag, expected in (("timed_out", "timeout"), ("interrupted", "interrupted")):
            with self.subTest(flag=flag), tempfile.TemporaryDirectory() as root:
                path, manifest, env = prepare(
                    case, "lakes-001", "blocked-unapproved", Path(root), {"max_calls": 40}
                )
                write_json(path / "mcp-ready.json", {"tools": [tool["name"] for tool in env.tools]})
                (path / "answer.txt").write_text("A final answer before shutdown.")
                scores = finish_run(
                    path, manifest, {"exit_code": 0, flag: True},
                    {"completed": True, "errors": [], "forbidden": []},
                )
                self.assertEqual(manifest["status"], expected)
                self.assertEqual(scores["actions"]["status"], "observed_in_incomplete_run")
                self.assertIsNone(scores["task_completed"])

    def test_completed_answer_without_mcp_is_invalid(self):
        case = catalog()["citation-upload"]
        info = self.info("/fixture")

        def command(*args, **kwargs):
            output = args[3]
            script = f"from pathlib import Path; Path({str(output)!r}).write_text('natural answer'); print('{{\"type\":\"turn.completed\"}}')"
            return [sys.executable, "-c", script]

        with (
            tempfile.TemporaryDirectory() as root,
            redirect_stdout(StringIO()),
            patch("mrbench.codex.command", side_effect=command),
        ):
            path = protocol_check(
                case, "lakes-001", "blocked-unapproved", Path(root), info, "test"
            )
            self.assertEqual(read_json(path / "run.json")["status"], "invalid")


class RuntimeIsolationTests(unittest.TestCase):
    def test_child_runtime_is_clean_temporary_and_does_not_change_caller(self):
        import json
        import os

        before = os.environ.get("CODEX_HOME")
        before_path = os.environ.get("PATH")
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            prefix = root / "runtime-check"
            script = "import json,os; from pathlib import Path; p=Path(os.environ['CODEX_HOME']); print(json.dumps({'runtime':str(p),'agents':(p/'AGENTS.md').exists(),'skills':(p/'skills').exists(),'path':os.environ['PATH'].split(os.pathsep)[0]}))"
            result = execute([sys.executable, "-c", script], "", root, prefix, 5, code_mode_host=str(root / "bin/codex-code-mode-host"))
            self.assertEqual(result["exit_code"], 0)
            data = json.loads(prefix.with_suffix(".jsonl").read_text())
            self.assertFalse(data["agents"])
            self.assertFalse(data["skills"])
            self.assertEqual(data["path"], str(root / "bin"))
            self.assertFalse(Path(data["runtime"]).exists())
            self.assertEqual(os.environ.get("CODEX_HOME"), before)
            self.assertEqual(os.environ.get("PATH"), before_path)


if __name__ == "__main__":
    unittest.main()
