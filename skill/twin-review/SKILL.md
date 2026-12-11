---
name: twin-review
description: Use when the user asks to see, show or review changes in VS Code ("show me your changes", "show me exactly your differences", "let me review what you did", "open the diff of this branch", "show me that commit"), or asks to be shown where something is in the code or how a part of it works ("show me where we check the password", "walk me through how login works", "point me to the code that does X", "highlight it"). Opens the Twin Review panel (file tree, changed or highlighted symbols, the diff or the lines on click) with the `twin-review` command.
---

# Twin Review

`twin-review` shows a set of changes in the user's VS Code: the files, the functions and
classes changed in each, and the diff on click. Run it in the repository (or pass `-C <dir>`).
The review is added to a list in a window the user already has open, whatever repository or
worktree it is of; no new window is opened.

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

- Give every review a name and a description, both written for a person to read:
  `twin-review main...HEAD --name "retry queue" --about "Failed sends are now retried three
  times before the queue gives up. You asked for it after the messages lost on Tuesday."`
  The panel lists the reviews by name and shows the description above the tree.
- `--name`: a few words the user would use for this work. When they asked about someone's
  work, start with that person ("Nicola: energy sources"); otherwise use the keyword of the
  task they gave you. Never a pull-request number, ticket id, commit id or branch name alone:
  a number may follow the words when it helps ("retry queue, PR 350").
- `--about`: one or two plain sentences, in the language the user writes in. First what these
  changes are, then why the user is shown them: the task they asked for. No commit ids and no
  list of files; the panel shows those.
- Good: `--name "Nicola: energy sources" --about "The two energy sources Nicola added this
  week, with their tests. You asked to read his work before it is merged."`
- Good, for a user who writes in Italian: `--name "README: video orizzontale" --about "Il video
  in cima al README ora è largo e più leggero da caricare. L'hai chiesto prima di pubblicarlo."`
- Bad: `--name "PR 350 and PR 301"`. Numbers tell the user nothing: name the work ("retry
  queue and login fix"). Bad: `--about "Diff of main...HEAD at e8ad25c, 12 files."` It repeats
  the panel and says neither what changed nor why.
- The same name in the same repository replaces that review and its description, so reuse the
  name to refresh one and choose a new name to add one beside it.
- At the start of a task that will change files, run `twin-review mark` once. It records the
  current state without touching the stash, the index or the files.
- Work in another worktree is reviewed there: `twin-review -C <worktree> ...`.
- The command prints the files and symbols the panel shows. Use that list to tell the user in
  two or three lines what to look at first; do not paste it back whole.
- If it fails with "VS Code did not answer", say so and give its message; do not fall back to
  pasting a diff unless the user asks.

## Highlights: places in the code, not changes

When the user asks where something is or how a part of the code works, and asks to be shown,
answer in the chat and put the places in the panel with `twin-review highlight`. Nothing is
compared: the tree shows the code as it is, with the files and functions you point at in blue,
and a click opens the file with those lines tinted.

    twin-review highlight --name "how login works" \
        --about "A request is checked, then a session is made. You asked how login works." <<'EOF'
    routes/login.js:12-40      the request arrives here
    auth/password.js:8-31      the password is checked
    auth/session.js:50-72      the session is created
    EOF

- Read the code first. Give only places you have opened, with the line numbers you saw: the
  command refuses a file that is not there and a line past the end of its file.
- A place is `path:12-40`, `path:12` or `path` (the whole file), then a few words. One per line
  on standard input, or one per argument. Paths are read from the current directory or from the
  repository's root; `-C <dir>` names another repository.
- Give the whole function, class or block you mean, from its first line to its last, or the few
  lines inside it that matter. Name a whole file only when the file itself is the answer.
- Five to fifteen places answer most questions. Leave out what the user does not need to open.
- The words after a place say what it does in your answer ("the password is checked"), in the
  language the user writes in. Not the function's name: the panel finds and shows it.
- `--name` is the question in a few words; `--about` is the answer in one or two sentences, then
  what the user asked. The rules for names above hold here too.
- The panel lists the places in the order of the file tree. The order of the story (first this,
  then that) goes in your answer in the chat, with the names the command printed.
- `--at <ref>` points into a branch or a commit that is not checked out: "how does Nicola's
  branch cache the answers" is `twin-review highlight --at nicola/cache ...`.
- When the user asked only a question and your answer names places in several files, offer the
  highlight in one line; open it unasked only if they have asked for that before.
- For what changed, use a review, not a highlight.
- If it fails with "from before highlights", the window runs an older Twin Review: say so, and
  that the window needs "Developer: Reload Window" (and the installer first, if the extension
  itself is old).
- If the command is not found, it is not installed on this machine: say so and offer to install
  it with `curl -fsSL https://raw.githubusercontent.com/mondotwin/twin-review/main/install.sh | bash`.
  Do not install it without being asked.
