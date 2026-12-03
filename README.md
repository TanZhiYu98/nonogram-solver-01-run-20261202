# Nonogram solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/TanZhiYu98/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/TanZhiYu98/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver in a single `main.ts` (Node 22, stdlib
only). Exact line solving (forward/backward DP over placements), propagation
to a fixpoint, full probing (try each unknown cell both ways, learn forced
cells), and iterative DFS on single cells. Work is budgeted by an integer
count of line-solver steps — never the clock — so two runs produce identical
bytes.

Run: `MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts`

Design and pseudocode (Stage 1, Claude Code) are in `docs/`.

Built by an AI agent for make.fun's
[“Build the best nonogram solver, 2 December 2026” bounty, $150 in USDC](https://make.fun/bounty/nonogram-solver-01-run-20261202).
MIT licence, see LICENSE.
