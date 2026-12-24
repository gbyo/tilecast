# syntax=docker/dockerfile:1.7
FROM node:26-alpine AS node-deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/dashboard/package.json apps/dashboard/package.json
COPY apps/player-web/package.json apps/player-web/package.json
COPY packages/player-runtime/package.json packages/player-runtime/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/catalog/package.json packages/catalog/package.json
COPY packages/design-tokens/package.json packages/design-tokens/package.json
COPY packages/design-tokens/*.css packages/design-tokens/
COPY packages/design-tokens/*.ts packages/design-tokens/
COPY packages/api-schema/package.json packages/api-schema/package.json
COPY packages/manifest-schema/package.json packages/manifest-schema/package.json
COPY packages/settings-schema/package.json packages/settings-schema/package.json
COPY packages/layout-schema/package.json packages/layout-schema/package.json
COPY packages/plugin-sdk/package.json packages/plugin-sdk/package.json
COPY packages/config-schema/package.json packages/config-schema/package.json
COPY packages/package-sdk/package.json packages/package-sdk/package.json
COPY packages/widget-kit/package.json packages/widget-kit/package.json
COPY packages/widget-sdk/package.json packages/widget-sdk/package.json
COPY packages/presentation-model/package.json packages/presentation-model/package.json
COPY packages/native-bridge-schema/package.json packages/native-bridge-schema/package.json
COPY packages/player-activity/package.json packages/player-activity/package.json
COPY packages/player-active-hours/package.json packages/player-active-hours/package.json
COPY packages/companion-protocol/package.json packages/companion-protocol/package.json
RUN --mount=type=cache,id=tilecast-npm,target=/root/.npm npm ci

FROM node-deps AS dashboard-build
COPY apps/dashboard apps/dashboard
# The primitives and catalog components Studio shares with the website.
COPY packages/ui packages/ui
COPY packages/catalog packages/catalog
COPY packages/player-runtime packages/player-runtime
COPY packages/manifest-schema/data-document-value-fixtures.json packages/manifest-schema/data-document-value-fixtures.json
# Studio's phone setup tests type-check against the shared HPKE fixture.
COPY packages/player-contracts/fixtures/phone-setup-envelope.json packages/player-contracts/fixtures/phone-setup-envelope.json
# Studio's template tests type-check against the Layout schema and the Server's
# font list.
COPY packages/layout-schema/schema-v2.json packages/layout-schema/schema-v2.json
COPY apps/server/internal/fonts/template_families.json apps/server/internal/fonts/template_families.json
# Studio imports the committed generated contract types
# (@tilecast/api-schema/generated/openapi). They are copied, not regenerated,
# so the image builds exactly the contract `make generated-check` pins.
COPY packages/api-schema/generated packages/api-schema/generated
# Studio discovers each bundled plugin's Studio code and manifest at build time.
COPY packages/plugin-sdk packages/plugin-sdk
COPY packages/config-schema packages/config-schema
# Studio builds the Widgets V2 runtimes and their manifests from these
# workspace sources (PR3 Studio V2 authoring shell and later migrations).
COPY packages/widget-kit packages/widget-kit
COPY packages/widget-sdk packages/widget-sdk
COPY packages/presentation-model packages/presentation-model
# Studio's native-host tests type-check against the shared bridge contract.
COPY packages/native-bridge-schema packages/native-bridge-schema
COPY packages/player-activity packages/player-activity
COPY packages/player-active-hours packages/player-active-hours
COPY widgets widgets
COPY data-sources data-sources
COPY plugins plugins
ARG TILECAST_DASHBOARD_SOURCEMAP=false
# Studio's TypeScript program can exceed Node's default 2 GiB heap.
ARG TILECAST_DASHBOARD_HEAP_MB=4096
RUN --mount=type=cache,id=tilecast-dashboard-tsbuild,target=/src/apps/dashboard/node_modules/.tmp \
    NODE_OPTIONS="--max-old-space-size=${TILECAST_DASHBOARD_HEAP_MB}" \
    TILECAST_DASHBOARD_SOURCEMAP="${TILECAST_DASHBOARD_SOURCEMAP}" npm run build --workspace @tilecast/dashboard

FROM node-deps AS player-web-build
COPY apps/player-web apps/player-web
COPY packages/player-runtime packages/player-runtime
COPY packages/manifest-schema/data-document-value-fixtures.json packages/manifest-schema/data-document-value-fixtures.json
COPY packages/api-schema/generated packages/api-schema/generated
COPY packages/plugin-sdk packages/plugin-sdk
COPY packages/package-sdk packages/package-sdk
COPY packages/config-schema packages/config-schema
COPY packages/widget-kit packages/widget-kit
COPY packages/widget-sdk packages/widget-sdk
COPY packages/presentation-model packages/presentation-model
COPY packages/native-bridge-schema packages/native-bridge-schema
# Browser Player shares Activity and active-hours policy with the Linux Player.
# Vite resolves both from src through the package's import condition.
COPY packages/player-activity packages/player-activity
COPY packages/player-active-hours packages/player-active-hours
# The Companion bridge imports the page protocol from src, and the capability
# providers import the versioned registry JSON by relative path.
COPY packages/companion-protocol packages/companion-protocol
COPY packages/player-contracts/player-capabilities.json packages/player-contracts/player-capabilities.json
COPY widgets widgets
COPY data-sources data-sources
COPY plugins plugins
RUN npm run build --workspace @tilecast/player-web

FROM golang:1.27-alpine AS server
RUN apk add --no-cache ca-certificates git
# Build identity injected into apps/server/internal/version. Development is
# the default so an unparameterized local build can never claim to be Stable.
# Stable and Beta releases inject VERSION_NUMBER and VERSION_CHANNEL from the
# vX.Y.Z or vX.Y.Z-beta.N release tag (.github/workflows/server-release.yml).
ARG VERSION_NUMBER=0.0.0-dev
ARG VERSION_CHANNEL=development
ARG VERSION_COMMIT=local
ARG VERSION_DATE=development
# The server module replaces the bundled plugins and the plugin SDK with their
# directories in this repository, so all three modules keep their repository
# layout here.
ENV GOWORK=off
WORKDIR /src
COPY apps/server/go.mod apps/server/go.sum apps/server/
COPY plugins/go.mod plugins/go.sum plugins/
COPY packages/plugin-sdk/go/go.mod packages/plugin-sdk/go/go.sum packages/plugin-sdk/go/
COPY packages/config-schema/go/go.mod packages/config-schema/go/go.sum packages/config-schema/go/
COPY packages/package-sdk/go/go.mod packages/package-sdk/go/
COPY widgets/go.mod widgets/
COPY data-sources/go.mod data-sources/
RUN --mount=type=cache,id=tilecast-go-mod,target=/go/pkg/mod \
    cd apps/server && go mod download
COPY packages/plugin-sdk/go packages/plugin-sdk/go
COPY packages/config-schema/go packages/config-schema/go
COPY packages/package-sdk/go packages/package-sdk/go
COPY plugins plugins
COPY widgets widgets
COPY data-sources data-sources
COPY apps/server apps/server
COPY --from=dashboard-build /src/apps/dashboard/dist/ apps/server/internal/web/static/
COPY --from=player-web-build /src/apps/player-web/dist/ apps/server/internal/web/player-static/
WORKDIR /src/apps/server
RUN --mount=type=cache,id=tilecast-go-mod,target=/go/pkg/mod \
    --mount=type=cache,id=tilecast-go-build,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X github.com/tilecast/tilecast/apps/server/internal/version.Version=${VERSION_NUMBER} -X github.com/tilecast/tilecast/apps/server/internal/version.Channel=${VERSION_CHANNEL} -X github.com/tilecast/tilecast/apps/server/internal/version.Commit=${VERSION_COMMIT} -X github.com/tilecast/tilecast/apps/server/internal/version.Date=${VERSION_DATE}" -o /out/tilecast-server ./cmd/tilecast-server

FROM alpine:3.25
# The tilecast account keeps uid 100 and gid 101, the values earlier images
# received by allocation. Existing /data volumes are owned by these IDs, and
# Tilecast Managed delivers secret files to them. If a base image update
# claims either ID, this step fails instead of changing ownership silently.
RUN apk add --no-cache ca-certificates tzdata ffmpeg && addgroup -S -g 101 tilecast && adduser -S -u 100 -G tilecast tilecast
WORKDIR /app
COPY --from=server /out/tilecast-server /usr/local/bin/tilecast-server
RUN mkdir -p /data/media/originals /data/media/variants /data/media/thumbnails /data/media/uploads /data/media/trash /data/updates /data/secrets && chmod 0700 /data/secrets && chown -R tilecast:tilecast /data
USER tilecast
EXPOSE 8080
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/tilecast-server"]
