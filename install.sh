#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "🔧 Setting up expo-gum-pilot from $REPO_ROOT ..."

# 1. Ensure Node.js >= 18 is installed
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required. Install Node.js first: https://nodejs.org" >&2
  exit 1
fi

# 2. Check / install Charm Gum
if ! command -v gum >/dev/null 2>&1; then
  echo "📦 Installing Charm Gum CLI..."
  if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
    brew install gum
  elif command -v apt-get >/dev/null 2>&1; then
    sudo mkdir -p /etc/apt/keyrings
    curl -fsSL https://repo.charm.sh/apt/gpg.key | sudo gpg --dearmor --yes -o /etc/apt/keyrings/charm.gpg
    echo "deb [signed-by=/etc/apt/keyrings/charm.gpg] https://repo.charm.sh/apt/ * *" | sudo tee /etc/apt/sources.list.d/charm.list >/dev/null
    sudo apt-get update && sudo apt-get install -y gum
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --noconfirm gum
  elif command -v go >/dev/null 2>&1; then
    go install github.com/charmbracelet/gum@latest
  else
    echo "Please install Charm Gum manually: https://github.com/charmbracelet/gum#installation" >&2
    exit 1
  fi
else
  echo "✓ Gum already installed: $(gum --version)"
fi

# 3. Install npm dependencies (@google/genai)
echo "📦 Installing npm dependencies..."
(cd "$REPO_ROOT" && npm install)

# 4. Make CLI executable and link into ~/.local/bin
chmod +x "$REPO_ROOT/bin/expo-pilot"
INSTALL_BIN_DIR="${HOME}/.local/bin"
mkdir -p "$INSTALL_BIN_DIR"
ln -sf "$REPO_ROOT/bin/expo-pilot" "$INSTALL_BIN_DIR/expo-pilot"

echo ""
echo "✅ Installed! Linked: $INSTALL_BIN_DIR/expo-pilot -> $REPO_ROOT/bin/expo-pilot"
if [[ ":$PATH:" != *":$INSTALL_BIN_DIR:"* ]]; then
  echo "ℹ️  Add ~/.local/bin to your PATH if not already present:"
  echo "   export PATH=\"\$HOME/.local/bin:\$PATH\""
fi
echo ""
echo "Run 'expo-pilot' inside any Expo repo (or 'expo-pilot --repo /path/to/your-expo-app')."
