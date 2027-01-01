# Roadmap: git log viewer

A read-only, full-screen terminal viewer for a repository's history: browse commits, see the branch graph, open any commit and read its diff. The log is the way in; the diff is where the user ends up, which is why this lives in `gitdiff`.

## Guiding decisions

| Decision        | Choice                                                                                   | Why                                                                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language        | TypeScript on Node 22                                                                    | Matches the rest of the toolchain (`gitx`, `olinda_*`); one language across core and UI.                                                                                                |
| How to read git | Spawn the `git` binary and parse its output                                              | Handles every repo feature (packfiles, commit-graph, shallow clones, worktrees, mailmap, `.git` files) for free and is fast. `isomorphic-git` and libgit2 bindings lag behind on these. |
| Front end       | Full-screen terminal UI built with Ink                                                   | Same framework as `gitx`, so components and habits carry over in both directions.                                                                                                       |
| Architecture    | `core` package (git access, parsing, graph layout) with no UI code; `tui` package on top | Keeps the hard part testable in isolation, and lets `gitx` embed the log view later instead of maintaining its own.                                                                     |
| Scope           | Read only                                                                                | Writing (commit, rebase, push) is `gitx`'s job.                                                                                                                                         |

Prior art worth studying for interaction design: `tig`, `lazygit`, `gitui`, and `git log --graph` itself.

## Phases

Sizes are relative: **S** is a few sessions, **M** about a week of focused work, **L** two or more.

### Phase 0: Foundations (S)

- Scaffold a workspace: `packages/core` and `packages/tui`.
- Vitest, `ink-testing-library`, ESLint, Prettier, `tsc --noEmit`, GitHub Actions running all of them.
- **Fixture repo builder**: a script that creates throwaway repos covering the cases parsers get wrong: merges, octopus merges, empty commits, renames, binary files, non-UTF-8 messages, wide characters and emoji in names and subjects, very long subjects, tags on non-HEAD commits, detached HEAD, a shallow clone, an empty repo.

**Done when** CI is green on an empty test and the fixtures build reproducibly.

### Phase 1: Git data layer (M)

- `listCommits({ ref, skip, limit })` from `git log` with a NUL-separated `--format` (`%H %P %an %ae %at %cn %ce %ct %D %s %b`), streamed rather than buffered.
- `listRefs()` from `git for-each-ref`; resolve HEAD, branches, remotes, tags.
- `getCommit(hash)`: metadata, full message, changed files with `--numstat` and `--name-status -M`.
- `getDiff(hash, path?)`: unified diff from `git show` / `git diff-tree -p`, parsed into files, hunks and lines.
- Clear errors for: not a repo, empty repo, unknown ref, git missing or too old.
- **Safety from day one** (see the checklist below): `execFile` with an argument array, `--end-of-options` before user-supplied refs, and control characters stripped from every string that reaches the screen.

**Done when** every function is covered against the fixture repos and the first 1,000 commits of a large real repo parse correctly.

Decisions made while building it:

- Ref badges come from `listRefs()` joined by hash (`refsByCommit`), not from `%D`: ref names may contain commas, so `%D` cannot be split reliably. `listCommits` also leaves out `%b`; only `getCommit` reads the body.
- Merges are diffed against their first parent (what the merge brought into the branch). `git diff-tree -m --first-parent` still diffs against every parent, so the parent is named explicitly.
- Data stays raw; `sanitizeForTerminal` is applied where text is drawn. Paths and ref names have to survive intact to be passed back to git.
- git runs with user config that changes output or runs programs overridden (`core.quotePath`, colour, log encoding, `log.showSignature`, `core.fsmonitor`), external diff and textconv drivers off, `GIT_OPTIONAL_LOCKS=0` so it never refreshes the index, and literal pathspecs.
- Minimum git is 2.24, for `--end-of-options`.

### Phase 2: MVP viewer (M)

- `gitdiff [path]` opens a full-screen view in the terminal's alternate screen and restores the terminal cleanly on exit, crash or `Ctrl+C`.
- Layout: a commit list (short hash, subject, author, relative date, ref badges) above a detail pane with metadata, the file list and a unified diff. `Tab` switches focus between panes.
- **Windowed rendering**: only the rows on screen are rendered, so Ink stays fast regardless of history length. More commits load as you scroll.
- Keyboard: `j`/`k` and arrows to move, `PgUp`/`PgDn`, `g`/`G` for top and bottom, `Enter` to open, `q` to go back or quit, `?` for a help overlay.
- Handles terminal resize and correct column widths for wide characters (`string-width`).

**Done when** you can open this repo and `gitx`, scroll the full history and read any commit's diff, in a terminal 80 columns wide and in a wide one.

Decisions made while building it:

- The detail pane always shows the selected commit; `Enter` moves focus into it to scroll. Details load 60 ms after the selection settles, so holding `j` does not start a git process per commit, and are cached by hash.
- Commits come from one long-lived `git log`, read a page at a time (200 first, then 2,000). Between pages git waits on a full pipe. `G` reads the rest of the history before jumping.
- Ink 8 does the alternate screen and restores the terminal on quit, `Ctrl+C` and signals. The CLI adds crash handling: the error is printed after the normal screen is back, where it can be read.
- `layoutRow` is the one place repository text becomes screen text: it sanitizes, then measures and fits each row to the terminal width.
- Only HEAD's history is listed. Other refs come with the ref picker in Phase 3.

### Phase 3: Navigation and filtering (M)

- Ref picker (branch, tag, remote branch, or "all refs").
- Filters: author, date range, message text (`--grep`), path (`-- <path>`), content change (`-S` / `-G`), editable from inside the UI.
- File history with `--follow` across renames.
- The same filters as command-line arguments that mirror `git log`, so `gitdiff --author=ana main -- src/` opens straight into that view.
- `/` to search the loaded list, `n`/`N` for next and previous match.

**Done when** each filter matches what the equivalent `git log` command returns on the fixtures.

Decisions made while building it:

- **The repository moved to `-C <dir>`**, as in git. Arguments are now revisions, as in `git log`, so `gitdiff ../repo` from Phase 2 becomes `gitdiff -C ../repo`.
- `--all` is git's: it includes every ref under `refs/`, so stashes and notes appear too, as in `git log --all`.
- Filters are regular expressions, as in `git log`. An invalid one is reported as `InvalidQueryError` with git's reason; an unknown revision inside a range (`nope..main`) is named.
- The filter form edits one path. Several paths can still be given on the command line, and the form keeps them unless the field is changed.
- `F` clears filters and keeps the chosen ref; the ref picker's HEAD entry goes back to HEAD.
- `/` searches only the commits already loaded (subject, author, hash prefix, ref names) and says so when nothing matches.

### Phase 4: Commit graph (L)

- Lane assignment in `core`: give each commit a column and each parent edge a path, computed incrementally so it still works with paginated loading.
- Draw it in the left margin of the commit list with Unicode box-drawing characters (`●`, `│`, `├`, `╮`, `╯`) and an ASCII fallback for terminals that need it.
- Stable colour per branch; cap the graph width and fold extra lanes so wide histories don't push the subject off screen.
- Toggles: `--first-parent`, topological vs date order, show or hide remote branches.

**Done when** the graph matches `git log --graph` on every fixture, including octopus merges, and scrolls without lag at 10k commits.

This is the riskiest phase. Prototype the layout algorithm against fixtures before building any UI for it.

Decisions made while building it:

- **Lanes stay in their column** (as in gitk and lazygit) instead of shifting sideways as in git. git keeps lanes packed and spends extra lines drawing each shift; with one row per commit some shifts cannot be drawn without lines touching ambiguously. So "matches `git log --graph`" means the same commits, in the same order, with the same edges: a test reads the edges back out of the drawn rows and compares them with git's on every fixture and on all of tmux (13.8k commits), which also proves every row reads one way. The columns differ from git's.
- A commit takes the leftmost lane that leads to it, and its first parent continues straight down; lanes that lead to the same commit meet on its row. Every horizontal line on a row touches that row's commit, and a lane that crosses one is drawn unbroken (`│`, never `┼`), so a crossing never looks like a junction.
- Edges go only to parents that are listed, as in git: with a path filter, parents are rewritten (`--parents`) to the nearest commits that touch the paths; parents outside a range or before `--since` get no edge. Those are only known once the list is complete, so the graph is laid out once more at that point. Rewritten parents never reach the diff: a commit is still diffed against its real first parent.
- Filters that pick commits by author, message or content (`--author`, `--grep`, `-S`, `-G`) and `--follow` draw no graph: the lines would join commits that are not related directly.
- Topological order is now the default, as `git log --graph` uses. Without a commit-graph file, git has to walk the whole history before printing the first topological commit: 0.14 s on tmux, much longer on the kernel. Phase 6's commit-graph hint covers that.
- Measured on tmux, all refs, 13.8k commits loaded: layout takes 3 µs a commit, and a keypress redraws in about 16 ms at the end of the list, the graph adding 1-4 ms. React's development build costs about a third of that; the CLI still runs it, which Phase 6 should change.
- The graph gets a tenth of the terminal width (3 to 12 lanes); further lanes fold into a `┄` column, and a commit in a folded lane is still drawn there.

### Phase 5: Diff quality (M)

- Unified mode always; side-by-side when the terminal is wide enough (about 160 columns), with an automatic fallback.
- Syntax highlighting turned into ANSI colours, and word-level changes within a line shown with background colour.
- Ignore-whitespace toggle; rename and copy detection (`-M -C`).
- Binary files summarised by size change; large diffs collapsed by default, expanded on demand.
- Compare any two commits or refs (`A..B`, `A...B`).
- Optional: send the current diff to an external pager such as `delta` or `less`, and return to the viewer when it exits.

**Done when** the diffs agree with `git diff` output on the fixtures, including renames and binaries.

Decisions made while building it:

- **Checked against git line by line.** A test diffs every commit of every fixture, with and without `-w`, and three comparisons (`A..B` both ways, `A...B`), and compares the hunks, statuses and paths, line counts, and binary sizes with what `git show` and `git diff` print with no user config. A new `diffs` fixture holds an edited word, a re-indented block, a whitespace-only change, a copy, a binary that grew, a 600-line rewrite, a renamed and edited file, and a side branch.
- **`-C` is always on.** git finds copies only among files changed in the same commit, which is cheap. `--find-copies-harder` (every file in the tree) is not used: it is slow on large trees.
- **Ignoring whitespace is `-w`** (`--ignore-all-space`), as in git: a file whose only changes are whitespace drops out of the diff, as it does in `git diff -w`.
- **Binary sizes** come from the blob ids in the patch's `index` line (`--full-index`) and `git cat-file -s`, the same numbers as `git diff --stat`.
- **Comparing** resolves both sides to commits (`rev-parse --verify --end-of-options`), so a revision is never read as an option. `A...B` diffs from `git merge-base A B`; unrelated histories have none, which is a `NoMergeBaseError`. `m` follows the selection, so the second commit is whichever one is selected; `--compare` fixes both sides and lists the range.
- **Word changes** pair a run of deleted lines with the run of added lines straight after it, in order, as far as the shorter run goes. Words are compared with a longest common subsequence of tokens (words, whitespace runs, single punctuation). Lines over 1000 tokens, or more than 60% different, get no word marks: past that the marks are noise.
- **Colour**: on terminals with 256 colours or more, changed lines get a dark green or red background, changed words a brighter one, and syntax uses One Dark colours from highlight.js's token classes. With 16 colours, lines are green or red and changed words are inverted, with no syntax colours. Phase 7 adds `NO_COLOR` and themes.
- **Highlighting** runs over each side of a hunk as one text, so a comment or string that spans lines is coloured on all of them. A hunk starting inside a comment can still be misread: the lines before it are not there.
- **Side by side** needs 160 columns, so each side gets about 80. Below that, `s` says why it stays unified.
- **Large diffs**: a file with more than 400 changed lines is collapsed, and `e` expands every file. Highlighting and word marks are only computed for the files drawn.
- **The external pager is left out.** gitdiff is a pager itself, and a pager over a live Ink screen means giving the terminal back and redrawing afterwards. It stays optional for later.

### Staged and uncommitted changes (added after Phase 5)

Up to two rows above HEAD in the commit list, as in gitk: **Uncommitted changes** (HEAD to the working tree) and **Staged changes** (HEAD to the index). With `m` either one is a side of a comparison, so any commit can be compared with the index or the working tree, and the index with the working tree.

Decisions made while building it:

- **Plumbing, never `git diff`.** `git diff` refreshes the index's file timestamps and writes them back, even with `GIT_OPTIONAL_LOCKS=0`; a test touches a file and checks the index is byte for byte the same afterwards. `diff-index` (from a commit) and `diff-files` (from the index) never write, and ignore the user's diff settings (`diff.context`, `diff.noprefix`, `diff.relative`, ...), which a test sets to prove it.
- **Touched but unchanged files are dropped.** Without a refresh, plumbing lists a file whose timestamp changed as modified, with no line counts and no patch. Those entries are left out, so the list matches `git diff`.
- **The working tree is compared, not just the index.** "Uncommitted" is `git diff HEAD`, which includes staged changes; the unstaged part alone (`git diff`) is the staged row compared with the uncommitted one. A comparison picked newest first is shown oldest first, and says so.
- **Merge base** with a working row is the merge base of the commit and HEAD, like `git diff --merge-base <commit>` (git 2.30; gitdiff computes it itself, for git 2.24).
- **When the rows show:** only when HEAD is listed and no filter picks commits by author, message, content or date, which the rows could not match. A path filter counts only changes to those paths. Not in a bare repository. Before the first commit, staged files compare with an empty tree.
- **Refreshing:** the status and the selected row's diff are read again whenever the selection settles at the top of the list (on a working row or the first commit). Phase 7's file watching would replace this.
- **Untracked files are left out**, as in `git diff`. Listing them means diffing each one with `--no-index`, and a directory nobody ignored (`node_modules`) could hold thousands.
- **Binary sizes** on the working tree side come from the file on disk (`lstat`): its blob is not in the object database.
- **Filter drivers** (`filter.<name>.clean`, such as Git LFS) that the user configured run on changed working-tree files, as they do for `git diff`. textconv and external diff programs stay off.

### Phase 6: Performance at scale (M)

- Benchmark on a very large repo (the Linux kernel, about 1.3M commits).
- Budgets: first screen drawn in under 300 ms; a keypress redraws in under 50 ms; opening a commit in under 200 ms.
- Tools: streaming and pagination end to end, caching keyed by hash (commits never change), a worker thread for parsing and graph layout so input never blocks, and a hint to run `git commit-graph write` when it is missing.

**Done when** the budgets hold on the benchmark repo and a CI job catches regressions on a mid-sized one.

### Phase 7: Live updates and polish (M)

- Watch `HEAD`, `refs/` and `packed-refs`; refresh the view when the repo changes underneath (for example, after a commit made in `gitx`).
- Blame view for a file at a given commit.
- Colour handling: detect 16, 256 and truecolor support, honour `NO_COLOR`, and offer themes for light and dark terminals.
- Configurable key bindings, `.mailmap` support, optional mouse scrolling and clicking.
- Copy the selected hash to the clipboard (OSC 52, which also works over SSH).

Decisions made before building it:

- **Key bindings live in one table**, `BINDINGS` in `packages/tui/src/keys.ts` (refactor before Phase 6, so features stop colliding in `App.tsx`). Each entry has its key names, a help line, what it does in the list and in the detail pane (the README's two columns; a pane left out is one where the key does nothing), and a handler that gets a `KeyContext` of state and setters from `App`. The help screen is built from the table, and `test/keys.test.ts` fails when the README's key table differs from it row for row. Adding a key means an entry in `keys.ts` and a row in the README; `App.tsx` changes only if the handler needs state the context does not carry yet.
- **Key names are what is matched**: a character, `Space`, `Ctrl+<letter>`, or `↓ ↑ PgDn PgUp Home End Enter Tab Esc`. An unknown name throws when the module loads. Configurable bindings can therefore read the same names from a config file and pass a new table to `lookup()`.
- **Ctrl+<letter> wins over the plain letter**, whatever the table order. Before the table, Ctrl+F opened the filter form (Ink reports it as `f` with Ctrl held, and `f` was checked first), although the help and README said it paged down; it now pages down. That is the only change of behaviour. Other Ctrl+<letter> keys with no binding of their own still act as the letter (Ctrl+K moves up), as before; a stricter rule can come with configurable bindings.
- **Left outside the table**: the dialogs (ref picker, filter form, search line, help screen), which own the keyboard while open and have their own few keys; the status bar's short hints, which pick a handful of keys per pane rather than list them all; and Ctrl+C, which Ink handles before the app sees it (its entry is there for the help and README).

### Phase 8: Release (S)

- Publish to npm so `npx gitdiff` works.
- README with screenshots or a recorded demo (asciinema or `vhs`), a changelog, semantic versioning.
- Optional later: a single executable (Node SEA or `bun build --compile`) so users don't need Node installed.

## Security checklist

- **Terminal escape injection.** Commit messages, author names, branch names and file contents come from other people. Strip or make visible every control character, including ANSI escape sequences, before drawing it. Otherwise a crafted commit can recolour the screen, rewrite the title bar, or push text into the clipboard.
- **Option injection.** Always `execFile` with an argument array, never a shell string. Put `--end-of-options` before user-supplied refs and validate hashes, so a ref named `--output=...` cannot become a git option.
- **No writes.** No code path runs a git command that changes the repository.
- **External pager.** Run only the program the user configured, with the diff on stdin, never built from repository data.

## Non-goals

- Writing to the repository (commit, rebase, push, stash).
- GitHub or GitLab features (PRs, issues, CI status).
- A graphical or web interface.

## Open questions

- Should `gitdiff` stay a standalone command, or ship mainly as a log view that `gitx` embeds (replacing its `[l]` raw `git log` output)? The `core`/`tui` split supports both. The choice only affects packaging in Phase 8.
- Should the graph come before filtering (swap Phases 3 and 4)? The graph is the more visible feature; filtering is more useful day to day.
- Should it build on `pajussara_tui_comp`, which `gitx` already uses, or keep its own components and only share `core`?
