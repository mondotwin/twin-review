---
name: twin-review
description: Use when the user asks to see, show or review changes in VS Code: "show me your changes", "show me exactly your differences", "let me review what you did", "open the diff of this branch", "show me that commit". Opens the Twin Review panel (file tree, changed symbols, diffs on click) with the `twin-review` command.
---

# Twin Review

`twin-review` opens the user's VS Code on a set of changes: the files, the functions and
classes changed in each, and the diff on click. Run it in the repository (or pass `-C <dir>`).

Pick the form that matches what the user asked to see:

| The user wants | Run |
|---|---|
| What you changed and have not committed | `twin-review` |
| Everything you did in this piece of work, committed or not | `twin-review --since-mark` (needs `twin-review mark` at the start) |
| A branch against main | `twin-review main...HEAD` (three dots: from where the branch left main) |
| One commit | `twin-review -c <sha>` |
| Two points | `twin-review A..B` |
| What is staged | `twin-review --staged` |

Rules:

- At the start of a task that will change files, run `twin-review mark` once. It records the
  current state without touching the stash, the index or the files.
- Work in another worktree is reviewed there: `twin-review -C <worktree> ...`.
- The command prints the files and symbols the panel shows. Use that list to tell the user in
  two or three lines what to look at first; do not paste it back whole.
- If it fails with "VS Code did not answer", say so and give its message; do not fall back to
  pasting a diff unless the user asks.
- If the command is not found, it is not installed on this machine: say so and point to
  https://github.com/mondotwin/twin-review (the extension from its releases, the command with
  `npm install -g github:mondotwin/twin-review`). Do not install it without being asked.
