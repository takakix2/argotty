# The build box for Linux releases. Built directly on a newer distro, the app would require a newer glibc /
# WebKitGTK and not start on older systems, so build on the oldest system to support (Ubuntu 22.04 LTS,
# glibc 2.35, libwebkit2gtk-4.1), as Tauri recommends. Usage: build.sh.
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive
# fcitx5-frontend-gtk3 / ibus-gtk3 are not for compiling but to be packed into the AppImage: an AppImage does
# not read the system's input modules, so without them Japanese input cannot be switched (check-im.sh stops it).
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential curl wget file ca-certificates git unzip xz-utils pkg-config rsync \
    libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf \
    fcitx5-frontend-gtk3 ibus-gtk3 \
    && rm -rf /var/lib/apt/lists/*

# Rust: bake in the version pinned by the repo's rust-toolchain.toml (1.98.1, with clippy / rustfmt), or
# rustup downloads it on every build. Raise it here when raising it there (build.sh stops on a mismatch).
ARG RUST_TOOLCHAIN=1.98.1
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:/root/.bun/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal \
    --default-toolchain "$RUST_TOOLCHAIN" --component clippy,rustfmt

# bun (frontend and tauri CLI)
RUN curl -fsSL https://bun.sh/install | bash

# Run the AppImage tooling (linuxdeploy) without FUSE
ENV APPIMAGE_EXTRACT_AND_RUN=1
WORKDIR /work
