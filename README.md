# Twin Review

Review a set of changes in VS Code: the file tree on the left, under each file the functions
and classes that were added, changed or removed, and the diff when you click one. The whole tree is there, changed files tagged `A`, `M`
or `D`, with filters to hide what did not change or to see only what was added.

It is driven from a terminal, so an agent can show you its work:

    twin-review                 # uncommitted changes, new files included
    twin-review main..HEAD      # a branch against main
    twin-review -c <commit>     # one commit
    twin-review --staged
    twin-review mark            # at the start of a piece of work
    twin-review --since-mark    # everything since, committed or not

The command prints what the panel shows (files, symbols, line numbers), so the agent that ran
it knows what you are looking at.

## How it works

- The CLI resolves the two sides with git and writes a small request file in the repository's
  git directory (`.git/twin-review/request.json`).
- The extension, in the window that has the repository open, sees the file, loads the changes
  and answers in `state.json` beside it. No link to click, no prompt.
- Symbols come from the language server when the file on disk is the version under review, and
  from a small built-in outline otherwise (Python, JavaScript and TypeScript, Go, Rust, shell,
  YAML, Markdown). The file's tooltip says which.

## Install

The extension (download `twin-review-*.vsix` from the [latest release](https://github.com/mondotwin/twin-review/releases/latest)):

    code --install-extension twin-review-0.2.0.vsix

The command (needs Node 18 or later):

    npm install -g github:mondotwin/twin-review

A window that was open before the install needs "Developer: Reload Window" once.

## With Claude Code

The repository carries a skill, so Claude Code runs the command when you say "show me your
changes" or "let me review what you did". Install it for yourself:

    mkdir -p ~/.claude/skills/twin-review
    curl -fsSL https://raw.githubusercontent.com/mondotwin/twin-review/main/skill/twin-review/SKILL.md \
      -o ~/.claude/skills/twin-review/SKILL.md

or for one project, the same file under `.claude/skills/twin-review/` in that repository.

## From a checkout

    npx @vscode/vsce package --allow-missing-repository --skip-license
    code --install-extension twin-review-*.vsix
    ln -sf "$PWD/bin/twin-review.js" ~/.local/bin/twin-review

## Tests

    npm test
