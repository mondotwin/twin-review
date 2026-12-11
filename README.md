# Twin Review

**See what your coding agent changed, in VS Code.** Twin Review is a free, open-source VS Code
extension with a command-line tool. Ask Claude Code, or any agent that can run a shell command,
to "show me what you changed": the review opens in the VS Code window you already have, as the
repository's file tree, with the functions and classes that were added, changed or removed under
each file, and the diff when you click one.

The same panel answers questions about code that did not change. Ask "where do we check the
password?" and the agent highlights the places on the tree, each with a few words on why.

<p align="center">
  <img src="docs/demo.webp" width="900"
       alt="Twin Review in VS Code: Claude Code is asked to show what changed, the file tree opens level by level, a click on a changed function shows its diff, and three named reviews from three worktrees share one window">
</p>

<p align="center"><sub>46 seconds. The same video in full quality:
<a href="https://github.com/mondotwin/twin-review/releases/download/v0.4.0/twin-review-demo.mp4">download the MP4</a>.</sub></p>

## Install

Paste this into Claude Code:

    Set up https://github.com/mondotwin/twin-review for me

Or run the installer yourself:

    curl -fsSL https://raw.githubusercontent.com/mondotwin/twin-review/main/install.sh | bash

It installs three things: the VS Code extension, the `twin-review` command and the Claude Code
skill. It needs git, Node 18 or later and VS Code's `code` command.

Afterwards:

- A VS Code window that was already open needs one reload (Cmd+Shift+P, "Developer: Reload Window").
- If VS Code asks whether you trust a folder, say yes: the panel does not run in Restricted Mode.

## Why

An agent's terminal shows its edits as one long diff, in the order it made them. We find our way
around a code base by its file tree, so the review starts there:

- The whole tree, closed, with the folders that hold changes coloured (green: only new files,
  red: only removed ones, yellow: changes) and the number of changed files beside them.
- `L1` `L2` `L3` `L4` open the tree one level at a time, only along the folders that hold
  changes. One more button opens them all.
- Changed files are tagged `A`, `M` or `D`, with the lines added and removed. Under each one,
  the functions, methods and classes that were added, changed or removed.
- A click on a file or a symbol opens VS Code's own diff editor, at that place.
- Filters hide what did not change, or show only what was added.

## Ask for a review

In Claude Code, in plain words:

- "show me what you changed"
- "show me everything you did in this session"
- "show me this branch against main"
- "show me that commit"
- "show me what Sara changed this week"

The agent works out the two sides with git and runs the command. You can run it yourself too:

    twin-review                 # uncommitted changes, new files included
    twin-review main...HEAD     # a branch, from where it left main
    twin-review A..B            # any two points
    twin-review -c <commit>     # one commit
    twin-review --staged
    twin-review mark            # at the start of a piece of work
    twin-review --since-mark    # everything since, committed or not
    twin-review -C ../other-worktree main...HEAD --name "retry queue"
    twin-review main...HEAD --name "retry queue" \
        --about "Failed sends are retried three times. You asked for it on Tuesday."

The command prints what the panel shows (files, symbols, line numbers), so the agent that ran
it knows what you are looking at and can tell you where to start.

## Ask where something is

A review shows what changed. A highlight shows places in the code as it is, for a question about
it:

- "show me where we check the password"
- "walk me through how a request reaches the window"
- "point me to what Nicola's branch does with the cache"

The agent reads the code, then names the places:

    twin-review highlight --name "how login works" \
        --about "A request is checked, then a session is made. You asked how login works." <<'EOF'
    routes/login.js:12-40      the request arrives here
    auth/password.js:8-31      the password is checked
    auth/session.js:50-72      the session is created
    EOF

It is the same panel, so you read it the same way:

- The whole tree, with the files that hold a place in blue and the number of them on each folder.
  The levels and the "hide the rest" button work as in a review.
- Under each file, its places, named by the function or class around the lines, with the agent's
  words beside the name.
- A click opens the file itself at the place. Its lines are tinted, with the note at the end of
  the first one, for as long as the highlight is on show.
- A highlight sits in the same list as the reviews, under its name.

A place is `path`, `path:12` or `path:12-40`, then a few words. Give them as arguments or one per
line on standard input; a line of `grep -n` reads as it is. A place that is not in the code is
refused, with the reason: no such file, or a line past the file's end. `--at <ref>` highlights in
a branch or a commit instead of the files on disk.

## Many reviews, one window

Agents ask for many reviews, of many repositories and worktrees. They all arrive in a window you
already have open, and none opens another:

- Above the tree, **Reviews** lists the reviews this window was asked for, by name, the newest
  first. Click one to put it on show; the cross closes it.
- `--name "retry queue"` gives a review its name, in a few words. `--about "..."` adds a
  sentence or two: what the changes are and why you are shown them. Above the tree you read
  the name and the description of the review on show, then its two sides and what changed;
  hovering a review in the list says the same. Each review keeps the level its tree was left at.
- A review asked again under the same name, in the same repository, replaces the one of that
  name, description included. Without `--name` the two sides are the name.
- The window asked is the one that has the repository open if there is one, otherwise the one you
  used last. VS Code is started only when no window is open.
- The list lives in the window's memory. Closing the window loses it; asking again brings a
  review back.

## Questions

**How do I review what Claude Code changed?**
Install Twin Review and ask Claude Code "show me what you changed". It runs `twin-review`, and
the changes open in VS Code as a file tree with the changed functions under each file. For
everything it did in a task, committed or not, the agent runs `twin-review mark` at the start
and `twin-review --since-mark` at the end; the skill tells it to.

**How do I review several agents, or several git worktrees, without a window for each?**
Each agent names its review (`twin-review -C <worktree> main...HEAD --name "refunds"`). They all
land in one list, in one VS Code window, and you click from one to the next. The window does not
need to have those repositories open.

**Does it work with agents other than Claude Code?**
The review is opened by a shell command, and the command does not know which agent runs it, so
Codex CLI, Gemini CLI, Aider, OpenCode and the like can run it. The installer adds a skill for
Claude Code only; for another agent, put the instructions of
[`skill/twin-review/SKILL.md`](skill/twin-review/SKILL.md) in its own instructions file. We use
it with Claude Code every day; the others are untested.

**How is it different from VS Code's Source Control view?**
Source Control shows the uncommitted changes of the folders the window has open, as the changed
files. Twin Review shows any two sides (uncommitted work, a branch against main, one commit, a
range, everything since a mark) of any repository or worktree on the machine. It keeps the
unchanged files in the tree, so you see where the changes sit, lists the changed functions and
classes under each file, and is opened by one command an agent can run.

**How is it different from `git diff`, or from the diff the agent prints?**
The changes are the same. A diff is one long text in the order of the files; Twin Review is the
project's tree, opened as far as you want, with the diff of one function one click away.

**Can it show me code that did not change?**
Yes, with a highlight: `twin-review highlight path:12-40 "why this place matters"`. Ask the agent
"show me where..." or "walk me through how...". The places open on the same tree as a review,
and a click opens the file with those lines tinted. Nothing is compared.

**Is it a pull-request tool?**
No. It is for reading changes on your own machine, before or after they are committed. It does
not comment, approve, or talk to GitHub or any other host.

**Does it send my code anywhere?**
No. The extension and the command run git on your machine and talk to each other through small
files under `~/.local/state/twin-review/`. There is no network call, no telemetry and no account.

**Does it change my repository?**
No. It reads with git and never stages, commits, checks out or edits a file. `twin-review mark`
writes one commit object that no branch points to (`git stash create`, which leaves the stash
alone) and a small file under `.git/twin-review/`.

**Which languages get the list of changed functions?**
Every language whose VS Code extension answers with symbols, when the file on disk is the version
under review. Otherwise a small built-in outline reads Python, JavaScript and TypeScript, Go,
Rust, shell, YAML and Markdown. The file's tooltip says which was used. A file of any other kind
still shows, with its diff.

**Does it work on Linux and Windows, in Cursor or VSCodium?**
It is built and used on macOS with VS Code 1.85 or later. The installer is a bash script and the
extension has no native part, so Linux should work, and Windows through WSL or the steps "by
hand" below; `TWIN_REVIEW_CODE=<the editor's command>` tells the installer which editor to
install into. None of these is tested yet: reports are welcome.

**What does it cost?**
Nothing. MIT licence, no account, no paid tier.

## How it works

- Every window that runs the extension keeps a small folder of its own under
  `~/.local/state/twin-review/windows/`, which says what the window has open and when it last had
  the focus.
- The CLI resolves the two sides with git, picks a window and drops a request file in its folder.
  The window loads the changes and answers in a file beside it. No link to click, no prompt.
- Symbols come from the language server when the file on disk is the version under review, and
  from the built-in outline otherwise.
- A highlight travels the same way, as a list of places instead of two sides. The window names
  each place by the symbol around its lines.

## Update

Run the installer again, the same line as above. It brings the command, the extension and the
skill to the latest version together. Then reload each open VS Code window once (Cmd+Shift+P,
"Developer: Reload Window"): a window keeps the old extension until it is reloaded.

The command and the extension must be of the same version. Since 0.4.0 they talk in a new way,
so a new command gets no answer from a window still on 0.3: `twin-review` says "VS Code did not
answer" until the window is reloaded. Highlights came with 0.6.0: a window still on 0.5 shows
reviews as before, and `twin-review highlight` says that the window must be reloaded.

### For an agent asked to set this up

Clone this repository and run `./install.sh` (or the curl line above). Do not install the parts
by hand. Then tell the person the two "afterwards" points, and offer to show the last commit
with `twin-review HEAD~1..HEAD --name "last commit"` in a repository they have on their machine.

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

From [MondoTwin](https://www.mondotwin.com).
