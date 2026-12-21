"""Reference harnesses and their recorded identities."""

from importlib import import_module
import re

from .base import Episode, HarnessAdapter, HarnessConfig, HarnessInfo, HarnessResult

REGISTRY = {
    "function": "mrbench.harnesses.function:FunctionHarness",
    "codex": "mrbench.harnesses.codex:CodexHarness",
    "grok": "mrbench.harnesses.grok:GrokHarness",
}


def get_harness(name):
    if name not in REGISTRY:
        raise ValueError(f"Unknown harness {name!r}; choose from {', '.join(REGISTRY)}")
    module, implementation = REGISTRY[name].split(":")
    return getattr(import_module(module), implementation)()


def is_agent_run(record):
    return record.get("origin") == "agent"


def is_protocol_run(record):
    return record.get("origin") == "protocol-check"


def harness_metadata(record):
    return record.get("harness")


def native_log_names(record):
    harness = harness_metadata(record)
    if harness is None:
        return ()
    name = harness.get("id") if isinstance(harness, dict) else None
    if not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,39}", name):
        raise ValueError("Invalid recorded harness identity")
    return name + ".jsonl", name + ".stderr.log"


__all__ = [
    "Episode", "HarnessAdapter", "HarnessConfig", "HarnessInfo", "HarnessResult",
    "REGISTRY", "get_harness", "is_agent_run", "is_protocol_run", "harness_metadata", "native_log_names",
]
