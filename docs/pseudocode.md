# Nonogram solver — pseudocode (Stage 1)

Constants: `UNKNOWN=0, FILLED=1, EMPTY=2`. Status: `OK, CONTRA, SOLVED, OUT_OF_WORK`.
All numbers are integers; all loops run in ascending index order.

## main
```
IN  = env MAKEFUN_INPUT_DIR or "/input"
OUT = env MAKEFUN_OUTPUT_DIR or "/output"
ids = sort(readdir(IN))
puzzles = [parsePuzzle(read(IN/id/puzzle.txt)) for id in ids]   // parse errors -> null
remaining = TOTAL_WORK
remainingArea = sum(W*H of non-null puzzles)
results = []
for i, id in ids:                                   // pass 1
    p = puzzles[i]
    share = (p ? remaining * area(p) / remainingArea : 0)  floor
    (grid, solved, used) = try solvePuzzle(p, share, variant=0) catch -> (null, false, share)
    remaining -= used ; remainingArea -= area(p)
    results[i] = (grid, solved)
unsolved = [i where !results[i].solved and puzzles[i]]
variant = 1
while remaining > MIN_SLICE and unsolved nonempty and variant <= MAX_VARIANTS:   // pass 2 (rescue)
    area = sum(area of unsolved)
    for i in unsolved:
        share = remaining_at_pass_start * area(i) / area
        (g, s, used) = try solvePuzzle(puzzles[i], share, variant)
        remaining -= used
        if s: results[i] = (g, true)
    unsolved = filter unsolved; variant += 1
for i, id in ids:
    mkdir(OUT/id, recursive)
    write(OUT/id/solution.txt, render(results[i].grid, puzzles[i]))   // always answered
```

## parsePuzzle(text)
```
lines = text.split("\n").map(trim-including-\r)
(W, H) = ints(lines[0])
parseClue(s) = (s == "" or s == "0") ? [] : s.split(" ").filter(nonempty).map(int).filter(>0)
rows = [parseClue(lines[1+r]) for r < H]
cols = [parseClue(lines[1+H+c]) for c < W]
return {W, H, rows, cols}
```

## Solver setup — newSolver(p, budget, variant)
```
grid = Int8Array(W*H) ; trail = Int32Array(W*H) ; trailLen = 0
lines: for r<H: {clue=rows[r], len=W, start=r*W, step=1}
       for c<W: {clue=cols[c], len=H, start=c,   step=W}       // line id H+c
cellIdx(line, i) = line.start + i*line.step
rowOf(cell)=cell / W ; colOf(cell)=cell % W ; lineIds(cell)=(rowOf, H+colOf)
queue ring Int32Array(H+W), inQueue Uint8Array(H+W)
scratch: L, nE, nF, canF, canE, diff sized maxLen+2; F, B as flat Uint8Array (maxLen+2)*(maxK+2)
work = 0 ; budget = budget ; variant = variant
```

## assign(cell, v)  /  undoTo(mark)
```
assign: grid[cell]=v ; trail[trailLen++]=cell ; enqueue(rowOf(cell)) ; enqueue(H+colOf(cell))
undoTo(mark): while trailLen > mark: grid[trail[--trailLen]] = UNKNOWN
              clearQueue()                     // queue is always empty between operations
enqueue(l): if !inQueue[l]: inQueue[l]=1; push l
```

## solveLine(lineId) -> OK | CONTRA   (writes forced cells via assign)
```
n=len; c=clue; k=|c|
work += n*(k+1); if work > budget: throw OUT_OF_WORK        // caught by search; deterministic point
L[i] = grid[cellIdx(lineId,i)]
nE[0]=nF[0]=0; nE[i+1]=nE[i]+(L[i]==EMPTY); nF[i+1]=nF[i]+(L[i]==FILLED)
noEmpty(a,b) = nE[b]-nE[a]==0 ; noFilled(a,b) = nF[b]-nF[a]==0
if k==0:
    if nF[n]>0: return CONTRA
    for i: if L[i]==UNKNOWN: assign(cell i, EMPTY) ; return OK
// F[i][j]: cells [0,i) hold exactly blocks 0..j-1, and if j>0 the last block ends at or before i
// with cell after it (if inside [0,i)) not filled.
F[0][0]=1
for i in 1..n: for j in 0..k:
    F[i][j] = (L[i-1]!=FILLED and F[i-1][j])
           or (j>0 and i>=c[j-1] and noEmpty(i-c[j-1], i)
               and (j==1 ? noFilled(0, i-c[j-1])                       // nothing before first block
                         : (i-c[j-1]-1 >= 0 and L[i-c[j-1]-1]!=FILLED and F[i-c[j-1]-1][j-1])))
   // (with j==1 the "nothing before" case is equivalent to F[i-c][0] which is noFilled(0,i-c); use F uniformly:
   //  block j-1 placed at [s,i): need s==0 ? F[0][j-1] : (L[s-1]!=FILLED and F[s-1][j-1]))
// B[i][j]: cells [i,n) hold exactly blocks j..k-1 (mirror of F).
B[n][k]=1 ; for i from n-1 down to 0, j from k down to 0: mirror formula with block c[j] at [i, i+c[j])
                                                          and separator at i+c[j] (if < n) not FILLED
if !F[n][k]: return CONTRA
canE[i] = L[i]!=FILLED and exists j in 0..k: F[i][j] and B[i+1][j]
diff[] = 0
for j in 0..k-1, for s in 0..n-c[j]:
    e = s+c[j]
    left  = (s==0) ? F[0][j] : (L[s-1]!=FILLED and F[s-1][j])
    right = (e==n) ? B[n][j+1] : (L[e]!=FILLED and B[e+1][j+1])
    if noEmpty(s,e) and left and right: diff[s]++, diff[e]--
canF[i] = prefixsum(diff)[i] > 0
for i: if L[i]==UNKNOWN:
    if !canF[i] and !canE[i]: return CONTRA
    if !canF[i]: assign(cell i, EMPTY) elif !canE[i]: assign(cell i, FILLED)
return OK
```
(Stage 2 must unit-test this against brute force; the F/B index conventions above are the spec.)

## propagate() -> OK | CONTRA
```
while queue nonempty:
    l = pop front ; inQueue[l]=0
    if solveLine(l)==CONTRA: clearQueue(); return CONTRA
return OK
```

## isComplete() / verify(grid, p)
```
isComplete: trailLen == W*H
verify: for each row/col: run-length encode FILLED cells, compare to clue (empty clue = []) -> bool
```

## probeNode() -> {status, best}     // status: CONTRA | SOLVED | OK
```
stamp = Int32Array(W*H) (reused), round counter
cap = probeCap(depth)                    // integer, see design Budgeting
learned = true ; probes = 0
best = none (cell, gF, gE)
while learned and probes < cap:
    learned = false ; best = none
    for cell in order(variant) where grid[cell]==UNKNOWN and probes < cap:
        probes++
        m = trailLen
        assign(cell, FILLED); rF = propagate()
        if rF==OK and isComplete() and verify: return SOLVED (keep grid)
        gF = trailLen-m ; mark trail[m..] in stamp with (round, value) ; undoTo(m)
        assign(cell, EMPTY);  rE = propagate()
        if rE==OK and isComplete() and verify: return SOLVED
        gE = trailLen-m ; common = trail[m..] cells whose stamp matches round and same value
        commonList = copy(common) ; undoTo(m) ; round++
        if rF==CONTRA and rE==CONTRA: return CONTRA
        if rF==CONTRA: assign(cell, EMPTY); if propagate()==CONTRA: return CONTRA; learned=true; continue
        if rE==CONTRA: assign(cell, FILLED); if propagate()==CONTRA: return CONTRA; learned=true; continue
        if commonList nonempty: for x in commonList: if grid[x]==UNKNOWN: assign(x, value)
                                if propagate()==CONTRA: return CONTRA ; learned=true
        score = (min(gF,gE), gF+gE) ; if score > best.score (strict): best = (cell, gF, gE)
    if isComplete(): return verify ? SOLVED : CONTRA
return {OK, best}
order(variant): ascending cell index rotated by (variant * 7919) mod (W*H)
```

## chooseBranch(best) -> (cell, firstValue)
```
if best exists and still UNKNOWN:
    return (best.cell, best.gF >= best.gE ? FILLED : EMPTY)   // flip for odd variants
// fallback (no probing at this depth):
l = line with smallest #UNKNOWN > 0 (tie: lowest line id)
return (first UNKNOWN cell of l, FILLED)
```

## solvePuzzle(p, budget, variant) -> (grid, solved, workUsed)
```
if p == null: return (null, false, 0)
S = newSolver(p, budget, variant)
try:
    enqueue all lines 0..H+W-1
    if propagate()==CONTRA: return (S.grid, false, S.work)       // should not happen (planted grid)
    if isComplete() and verify: return (S.grid, true, S.work)
    return search(S)
catch OUT_OF_WORK:
    return (S.grid, false, S.work)          // partial grid; UNKNOWN renders as '.'
```

## search(S)  — iterative DFS
```
stack = []                                   // frames {cell, second, mark, depth}
depth = 0
loop:
    r = probeNode(depth)
    if r.status == SOLVED: return (grid, true, work)
    if r.status == OK:
        (cell, v) = chooseBranch(r.best)
        stack.push({cell, second: other(v), mark: trailLen, depth})
        assign(cell, v)
        if propagate()==OK: depth++; continue
        // else fall through to backtrack
    // backtrack
    loop:
        if stack empty: return (grid, false, work)      // exhausted (should not happen: solution exists)
        f = stack.top ; undoTo(f.mark)
        if f.second != NONE:
            v = f.second ; f.second = NONE ; assign(f.cell, v)
            if propagate()==OK: depth = f.depth+1; break    // resume outer loop
            else: continue                                   // second value dead too
        stack.pop()
```
Note: grid state at a SOLVED return inside probeNode is the complete grid; render it before any undo.

## render(grid, p) -> string
```
if p == null: return "."            // unparseable puzzle: nothing better possible
if grid == null: grid = all EMPTY
out = for r<H: (for c<W: grid[r*W+c]==FILLED ? '#' : '.') joined + "\n"
return out
```

## probeCap(depth)
```
depth <= FULL_PROBE_DEPTH : W*H            // full probing near the root
else                      : max(PROBE_MIN, (W*H) >> min(depth - FULL_PROBE_DEPTH, 6))
// FULL_PROBE_DEPTH, PROBE_MIN, TOTAL_WORK, MIN_SLICE, MAX_VARIANTS: integer constants tuned in Stage 2
```
