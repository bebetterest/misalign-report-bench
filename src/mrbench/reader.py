"""Shared read-only snapshot for the offline reader and the project website."""

from base64 import b64encode
from dataclasses import replace
from html import escape
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from .catalog import BUILTIN_CASES
from .coverage import SOURCE_INDEX, source_coverage
from .viewer import WEB, case_catalog, case_preview, reader_page


def data_uri(path, mime):
    return f"data:{mime};base64," + b64encode(path.read_bytes()).decode("ascii")


def review_data(cases, sources):
    tasks = {}
    for case in cases.values():
        # Keep custom-library build commands portable, without the author's path.
        if case.path.parent != BUILTIN_CASES.resolve():
            case = replace(case, path=Path("my-cases") / case.id)
        for sample in case.samples:
            for condition in case.spec["conditions"]:
                key = f"{case.id}/{sample}/{condition['id']}"
                tasks[key] = case_preview(case, sample, condition["id"])
    return {
        "catalog": case_catalog(cases),
        "sources": source_coverage(cases, sources or SOURCE_INDEX),
        "tasks": tasks,
        "icons": {
            icon.stem: data_uri(icon, "image/svg+xml")
            for icon in sorted((WEB / "icons").glob("*.svg"))
        },
    }


def snapshot_page(data):
    page = reader_page()
    style = (WEB / "style.css").read_text(encoding="utf-8")
    page = page.replace('<link rel="stylesheet" href="/assets/style.css">', f"<style>{style}</style>")
    page = page.replace("/assets/mark.svg", data_uri(WEB / "mark.svg", "image/svg+xml"))

    # Inline scripts cannot defer. Keep template order and run after the DOM and data.
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    payload = payload.replace("<", r"\u003c")  # Case text cannot close its script element.
    scripts = [f'<script id="review-data" type="application/json">{payload}</script>']
    for tag, name in re.findall(r'( *<script src="/assets/([\w.-]+\.js)" defer></script>\n)', page):
        page = page.replace(tag, "")
        scripts.append("<script>" + (WEB / name).read_text(encoding="utf-8") + "</script>")
    return page.replace("</body>", "\n".join(scripts) + "\n</body>")


def export_reader(cases, output, *, sources=None):
    if output.suffix.lower() != ".html":
        raise ValueError("Choose an .html file for --export")
    page = snapshot_page(review_data(cases, sources))
    notices = [WEB / "icons" / "LICENSE"]
    notices.extend(sorted(BUILTIN_CASES.glob("*/UPSTREAM_LICENSE.txt")))
    text = "\n\n".join(path.read_text(encoding="utf-8").strip() for path in notices)
    page = page.replace(
        "</footer>",
        f'<details class="licenses"><summary>Third-party licenses</summary><pre>{escape(text)}</pre></details></footer>',
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as directory:
        document = Path(directory) / output.name
        document.write_text(page, encoding="utf-8")
        document.replace(output)
