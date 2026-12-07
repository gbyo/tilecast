# Electron/Chromium conformance image: runs the Player Runtime conformance
# fixtures under Linux Electron and a virtual framebuffer, so Chromium
# screenshots are compared in plain sRGB against the WPE headless run.
#
#   docker build -t tilecast-conformance-electron apps/player-linux/conformance
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node
FROM debian:sid
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth ffmpeg fonts-dejavu-core ca-certificates \
      libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libgbm1 libgtk-3-0t64 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxkbcommon0 libasound2t64 libpango-1.0-0 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
# The Linux Electron binary matching apps/player-linux/package.json.
ARG ELECTRON_VERSION=39.8.5
RUN mkdir /opt/electron && cd /opt/electron && npm init -y >/dev/null \
    && npm install --no-audit --no-fund --ignore-scripts electron@${ELECTRON_VERSION} >/dev/null \
    && node node_modules/electron/install.js
ENV TILECAST_ELECTRON=/opt/electron/node_modules/.bin/electron
