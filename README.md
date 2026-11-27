[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/junior-coding-id/diff-speed-01/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![Bounty](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/junior-coding-id/diff-speed-01/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126)

# Diff Speed — Exact Forward Myers, faster

A faster drop-in for make.fun's own makefun-diff 1.0.0 for the
[Diff two texts faster](https://make.fun/c/diff-speed-01-run-20261126)
bounty ($100, top 10). Every answer is byte-identical to makefun-diff
1.0.0's for the same input.

## Design (FINAL LOCK v3)

Exact Forward Myers + Int32 Line-ID Canonicalization + Slab-Backed
Packed Triangular Trace:

- Lines are canonicalized once to `Int32` ids through a `Map`, so the
  search and the snakes compare small integers instead of strings.
- The Myers trace is stored as packed `Int32` rows in fixed 16 MiB
  slabs (one whole row per slab slot, never split, never copied), so the
  search allocates no objects while it runs.
- The greedy search keeps makefun-diff's exact rule: common prefix,
  then common suffix, then Myers's greedy search with the
  deletion-first tie-break, no edge pruning, snakes over every run of
  equal lines; the first path to both ends is the script.
- The patch follows the same layout: context 3, runs at most 6 kept
  lines apart share a hunk, deletions before insertions in each run,
  `%` after a bare line, `makefun-diff/1` header.

## Files

- `solve.js` — `run(input)`, the drop-in. Dependency-free ES module.
- `main.ts` — the harness driver: reads `/input/cases.json`, answers
  each case with `run`, writes `/output/answers.json`.

## Verification (measured on the practice set, local Node)

- Correctness: 4/4 practice cases byte-identical to the oracle,
  1,000 fuzzed cases (100 full-size generated + 900 small synthetic
  with CRLF/bare variations) 100% identical, 30-case edge suite
  (`""`, identical, `ol=0`/`nl=0`, gap 6 vs 7, D-I-D, both-bare,
  CRLF flip) all identical.
- `grade-local --driver process`: `passed=1`, 4/4 cases, L1 regrade
  reproduced byte for byte.
- Fresh-process AB/BA benchmark (10 pairs, net of the null-entry
  control): median net CPU 790 ms vs baseline 1,796 ms,
  median R_CPU 0.458, 95% one-sided upper 0.490 (< 1.00) — beats the
  house baseline at 95% confidence. Peak RSS 200 MB (< 1 GB).
- Practice-set edit distances D: 3,477–3,979.
