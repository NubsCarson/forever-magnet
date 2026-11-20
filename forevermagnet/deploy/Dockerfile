FROM node:24-bookworm-slim AS node
FROM rust:1.98-bookworm AS toolchain
COPY --from=node /usr/local/ /usr/local/
WORKDIR /build

FROM toolchain AS code
COPY forevermagnet/Cargo.toml forevermagnet/Cargo.lock forevermagnet/
COPY forevermagnet/codec forevermagnet/codec
COPY forevermagnet/src forevermagnet/src
WORKDIR /build/forevermagnet

FROM code AS peer-build
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=fm-native,target=/build/forevermagnet/target \
    cargo build --release --locked --bin forevermagnet && cp target/release/forevermagnet /build/forevermagnet-peer

FROM code AS site-build
RUN apt-get update && apt-get install -y --no-install-recommends clang \
    && rm -rf /var/lib/apt/lists/* \
    && rustup target add wasm32-unknown-unknown && rustup component add llvm-tools
COPY LICENSE NOTICE tsconfig.base.json /build/
COPY .agents/skills/forever-magnet/SKILL.md /build/.agents/skills/forever-magnet/SKILL.md
COPY demo/surfpool/rpc.ts /build/demo/surfpool/rpc.ts
WORKDIR /build/forevermagnet/web
COPY forevermagnet/web/package.json forevermagnet/web/package-lock.json ./
RUN npm ci
COPY forevermagnet/web .
ARG FM_BROWSER_RPC=https://solana-rpc.publicnode.com
ARG FM_BROWSER_SEED_ORIGIN
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=fm-wasm,target=/build/forevermagnet/target \
    VITE_FM_RPC_URL="${FM_BROWSER_RPC}" \
    VITE_FM_SEED_PEER_URL="${FM_BROWSER_SEED_ORIGIN}" \
    VITE_FM_GATEWAY_URL=https://gateway.iqlabs.dev \
    VITE_FM_GENESIS_HASH=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d npm run build

FROM debian:bookworm-slim AS peer
COPY --from=peer-build /build/forevermagnet-peer /usr/local/bin/forevermagnet
RUN install -d -o 10001 -g 10001 /var/lib/forevermagnet
USER 10001:10001
ENTRYPOINT ["forevermagnet"]

FROM caddy:2-alpine AS site
COPY forevermagnet/deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=site-build /build/forevermagnet/web/dist/ /srv/
