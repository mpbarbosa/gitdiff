# Coordination

How work on `gitdiff` is split, claimed and merged, whether by one person, several Claude Code sessions, or both at once. [ROADMAP.md](ROADMAP.md) says _what_ to build; this file says _how the work moves_.

## Branches

- `main` is always releasable: CI green, roadmap and README up to date. Nobody commits to it directly.
- One branch per feature, cut from the current `main`:
  - roadmap phases: `phase-<n>-<slug>` (`phase-6-performance`)
  - anything else: a short kebab-case name (`whole-file-view`)
- One pull request per branch, merged with a merge commit. Delete the branch after it merges.
- A branch that depends on unmerged work waits for that work to merge, then rebases onto `main`. Do not stack branches on each other: the phases change the same files, so stacked branches conflict at every step.

## Before opening a pull request

Run what CI runs ([.github/workflows/ci.yml](.github/workflows/ci.yml)):

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && npm run build
```

Then:

- **ROADMAP.md**: under the phase's _Decisions made while building it_, record every choice a later phase must know about: behaviour that differs from git, limits and thresholds, and what was left out and why.
- **README.md**: new keys, flags and changes of behaviour.
- **Commit message**: an imperative subject, with `(roadmap Phase <n>)` for phase work, then a body grouped by package (`Core:`, `TUI:`) that says how it was tested.

## Shared files: hotspots

Every feature so far has changed these files. Two branches that are open at the same time will conflict here:

| File                                | Why everything touches it                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `packages/tui/src/App.tsx`          | State and layout of the whole view.                                                                                |
| `packages/tui/src/keys.ts`          | Every key is an entry in one table. Entries are independent, so conflicts there are usually two adjacent new rows. |
| `packages/core/src/index.ts`        | Public exports of `core`.                                                                                          |
| `packages/core/src/types.ts`        | Shared types between `core` and `tui`.                                                                             |
| `README.md`, `ROADMAP.md`           | Docs updated with every feature.                                                                                   |
| `package.json`, `package-lock.json` | New dependencies.                                                                                                  |

Rules for working in parallel:

1. **Claim before starting.** Add the branch to _In progress_ below, on `main` or in the pull request description, with the files it expects to change.
2. **Keep hotspot edits small and late.** Put the new logic in its own module (`diffview.ts`, `graph.ts`, `words.ts` are the pattern) and add only the wiring to `App.tsx` and the help text.
3. **Merge in order.** If two branches touch the same hotspot, the second rebases onto `main` after the first merges, and fixes the conflict on its own branch.
4. **Keep `core` free of UI code.** Work in `core` alone rarely conflicts with work in `tui` alone, so that is the safest split for parallel work.

## Worktrees: when to use one

**Not for every feature.** Most features here go one at a time, and each depends on the last one. In that case a branch in the main checkout is enough:

```bash
git switch main && git pull && git switch -c phase-6-performance
```

**Use a worktree when two things must be checked out at the same time:**

- Two sessions (people or Claude Code agents) are editing at the same time. A shared checkout shares `HEAD`, the index and uncommitted files, so one session's `git switch` or `git add -A` picks up the other's work. This is the main reason.
- A fix must go to `main` while a feature branch has uncommitted work you don't want to stash.
- You want to run or review another branch (an open PR, the `main` build) next to your own.

Where they go, matching the other repositories on this machine:

```bash
git worktree add ../gitdiff.worktrees/<branch> -b <branch> main
cd ../gitdiff.worktrees/<branch> && npm ci
```

What a worktree costs here:

- **`npm ci` in each one** (about 150 MB of `node_modules`; `npm workspaces` does not share them across worktrees).
- **No test isolation work.** Fixture repos are built in a fresh `mkdtemp` directory on every test run, so test runs in parallel worktrees do not collide. `npm run fixtures` with no directory writes to `.fixtures/` inside the worktree, which is ignored by git.
- **No fewer conflicts.** A worktree keeps two sessions apart while they work. It does nothing about the hotspot files when the branches merge, so the rules above still apply.

Clean up after the branch merges:

```bash
git worktree remove ../gitdiff.worktrees/<branch> && git branch -d <branch>
```

### Which remaining roadmap work could run in parallel

| Work                                                    | Mostly in                  | Parallel with                                                        |
| ------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| Phase 6: benchmark harness and CI job                   | `core/test`, CI            | Anything in `tui`                                                    |
| Phase 6: worker thread for parsing and layout           | `core`, `hooks.ts`         | Phase 7 items in `tui` only, after the benchmark exists              |
| Phase 7: `.mailmap`, blame data                         | `core`                     | Phase 7 items in `tui`                                               |
| Phase 7: colour detection, themes, `NO_COLOR`           | `highlight.ts`, `diffview` | `core` work                                                          |
| Phase 7: key bindings, mouse, OSC 52 copy, live refresh | `App.tsx`, `hooks.ts`      | Nothing else in `App.tsx`: do these one after another                |
| Phase 8: release                                        | packaging, README          | Nothing: it comes last and needs the decision on embedding in `gitx` |

## In progress

| Branch                  | Owner | Changes                                                                                      |
| ----------------------- | ----- | -------------------------------------------------------------------------------------------- |
| `refactor-key-bindings` | mpb   | New `keys.ts` and its test; `App.tsx`, `components.tsx`, `README.md` key table, `ROADMAP.md` |

Remove the row when the branch merges.
