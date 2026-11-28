# Twin Review

Review a set of changes in VS Code: the file tree on the left, under each file the functions
and classes that were added, changed or removed, and the diff when you click one.

We find our way around a code base by its file tree, so the review starts there:

- The whole tree, closed, with the folders that hold changes coloured (green: only new files,
  red: only removed ones, yellow: changes) and the number of changed files beside them.
- `L1` `L2` `L3` `L4` open the tree one level at a time, only along the folders that hold
  changes. One more button opens them all.
- Changed files are tagged `A`, `M` or `D`. Filters hide what did not change, or show only what
  was added.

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

The simple way: paste this into Claude Code.

    Set up https://github.com/mondotwin/twin-review for me

Or run the installer yourself:

    curl -fsSL https://raw.githubusercontent.com/mondotwin/twin-review/main/install.sh | bash

It installs three things: the VS Code extension, the `twin-review` command and the Claude Code
skill. It needs git, Node 18 or later and VS Code's `code` command.

Afterwards:

- A VS Code window that was already open needs one reload (Cmd+Shift+P, "Developer: Reload Window").
- If VS Code asks whether you trust a folder, say yes: the panel does not run in Restricted Mode.

### For an agent asked to set this up

Clone this repository and run `./install.sh` (or the curl line above). Do not install the parts
by hand. Then tell the person the two "afterwards" points, and offer to show the last commit
with `twin-review HEAD~1..HEAD` in a repository they have open in VS Code.

### By hand

    code --install-extension twin-review.vsix      # from the latest release
    npm install -g github:mondotwin/twin-review
    mkdir -p ~/.claude/skills/twin-review
    curl -fsSL https://raw.githubusercontent.com/mondotwin/twin-review/main/skill/twin-review/SKILL.md \
      -o ~/.claude/skills/twin-review/SKILL.md

## Tests

    npm test

## Licence

Free and open source, under the MIT licence. Use it, change it, ship it.
