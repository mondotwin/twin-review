# Security

If you find a security problem, please do not open a public issue. Report it privately with
"Report a vulnerability" under this repository's Security tab. We will answer there.

What to know about how the tool runs:

- The extension and the command run `git` in the repository under review. The extension does not
  run in VS Code's Restricted Mode, so it only acts on folders you have told VS Code you trust.
- `install.sh` installs the extension file published in this repository's latest release. Only the
  maintainers can publish a release or change `main`.
