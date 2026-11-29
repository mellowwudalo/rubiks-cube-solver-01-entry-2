// rubiks-cube-solver-01 entry: a two-phase (Kociemba) 3x3x3 solver that, after a first solution,
// keeps searching for shorter ones under a fixed node budget (never the clock, so two runs of
// the program on the same set write byte-identical answers). It solves both the cube and its
// inverse and keeps the shorter solution. All pruning tables are built at startup by BFS over
// coordinates; nothing is read but /input (or $MAKEFUN_INPUT_DIR) and nothing is written but
// /output (or $MAKEFUN_OUTPUT_DIR).
//
// Scoring reminder (the kit's checker): a solved cube earns 200 + 800 * min(1, par/moves)^2 with
// par = scramble length - 2 (14..16), so every move saved is worth real points; an unsolved or
// malformed answer earns 0. The scrambles are 16..18 moves, so the cube's optimal solution is at
// most 18 and the whole game is getting as close to it as the node budget allows.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11); faces U R F D L B (0..5); a move number is face*3 + power with power
// 0 = quarter turn, 1 = half, 2 = counter-quarter. Multiplication a.b applies a, then b:
// cp[to] = a.cp[b.cp[to]], co[to] = a.co[b.cp[to]] + b.co[to] (mod 3), edges likewise (mod 2).
// ---------------------------------------------------------------------------

const MOVE_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const MOVE_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const MOVE_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const MOVE_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function identityCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** Returns a * m for a basic face turn m (0..5), as fresh arrays. */
function multiplyFace(a: Cubie, face: number): Cubie {
  const mcp = MOVE_CP[face], mco = MOVE_CO[face], mep = MOVE_EP[face], meo = MOVE_EO[face];
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = mcp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + mco[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + meo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

/** Applies move number m (face*3 + power) to a copy of a. */
function applyMove(a: Cubie, m: number): Cubie {
  const face = (m / 3) | 0;
  let c = multiplyFace(a, face);
  const power = m % 3;
  if (power >= 1) c = multiplyFace(c, face);
  if (power >= 2) c = multiplyFace(c, face);
  return c;
}

function applyMoves(a: Cubie, moves: number[]): Cubie {
  let c = a;
  for (const m of moves) c = applyMove(c, m);
  return c;
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** The inverse cube: composing c with it (in either order) gives the identity. */
function inverseCubie(c: Cubie): Cubie {
  const inv = identityCubie();
  for (let i = 0; i < 8; i++) inv.cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) inv.co[i] = (3 - c.co[inv.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) inv.ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) inv.eo[i] = c.eo[inv.ep[i]];
  return inv;
}

/** Inverts a move sequence that solves the inverse cube into one that solves the cube. */
function invertSolution(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    const power = m % 3;
    out.push(m - power + (power === 1 ? 1 : power === 0 ? 2 : 0));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Facelet parsing (the kit's net: faces U R F D L B, nine facelets each, Kociemba's order).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. twist (3^7), flip (2^11), slice (the combination of the positions of the four
// middle-slice edges, C(12,4) = 495, colex ranking over a 12-bit mask), and for phase 2 the
// corner permutation (8!), the U/D edge permutation (8!) and the slice permutation (4!).
// ---------------------------------------------------------------------------

function twistOf(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = 3 * t + c.co[i];
  return t;
}
function flipOf(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = 2 * f + c.eo[i];
  return f;
}

const SLICE_INDEX = new Int16Array(4096).fill(-1);
const SLICE_MASKS: number[] = [];
{
  // Enumerate every 12-bit mask with exactly four bits set, in colex order of the positions.
  const masks: number[] = [];
  for (let mask = 0; mask < 4096; mask++) {
    let bits = 0;
    for (let j = 0; j < 12; j++) if (mask & (1 << j)) bits++;
    if (bits === 4) masks.push(mask);
  }
  masks.sort((a, b) => {
    const pa: number[] = [], pb: number[] = [];
    for (let j = 0; j < 12; j++) {
      if (a & (1 << j)) pa.push(j);
      if (b & (1 << j)) pb.push(j);
    }
    // colex: compare largest position first
    for (let k = 3; k >= 0; k--) if (pa[k] !== pb[k]) return pa[k] - pb[k];
    return 0;
  });
  masks.forEach((mask, i) => {
    SLICE_INDEX[mask] = i;
    SLICE_MASKS.push(mask);
  });
}
function sliceOf(c: Cubie): number {
  let mask = 0;
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) mask |= 1 << j;
  return SLICE_INDEX[mask];
}
const SLICE_GOAL = sliceOf(identityCubie());

function permRank(p: number[]): number {
  let rank = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}
function permUnrank(rank: number, values: number[]): number[] {
  const pool = values.slice();
  const out: number[] = [];
  const n = values.length;
  for (let i = 0; i < n; i++) {
    const f = factorial(n - 1 - i);
    const idx = Math.floor(rank / f);
    rank -= idx * f;
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function factorial(n: number): number {
  return FACT[n];
}

function cpermOf(c: Cubie): number {
  return permRank(c.cp);
}
function epermOf(c: Cubie): number {
  return permRank(c.ep.slice(0, 8));
}
function slicePermOf(c: Cubie): number {
  return permRank([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}

// Coordinate setters: build a representative cubie carrying one coordinate (identity elsewhere).
function setTwist(c: Cubie, idx: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = idx % 3;
    sum += c.co[i];
    idx = (idx / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function setFlip(c: Cubie, idx: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = idx % 2;
    sum += c.eo[i];
    idx = (idx / 2) | 0;
  }
  c.eo[11] = (2 - (sum % 2)) % 2;
}
function setSlice(c: Cubie, idx: number): void {
  const mask = SLICE_MASKS[idx];
  const sliceEdges = [8, 9, 10, 11];
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0, ri = 0;
  for (let j = 0; j < 12; j++) c.ep[j] = mask & (1 << j) ? sliceEdges[si++] : rest[ri++];
}
function setCperm(c: Cubie, idx: number): void {
  c.cp = permUnrank(idx, [0, 1, 2, 3, 4, 5, 6, 7]);
}
function setEperm(c: Cubie, idx: number): void {
  const p = permUnrank(idx, [0, 1, 2, 3, 4, 5, 6, 7]);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
}
function setSlicePerm(c: Cubie, idx: number): void {
  const p = permUnrank(idx, [0, 1, 2, 3]);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = p[i] + 8;
}

// ---------------------------------------------------------------------------
// Move tables for coordinates, built from representative cubies, and BFS pruning tables.
// ---------------------------------------------------------------------------

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
// Phase 2 keeps the cube in the subgroup <U, D, F2, R2, B2, L2>: these move numbers.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function buildMoveTable(
  coordOf: (c: Cubie) => number,
  setCoord: (c: Cubie, idx: number) => void,
  size: number,
  moves: number[],
): Int32Array {
  const table = new Int32Array(size * moves.length);
  for (let idx = 0; idx < size; idx++) {
    const rep = identityCubie();
    setCoord(rep, idx);
    for (let k = 0; k < moves.length; k++) {
      table[idx * moves.length + k] = coordOf(applyMove(rep, moves[k]));
    }
  }
  return table;
}

function buildPruning(
  sizeA: number,
  sizeB: number,
  goalA: number,
  goalB: number,
  moveA: Int32Array,
  moveB: Int32Array,
  nMoves: number,
): Uint8Array {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const d = dist[cur] + 1;
    for (let k = 0; k < nMoves; k++) {
      const na = moveA[a * nMoves + k];
      const nb = moveB[b * nMoves + k];
      const nidx = na * sizeB + nb;
      if (dist[nidx] === 255) {
        dist[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

const twistMove = buildMoveTable(twistOf, setTwist, 2187, ALL_MOVES);
const flipMove = buildMoveTable(flipOf, setFlip, 2048, ALL_MOVES);
const sliceMove = buildMoveTable(sliceOf, setSlice, 495, ALL_MOVES);
const cpermMove = buildMoveTable(cpermOf, setCperm, 40320, P2_MOVES);
const epermMove = buildMoveTable(epermOf, setEperm, 40320, P2_MOVES);
const slicePermMove = buildMoveTable(slicePermOf, setSlicePerm, 24, P2_MOVES);

const pruneTS = buildPruning(2187, 495, 0, SLICE_GOAL, twistMove, sliceMove, 18);
const pruneFS = buildPruning(2048, 495, 0, SLICE_GOAL, flipMove, sliceMove, 18);
const pruneCS = buildPruning(40320, 24, 0, 0, cpermMove, slicePermMove, 10);
const pruneES = buildPruning(40320, 24, 0, 0, epermMove, slicePermMove, 10);

// Combined phase-1 transition tables over the (twist, slice) and (flip, slice) index pairs:
// the phase-1 DFS state is just these two indices, so a step costs two table reads instead of
// three coordinate updates, and the pruning tables above are already indexed by the same pair.
function combineTables(moveA: Int32Array, sizeA: number, moveB: Int32Array, sizeB: number): Int32Array {
  const out = new Int32Array(sizeA * sizeB * 18);
  for (let a = 0; a < sizeA; a++) {
    for (let bIdx = 0; bIdx < sizeB; bIdx++) {
      const base = (a * sizeB + bIdx) * 18;
      for (let m = 0; m < 18; m++) {
        out[base + m] = moveA[a * 18 + m] * sizeB + moveB[bIdx * 18 + m];
      }
    }
  }
  return out;
}
const tsMove = combineTables(twistMove, 2187, sliceMove, 495);
const fsMove = combineTables(flipMove, 2048, sliceMove, 495);
// The phase-1 goal in both combined indices: twist = flip = 0 and slice home.
const TS_GOAL = SLICE_GOAL;

// ---------------------------------------------------------------------------
// Search. One shared node counter per cube; when it passes the budget the search unwinds and
// the best solution found so far stands. Counting work (not time) keeps runs reproducible.
// ---------------------------------------------------------------------------

/** A node budget over a counter shared by every phase of one cube's solve. `limit` is an
 * absolute count on the shared counter, so phases can each get their own cap while the cube's
 * total stays bounded. Counting work (never the clock) keeps the program deterministic. */
interface Budget {
  shared: { n: number };
  limit: number;
  aborted: boolean;
}

function spend(b: Budget): boolean {
  if (++b.shared.n > b.limit) {
    b.aborted = true;
    return true;
  }
  return false;
}

function h1(ts: number, fs: number): number {
  const a = pruneTS[ts];
  const b = pruneFS[fs];
  return a > b ? a : b;
}
function h2(cperm: number, eperm: number, slicePerm: number): number {
  const a = pruneCS[cperm * 24 + slicePerm];
  const b = pruneES[eperm * 24 + slicePerm];
  return a > b ? a : b;
}

const path1: number[] = [];
const path2: number[] = [];

/** Depth-limited phase-1 DFS enumerating every goal path; cb returns true to stop entirely. */
function dfs1Enum(b: Budget, ts: number, fs: number, depth: number, lastFace: number, cb: () => boolean): boolean {
  if (b.aborted) return true;
  if (spend(b)) return true;
  if (depth === 0) {
    if (ts === TS_GOAL && fs === TS_GOAL) return cb();
    return false;
  }
  if (h1(ts, fs) > depth) return false;
  const tsBase = ts * 18;
  const fsBase = fs * 18;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace || face === lastFace - 3) continue;
    path1.push(m);
    const stop = dfs1Enum(b, tsMove[tsBase + m], fsMove[fsBase + m], depth - 1, face, cb);
    path1.pop();
    if (stop || b.aborted) return true;
  }
  return false;
}

/** Depth-limited phase-2 DFS over the 10 subgroup moves; first goal wins. */
function dfs2First(b: Budget, cperm: number, eperm: number, slicePerm: number, depth: number, lastFace: number): boolean {
  if (b.aborted) return false;
  if (spend(b)) return false;
  if (depth === 0) return cperm === 0 && eperm === 0 && slicePerm === 0;
  if (h2(cperm, eperm, slicePerm) > depth) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === lastFace || face === lastFace - 3) continue;
    path2.push(m);
    if (
      dfs2First(
        b,
        cpermMove[cperm * 10 + k],
        epermMove[eperm * 10 + k],
        slicePermMove[slicePerm * 10 + k],
        depth - 1,
        face,
      )
    )
      return true;
    path2.pop();
    if (b.aborted) return false;
  }
  return false;
}

/** Exact phase-2 solve by IDA* up to maxDepth; returns the move list or null. */
function solvePhase2(b: Budget, cperm: number, eperm: number, slicePerm: number, maxDepth: number): number[] | null {
  const lb = h2(cperm, eperm, slicePerm);
  for (let d = lb; d <= maxDepth; d++) {
    path2.length = 0;
    if (dfs2First(b, cperm, eperm, slicePerm, d, -1)) return path2.slice();
    if (b.aborted) return null;
  }
  return null;
}

interface Coords1 {
  twist: number;
  flip: number;
  slice: number;
}
function coords1Of(c: Cubie): Coords1 {
  return { twist: twistOf(c), flip: flipOf(c), slice: sliceOf(c) };
}

/** A first solution by plain two-phase deepening (the greedy pass), or null if none in range.
 * Per phase-1 depth only the first few dozen endpoints are tried, and phase 2 is capped at 14:
 * the improvement pass shortens whatever this returns, so greedy stays cheap. */
function greedySolve(b: Budget, cube: Cubie): number[] | null {
  const { twist, flip, slice } = coords1Of(cube);
  const ts = twist * 495 + slice;
  const fs = flip * 495 + slice;
  const lb = h1(ts, fs);
  for (let d1 = lb; d1 <= 14; d1++) {
    path1.length = 0;
    let found: number[] | null = null;
    let endpoints = 0;
    dfs1Enum(b, ts, fs, d1, -1, () => {
      const mid = applyMoves(cube, path1);
      const sol2 = solvePhase2(b, cpermOf(mid), epermOf(mid), slicePermOf(mid), 14);
      if (sol2 !== null) {
        found = path1.concat(sol2);
        return true;
      }
      return b.aborted || ++endpoints >= 24;
    });
    if (found !== null) return found;
    if (b.aborted) return null;
  }
  return null;
}

/**
 * Looks for a solution of exactly-at-most `target` moves: every split d1 + d2 = target with
 * d1 in range is tried, enumerating all phase-1 paths of length d1 and finishing each with an
 * exact phase-2 search of depth d2. Returns { moves, complete } — complete is false when the
 * node budget ran out mid-search (nothing can be concluded), true when the target was fully
 * explored (no solution of that length exists).
 */
function searchTarget(
  b: Budget,
  cube: Cubie,
  target: number,
  prefD1: number,
): { moves: number[] | null; complete: boolean } {
  const { twist, flip, slice } = coords1Of(cube);
  const ts = twist * 495 + slice;
  const fs = flip * 495 + slice;
  const lb1 = h1(ts, fs);
  const d1Min = Math.max(lb1, target - 16);
  const d1Max = Math.min(14, target);
  // Try the incumbent solution's phase-1 split first, then expand outward: solutions at the
  // neighbouring splits are the likeliest, and finding one early ends the search at once.
  const splits: number[] = [];
  for (let d = d1Min; d <= d1Max; d++) splits.push(d);
  splits.sort((x, y) => Math.abs(x - prefD1) - Math.abs(y - prefD1) || x - y);
  for (const d1 of splits) {
    const d2 = target - d1;
    path1.length = 0;
    let found: number[] | null = null;
    dfs1Enum(b, ts, fs, d1, -1, () => {
      const mid = applyMoves(cube, path1);
      const cp = cpermOf(mid), ep = epermOf(mid), sp = slicePermOf(mid);
      if (h2(cp, ep, sp) > d2) return false;
      const sol2 = solvePhase2(b, cp, ep, sp, d2);
      if (sol2 !== null) {
        found = path1.concat(sol2);
        return true;
      }
      return b.aborted;
    });
    if (found !== null) return { moves: found, complete: true };
    if (b.aborted) return { moves: null, complete: false };
  }
  return { moves: null, complete: true };
}

/** Admissible lower bound on the solution length, from the projected-coordinate distances. */
function lowerBound(c: Cubie): number {
  const { twist, flip, slice } = coords1Of(c);
  const cp = cpermOf(c), ep = epermOf(c), sp = slicePermOf(c);
  return Math.max(
    pruneTS[twist * 495 + slice],
    pruneFS[flip * 495 + slice],
    pruneCS[cp * 24 + sp],
    pruneES[ep * 24 + sp],
  );
}

/** The phase-1 length of a solution on a view: the shortest prefix that lands in the subgroup. */
function splitOf(viewCube: Cubie, moves: number[]): number {
  let c = viewCube;
  for (let i = 0; i < moves.length; i++) {
    c = applyMove(c, moves[i]);
    const { twist, flip, slice } = coords1Of(c);
    if (twist === 0 && flip === 0 && slice === SLICE_GOAL) return i + 1;
  }
  return moves.length;
}

// Node allowances per cube. The whole set shares one 60 s wall for 10 cubes on one CPU; the
// total below is sized so the set finishes in a fraction of it (measured in the build notes),
// and every cap is in nodes, never time, so the answers are reproducible run over run.
const TOTAL_NODES_PER_CUBE = 40_000_000;
const GREEDY_NODES_PER_VIEW = 1_500_000;
const TARGET_NODES_PER_TRY = 12_000_000;

function solveCube(cube: Cubie): number[] {
  if (isSolved(cube)) return [];
  const shared = { n: 0 };
  const totalCap = TOTAL_NODES_PER_CUBE;
  const lb = lowerBound(cube);
  const views: { cube: Cubie; invert: boolean }[] = [
    { cube, invert: false },
    { cube: inverseCubie(cube), invert: true },
  ];
  // Incumbent per view (in that view's own move list) and the overall best (in cube moves).
  const incumbents: (number[] | null)[] = [null, null];
  let best: number[] | null = null;
  const phase = (allowance: number): Budget => ({
    shared,
    limit: Math.min(totalCap, shared.n + allowance),
    aborted: false,
  });
  const exhausted = (): boolean => shared.n >= totalCap;

  for (let v = 0; v < 2; v++) {
    if (exhausted()) break;
    const greedy = greedySolve(phase(GREEDY_NODES_PER_VIEW), views[v].cube);
    if (greedy === null) continue;
    incumbents[v] = greedy;
    const candidate = views[v].invert ? invertSolution(greedy) : greedy;
    if (best === null || candidate.length < best.length) best = candidate;
  }
  if (best === null) return [];

  // Improvement: for target = best-1, best-2, ... try each view in turn (the view holding the
  // incumbent first), each try capped. A view that exhaustively finds nothing at a target can
  // still find nothing shorter, but the other view's geometry differs, so both get their try
  // before the target is given up; two capped tries at one target end the improvement.
  let order = incumbents[0] !== null && incumbents[0].length === best.length ? [0, 1] : [1, 0];
  if (incumbents[order[0]] === null) order = [order[1], order[0]];
  while (best.length > lb && !exhausted()) {
    const target = best.length - 1;
    let found = false;
    for (const v of order) {
      if (incumbents[v] === null || exhausted()) continue;
      const pref = splitOf(views[v].cube, incumbents[v]!);
      const r = searchTarget(phase(TARGET_NODES_PER_TRY), views[v].cube, target, pref);
      if (r.moves !== null) {
        incumbents[v] = r.moves;
        const candidate = views[v].invert ? invertSolution(r.moves) : r.moves;
        if (candidate.length < best.length) best = candidate;
        found = true;
        break;
      }
    }
    // Both views had their capped try at this target and neither found a shorter solution:
    // whether they proved it (complete) or ran out of try-nodes (capped), stop here rather
    // than burn the set's wall on ever deeper proof searches.
    if (!found) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point: answer every instance of the set in one run.
// ---------------------------------------------------------------------------

const MOVE_SUFFIX = ['', '2', "'"];
function moveName(m: number): string {
  return FACES[(m / 3) | 0] + MOVE_SUFFIX[m % 3];
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  const moves = cube === null ? [] : solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
