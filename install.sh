#!/usr/bin/env bash
# Twin Review: one script that sets up the three parts.
#   1. the VS Code extension   2. the `twin-review` command   3. the Claude Code skill
# Run it from a clone (./install.sh) or straight from the web:
#   curl -fsSL https://raw.githubusercontent.com/mondotwin/twin-review/main/install.sh | bash
set -euo pipefail

REPO="https://github.com/mondotwin/twin-review"
say() { printf '%s\n' "$*"; }
die() { printf 'twin-review install: %s\n' "$*" >&2; exit 1; }

command -v git >/dev/null || die "git is not installed."
command -v node >/dev/null || die "Node.js is not installed (18 or later is needed): https://nodejs.org"
[ "$(node -p 'Number(process.versions.node.split(".")[0]) >= 18')" = "true" ] || die "Node.js 18 or later is needed; this is $(node -v)."

CODE="${TWIN_REVIEW_CODE:-}"
if [ -z "$CODE" ]; then
  if command -v code >/dev/null; then CODE="code"
  elif [ -x "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" ]; then CODE="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
  else die "the VS Code command 'code' was not found. In VS Code: Cmd+Shift+P, 'Shell Command: Install code command in PATH', then run this again."
  fi
fi

# Where the code lives: this checkout, or a clone kept in ~/.twin-review.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [ -n "$HERE" ] && [ -f "$HERE/package.json" ] && grep -q '"name": "twin-review"' "$HERE/package.json"; then
  DIR="$HERE"
else
  DIR="${TWIN_REVIEW_HOME:-$HOME/.twin-review}"
  if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q --ff-only; else git clone -q "$REPO" "$DIR"; fi
fi

say "1/3 the VS Code extension"
VSIX="$(mktemp -d)/twin-review.vsix"
if ! curl -fsSL -o "$VSIX" "$REPO/releases/latest/download/twin-review.vsix"; then
  say "    no release file reachable: packaging from the code instead"
  (cd "$DIR" && npx --yes @vscode/vsce package --skip-license -o "$VSIX" >/dev/null)
fi
"$CODE" --install-extension "$VSIX" --force >/dev/null 2>&1 || die "VS Code refused the extension file."

say "2/3 the twin-review command"
chmod +x "$DIR/bin/twin-review.js"
if npm install -g "$DIR" >/dev/null 2>&1 && command -v twin-review >/dev/null; then
  :
else
  mkdir -p "$HOME/.local/bin"
  ln -sf "$DIR/bin/twin-review.js" "$HOME/.local/bin/twin-review"
  case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) say "    add $HOME/.local/bin to your PATH to use the command" ;; esac
fi

say "3/3 the Claude Code skill"
SKILLS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/twin-review"
mkdir -p "$SKILLS"
cp "$DIR/skill/twin-review/SKILL.md" "$SKILLS/SKILL.md"

say ""
say "Done. Two things to know:"
say "  - A VS Code window that was already open needs one reload: Cmd+Shift+P, 'Developer: Reload Window'."
say "  - If VS Code asks whether you trust a folder, say yes: the panel does not run in Restricted Mode."
say "Then, in a repository that is open in VS Code:  twin-review HEAD~1..HEAD"
say "or ask Claude Code: \"show me what changed in the last commit\"."
