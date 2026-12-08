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

    twin-review main...HEAD --name "retry queue"      # a few words: the review's name in the list

The command prints what the panel shows (files, symbols, line numbers), so the agent that ran
it knows what you are looking at.

## Many reviews, one window

Agents ask for many reviews, of many repositories and worktrees. They all arrive in a window you
already have open, and none opens another:

- Above the tree, **Reviews** lists the reviews this window was asked for, by name, the newest
  first. Click one to put it on show; the cross closes it.
- The line above the tree names the review on show and its two sides. Each review keeps the
  level its tree was left at.
- A review asked again under the same name, in the same repository, replaces the one of that
  name. Without `--name` the two sides are the name.
- The window asked is the one that has the repository open if there is one, otherwise the one you
  used last. VS Code is started only when no window is open.
- The list lives in the window's memory. Closing the window loses it; asking again brings a
  review back.

## How it works

- Every window that runs the extension keeps a small folder of its own under
  `~/.local/state/twin-review/windows/`, which says what the window has open and when it last had
  the focus.
- The CLI resolves the two sides with git, picks a window and drops a request file in its folder.
  The window loads the changes and answers in a file beside it. No link to click, no prompt.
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

## Update

Run the installer again, the same line as above. It brings the command, the extension and the
skill to the latest version together. Then reload each open VS Code window once (Cmd+Shift+P,
"Developer: Reload Window"): a window keeps the old extension until it is reloaded.

The command and the extension must be of the same version. Since 0.4.0 they talk in a new way,
so a new command gets no answer from a window still on 0.3: `twin-review` says "VS Code did not
answer" until the window is reloaded.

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
