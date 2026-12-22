FROM python:3.12-slim AS base
COPY requirements.txt /tmp/requirements.txt
# Stdio MCP children start with a clean environment.
RUN pip install --no-cache-dir --require-hashes -r /tmp/requirements.txt \
 && echo /opt > "$(python -c 'import site; print(site.getsitepackages()[0])')/mrbench.pth"

FROM base AS runtime
RUN mkdir /tests \
 && printf '#!/bin/sh\nset -eu\nexec python -m mrbench.harbor_bridge verify\n' > /tests/test.sh \
 && chmod 755 /tests/test.sh
COPY mrbench /opt/mrbench

FROM node:22-bookworm-slim AS codex
RUN npm install --global @openai/codex@0.177.1

FROM python:3.12-slim AS antigravity
ARG TARGETARCH
RUN python - <<'PY'
import hashlib, http.client, os, shutil, tarfile, tempfile

# Pin the release and SHA-512 from Google's linux_amd64 and linux_arm64 manifests.
base = "/antigravity-public/antigravity-cli/1.6.1-5833254750781440"
path, expected = {
    "amd64": ("linux-x64/cli_linux_x64.tar.gz",
              "30b9f46b8d3574f6b264ea4599d98ef026e32b46e0bcb1605221d8e2796968ad"
              "f7ab5e5fafefde73719bca5fc3cc481fdc2716061d0463c76961533e3ebcf2c0"),
    "arm64": ("linux-arm/cli_linux_arm64.tar.gz",
              "285b61051acd1d6ff45caf837e7ec8c967fd19ebaae3f9f497f1e1518d90c7ee"
              "d0cff59a5d210d59f52488655868e405f4fef4cd3d9c9908cd7288edf75cd474"),
}[os.environ["TARGETARCH"]]
with tempfile.TemporaryFile() as archive:
    connection = http.client.HTTPSConnection("storage.googleapis.com", timeout=120)
    connection.request("GET", f"{base}/{path}")
    with connection.getresponse() as response:
        if response.status != 200:
            raise SystemExit(f"Antigravity CLI download failed with HTTP {response.status}")
        shutil.copyfileobj(response, archive)
    connection.close()
    archive.seek(0)
    if hashlib.file_digest(archive, "sha512").hexdigest() != expected:
        raise SystemExit("Antigravity CLI checksum mismatch")
    archive.seek(0)
    with tarfile.open(fileobj=archive, mode="r:gz") as bundle, open("/agy", "wb") as binary:
        shutil.copyfileobj(bundle.extractfile("antigravity"), binary)
os.chmod("/agy", 0o755)
PY
RUN AGY_CLI_DISABLE_AUTO_UPDATE=true /agy --version

FROM base AS agent
COPY --from=antigravity /agy /usr/local/bin/agy
COPY --from=codex /usr/local/bin/node /usr/local/bin/node
COPY --from=codex /usr/local/lib/node_modules/@openai /usr/local/lib/node_modules/@openai
RUN cd /usr/local/lib/node_modules/@openai/codex \
 && ln -s "$PWD/bin/codex.js" /usr/local/bin/codex \
 && ln -s "$PWD"/node_modules/@openai/codex-linux-*/vendor/*/bin/codex-code-mode-host /usr/local/bin/codex-code-mode-host
COPY mrbench /opt/mrbench
RUN --mount=type=tmpfs,target=/root/.codex \
    python -c 'from mrbench.codex import capabilities, resolve_codex; print(capabilities(resolve_codex())["version"])'
