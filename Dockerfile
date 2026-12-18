# Multi-stage Dockerfile for filters-compiler
# Dependencies are cached until package.json/pnpm-workspace.yaml/pnpm-lock.yaml change
# Each stage can be built independently via --target

FROM adguard/node-ssh:22.23--1 AS base
SHELL ["/bin/bash", "-lc"]

WORKDIR /compiler

# pnpm store directory — set once here, no need for pnpm config set in every RUN
ENV pnpm_config_store_dir=/pnpm-store

# ============================================================================
# Stage: deps
# Cached until package.json/pnpm-workspace.yaml/pnpm-lock.yaml changes
# ============================================================================
FROM base AS deps

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./

# --ignore-scripts: skips husky install (prepare script) which requires a git repo
RUN --mount=type=cache,target=/pnpm-store,id=compiler-pnpm \
    pnpm install \
        --frozen-lockfile \
        --ignore-scripts \
        --prefer-offline

# ============================================================================
# Stage: source
# Cached until source code changes
# Has source + node_modules
# ============================================================================
FROM deps AS source

COPY . /compiler

# ============================================================================
# Stage: test-output
# Runs lint, builds the library, and runs vitest unit tests.
# Used as the Node.js 22.23 CI target: `docker build --target test-output .`
# fails if lint, build, or tests fail. The Node.js version matrix job in ci.yml
# (Node.js 22.23.5 and 24) runs the same `pnpm run ci` command directly on the
# runner.
# ============================================================================
FROM source AS test-output

ARG BUILD_RUN_ID=""

RUN --mount=type=cache,target=/pnpm-store,id=compiler-pnpm \
    echo "${BUILD_RUN_ID}" > /tmp/.build-run-id && \
    pnpm run ci

# ============================================================================
# Stage: build
# Builds the library and creates the npm package tarball for publishing
# ============================================================================
FROM source AS build

ARG BUILD_RUN_ID=""

# Optional package version for local builds. CI injects the release version
# into package.json before building the image; locally this arg is required
# because package.json has no version field and pnpm pack needs one.
ARG VERSION=""

RUN --mount=type=cache,target=/pnpm-store,id=compiler-pnpm \
    echo "${BUILD_RUN_ID}" > /tmp/.build-run-id && \
    if [ -n "${VERSION}" ]; then npm pkg set version="${VERSION}"; fi && \
    pnpm build && \
    pnpm pack --out filters-compiler.tgz && \
    mkdir -p /out/artifacts && \
    mv filters-compiler.tgz /out/artifacts/

FROM scratch AS build-output
COPY --from=build /out/artifacts/ /
