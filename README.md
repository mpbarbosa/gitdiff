# gitdiff

A read-only terminal viewer for git history and diffs. See [ROADMAP.md](ROADMAP.md) for the plan.

## Usage

```bash
npm install && npm run build
node packages/tui/dist/cli.js [-C <dir>] [options] [<revision>...] [-- <path>...]
```

Revisions, filters and paths work as in `git log`, and list the same commits:

```bash
gitdiff --author=ana main -- src/
gitdiff -C ../other-repo --all --since="2 weeks ago" --grep=fix
gitdiff --follow -- src/new-name.ts
```

The filters are `--author`, `--since`/`--after`, `--until`/`--before`, `--grep`, `-i`, `-S<string>`, `-G<regex>`, `--follow` and `--all`; `--first-parent`, `--topo-order` and `--date-order` work as in git too. `gitdiff --help` lists them. `-C <dir>` picks the repository, as in git.

The commit list draws the branch graph next to each subject, with the same edges as `git log --graph`. Lines are drawn with box-drawing characters, or ASCII when the locale is not UTF-8 or `--ascii` is given. Filters that pick commits by author, message or content leave out the commits in between, so those lists have no graph.

Diffs detect renames and copies (`-M -C`), highlight syntax, and mark the words that changed within a line. They go side by side when the terminal is at least 160 columns wide, and are unified otherwise. `a` shows whole files instead of only the changes: every line of the file before and after, with the changes lined up, so side by side puts the old file next to the new one. Binary files show their size before and after; a file with more than 400 changed lines is collapsed until `e` expands it.

To compare two commits or refs instead of reading one commit at a time, press `m` on one commit and then select another, or start with a range:

```bash
gitdiff --compare main..topic      # what changed from main to topic
gitdiff --compare main...topic     # what topic changed since it left main
```

The list then shows the commits in the range.

Changes that are not committed show as up to two rows above HEAD, whenever the list includes HEAD and is not filtered by author, message, content or date:

- **Uncommitted changes**: HEAD to the files on disk, as `git diff HEAD` shows them.
- **Staged changes**: HEAD to the index, as `git diff --cached` shows them.

They work like commits with `m`. Press `m` on any commit and select a row to compare that commit with the working tree or the index (`git diff <commit>`, `git diff --cached <commit>`); `.` then compares from the commit's merge base with HEAD, like `git diff --merge-base`. Press `m` on the staged row and select the uncommitted one to see only what is not staged yet (`git diff`). Untracked files are not included, as in git. The rows are read again whenever the selection comes back to the top of the list, so `g` picks up files changed since gitdiff started. gitdiff never writes the index to do this.

The screen shows the commit list on top and the selected commit below: its metadata, message, changed files and diff. Inside it, `r` picks what to show (HEAD, all refs, or one branch, tag or remote), `f` edits the filters, and `/` searches the commits already loaded.

| Key                         | In the commit list              | In the detail pane |
| --------------------------- | ------------------------------- | ------------------ |
| `j` / `↓`                   | Next commit                     | Scroll down a line |
| `k` / `↑`                   | Previous commit                 | Scroll up a line   |
| `PgDn` / `Ctrl+F` / `Space` | Page down                       | Same               |
| `PgUp` / `Ctrl+B`           | Page up                         | Same               |
| `g` / `Home`                | First commit                    | Top                |
| `G` / `End`                 | Last commit (loads all history) | Bottom             |
| `Enter`                     | Move into the detail pane       |                    |
| `/`                         | Search loaded commits           | Search             |
| `n` / `N`                   | Next or previous match          |                    |
| `r`                         | Pick a ref, or all refs         | Pick a ref         |
| `f`                         | Edit filters                    | Same               |
| `F`                         | Clear filters                   | Same               |
| `p`                         | First parents only, or all      | Same               |
| `o`                         | Topological or date order       | Same               |
| `R`                         | Hide or show remote branches    | Same               |
| `w`                         | Ignore or show whitespace       | Same               |
| `s`                         | Side by side or unified         | Same               |
| `]` / `[`                   | Next or previous change         | Same               |
| `a`                         | Whole files or only changes     | Same               |
| `e`                         | Expand or collapse large diffs  | Same               |
| `m`                         | Compare from this commit; stop  | Same               |
| `.`                         | Compare from the merge base     | Same               |
| `Tab`                       | Switch pane                     | Same               |
| `q` / `Esc`                 | Quit (`q` only)                 | Back to the list   |
| `Ctrl+C`                    | Quit                            | Same               |
| `?`                         | Help                            | Same               |

## Layout

- `packages/core`: git access, parsing and graph layout. No UI code.
- `packages/tui`: the Ink terminal UI and the `gitdiff` command.
- `scripts/fixtures`: builds the throwaway test repositories.

## Using the core package

```ts
import {
	GraphLayout,
	openRepository,
	refsByCommit,
	sanitizeForTerminal
} from '@gitdiff/core';

const repo = await openRepository('/path/to/repo');
const {head, refs} = await repo.listRefs();
for await (const commit of repo.listCommits({
	revisions: ['main'],
	author: 'ana',
	limit: 100
})) {
	console.log(sanitizeForTerminal(commit.subject));
}
const graph = new GraphLayout(); // one row per commit, children first
for await (const c of repo.listCommits({order: 'topo', rewriteParents: true})) {
	const row = graph.push(c.hash, c.parents); // row.column, row.cells, row.colors
}
const details = await repo.getCommit(hash); // message and changed files
const diff = await repo.getDiff(hash); // files, hunks and lines
```

Strings come back exactly as git stored them. Pass anything you print through `sanitizeForTerminal`, because commit messages, names, paths and file contents can carry escape sequences. Failures are `GitError` subclasses: `GitNotFoundError`, `GitTooOldError`, `NotARepositoryError`, `EmptyRepositoryError`, `UnknownRevisionError`, `InvalidHashError`, `NoWorkTreeError` (staged or uncommitted changes in a bare repository) and `InvalidQueryError` (an invalid filter, with git's reason).

## Development

Requires Node 22.12 or newer. gitdiff itself needs git 2.24 or newer; building the test fixtures needs 2.28.

```bash
npm install
npm test             # builds the fixture repos into a temp dir, then runs Vitest
npm run lint
npm run typecheck
npm run format:check
npm run build
```

Keys are defined in `packages/tui/src/keys.ts`; the help screen is built from it, and a test fails when the key table above differs from it.

`npm run fixtures -- <dir>` builds the fixture repositories into `<dir>` (default `.fixtures/`) so you can inspect them with git. Each one covers a case parsers get wrong:

| Fixture    | Covers                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------- |
| `empty`    | A repository with no commits.                                                                     |
| `linear`   | An empty commit, a 300-character subject, wide characters and emoji, tags on commits behind HEAD. |
| `merges`   | A two-parent merge, a four-parent octopus merge, and a remote branch with a commit of its own.    |
| `renames`  | Exact and edited renames, binary files, a mode change, a deletion.                                |
| `encoding` | A Latin-1 message with an encoding header, and a message with invalid UTF-8 bytes.                |
| `hostile`  | Escape sequences in subject, body and author name; refs named like command-line options.          |
| `detached` | HEAD detached behind its branch.                                                                  |
| `shallow`  | A depth-2 clone of `linear`.                                                                      |
| `tangled`  | A criss-cross merge, a late merge of an old branch, and a second root merged in.                  |

The builds are reproducible: identities, dates and config are pinned, so the same git version always produces the same hashes.

To also check the parsers against a large real repository (skipped otherwise):

```bash
GITDIFF_LARGE_REPO=/path/to/big/repo npm test
```
