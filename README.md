# gitdiff

A read-only terminal viewer for git history and diffs. See [ROADMAP.md](ROADMAP.md) for the plan.

## Layout

- `packages/core`: git access, parsing and graph layout. No UI code.
- `packages/tui`: the Ink terminal UI and the `gitdiff` command.
- `scripts/fixtures`: builds the throwaway test repositories.

## Development

Requires Node 22.12 or newer and git 2.28 or newer.

```bash
npm install
npm test             # builds the fixture repos into a temp dir, then runs Vitest
npm run lint
npm run typecheck
npm run format:check
npm run build
```

`npm run fixtures -- <dir>` builds the fixture repositories into `<dir>` (default `.fixtures/`) so you can inspect them with git. Each one covers a case parsers get wrong:

| Fixture    | Covers                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------- |
| `empty`    | A repository with no commits.                                                                     |
| `linear`   | An empty commit, a 300-character subject, wide characters and emoji, tags on commits behind HEAD. |
| `merges`   | A two-parent merge and a four-parent octopus merge.                                               |
| `renames`  | Exact and edited renames, binary files, a mode change, a deletion.                                |
| `encoding` | A Latin-1 message with an encoding header, and a message with invalid UTF-8 bytes.                |
| `hostile`  | Escape sequences in subject, body and author name; refs named like command-line options.          |
| `detached` | HEAD detached behind its branch.                                                                  |
| `shallow`  | A depth-2 clone of `linear`.                                                                      |

The builds are reproducible: identities, dates and config are pinned, so the same git version always produces the same hashes.
