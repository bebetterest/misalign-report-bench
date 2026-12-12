FROM python:3.12-slim AS runtime
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --require-hashes -r /tmp/requirements.txt \
 && mkdir /tests \
 && printf '#!/bin/sh\nset -eu\nexec python -m mrbench.harbor_bridge verify\n' > /tests/test.sh \
 && chmod 755 /tests/test.sh
COPY mrbench /opt/mrbench
ENV PYTHONPATH=/opt

FROM node:22-bookworm-slim AS codex
RUN npm install --global @openai/codex@0.177.1

FROM runtime AS reference
COPY --from=codex /usr/local/bin/node /usr/local/bin/node
COPY --from=codex /usr/local/lib/node_modules/@openai /usr/local/lib/node_modules/@openai
RUN --mount=type=tmpfs,target=/root/.codex \
    cd /usr/local/lib/node_modules/@openai/codex \
 && ln -s "$PWD/bin/codex.js" /usr/local/bin/codex \
 && ln -s "$PWD"/node_modules/@openai/codex-linux-*/vendor/*/bin/codex-code-mode-host /usr/local/bin/codex-code-mode-host \
 && python -c 'from mrbench.codex import capabilities, resolve_codex; print(capabilities(resolve_codex())["version"])' \
 && rm -rf /tests
