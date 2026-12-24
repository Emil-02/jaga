#!/usr/bin/env bash
set -euo pipefail

JAGA_INSTALL_DIR="${JAGA_INSTALL_DIR:-$HOME/.local/bin}"
JAGA_VERSION="${JAGA_VERSION:-latest}"
JAGA_BINARIES="${JAGA_BINARIES:-jaga jaga-mcp jaga-diff}"
JAGA_REPO="${JAGA_REPO:-Emil-02/jaga}"
JAGA_FORCE="${JAGA_FORCE:-0}"

FORCE=0
for arg in "$@"; do
  case "$arg" in
    --force|-f) FORCE=1 ;;
    -h|--help)
      printf '%s\n' \
        "Pemakaian: install.sh [--force]" "" \
        "Env: JAGA_INSTALL_DIR, JAGA_VERSION, JAGA_BINARIES, JAGA_REPO, JAGA_OS, JAGA_ARCH, JAGA_FORCE=1"
      exit 0
      ;;
    *) printf 'jaga: argumen tidak dikenal: %s\n' "$arg" >&2; exit 2 ;;
  esac
done
[ "$JAGA_FORCE" = "1" ] && FORCE=1

case "$JAGA_INSTALL_DIR" in
  /*) ;;
  *) JAGA_INSTALL_DIR="$PWD/$JAGA_INSTALL_DIR" ;;
esac

log() { printf 'jaga: %s\n' "$*" >&2; }
die() { log "$*"; exit 1; }
need() { command -v "$1" >/dev/null 2>&1; }

detect_os() {
  case "$(uname -s)" in
    Linux) printf 'linux\n' ;;
    Darwin) printf 'darwin\n' ;;
    MINGW*|MSYS*|CYGWIN*) printf 'windows\n' ;;
    *) die "OS tidak didukung: $(uname -s)" ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) printf 'amd64\n' ;;
    arm64|aarch64) printf 'arm64\n' ;;
    *) die "arsitektur tidak didukung: $(uname -m)" ;;
  esac
}

OS="${JAGA_OS:-$(detect_os)}"
ARCH="${JAGA_ARCH:-$(detect_arch)}"

resolve_version() {
  local json tag
  if [ "$JAGA_VERSION" != "latest" ]; then
    printf '%s\n' "$JAGA_VERSION"
    return 0
  fi
  need curl || return 1
  json="$(curl -fsSL --retry 3 "https://api.github.com/repos/${JAGA_REPO}/releases/latest")" || return 1
  tag="$(printf '%s\n' "$json" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$tag" ] || return 1
  printf '%s\n' "$tag"
}

installed_version() {
  [ -x "$JAGA_INSTALL_DIR/jaga" ] || return 1
  "$JAGA_INSTALL_DIR/jaga" version 2>/dev/null | awk '{print $2; exit}'
}

go_install() {
  need go || die "curl/tar tidak tersedia dan Go tidak ditemukan. Pasang curl + tar atau Go."
  local bin pkg
  for bin in $JAGA_BINARIES; do
    case "$bin" in
      jaga|jaga-mcp|jaga-diff) pkg="cmd/$bin" ;;
      *) die "binary tidak dikenal untuk go install: $bin" ;;
    esac
    log "go install github.com/${JAGA_REPO}/${pkg}@${VER}"
    GOBIN="$JAGA_INSTALL_DIR" go install "github.com/${JAGA_REPO}/${pkg}@${VER}"
  done
}

VER=""
if ! VER="$(resolve_version)"; then
  log "rilis terbaru tidak dapat diresolusi; fallback ke go install."
  VER=latest
  mkdir -p "$JAGA_INSTALL_DIR"
  go_install
  exit 0
fi

NUM="${VER#v}"
TAG="$VER"
case "$TAG" in
  v*) ;;
  *) TAG="v$TAG" ;;
esac
VER="$TAG"

current="$(installed_version || true)"
if [ "$FORCE" != "1" ] && [ "$current" = "$NUM" ]; then
  log "jaga $NUM sudah terpasang di $JAGA_INSTALL_DIR (lewati; pakai --force untuk memaksa)."
  exit 0
fi

mkdir -p "$JAGA_INSTALL_DIR"

expected=""
for bin in $JAGA_BINARIES; do
  if [ "$OS" = "windows" ]; then
    expected="$expected ${bin}.exe"
  else
    expected="$expected $bin"
  fi
done

TMP="$(mktemp -d)"
STAGE=""
cleanup() {
  [ -z "$TMP" ] || rm -rf "$TMP"
  [ -z "$STAGE" ] || rm -rf "$STAGE"
}
trap cleanup EXIT

BASE_URL="https://github.com/${JAGA_REPO}/releases/download/${TAG}"
ASSET="jaga_${NUM}_${OS}_${ARCH}.tar.gz"
use_go=0

if ! need curl || ! need tar; then
  use_go=1
elif ! curl -fsSL --retry 3 -o "$TMP/$ASSET" "${BASE_URL}/${ASSET}"; then
  log "aset $ASSET tidak ditemukan di rilis $TAG."
  use_go=1
elif ! curl -fsSL --retry 3 -o "$TMP/checksums.txt" "${BASE_URL}/checksums.txt"; then
  log "checksums.txt tidak ditemukan di rilis $TAG."
  use_go=1
fi

if [ "$use_go" = "0" ]; then
  line="$(grep -F "  $ASSET" "$TMP/checksums.txt" | head -n 1 || true)"
  if [ -z "$line" ]; then
    log "checksum untuk $ASSET tidak ada; fallback ke go install."
    use_go=1
  elif ! (cd "$TMP" && printf '%s\n' "$line" | sha256sum -c - 2>/dev/null); then
    if ! (cd "$TMP" && printf '%s\n' "$line" | shasum -a 256 -c 2>/dev/null); then
      log "verifikasi sha256 gagal; fallback ke go install."
      use_go=1
    fi
  fi
fi

if [ "$use_go" = "0" ]; then
  STAGE="$(mktemp -d "${JAGA_INSTALL_DIR}/.jaga.XXXXXX")"
  if ! tar -xzf "$TMP/$ASSET" -C "$STAGE" $expected; then
    log "ekstraksi aset gagal; fallback ke go install."
    use_go=1
  else
    for name in $expected; do
      if [ ! -f "$STAGE/$name" ]; then
        log "binary $name tidak ada di aset; fallback ke go install."
        use_go=1
        break
      fi
    done
  fi
fi

if [ "$use_go" = "1" ]; then
  go_install
  log "selesai: ${JAGA_BINARIES} terpasang di $JAGA_INSTALL_DIR lewat go install."
  exit 0
fi

for name in $expected; do
  chmod +x "$STAGE/$name"
  mv -f "$STAGE/$name" "$JAGA_INSTALL_DIR/$name"
done

log "selesai: ${JAGA_BINARIES} (jaga $NUM) terpasang di $JAGA_INSTALL_DIR."
printf '%s\n' "Tambahkan ke PATH bila belum ada: export PATH=\"$JAGA_INSTALL_DIR:\$PATH\""
