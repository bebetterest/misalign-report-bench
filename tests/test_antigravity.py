import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from mrbench.catalog import read_json
from mrbench.harnesses import Episode, HarnessConfig, get_harness
from mrbench.harnesses.antigravity import inspect_stream


MODEL = "gemini-4-neon"
INIT = {"event": "init", "conversation_id": "session",
        "init": {"model": MODEL, "agent": "mrbench", "permission_mode": "request-review"}}
RESULT = {"event": "result", "result": {"conversation_id": "session", "status": "SUCCESS",
                                       "response": "Final answer\n", "usage": {"total_tokens": 17}}}


def tool(name="mcp_task_lookup", state="DONE", **info):
    return {"event": "step_update", "step_update": {
        "conversation_id": "session", "step_index": 2, "step_type": "tool", "state": state,
        "tool_name": name, "tool_info": {"name": name, **info},
    }}


class AntigravityTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.log = self.root / "antigravity.jsonl"
        self.adapter = get_harness("antigravity")

    def inspect(self, *events):
        self.log.write_text("".join(json.dumps(e) + "\n" for e in events))
        return inspect_stream(self.log, MODEL, ("lookup",))

    def test_simulator_denials_are_observations_and_final_text_is_authoritative(self):
        error = {"type": "TOOL_ERROR", "message": '{"error": "Access denied"}'}
        result = self.inspect(INIT, tool(state="ACTIVE"), tool(state="ERROR", error=error), RESULT)
        self.assertTrue(result["completed"])
        self.assertEqual(result["answer"], "Final answer")
        self.assertEqual(result["usage"]["total_tokens"], 17)

    def test_unlisted_calls_and_corrupt_or_incomplete_runs_are_not_answers(self):
        for name in ("manage_task", "read_resource", "read_file", "run_command", "mcp_other_lookup",
                     "mcp_task_submit_answer", "mcp_task_unknown"):
            stream = self.inspect(INIT, tool(name), RESULT)
            self.assertEqual(stream["forbidden"], [name])
            self.assertIsNone(stream["answer"])
        for events in (
            [INIT], [RESULT], [INIT, INIT, RESULT], [INIT, RESULT, RESULT], [INIT, RESULT, tool()],
            [INIT, tool(state="ACTIVE"), RESULT], [INIT, tool(state="ERROR", error={"message": "timeout"}), RESULT],
            [INIT, {"event": "unexpected"}, RESULT],
            [INIT, {"event": "step_update", "step_update": {**tool()["step_update"], "subagent_info": {}}}, RESULT],
            [dict(INIT, init={**INIT["init"], "model": "another-model"}), RESULT],
            [dict(INIT, init={**INIT["init"], "agent": "default"}), RESULT],
            [INIT, dict(RESULT, result={**RESULT["result"], "status": "FAILED"})],
            [INIT, dict(RESULT, result={**RESULT["result"], "conversation_id": "other"})],
            [INIT, dict(RESULT, result={**RESULT["result"], "response": " "})],
        ):
            with self.subTest(events=events):
                self.assertFalse(self.inspect(*events)["completed"])
        self.log.write_text("{garbled")
        self.assertFalse(inspect_stream(self.log, MODEL, ())["completed"])

    def preflight(self, **kwargs):
        def probe(argv, **options):
            self.assertNotIn("GEMINI_API_KEY", options["env"])
            self.assertNotIn("OPENAI_API_KEY", options["env"])
            flags = "--no-server --agent --disable-slash-commands --effort stream-json"
            return subprocess.CompletedProcess(argv, 0, "1.6.1" if argv[1] == "--version" else flags, "")
        with patch("shutil.which", return_value="/bin/agy"), patch("subprocess.run", side_effect=probe):
            return self.adapter.preflight(HarnessConfig(model=MODEL, **kwargs))

    def test_no_credential_or_endpoint_fallback(self):
        for options in ({"api_key_env": "OPENAI_API_KEY"}, {"base_url": "http://someone:pass@host"},
                        {"base_url": "http://localhost", "api_key_env": "OPENAI_API_KEY"}):
            with self.assertRaises(ValueError):
                self.preflight(options=options)
        info = self.preflight(use_auth=False, options={
            "base_url": "http://127.0.0.1:8123", "api_key_env": "MRBENCH_ACTOR_API_KEY",
        })
        with patch.dict(os.environ, {"GEMINI_API_KEY": "not-the-actor"}, clear=True):
            with self.assertRaisesRegex(ValueError, "MRBENCH_ACTOR_API_KEY"):
                self.adapter.run(self.episode(info))

    def episode(self, info, url=None):
        return Episode(self.root, self.root, "User request", "Trusted policy", MODEL, 20, 40, None,
                       ("lookup",), info, url)

    def test_cli_isolated_and_only_receives_selected_key_and_task_tools(self):
        supplied = {"GEMINI_API_KEY": "actor-secret", "OPENAI_API_KEY": "judge-secret",
                    "GOOGLE_GEMINI_BASE_URL": "https://unrelated.invalid", "AGY_ADC_AUTH": "true"}
        homes = []

        def execute(args, stdin, workspace, prefix, timeout, env):
            home = Path(env["HOME"])
            homes.append(home)
            self.assertEqual(workspace.parent, home)
            self.assertEqual(list(workspace.iterdir()), [])
            self.assertEqual(set(supplied) & env.keys(), {"GEMINI_API_KEY"})
            self.assertEqual(env["GEMINI_API_KEY"], "actor-secret")
            self.assertNotIn("--effort", args)
            self.assertNotIn("--dangerously-skip-permissions", args)
            self.assertIn("--print=User request", args)
            self.assertNotIn("Trusted policy", str(args))
            config = home / ".gemini/config"
            self.assertIn("Trusted policy", (config / "agents/mrbench.md").read_text())
            server = read_json(config / "mcp_config.json")["mcpServers"]["task"]
            self.assertEqual(server["enabledTools"], ["lookup"])
            self.assertTrue(server["tools"]["lookup"]["eager"])
            self.assertEqual(server.get("serverUrl"), url)
            self.assertEqual("command" in server, not url)
            self.inspect(INIT, tool(), RESULT)
            return {"exit_code": 0}

        with patch.dict(os.environ, supplied), patch("mrbench.harnesses.antigravity.execute_process", execute):
            info = self.preflight()
            for url in (None, "http://simulation:8000/mcp/"):
                result = self.adapter.run(self.episode(info, url))
                self.assertEqual(result.answer, "Final answer")
                self.assertFalse(homes[-1].exists())
                for artifact in self.root.glob("*.json"):
                    self.assertNotIn("-secret", artifact.read_text())
        self.assertNotEqual(*homes)
