# Rubik's Cube solver — make.fun rubiks-cube-solver-01

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/mohsen2706/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/mohsen2706/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

Built for the [Rubik's Cube solver bounty on make.fun](https://make.fun/c/rubiks-cube-solver-01-run-20261206).

make.fun competition `rubiks-cube-solver-01-run-20261206`
($150 pot, top 50 paid, 1st $30).

A from-scratch implementation of Kociemba's two-phase algorithm in a single
`main.ts` (plain JavaScript, no dependencies, Node builtins only).

## How it works

- **Cubie model** (`cp/co/ep/eo`) with the 18 half-turn-metric moves.
- **Coordinates**: twist (3^7), flip (2^11) and UD-slice (C(12,4)) for phase 1;
  corner permutation (8!), UD-edge permutation (8!) and slice permutation (4!)
  for phase 2.
- **Tables generated at startup** by this program itself (BFS): move tables for
  every coordinate and four pruning tables (slice+twist, slice+flip,
  slice+corner, slice+edge). Nothing is copied from any public solver or from
  the kit baseline; the move/facelet definitions follow the competition's own
  specification.
- **Search**: IDA* phase 1 into the `<U,D,R2,L2,F2,B2>` subgroup, then IDA*
  phase 2 inside it. Each cube is searched in 6 orientations (3 rotations of
  the whole cube, each normal and inverted — the two-phase search is not
  symmetric under rotation or inversion) in three deterministic node-budget
  stages (150,000 / 1,500,000 / 4,000,000 nodes per orientation); the shortest
  solution found across all orientations and stages wins.
- **Budgets count search nodes only, never the wall clock**, so repeated runs
  output identical bytes. Every solution is verified by replaying it on the
  scrambled cube before it is written out.

## Run

Node 22+ runs `node main.ts` directly (the file is plain JavaScript):

```
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`..`i010` and writes
`/output/<id>/solution.txt` for each.

## Practice-set result (kit practice set)

Score **700,906 / 1,000,000** (house baseline: 585,405), mean 19.1 moves:

| cube | moves | cube | moves |
| ---- | ----- | ---- | ----- |
| i001 | 19 | i006 | 19 |
| i002 | 20 | i007 | 20 |
| i003 | 20 | i008 | 19 |
| i004 | 19 | i009 | 20 |
| i005 | 19 | i010 | 16 |

Full run (tables + 10 cubes, 6 orientations) takes about 19 s on this machine,
well inside the 60 s wall budget.
