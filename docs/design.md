# Nonogram solver — design (Stage 1)

## Problem
- Entry: `main.ts` at repo root, Node 22 (type-stripping only: erasable TS, built-ins only, no deps).
- Input: `$MAKEFUN_INPUT_DIR` (default `/input`) `/<id>/puzzle.txt`:
  line 1 `"<W> <H>"`, then H row clues (top→bottom), then W column clues (left→right);
  block lengths separated by one space; an empty line's clue is `0`.
- Output: `$MAKEFUN_OUTPUT_DIR` (default `/output`) `/<id>/solution.txt`, created by us:
  H lines of exactly W chars, `#` filled / `.` empty, `\n` after each line (≤ 8,192 bytes; 70×71 = 4,970 fits).
- Set: 10 puzzles i001..i010 by tier — 2× 15–25 side (density .58–.66), 2× 20–30 (.58–.64),
  2× 40–50 (.50–.56), 4× 60–70 (.49–.53). Planted at random, so solutions exist; **not** necessarily unique
  (any grid satisfying all clues scores 1,000). Generator keeps only grids that line solving alone cannot finish.
- Limits: 1 CPU, 512 MB, 60 s wall for the whole set (target ≤ 20 s on practice, per RULES advice),
  run twice → outputs must be byte-identical. No clock, no randomness, no env as a source of variation.
- To be rewarded: every instance answered in format **and** score strictly above line-guess 1.0.0
  (line solving + ≤100 depth-1 guesses, no nested search). Repo ≤ 1 MiB; smaller repo wins exact ties.

## Architecture (single file `main.ts`, ~400–600 lines)
1. `main` — list ids (sorted), assign work budgets, solve each, always write an answer.
2. `parsePuzzle` — text → `{W, H, rowClues, colClues}`; `0` → `[]`.
3. `Solver` state per puzzle:
   - `grid: Int8Array(W*H)` — 0 UNKNOWN, 1 FILLED, 2 EMPTY.
   - `trail: Int32Array(W*H)` + `trailLen` — cells assigned, in order (undo = pop back to a mark).
   - Line descriptors 0..H-1 = rows, H..H+W-1 = columns: `{clue: Int32Array, len, cellIndex(i)}`.
   - Line queue: `Int32Array` ring + `inQueue: Uint8Array` (FIFO, deterministic).
   - Scratch buffers for the line solver sized `maxLen+1` × `(maxBlocks+1)` (allocated once).
   - `work` counter (integer) and `budget` (integer).
4. `solveLine` — exact line solver (DP, O(len × blocks)).
5. `propagate` — run `solveLine` over dirty lines to a fixpoint; report contradiction.
6. `probe` — try each unknown cell both ways; learn forced cells; score branch candidates.
7. `search` — iterative DFS on single cells with probing at each node; backtrack by trail.
8. `verify` + `render` — check the final grid against every clue; format output.

## Algorithm
### Exact line solving (overlap via placements, without enumeration)
For a line `L[0..n)` with blocks `c[0..k)`:
- Prefix arrays: `nE[i]` = #known-EMPTY in `L[0..i)`, `nF[i]` = #known-FILLED in `L[0..i)`
  → "block fits on [a,b)" = no EMPTY in range; "gap on [a,b)" = no FILLED in range, both O(1).
- Forward DP `F[i][j]`: first `i` cells can hold exactly the first `j` blocks (cell i-1 is not inside block j).
- Backward DP `B[i][j]`: cells `[i..n)` can hold exactly blocks `j..k-1`.
- Cell `i` can be EMPTY ⇔ ∃j: `F[i][j]` ∧ `L[i]≠FILLED` ∧ `B[i+1][j]`.
- Block `j` can start at `s` ⇔ fits on `[s,s+c_j)`, left side `F[s'][j]` with proper separator, right side
  `B[e'][j+1]` with separator; mark `[s, s+c_j)` "can be FILLED" via a difference array.
- Cell forced FILLED if it cannot be EMPTY; forced EMPTY if it cannot be FILLED; neither ⇒ contradiction.
- This equals intersecting all valid placements (the overlap method) exactly. Cost charged: `n*(k+1)`.
- Empty clue `[]`: every cell must be EMPTY (a known FILLED ⇒ contradiction).

### Propagation
Queue all lines initially (rows 0..H-1, then cols). Pop FIFO, `solveLine`, assign newly forced cells
(push to trail), enqueue the crossing line of each changed cell if not queued. Stop at empty queue
(fixpoint), contradiction, or budget exhaustion (treated as "stop", never as a solution).

### Probing (at each search node)
For each unknown cell `p` in index order (capped per node, see Budgeting):
set FILLED → propagate → record result & trail slice → undo; same for EMPTY.
- Both contradict ⇒ node is dead (backtrack).
- One contradicts ⇒ assign the other value permanently, propagate, continue probing (restart scan at the
  next cell; repeat the whole pass while anything was learned, up to the cap).
- One side solves the whole grid ⇒ verify and return immediately.
- Both consistent ⇒ cells fixed to the same value in both trails are forced (intersection via a stamp array);
  record `gF = #cells fixed by FILLED`, `gE = #cells fixed by EMPTY`.

### Search (iterative DFS, cell branching)
At a node after propagation + probing: pick the unknown cell maximizing `min(gF,gE)`, then `gF+gE`, then
lowest index (all integers ⇒ deterministic). Try the value with the larger gain first (tie: FILLED).
Stack frames hold `{cell, triedSecond, trailMark}`. On contradiction: undo to mark, try second value; if both
tried, pop. If probing is skipped (cap 0 at deep nodes), fall back to: line with fewest unknowns>0 (tie: lowest
line id), its first unknown cell, FILLED first.
Why cells, not whole-line placements: a 70-cell line with ~12 blocks can have astronomically many
placements; cell branching with probing (the LalaFrog/pbnsolve approach) has bounded fan-out.
Multiple solutions: the first verified complete grid is accepted.

### Optional (Stage 2, only if it measurably helps on generated sets)
Deterministic restarts: when a puzzle's DFS uses its slice without success, restart from the root with a
different fixed tie-break (e.g. value order flipped, or candidate order rotated by `restartIndex*prime mod n`).
All seeds are integer constants; no `Math.random`.

## Budgeting (work, never clock)
- Unit of work = one `solveLine` cell-block step (`len*(k+1)`), counted in an integer.
- `TOTAL_WORK` is a constant calibrated in Stage 2 so the full practice set (and several extra sets drawn with
  the kit's generator) finishes in ≤ ~15 s locally; leave ≥3× headroom vs 60 s for gVisor/harder sets.
- Pass 1, ids in sorted order: `share_i = remaining * area_i / remainingArea` (integer math, `BigInt`-free:
  keep units below 2^53). Unused work carries forward to later (larger) puzzles automatically.
- Pass 2 (rescue): leftover work is split over still-unsolved puzzles by area, each resumed from scratch
  with the next deterministic restart variant.
- Per-node probe cap: `probeCap = min(#unknown, max(16, nodeShare))`, where the per-node share shrinks with depth
  (e.g. full probing at depth ≤ D0, then capped), tuned in Stage 2.
- Budget exhaustion is checked only inside work accounting ⇒ identical stopping point on every run.

## Determinism guarantees
- `readdirSync(...).sort()`; all loops in index order; FIFO queues; integer scores with explicit tie-breaks.
- No `Date`, `performance`, `Math.random`, `process.hrtime`, env reads besides the two dir variables.
- No dependence on object key order beyond insertion order; no async/worker parallelism.
- Output string built deterministically; `\n` line endings; one trailing newline.

## Edge cases
- Clue `0` → `[]`; whole line empty. Blocks summing to exactly `len` handled by DP naturally.
- Trailing blank lines / `\r` in `puzzle.txt` → trim each line; missing line ⇒ treat as `[]`.
- Unsolved within budget or an exception ⇒ still write a W×H grid (UNKNOWN → `.`; fall back to all `.` if the
  grid is unavailable) so every instance is *answered* (required for `passed`/reward).
- Always `verify` before declaring solved; a failing verify is treated as unsolved (keep searching).
- Create `/output/<id>/` with `mkdirSync(..., {recursive:true})`.

## Tests (Stage 2)
1. Line solver vs brute-force placement enumeration on all lines up to len 12 with random partial states.
2. Practice set: `MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts`, then the kit scorer;
   `grade-local --driver process` (no Docker on this VM). Target 10/10 solved.
3. Determinism: run twice, `diff -r` outputs (and sha256).
4. Stress: draw ≥5 extra sets with the kit generator (local seeds) and record solved count + wall time;
   slowest set must stay ≤ 20 s.
5. Compare against `baselines/line-guess` on the same sets (must be strictly better).
6. Format: every file H lines × W chars of `#`/`.`; repo size check (`check --repo`).
