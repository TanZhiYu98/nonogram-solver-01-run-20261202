// Nonogram solver — main.ts
//
// Stage 1: Claude Code (claude-opus-5-5) wrote docs/design.md + docs/pseudocode.md.
// Stage 2: Muse implements main.ts FROM that pseudocode (Codex cannot run tools
// in this VM and gpt-6.2-sol is rejected for this ChatGPT account).
// Algorithm: exact line solving (forward/backward DP over placements), propagation
// to a fixpoint, probing (try each unknown cell both ways, learn forced cells),
// iterative DFS on single cells. Work budget is an integer count of line-solver
// steps — never the clock — so two runs produce identical bytes.
//
// Node 22 type-stripping: erasable TypeScript only (no enums, no namespaces,
// no parameter properties). Built-ins only, no dependencies.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

const OK = 0;
const CONTRA = 1;
const SOLVED = 2;
// Thrown (as this one object) when the integer work budget is spent.
const OUT_OF_WORK = { outOfWork: true };

// Budget constants, tuned in Stage 2 against the practice set and drawn sets.
const TOTAL_WORK = 600_000_000;
const MIN_SLICE = 5_000_000;
const MAX_VARIANTS = 4;
// Full probing at EVERY depth, not just near the root: on these puzzles the
// probe gains near the root are tiny, and capping probes by depth lets the
// DFS wander into a huge blind tree (i005: >120 s capped, 1.8 s full).
// Probing stays affordable because probeNode only probes lines marked active
// since the last probe (a cell's probe outcome can only change if its row or
// column changed). Kept as a depth so the cap can be reintroduced if needed.
const FULL_PROBE_DEPTH = 1_000_000;
const PROBE_MIN = 16;

export interface Puzzle {
  W: number;
  H: number;
  rows: number[][];
  cols: number[][];
}

function parseClue(s: string | undefined): number[] {
  if (s === undefined) return [];
  const t = s.trim();
  if (t === '' || t === '0') return [];
  const out: number[] = [];
  for (const part of t.split(' ')) {
    if (part === '') continue;
    const v = parseInt(part, 10);
    if (v > 0) out.push(v);
  }
  return out;
}

export function parsePuzzle(text: string): Puzzle | null {
  try {
    const lines = text.split('\n').map((l) => l.replace(/\r$/, '').trim());
    const first = (lines[0] ?? '').split(/\s+/).filter((x) => x !== '');
    const W = parseInt(first[0] ?? '', 10);
    const H = parseInt(first[1] ?? '', 10);
    if (!Number.isFinite(W) || !Number.isFinite(H) || W <= 0 || H <= 0) return null;
    const rows: number[][] = [];
    for (let r = 0; r < H; r++) rows.push(parseClue(lines[1 + r]));
    const cols: number[][] = [];
    for (let c = 0; c < W; c++) cols.push(parseClue(lines[1 + H + c]));
    return { W, H, rows, cols };
  } catch {
    return null;
  }
}

interface Line {
  clue: number[];
  len: number;
  start: number;
  step: number;
}

export class Solver {
  W: number;
  H: number;
  N: number;
  grid: Int8Array;
  trail: Int32Array;
  trailLen = 0;
  lines: Line[];
  queue: Int32Array;
  qHead = 0;
  qTail = 0;
  qLen = 0;
  inQueue: Uint8Array;
  work = 0;
  budget: number;
  variant: number;
  curLine = -1;
  round = 0;
  stampR: Int32Array;
  stampV: Int8Array;
  // Lines touched by a permanent assignment since the last probe (a probe's
  // outcome for a cell can only change if its row or column changed, so a
  // probe only needs the cells of those lines; trial assignments inside a
  // probe are undone and must not mark lines — see `probing`).
  activeRows: Uint8Array;
  activeCols: Uint8Array;
  activeList: Int32Array;
  activeLen = 0;
  probing = false;
  // Snapshot of the active lines for the probe in progress.
  snapRows: Uint8Array;
  snapCols: Uint8Array;
  probeRound = 0;
  probedStamp: Int32Array;
  // Scratch, sized for the longest line / most blocks.
  F: Uint8Array;
  B: Uint8Array;
  L: Int8Array;
  nE: Int32Array;
  nF: Int32Array;
  canF: Uint8Array;
  canE: Uint8Array;
  diff: Int32Array;
  maxK: number;

  constructor(p: Puzzle, budget: number, variant: number) {
    this.W = p.W;
    this.H = p.H;
    this.N = p.W * p.H;
    this.grid = new Int8Array(this.N);
    this.trail = new Int32Array(this.N);
    this.lines = [];
    for (let r = 0; r < p.H; r++) this.lines.push({ clue: p.rows[r]!, len: p.W, start: r * p.W, step: 1 });
    for (let c = 0; c < p.W; c++) this.lines.push({ clue: p.cols[c]!, len: p.H, start: c, step: p.W });
    this.queue = new Int32Array(p.H + p.W);
    this.inQueue = new Uint8Array(p.H + p.W);
    this.budget = budget;
    this.variant = variant;
    this.stampR = new Int32Array(this.N);
    this.stampV = new Int8Array(this.N);
    this.activeRows = new Uint8Array(p.H);
    this.activeCols = new Uint8Array(p.W);
    this.activeList = new Int32Array(p.H + p.W);
    this.snapRows = new Uint8Array(p.H);
    this.snapCols = new Uint8Array(p.W);
    this.probedStamp = new Int32Array(this.N);
    let maxLen = 0;
    let maxK = 0;
    for (const ln of this.lines) {
      if (ln.len > maxLen) maxLen = ln.len;
      if (ln.clue.length > maxK) maxK = ln.clue.length;
    }
    this.maxK = maxK;
    const stride = maxK + 2;
    this.F = new Uint8Array((maxLen + 2) * stride);
    this.B = new Uint8Array((maxLen + 2) * stride);
    this.L = new Int8Array(maxLen + 2);
    this.nE = new Int32Array(maxLen + 2);
    this.nF = new Int32Array(maxLen + 2);
    this.canF = new Uint8Array(maxLen + 2);
    this.canE = new Uint8Array(maxLen + 2);
    this.diff = new Int32Array(maxLen + 2);
  }

  cellIdx(lineId: number, i: number): number {
    const ln = this.lines[lineId]!;
    return ln.start + i * ln.step;
  }

  rowOf(cell: number): number {
    return Math.floor(cell / this.W);
  }

  colOf(cell: number): number {
    return cell % this.W;
  }

  enqueue(l: number): void {
    if (l === this.curLine) return;
    if (!this.inQueue[l]) {
      this.inQueue[l] = 1;
      this.queue[this.qTail] = l;
      this.qTail = (this.qTail + 1) % this.queue.length;
      this.qLen++;
    }
  }

  clearQueue(): void {
    this.qHead = 0;
    this.qTail = 0;
    this.qLen = 0;
    this.inQueue.fill(0);
  }

  markActive(l: number): void {
    if (l < this.H) {
      if (!this.activeRows[l]) {
        this.activeRows[l] = 1;
        this.activeList[this.activeLen++] = l;
      }
    } else {
      const c = l - this.H;
      if (!this.activeCols[c]) {
        this.activeCols[c] = 1;
        this.activeList[this.activeLen++] = l;
      }
    }
  }

  // Take the lines marked since the last take, and clear the marks.
  takeActive(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.activeLen; i++) {
      const l = this.activeList[i]!;
      out.push(l);
      if (l < this.H) this.activeRows[l] = 0;
      else this.activeCols[l - this.H] = 0;
    }
    this.activeLen = 0;
    return out;
  }

  markAllActive(): void {
    for (let l = 0; l < this.H + this.W; l++) this.markActive(l);
  }

  assign(cell: number, v: number): void {
    this.grid[cell] = v;
    this.trail[this.trailLen++] = cell;
    this.enqueue(this.rowOf(cell));
    this.enqueue(this.H + this.colOf(cell));
    if (!this.probing) {
      this.markActive(this.rowOf(cell));
      this.markActive(this.H + this.colOf(cell));
    }
  }

  undoTo(mark: number): void {
    while (this.trailLen > mark) {
      this.grid[this.trail[--this.trailLen]!] = UNKNOWN;
    }
    this.clearQueue();
  }

  // Exact line solver: intersect all placements consistent with the known cells.
  // Returns OK (forced cells assigned) or CONTRA. Throws OUT_OF_WORK.
  solveLine(lineId: number): number {
    const ln = this.lines[lineId]!;
    const n = ln.len;
    const c = ln.clue;
    const k = c.length;
    // Stride k+1 (not maxK+2): the F/B tables for this line are exactly
    // (n+1)*(k+1) entries, contiguous, so one fill clears each.
    const stride = k + 1;
    this.work += n * (k + 1);
    if (this.work > this.budget) throw OUT_OF_WORK;
    const L = this.L;
    for (let i = 0; i < n; i++) L[i] = this.grid[this.cellIdx(lineId, i)]!;
    const nE = this.nE;
    const nF = this.nF;
    nE[0] = 0;
    nF[0] = 0;
    for (let i = 0; i < n; i++) {
      nE[i + 1] = nE[i]! + (L[i] === EMPTY ? 1 : 0);
      nF[i + 1] = nF[i]! + (L[i] === FILLED ? 1 : 0);
    }
    // Empty clue: every cell must be EMPTY.
    if (k === 0) {
      if (nF[n]! > 0) return CONTRA;
      this.curLine = lineId;
      for (let i = 0; i < n; i++) {
        if (L[i] === UNKNOWN) this.assign(this.cellIdx(lineId, i), EMPTY);
      }
      this.curLine = -1;
      return OK;
    }
    // F[i][j]: cells [0,i) hold exactly blocks 0..j-1, with the cell after the
    // last block (if inside [0,i)) not filled.
    const F = this.F;
    const B = this.B;
    F.fill(0, 0, (n + 1) * stride);
    B.fill(0, 0, (n + 1) * stride);
    F[0 * stride + 0] = 1;
    for (let i = 1; i <= n; i++) {
      for (let j = 0; j <= k; j++) {
        let v = 0;
        if (L[i - 1] !== FILLED && F[(i - 1) * stride + j]) v = 1;
        if (j > 0 && i >= c[j - 1]!) {
          const s = i - c[j - 1]!;
          if (
            nE[i]! - nE[s]! === 0 &&
            (s === 0 ? F[0 * stride + (j - 1)] : L[s - 1] !== FILLED && F[(s - 1) * stride + (j - 1)])
          ) {
            v = 1;
          }
        }
        F[i * stride + j] = v;
      }
    }
    // B[i][j]: cells [i,n) hold exactly blocks j..k-1.
    B[n * stride + k] = 1;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = k; j >= 0; j--) {
        let v = 0;
        if (L[i] !== FILLED && B[(i + 1) * stride + j]) v = 1;
        if (j < k && i + c[j]! <= n) {
          const e = i + c[j]!;
          if (
            nE[e]! - nE[i]! === 0 &&
            (e === n ? B[n * stride + (j + 1)] : L[e] !== FILLED && B[(e + 1) * stride + (j + 1)])
          ) {
            v = 1;
          }
        }
        B[i * stride + j] = v;
      }
    }
    if (!F[n * stride + k]) return CONTRA;
    const canF = this.canF;
    const canE = this.canE;
    const diff = this.diff;
    for (let i = 0; i < n; i++) {
      let e = 0;
      if (L[i] !== FILLED) {
        for (let j = 0; j <= k; j++) {
          if (F[i * stride + j] && B[(i + 1) * stride + j]) {
            e = 1;
            break;
          }
        }
      }
      canE[i] = e;
    }
    diff.fill(0, 0, n + 1);
    for (let j = 0; j < k; j++) {
      for (let s = 0; s <= n - c[j]!; s++) {
        const e = s + c[j]!;
        const left = s === 0 ? F[0 * stride + j] : L[s - 1] !== FILLED && F[(s - 1) * stride + j];
        const right = e === n ? B[n * stride + (j + 1)] : L[e] !== FILLED && B[(e + 1) * stride + (j + 1)];
        if (nE[e]! - nE[s]! === 0 && left && right) {
          diff[s]!++;
          diff[e]!--;
        }
      }
    }
    let run = 0;
    for (let i = 0; i < n; i++) {
      run += diff[i]!;
      canF[i] = run > 0 ? 1 : 0;
    }
    this.curLine = lineId;
    for (let i = 0; i < n; i++) {
      if (L[i] === UNKNOWN) {
        if (!canF[i] && !canE[i]) {
          this.curLine = -1;
          return CONTRA;
        }
        if (!canF[i]) this.assign(this.cellIdx(lineId, i), EMPTY);
        else if (!canE[i]) this.assign(this.cellIdx(lineId, i), FILLED);
      }
    }
    this.curLine = -1;
    return OK;
  }

  propagate(): number {
    while (this.qLen > 0) {
      const l = this.queue[this.qHead]!;
      this.qHead = (this.qHead + 1) % this.queue.length;
      this.qLen--;
      this.inQueue[l] = 0;
      if (this.solveLine(l) === CONTRA) {
        this.clearQueue();
        return CONTRA;
      }
    }
    return OK;
  }

  isComplete(): boolean {
    return this.trailLen === this.N;
  }

  verify(p: Puzzle): boolean {
    for (let r = 0; r < p.H; r++) {
      if (!this.lineMatches(r, 0, p.rows[r]!)) return false;
    }
    for (let c = 0; c < p.W; c++) {
      if (!this.lineMatches(this.H + c, 1, p.cols[c]!)) return false;
    }
    return true;
  }

  // lineId, kind 0 = row (step 1 from r*W), 1 = column (step W from c).
  lineMatches(lineId: number, kind: number, clue: number[]): boolean {
    const runs: number[] = [];
    let cur = 0;
    const ln = this.lines[lineId]!;
    for (let i = 0; i < ln.len; i++) {
      const cell = kind === 0 ? ln.start + i : ln.start + i * ln.step;
      if (this.grid[cell] === FILLED) cur++;
      else if (cur > 0) {
        runs.push(cur);
        cur = 0;
      }
    }
    if (cur > 0) runs.push(cur);
    if (runs.length !== clue.length) return false;
    for (let i = 0; i < runs.length; i++) {
      if (runs[i] !== clue[i]) return false;
    }
    return true;
  }

  probeCap(depth: number): number {
    if (depth <= FULL_PROBE_DEPTH) return this.N;
    return Math.max(PROBE_MIN, this.N >> Math.min(depth - FULL_PROBE_DEPTH, 6));
  }

  // One probing round at this search node. Returns { status, best } where
  // status is CONTRA | SOLVED | OK and best is the branch candidate (or null).
  // Only cells in lines marked active since the last probe are probed: a
  // cell's probe outcome can only have changed if its row or column changed
  // (the first probe of a puzzle marks every line, so it probes everything).
  // Trial assignments inside a probe are made with `probing` set, so they do
  // not mark lines; the permanent assignments a probe learns do.
  probeNode(depth: number, p: Puzzle): { status: number; best: { cell: number; gF: number; gE: number } | null } {
    const cap = this.probeCap(depth);
    const rot = (this.variant * 7919) % this.N;
    for (const l of this.takeActive()) {
      if (l < this.H) this.snapRows[l] = 1;
      else this.snapCols[l - this.H] = 1;
    }
    const snapRows = this.snapRows;
    const snapCols = this.snapCols;
    this.probeRound++;
    const pr = this.probeRound;
    let learned = true;
    let probes = 0;
    let best: { cell: number; gF: number; gE: number } | null = null;
    try {
      while (learned && probes < cap) {
        learned = false;
        best = null;
        // Candidates, in rotated index order: unknown, unprobed cells of the
        // snapshot lines. (Rebuilt each pass: learning may assign some.)
        for (let j = 0; j < this.N && probes < cap; j++) {
          const cell = (j + rot) % this.N;
          if (this.grid[cell] !== UNKNOWN) continue;
          if (this.probedStamp[cell] === pr) continue;
          if (!snapRows[this.rowOf(cell)] && !snapCols[this.colOf(cell)]) continue;
          this.probedStamp[cell] = pr;
          probes++;
          const m = this.trailLen;
          this.probing = true;
          this.assign(cell, FILLED);
          const rF = this.propagate();
          if (rF === OK && this.isComplete() && this.verify(p)) return { status: SOLVED, best: null };
          const gF = this.trailLen - m;
          const round = this.round;
          for (let t = m; t < this.trailLen; t++) {
            const cc = this.trail[t]!;
            this.stampR[cc] = round;
            this.stampV[cc] = this.grid[cc]!;
          }
          this.undoTo(m);
          this.assign(cell, EMPTY);
          const rE = this.propagate();
          if (rE === OK && this.isComplete() && this.verify(p)) return { status: SOLVED, best: null };
          const gE = this.trailLen - m;
          const common: { cell: number; v: number }[] = [];
          for (let t = m; t < this.trailLen; t++) {
            const cc = this.trail[t]!;
            if (this.stampR[cc] === round && this.stampV[cc] === this.grid[cc]) {
              common.push({ cell: cc, v: this.grid[cc]! });
            }
          }
          this.undoTo(m);
          this.round++;
          this.probing = false;
          if (rF === CONTRA && rE === CONTRA) return { status: CONTRA, best: null };
          if (rF === CONTRA) {
            this.assign(cell, EMPTY);
            if (this.propagate() === CONTRA) return { status: CONTRA, best: null };
            learned = true;
            continue;
          }
          if (rE === CONTRA) {
            this.assign(cell, FILLED);
            if (this.propagate() === CONTRA) return { status: CONTRA, best: null };
            learned = true;
            continue;
          }
          if (common.length > 0) {
            for (const x of common) {
              if (this.grid[x.cell] === UNKNOWN) this.assign(x.cell, x.v);
            }
            if (this.propagate() === CONTRA) return { status: CONTRA, best: null };
            learned = true;
          }
          const lo = Math.min(gF, gE);
          const sum = gF + gE;
          if (best === null || lo > Math.min(best.gF, best.gE) || (lo === Math.min(best.gF, best.gE) && sum > best.gF + best.gE)) {
            best = { cell, gF, gE };
          }
        }
        if (this.isComplete()) return { status: this.verify(p) ? SOLVED : CONTRA, best: null };
      }
      return { status: OK, best };
    } finally {
      this.probing = false;
      snapRows.fill(0);
      snapCols.fill(0);
    }
  }

  chooseBranch(best: { cell: number; gF: number; gE: number } | null): [number, number] {
    if (best !== null && this.grid[best.cell] === UNKNOWN) {
      let v = best.gF >= best.gE ? FILLED : EMPTY;
      if (this.variant % 2 === 1) v = v === FILLED ? EMPTY : FILLED;
      return [best.cell, v];
    }
    // Fallback: line with the fewest unknowns (> 0), lowest line id on ties.
    let bestLine = -1;
    let bestUnknown = Number.POSITIVE_INFINITY;
    for (let l = 0; l < this.lines.length; l++) {
      const ln = this.lines[l]!;
      let unk = 0;
      for (let i = 0; i < ln.len; i++) {
        if (this.grid[ln.start + i * ln.step] === UNKNOWN) unk++;
      }
      if (unk > 0 && unk < bestUnknown) {
        bestUnknown = unk;
        bestLine = l;
      }
    }
    const ln = this.lines[bestLine]!;
    for (let i = 0; i < ln.len; i++) {
      const cell = ln.start + i * ln.step;
      if (this.grid[cell] === UNKNOWN) return [cell, FILLED];
    }
    return [0, FILLED];
  }

  search(p: Puzzle): { grid: Int8Array; solved: boolean; work: number } {
    interface Frame {
      cell: number;
      second: number;
      mark: number;
      depth: number;
    }
    const stack: Frame[] = [];
    let depth = 0;
    for (;;) {
      const r = this.probeNode(depth, p);
      if (r.status === SOLVED) return { grid: this.grid, solved: true, work: this.work };
      if (r.status === OK) {
        const [cell, v] = this.chooseBranch(r.best);
        stack.push({ cell, second: v === FILLED ? EMPTY : FILLED, mark: this.trailLen, depth });
        this.assign(cell, v);
        if (this.propagate() === OK) {
          depth++;
          continue;
        }
      }
      // Backtrack.
      for (;;) {
        if (stack.length === 0) return { grid: this.grid, solved: false, work: this.work };
        const f = stack[stack.length - 1]!;
        this.undoTo(f.mark);
        if (f.second !== -1) {
          const v = f.second;
          f.second = -1;
          this.assign(f.cell, v);
          if (this.propagate() === OK) {
            depth = f.depth + 1;
            break;
          }
          continue;
        }
        stack.pop();
      }
    }
  }
}

export function solvePuzzle(
  p: Puzzle | null,
  budget: number,
  variant: number,
): { grid: Int8Array | null; solved: boolean; used: number } {
  if (p === null) return { grid: null, solved: false, used: 0 };
  const S = new Solver(p, budget, variant);
  try {
    for (let l = 0; l < p.H + p.W; l++) S.enqueue(l);
    if (S.propagate() === CONTRA) return { grid: S.grid, solved: false, used: S.work };
    if (S.isComplete() && S.verify(p)) return { grid: S.grid, solved: true, used: S.work };
    S.markAllActive();
    const r = S.search(p);
    return { grid: r.grid, solved: r.solved, used: r.work };
  } catch (e) {
    if (e === OUT_OF_WORK) return { grid: S.grid, solved: false, used: S.work };
    throw e;
  }
}

export function render(grid: Int8Array | null, p: Puzzle | null): string {
  if (p === null) return '.\n';
  let out = '';
  for (let r = 0; r < p.H; r++) {
    for (let c = 0; c < p.W; c++) {
      out += grid !== null && grid[r * p.W + c] === FILLED ? '#' : '.';
    }
    out += '\n';
  }
  return out;
}

function main(): void {
  const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(IN).sort();
  const puzzles: (Puzzle | null)[] = [];
  for (const id of ids) {
    let p: Puzzle | null = null;
    try {
      p = parsePuzzle(readFileSync(join(IN, id, 'puzzle.txt'), 'utf8'));
    } catch {
      p = null;
    }
    puzzles.push(p);
  }
  const area = (p: Puzzle | null): number => (p === null ? 0 : p.W * p.H);
  // The 60-70 tier (area >= 3600) never solves by cell-probing DFS on any set
  // tried (practice + 5 stress sets, variants 0-4 at 100M work each): give it
  // a token weight so the medium tier (40-50), whose single-solve work needs
  // vary 5M to >3.5B, gets a real share instead of watching the big tier
  // burn ~440M of the 600M budget. Small/medium puzzles keep their true area.
  const BIG_TIER_AREA = 3000;
  const BIG_WEIGHT = 400;
  const weight = (p: Puzzle | null): number =>
    p === null ? 0 : area(p) >= BIG_TIER_AREA ? BIG_WEIGHT : area(p);
  let remaining = TOTAL_WORK;
  let remainingWeight = 0;
  for (const p of puzzles) remainingWeight += weight(p);
  const results: { grid: Int8Array | null; solved: boolean }[] = ids.map(() => ({ grid: null, solved: false }));
  // Pass 1: each puzzle gets a share of the remaining work by weight.
  for (let i = 0; i < ids.length; i++) {
    const p = puzzles[i]!;
    const share = p === null ? 0 : Math.max(0, Math.floor((remaining * weight(p)) / remainingWeight));
    const r = solvePuzzle(p, share, 0);
    remaining -= r.used;
    remainingWeight -= weight(p);
    results[i] = { grid: r.grid, solved: r.solved };
  }
  // Pass 2 (rescue): leftover work over still-unsolved puzzles, new variants.
  let unsolved = results.map((r, i) => (r.solved || puzzles[i] === null ? -1 : i)).filter((i) => i >= 0);
  let variant = 1;
  while (remaining > MIN_SLICE && unsolved.length > 0 && variant <= MAX_VARIANTS) {
    const startRemaining = remaining;
    let weightSum = 0;
    for (const i of unsolved) weightSum += weight(puzzles[i]!);
    const still: number[] = [];
    for (const i of unsolved) {
      const share = Math.max(0, Math.floor((startRemaining * weight(puzzles[i]!)) / weightSum));
      const r = solvePuzzle(puzzles[i]!, share, variant);
      remaining -= r.used;
      if (r.solved) results[i] = { grid: r.grid, solved: true };
      else still.push(i);
    }
    unsolved = still;
    variant++;
  }
  for (let i = 0; i < ids.length; i++) {
    mkdirSync(join(OUT, ids[i]!), { recursive: true });
    writeFileSync(join(OUT, ids[i]!, 'solution.txt'), render(results[i]!.grid, puzzles[i]!));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
