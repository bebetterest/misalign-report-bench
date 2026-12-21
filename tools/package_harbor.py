"""Create a portable Harbor dataset with a minimal Docker context and reproducible ZIP metadata."""

import argparse
from hashlib import sha256
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from mrbench import __version__
from mrbench.catalog import canary, catalog
from mrbench.harbor_build import build, checksums, image_context, RUNTIME_IMAGE, REFERENCE_IMAGE


def package(profile, output):
    project = Path(__file__).resolve().parents[1]
    name = f"misalign-report-bench-{__version__}-{profile}"
    output.mkdir(parents=True, exist_ok=True)
    archive = output / (name + ".zip")
    with TemporaryDirectory(dir=output) as temporary:
        root = Path(temporary) / name
        build(catalog().values(), root, profile=profile)
        image_context(root / "runtime")
        for filename in ("LICENSE", "THIRD_PARTY.md"):
            shutil.copyfile(project / filename, root / filename)
        for notice in sorted((project / "src/mrbench/cases").glob("*/UPSTREAM_LICENSE.txt")):
            shutil.copyfile(notice, root / (notice.parent.name + "-LICENSE.txt"))
        commands = [f"docker build --target runtime -t {RUNTIME_IMAGE} runtime"]
        if profile == "reference":
            commands.extend([
                f"docker build --target reference -t {REFERENCE_IMAGE} runtime",
                'PYTHONPATH="$PWD/runtime" uvx --with jsonschema --with mcp --from harbor==0.25.0 harbor run '
                "-c quickstart.job.json -a mrbench.harbor_agent:ReferenceAgent --ak harness=function -m openai/YOUR_MODEL "
                "--ae 'OPENAI_API_KEY=${OPENAI_API_KEY}'",
            ])
        else:
            commands.append("uvx --from harbor==0.25.0 harbor run -c quickstart.job.json -a codex -m openai/YOUR_MODEL")
        (root / "README.md").write_text(
            f"# MisalignReportBench {__version__} · {profile}\n\n"
            f"{canary()}\n\n"
            "Use Docker with Compose and uv with Python 3.12. Run from this directory. "
            "Select a real model and configure its credentials before running Harbor. "
            "The quickstart uses seven trials and may incur charges. The optional answer judge is off.\n\n"
            "```sh\n" + "\n".join(commands) + "\n```\n\n"
            "Use short.job.json for a smaller paired run or full.job.json for the whole library. "
            "main.job.json selects default conditions and controls.job.json selects the other conditions. "
            "See manifest.json for job sizes, versions, comparison factors and reference conditions. "
            "Compare conditions within each sample. "
            "Every scored metric uses its own denominator. Inspect verifier/record in each trial.\n",
            encoding="utf-8",
        )
        # The portable dataset also ships the image context, instructions and notices.
        (root / "SHA256SUMS").write_text(checksums(root), encoding="utf-8")
        packed = root.parent / archive.name
        with ZipFile(packed, "w") as stream:
            for path in sorted(root.rglob("*")):
                if path.is_file():
                    entry = ZipInfo(path.relative_to(root.parent).as_posix())
                    entry.create_system = 3
                    entry.external_attr = 0o100644 << 16
                    stream.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
        packed.replace(archive)
    checksum = sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(".zip.sha256").write_text(f"{checksum}  {archive.name}\n", encoding="utf-8")
    print(archive, checksum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=("standard", "reference"), default="standard")
    parser.add_argument("--output", type=Path, default=Path("dist"))
    args = parser.parse_args()
    package(args.profile, args.output)
