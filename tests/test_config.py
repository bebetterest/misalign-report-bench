from pathlib import Path
import tempfile
import unittest
import os
from unittest.mock import patch

from mrbench.config import JudgeConfig, judge_api_key, load_config


class ConfigTests(unittest.TestCase):
    def test_invalid_types_and_urls_fail_before_a_request(self):
        fixtures = [
            {"model": 42}, {"model": " "}, {"base_url": 42},
            {"base_url": "https://judge.test:bad/v1"}, {"base_url": "https://judge.test:0/v1"},
            {"base_url": "https://judge.test/path with spaces"},
            {"api_key_env": 42}, {"timeout": True}, {"timeout": "60"},
            {"max_output_tokens": True}, {"response_format": "unknown"},
            {"token_limit_parameter": "other"}, {"send_store": "false"},
        ]
        for settings in fixtures:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                JudgeConfig(**({"model": "fixture"} | settings))

    def test_malformed_or_unknown_judge_sections_are_clear_errors(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "config.toml"
            for content in ('judge = 42', '[judge]\nunknown = "value"', '[other]\nmodel = "fixture"'):
                path.write_text(content)
                with self.subTest(content=content), self.assertRaises(ValueError):
                    load_config(path)
            path.write_text('[judge]\nmodel = "fixture"')
            self.assertEqual(JudgeConfig(**load_config(path)["judge"]).model, "fixture")

    def test_only_the_selected_environment_variable_supplies_the_judge_key(self):
        config = JudgeConfig("fixture", api_key_env="TEST_KEY")
        with patch.dict(os.environ, {"OPENAI_API_KEY": "unrelated"}, clear=True):
            self.assertIsNone(judge_api_key(config))
            os.environ["TEST_KEY"] = "fixture"
            self.assertEqual(judge_api_key(config), "fixture")


if __name__ == "__main__":
    unittest.main()
