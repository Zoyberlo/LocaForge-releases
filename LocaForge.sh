#!/bin/sh
# LocaForge launcher for Linux / macOS.
#
#   ./LocaForge.sh            start the app (opens your browser)
#   ./LocaForge.sh --setup    only prepare dependencies, don't start
#   ./LocaForge.sh --no-open  start without opening a browser window
#
# Requirements: Node.js >= 18 (mandatory) and Python 3 (only for Unity games).
# First run creates a local .venv with UnityPy — nothing is installed system-wide, no sudo.
set -eu

cd "$(dirname "$0")" || exit 1
APP_DIR=$(pwd)

say()  { printf '%s\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- distro-aware install hint ----------
pkg_hint() {   # $1 = what to install, e.g. "nodejs" / "python3-venv"
  if   command -v apt-get >/dev/null 2>&1; then say "   sudo apt install $1"
  elif command -v dnf     >/dev/null 2>&1; then say "   sudo dnf install $1"
  elif command -v pacman  >/dev/null 2>&1; then say "   sudo pacman -S $1"
  elif command -v zypper  >/dev/null 2>&1; then say "   sudo zypper install $1"
  else say "   install '$1' with your package manager"
  fi
}

# ---------- 1. Node (mandatory) ----------
NODE=""
for c in node nodejs; do command -v "$c" >/dev/null 2>&1 && { NODE=$c; break; }; done
[ -n "$NODE" ] || {
  say "Node.js is required but was not found."
  pkg_hint nodejs
  say "   …or install Node 20 LTS from https://nodejs.org"
  die "no Node.js"
}
NODE_MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$NODE_MAJOR" -ge 18 ] 2>/dev/null || die "Node 18+ required, found $("$NODE" -v 2>/dev/null). Please upgrade."

# ---------- 2. Frontend build ----------
if [ ! -f gui/dist/index.html ]; then
  if command -v npm >/dev/null 2>&1; then
    say "Building the interface (first run only)…"
    (cd gui && npm install --silent && npm run build --silent) || die "frontend build failed"
  else
    die "gui/dist is missing and npm is not installed. Use a release package (it ships the built UI), or install npm."
  fi
fi

# ---------- 3. Python + UnityPy (optional — Unity games only) ----------
# Godot and Unreal games need no Python at all, so a missing interpreter is a warning, never fatal.
PY=""
if [ -x "$APP_DIR/.venv/bin/python" ]; then
  PY="$APP_DIR/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY=$(command -v python3)
fi

has_unitypy() { [ -n "$PY" ] && "$PY" -c 'import UnityPy' >/dev/null 2>&1; }

if [ -n "$PY" ] && ! has_unitypy; then
  say "Setting up Python support for Unity games (first run only)…"
  venv_ok=1
  if [ ! -x "$APP_DIR/.venv/bin/python" ] || ! "$APP_DIR/.venv/bin/python" -m pip --version >/dev/null 2>&1; then
    # Modern distros block `pip install --user` (PEP 668), so use a local venv.
    # Debian/Ubuntu without python3-venv creates the FOLDER and only then fails on ensurepip, leaving a
    # half-built .venv behind. Left in place it would poison every later run (even after the user installs
    # python3-venv), so wipe it and start clean.
    rm -rf "$APP_DIR/.venv"
    if ! python3 -m venv "$APP_DIR/.venv" >/dev/null 2>&1; then
      rm -rf "$APP_DIR/.venv"
      venv_ok=0
      warn "Unity games will not be extractable: Python's venv module is missing."
      say  "   Fix it with:"; pkg_hint python3-venv
      say  "   then run this launcher again. (Godot and Unreal games work without it.)"
      PY=""
    fi
  fi
  if [ "$venv_ok" = 1 ] && [ -x "$APP_DIR/.venv/bin/python" ]; then
    PY="$APP_DIR/.venv/bin/python"
    "$PY" -m pip install --quiet --upgrade pip >/dev/null 2>&1 || true
    if "$PY" -m pip install --quiet UnityPy py7zr >/dev/null 2>&1; then
      say "Python support ready."
    else
      warn "Could not install UnityPy (no network?) — Unity games will not be extractable."
      say  "   Godot and Unreal games still work. Re-run the launcher to retry."
    fi
  fi
fi

if has_unitypy; then
  LOCAFORGE_PYTHON="$PY"; export LOCAFORGE_PYTHON
else
  [ -n "$PY" ] || warn "Python 3 not found — Unity extraction disabled (Godot and Unreal still work fully)."
fi

# ---------- 4. Run ----------
case "${1:-}" in
  --setup)   say "Setup complete."; exit 0 ;;
  --no-open) LOCAFORGE_NO_OPEN=1; export LOCAFORGE_NO_OPEN ;;
esac

say "Starting LocaForge…  (press Ctrl+C to stop)"
exec "$NODE" serve.mjs
