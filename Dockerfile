# Family Tree web server: docker compose up -d --build (see deploy/README in README.md)

FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html vite.config.ts tsconfig.json tsconfig.node.json .env.web ./
COPY public ./public
COPY src ./src
RUN npm run build:web

FROM rust:1-bookworm AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY core ./core
COPY server ./server
# the desktop crate is part of the workspace; only its manifest is needed here
COPY src-tauri/Cargo.toml ./src-tauri/Cargo.toml
RUN mkdir -p src-tauri/src && echo 'fn main() {}' > src-tauri/src/main.rs && touch src-tauri/src/lib.rs
COPY --from=web /src/dist-web ./dist-web
RUN cargo build --release -p family-tree-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates fonts-noto-core \
    && rm -rf /var/lib/apt/lists/* && useradd --system --uid 10001 --home /data family \
    && mkdir -p /data && chown family /data
COPY --from=server /src/target/release/family-tree-server /usr/local/bin/family-tree-server
ENV FT_DATA=/data FT_ADDR=0.0.0.0:8080
VOLUME /data
EXPOSE 8080
USER family
CMD ["family-tree-server"]
