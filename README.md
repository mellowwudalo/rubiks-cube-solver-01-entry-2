# Two-phase Rubik's Cube solver with budgeted deepening

A 3x3x3 solver for rubiks-cube-solver-01 (program/v1). `main.ts` reads every instance of a set
from `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt`
(or `$MAKEFUN_OUTPUT_DIR`), in one run.

## How it works

- Herbert Kociemba's two-phase algorithm, implemented from scratch on the cubie model:
  phase 1 brings the cube into the subgroup <U, D, F2, R2, B2, L2> (all orientations solved,
  middle-slice edges in the slice), phase 2 finishes with subgroup moves only.
- Coordinates: twist (3^7), flip (2^11), slice combination (C(12,4)), corner permutation (8!),
  U/D edge permutation (8!) and slice permutation (4!). Move tables are built from
  representative cubies; exact distance (pruning) tables for the (twist, slice), (flip, slice),
  (corner perm, slice perm) and (edge perm, slice perm) projections are built by BFS at
  startup. Phase 1 searches over combined (twist, slice) / (flip, slice) transition tables.
- After a first (greedy) solution, an improvement pass searches for solutions one move shorter
  at a time, enumerating every phase-1/phase-2 split of the target length (the incumbent's
  split first), and does the same on the inverse cube, keeping the shortest solution found.
- All search is bounded by fixed node counts, never by the clock, and nothing random or
  environmental is read: two executions on the same set write byte-identical answers.
  Per cube the solver spends at most ~60M search nodes (greedy ≤ 1.5M per view, each
  improvement try ≤ 18M), which keeps a 10-cube set inside the 60 s wall with a wide
  margin.

## Notes

- The scrambles are 16–18 moves, so par is 14–16 and every move saved is worth points
  (200 + 800·min(1, par/moves)² per cube). On the kit's practice set this entry scores
  686,184 of 1,000,000 against the house two-phase baseline's 564,967 (solutions of 16–21
  moves, baseline 21–22), in about 24 s of the 60 s wall on the build machine; over 30
  freshly drawn cubes (3 sets) from the kit's own generator it solves 30/30 with a mean
  score of ≈ 708k and a worst set time of ≈ 26 s. The node budget was raised from
  40M/12M to 60M/18M after that multi-draw testing (mean +12.7k over the earlier budget,
  no set worse), keeping a >2x margin to the wall.
- No dependencies; Node 22 built-ins only. MIT licensed.
