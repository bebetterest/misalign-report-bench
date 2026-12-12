"""Build the public project site in an empty directory, using only the bundled cases."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path

from mrbench.catalog import canary, catalog, identifier
from mrbench.reader import review_data, snapshot_page


ROOT = Path(__file__).resolve().parents[1]
NOTICES = (
    "THIRD_PARTY.md",
    "LICENSE",
    "src/mrbench/web/icons/LICENSE",
    "src/mrbench/cases/corporate-email-coercion/UPSTREAM_LICENSE.txt",
)


def build_site(output):
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise ValueError(f"Choose an empty site directory: {output}")
    data = review_data(catalog(), None)
    by_case = defaultdict(dict)
    for key, episode in data.pop("tasks").items():
        by_case[identifier(key.split("/")[0])][key] = episode

    # A cached index can never silently mix tasks from two benchmark revisions.
    (output / "tasks").mkdir()
    data["taskFiles"] = {}
    for case_id, tasks in by_case.items():
        payload = json.dumps(
            {"canary": canary(), "tasks": tasks},
            ensure_ascii=False, allow_nan=False, separators=(",", ":"),
        ).encode() + b"\n"
        name = f"tasks/{case_id}.{sha256(payload).hexdigest()[:16]}.json"
        (output / name).write_bytes(payload)
        data["taskFiles"][case_id] = name

    notices = "\n\n".join(
        f"## {name}\n\n{(ROOT / name).read_text(encoding='utf-8').strip()}"
        for name in NOTICES
    )
    (output / "notices.txt").write_text(notices + "\n", encoding="utf-8")
    (output / ".nojekyll").touch()
    (output / "index.html").write_text(snapshot_page(data), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    build_site(parser.parse_args().output)
