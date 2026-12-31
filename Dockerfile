# The image of the capture-fidelity service (`node dist/main.js serve`).
#
# It carries the capture-player viewer (AGPL-3.0-or-later), fetched at build time
# from capture-player's release and checked against viewer.lock.json, together with
# its licence text and the pointer to its source (viewer/LICENSE, viewer/SOURCE.txt),
# and this repository's NOTICE.md. The image does not carry Chromium: the service
# connects to an isolated Chromium that runs in a container of its own.
#
# Build arguments: GIT_TAG and GIT_REV are what GET /__version reports as `tag` and
# `revision`.

ARG NODE_VERSION=26.13.0

# ---------- Deps stage (production dependencies only) ----------
#
# A stage of its own, with --node-linker=hoisted: pnpm's default links into a
# content-addressable store, and there is no store in the runtime stage.
FROM node:${NODE_VERSION}-bookworm-slim AS deps

WORKDIR /deps

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
RUN npm i -g corepack@0.35.0 && corepack enable && corepack prepare --activate
RUN pnpm install --prod --frozen-lockfile --node-linker=hoisted

# ---------- Builder stage ----------
FROM node:${NODE_VERSION}-bookworm-slim AS builder

WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
RUN npm i -g corepack@0.35.0 && corepack enable && corepack prepare --activate
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.build.json viewer.lock.json ./
COPY src/ ./src/
RUN pnpm run build

# Downloads the pinned viewer into viewer/. Refuses an archive, or a file in it,
# that does not match viewer.lock.json.
RUN node dist/main.js viewer fetch

# ---------- Runtime stage ----------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

WORKDIR /app

ARG GIT_TAG=
ARG GIT_REV=dev

ENV NODE_ENV=production \
    FIDELITY_GIT_TAG=${GIT_TAG} \
    FIDELITY_GIT_REV=${GIT_REV}
# Inside the container both listeners bind every interface: who can reach them is
# decided by how the ports are published. FIDELITY_REPLAY (the replay listener's
# address as Chromium sees it), FIDELITY_CDP_URL, FIDELITY_WACZ_ORIGIN and
# FIDELITY_TOKEN have no default; whoever starts the container sets them.
ENV FIDELITY_CONTROL=0.0.0.0:18500 \
    FIDELITY_REPLAY_LISTEN=0.0.0.0

COPY --from=deps /deps/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/viewer ./viewer
COPY package.json viewer.lock.json LICENSE NOTICE.md ./

# The notices this image must carry: the viewer's licence and source pointer, and
# what the image library needs. sharp (Apache-2.0) loads a prebuilt libvips
# (@img/sharp-libvips-*, LGPL-3.0-or-later) whose README lists the libraries built
# into it; NOTICE.md says where its source is. The texts of the LGPL-3.0 and of the
# GPL-3.0 it refers to are copied from the base image. Fail the build if any of
# these is missing.
RUN mkdir licenses \
    && cp /usr/share/common-licenses/LGPL-3 licenses/LGPL-3.0.txt \
    && cp /usr/share/common-licenses/GPL-3 licenses/GPL-3.0.txt \
    && test -s viewer/LICENSE && test -s viewer/SOURCE.txt && test -s NOTICE.md \
    && test -s licenses/LGPL-3.0.txt && test -s licenses/GPL-3.0.txt \
    && test -s node_modules/sharp/LICENSE \
    && ls node_modules/@img/sharp-libvips-*/README.md node_modules/@img/sharp-libvips-*/versions.json

USER node

EXPOSE 18500 18513

ENTRYPOINT ["node", "dist/main.js"]
CMD ["serve"]
