// Rubik's Cube solver — Kociemba two-phase algorithm, implemented from scratch.
// Original code written for the make.fun rubiks-cube-solver-01 competition.
// No code copied from any public solver, the kit baseline, or the kit starter
// (only the competition's own move/facelet specification, which defines the I/O).
//
// Design:
//  * Cubie model (cp/co/ep/eo) with the 18 half-turn-metric moves.
//  * Coordinates: twist (3^7), flip (2^11), UD-slice (C(12,4)) for phase 1;
//    corner perm (8!), UD-edge perm (8!), slice perm (4!) for phase 2.
//  * Move tables and pruning tables (slice+twist, slice+flip, slice+corner,
//    slice+edge) are generated at startup by this program itself (BFS).
//  * Search: IDA* phase 1 into the <U,D,R2,L2,F2,B2> subgroup, then IDA*
//    phase 2 inside it. Iterative deepening over the total length finds the
//    shortest two-phase solution within a fixed, deterministic node budget
//    (never the wall clock, so repeated runs output identical bytes).
//  * Every solution is verified by replaying it on the scrambled cube.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model
// ---------------------------------------------------------------------------
// Faces: U=0 R=1 F=2 D=3 L=4 B=5. A move number is face*3+power,
// power 0 = clockwise quarter, 1 = half, 2 = counter-clockwise quarter.
// The six basic quarter turns as cubie permutations/orientation deltas
// (Kociemba's published move definitions; new[to] = old[perm[to]]).
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face
const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// Apply one quarter turn of `face` to cubie arrays in place (via temp arrays).
function quarter(cp, co, ep, eo, face) {
  const p = CP[face], o = CO[face], q = EP[face], r = EO[face];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[p[i]]; nco[i] = (co[p[i]] + o[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[q[i]]; neo[i] = (eo[q[i]] + r[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}
// Apply move number m (face*3+power) to cubie arrays.
function applyMove(cp, co, ep, eo, m) {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarter(cp, co, ep, eo, face);
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie state (input format: Kociemba order U,R,F,D,L,B)
// ---------------------------------------------------------------------------
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function toFacelets(cp, co, ep, eo) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + co[i]) % 3]] = CORNER_COLOR[cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + eo[i]) % 2]] = EDGE_COLOR[ep[i]][n];
  return out.join('');
}

function isSolved(cp, co, ep, eo) {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates: encode / decode
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
// binomial C(n,k) for small n
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) CNK[n][k] = 1;
    else if (k > n) CNK[n][k] = 0;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[i]; return t; }
function twistToCo(t, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = (t / POW3[i]) % 3 | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f += eo[i] << i; return f; }
function flipToEo(f, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (f >> i) & 1; s += eo[i]; }
  eo[11] = s % 2;
}
function sliceOf(ep) {
  // Combinatorial index of the 4 slice-edge positions, with the solved
  // combination (slice edges in slots 8..11) as index 0: with positions
  // p0<p1<p2<p3, idx = C(11-p3,1)+C(11-p2,2)+C(11-p1,3)+C(11-p0,4).
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return CNK[11 - pos[3]][1] + CNK[11 - pos[2]][2] + CNK[11 - pos[1]][3] + CNK[11 - pos[0]][4];
}
function sliceToEp(s, ep) {
  // Inverse of sliceOf: decode q (with q_i = 11 - p_{3-i}) from the
  // combinatorial number system, then place slice edges 8..11 at p0..p3.
  let rem = s, d = 11;
  while (CNK[d][4] > rem) d--;
  rem -= CNK[d][4];
  let c = d - 1;
  while (CNK[c][3] > rem) c--;
  rem -= CNK[c][3];
  let b = c - 1;
  while (CNK[b][2] > rem) b--;
  rem -= CNK[b][2];
  const a = rem; // C(a,1) = a
  const pos = [11 - d, 11 - c, 11 - b, 11 - a];
  let si = 0, ui = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = 8 + si; si++; }
    else { ep[i] = ui; ui++; }
  }
}
// permutation of n distinct values 0..n-1 -> factorial index
function permOf(p, n) {
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permTo(p, n, idx) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    p[i] = avail.splice(c, 1)[0];
  }
}

// ---------------------------------------------------------------------------
// Move tables (generated at startup from the cubie model)
// ---------------------------------------------------------------------------
const NTWIST = 2187, NFLIP = 2048, NSLICE = 495, NCP = 40320, NEP8 = 40320, NSL24 = 24;
// Phase-2 moves: U,U2,U',D,D2,D',R2,L2,F2,B2 (in 18-move numbering)
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let twistMove, flipMove, sliceMove, cpMove, epMove, sl24Move;
let stPrun, sfPrun, scPrun, sePrun;

function buildMoveTables() {
  twistMove = new Uint16Array(NTWIST * 18);
  flipMove = new Uint16Array(NFLIP * 18);
  sliceMove = new Uint16Array(NSLICE * 18);
  cpMove = new Uint16Array(NCP * 10);
  epMove = new Uint16Array(NEP8 * 10);
  sl24Move = new Uint8Array(NSL24 * 10);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const cp2 = new Array(8), co2 = new Array(8), ep2 = new Array(12), eo2 = new Array(12);
  const reset = () => {
    for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
    for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = 0; }
  };
  // twist / flip / slice tables (all 18 moves)
  for (let t = 0; t < NTWIST; t++) {
    reset(); twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      applyMove(cp2, co2, ep2, eo2, m);
      twistMove[t * 18 + m] = twistOf(co2);
    }
  }
  for (let f = 0; f < NFLIP; f++) {
    reset(); flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      applyMove(cp2, co2, ep2, eo2, m);
      flipMove[f * 18 + m] = flipOf(eo2);
    }
  }
  for (let s = 0; s < NSLICE; s++) {
    reset(); sliceToEp(s, ep);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      applyMove(cp2, co2, ep2, eo2, m);
      sliceMove[s * 18 + m] = sliceOf(ep2);
    }
  }
  // phase-2 tables (10 moves only)
  for (let c = 0; c < NCP; c++) {
    reset(); permTo(cp, 8, c);
    for (let mi = 0; mi < 10; mi++) {
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      applyMove(cp2, co2, ep2, eo2, P2MOVES[mi]);
      cpMove[c * 10 + mi] = permOf(cp2, 8);
    }
  }
  for (let e = 0; e < NEP8; e++) {
    reset(); permTo(ep, 8, e);
    for (let mi = 0; mi < 10; mi++) {
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      applyMove(cp2, co2, ep2, eo2, P2MOVES[mi]);
      epMove[e * 10 + mi] = permOf(ep2, 8);
    }
  }
  for (let s = 0; s < NSL24; s++) {
    reset();
    // slice edges occupy ep[8..11]; build a state whose slice perm is s
    const p4 = new Array(4); permTo(p4, 4, s);
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + p4[i];
    for (let mi = 0; mi < 10; mi++) {
      for (let i = 0; i < 8; i++) { cp2[i] = cp[i]; co2[i] = co[i]; }
      for (let i = 0; i < 12; i++) { ep2[i] = ep[i]; eo2[i] = eo[i]; }
      applyMove(cp2, co2, ep2, eo2, P2MOVES[mi]);
      const q4 = [ep2[8] - 8, ep2[9] - 8, ep2[10] - 8, ep2[11] - 8];
      sl24Move[s * 10 + mi] = permOf(q4, 4);
    }
  }
}

const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

function buildPruneTables() {
  // NOTE: move tables are indexed [coord * stride + moveIndex] where the
  // stride is 18 for phase-1 tables and 10 for phase-2 tables; BFS below
  // uses the natural index for each table, so buildPrune is specialised.
  stPrun = bfsPrune(NSLICE, NTWIST, sliceMove, twistMove, 18, ALL18);
  sfPrun = bfsPrune(NSLICE, NFLIP, sliceMove, flipMove, 18, ALL18);
  scPrun = bfsPrune(NSL24, NCP, sl24Move, cpMove, 10, null);
  sePrun = bfsPrune(NSL24, NEP8, sl24Move, epMove, 10, null);
}
// BFS where move tables have stride `stride` and moves are 0..stride-1.
function bfsPrune(sizeA, sizeB, moveA, moveB, stride, _moves) {
  const total = sizeA * sizeB;
  const prun = new Int8Array(total).fill(-1);
  const queue = new Uint32Array(total);
  prun[0] = 0;
  let head = 0, tail = 0, maxd = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = prun[cur];
    const baseA = a * stride, baseB = b * stride;
    for (let m = 0; m < stride; m++) {
      const ni = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (prun[ni] < 0) { prun[ni] = d + 1; if (d + 1 > maxd) maxd = d + 1; queue[tail++] = ni; }
    }
  }
  return { prun, maxd, filled: tail };
}

// ---------------------------------------------------------------------------
// Search (IDA*). Budgets count nodes only — deterministic.
// `nodeCap` is the absolute node count at which the current attempt aborts;
// `aborted` records that the cap was hit, so a null/false result can be told
// apart from a proved "no solution". The global per-cube budget is
// `nodeLimit`; a single attempt may additionally set a nearer `nodeCap`.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeLimit = Infinity;
let nodeCap = Infinity;
let aborted = false;

function getNodes() { return nodes; }

function h1(tw, fl, sl) {
  const a = stPrun.prun[sl * NTWIST + tw];
  const b = sfPrun.prun[sl * NFLIP + fl];
  return a > b ? a : b;
}
function h2(cp, ep, sl) {
  const a = scPrun.prun[sl * NCP + cp];
  const b = sePrun.prun[sl * NEP8 + ep];
  return a > b ? a : b;
}

// Phase-1 IDA*: collect up to `limit` paths of exactly `depth` moves that
// land in the subgroup. Returns number collected. `sols` receives arrays.
function searchP1(tw, fl, sl, depth, prevFace, prevPrevFace, path, sols, limit) {
  if (nodes >= nodeCap) { aborted = true; return true; } // aborted (budget out)
  nodes++;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) { sols.push(path.slice()); return sols.length >= limit; }
    return false;
  }
  if (h1(tw, fl, sl) > depth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPP[prevFace] && prevPrevFace === face) continue;
    path.push(m);
    const done = searchP1(
      twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      depth - 1, face, prevFace, path, sols, limit);
    path.pop();
    if (done) return true;
    if (aborted) return true;
  }
  return false;
}

// Phase-2 IDA*: find one path of exactly `depth` moves solving the subgroup
// state. Returns the path array or null.
function searchP2(cp, ep, sl, depth, prevFace, prevPrevFace, path) {
  if (nodes >= nodeCap) { aborted = true; return null; } // aborted
  nodes++;
  if (depth === 0) return (cp === 0 && ep === 0 && sl === 0) ? path.slice() : null;
  if (h2(cp, ep, sl) > depth) return null;
  for (let mi = 0; mi < 10; mi++) {
    const m = P2MOVES[mi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPP[prevFace] && prevPrevFace === face) continue;
    path.push(m);
    const r = searchP2(cpMove[cp * 10 + mi], epMove[ep * 10 + mi], sl24Move[sl * 10 + mi],
      depth - 1, face, prevFace, path);
    path.pop();
    if (r !== null) return r;
    if (aborted) return null;
  }
  return null;
}

// Phase-2 coordinates of the cube after applying phase-1 path p1, plus the
// phase-2 lower bound h2 of that subgroup state.
function g1CoordsAfter(start, p1) {
  const cp = start.cp.slice(), co = start.co.slice(), ep = start.ep.slice(), eo = start.eo.slice();
  for (const m of p1) applyMove(cp, co, ep, eo, m);
  const c = permOf(cp, 8);
  const e = permOf(ep.slice(0, 8), 8);
  const s = permOf([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
  return { c, e, s, h: h2(c, e, s) };
}

// Rank phase-1 paths by their subgroup state's phase-2 lower bound (cheap
// table lookups), smallest first — for pass 1, where the phase-2 depth is
// grown from the lower bound upward.
function rankPaths(start, sols) {
  const ranked = sols.map((p1) => ({ p1, ...g1CoordsAfter(start, p1) }));
  ranked.sort((a, b) => a.h - b.h);
  return ranked;
}

// Rank phase-1 paths by their gap to a target phase-2 depth d2 (smallest gap
// first): a path whose lower bound is close to d2 is the cheapest to test at
// exactly d2 and the most likely to fit it.
function rankPathsByGap(start, sols, d2) {
  const ranked = sols.map((p1) => ({ p1, ...g1CoordsAfter(start, p1) }));
  ranked.sort((a, b) => (d2 - a.h) - (d2 - b.h));
  return ranked;
}

// Begin one attempt: the search may spend at most `cap` more nodes.
function beginAttempt(cap) {
  aborted = false;
  nodeCap = Math.min(nodeLimit, nodes + cap);
}
// End an attempt: restore the global cap.
function endAttempt() { nodeCap = nodeLimit; }

// Try phase-1 path p1 (length d1) with a phase-2 search up to cap-d1 moves
// (iterative deepening over the phase-2 depth, so the shortest phase-2
// continuation is found). Returns the full solution, or null when no
// continuation fits the cap or the attempt's node cap was hit.
function tryP1(p1, d1, cap, start, attemptCap) {
  const { c, e, s, h } = g1CoordsAfter(start, p1);
  if (h > cap - d1) return null;
  const lastFace = p1.length ? (p1[p1.length - 1] / 3) | 0 : -1;
  const prevFace = p1.length > 1 ? (p1[p1.length - 2] / 3) | 0 : -1;
  beginAttempt(attemptCap);
  let found = null;
  for (let d2 = h; d2 <= cap - d1; d2++) {
    const p2 = searchP2(c, e, s, d2, lastFace, prevFace, []);
    if (p2 !== null) { found = p1.concat(p2); break; }
    if (aborted) break;
  }
  endAttempt();
  return found;
}

// Same, but the phase-2 search is at exactly depth d2 (used when hunting a
// solution of an exact total length).
function tryP1Exact(p1, d1, d2, start, attemptCap) {
  const { c, e, s, h } = g1CoordsAfter(start, p1);
  if (h > d2) return null;
  const lastFace = p1.length ? (p1[p1.length - 1] / 3) | 0 : -1;
  const prevFace = p1.length > 1 ? (p1[p1.length - 2] / 3) | 0 : -1;
  beginAttempt(attemptCap);
  const p2 = searchP2(c, e, s, d2, lastFace, prevFace, []);
  endAttempt();
  if (p2 === null) return null;
  return p1.concat(p2);
}

// Phase-1 path cache for the cube being solved: enumerating the phase-1
// paths at a depth is the same work whatever total length is being hunted,
// so each depth is enumerated once per cube and reused across pass 1 and
// every total tried in pass 2. Keyed by depth; reset in solveCube.
let p1cache = null;

// Phase-1 paths at exactly depth d1 (up to `limit` of them), from the cache
// when already enumerated. The enumeration is node-capped, so a stored set
// may be partial — but it is deterministic, the same every run.
function getP1Paths(tw, fl, sl, d1, limit) {
  if (p1cache.has(d1)) return p1cache.get(d1);
  const sols = [];
  beginAttempt(400000);
  searchP1(tw, fl, sl, d1, -1, -1, [], sols, limit);
  endAttempt();
  p1cache.set(d1, sols);
  return sols;
}

// Solve one cube. Returns { moves } or null. Deterministic node budget.
function solveCube(cube, budget) {
  nodeLimit = budget;
  nodeCap = budget;
  nodes = 0;
  aborted = false;
  p1cache = new Map();
  const tw = twistOf(cube.co), fl = flipOf(cube.eo), sl = sliceOf(cube.ep);
  const p1h = h1(tw, fl, sl);
  // Pass 1: first solution with total <= 22. Phase-1 depths ascending;
  // several phase-1 paths per depth, most promising (smallest h2) first,
  // each phase-2 attempt capped so one bad path cannot eat the budget.
  // Phase-1 depth beyond 14 is never needed for a <=22 solution in practice
  // (phase 1 itself is at most 12 deep); the safety net below covers the rest.
  let best = null;
  let bestH2Path = null; // { p1, d1, h } — most promising path seen, for the safety net
  for (let d1 = p1h; d1 <= 14 && best === null; d1++) {
    const sols = getP1Paths(tw, fl, sl, d1, 600);
    if (nodes >= nodeLimit) break;
    for (const r of rankPaths(cube, sols)) {
      if (bestH2Path === null || r.h < bestH2Path.h) bestH2Path = { p1: r.p1, d1, h: r.h };
      const sol = tryP1(r.p1, d1, 22, cube, 400000);
      if (sol !== null) { best = sol; break; }
      if (nodes >= nodeLimit) break;
    }
  }
  if (best === null && bestH2Path !== null && nodes < nodeLimit) {
    // Safety net: spend what is left on the most promising path, uncapped.
    best = tryP1(bestH2Path.p1, bestH2Path.d1, 22, cube, nodeLimit - nodes);
  }
  if (best === null) return null; // should not happen
  // Pass 2: improve — try shorter totals, DESCENDING from best-1, so the
  // budget is spent where a solution is most likely (just under the current
  // best) instead of on proving that far-shorter totals are impossible.
  // Each total gets a bounded share of the budget; finding one at L, keep
  // going for shorter ones while budget remains.
  for (let L = best.length - 1; L >= p1h; L--) {
    if (nodes >= nodeLimit) break;
    const found = searchTotal(tw, fl, sl, cube, L, 600);
    if (found !== null) best = found;
  }
  return { moves: best, nodesUsed: nodes };
}

// Search for any solution of exactly total length L. Phase-1 depths in the
// realistic band (phase 1 is 7..12 deep, phase 2 is 8..14 for a short
// solution); for each phase-1 solution (up to `p1limit` of them, most
// promising first) tries phase 2 at depth L-d1. Returns the solution or
// null (null also when a per-attempt cap was hit — best effort only).
function searchTotal(tw, fl, sl, cube, L, p1limit) {
  const p1h = h1(tw, fl, sl);
  const deadline = nodes + 1000000; // this total gets at most this many nodes
  const d1lo = Math.max(p1h, L - 14);
  const d1hi = Math.min(13, L);
  // Try phase-1 depths in order of most likely phase-2 depth (near 11 moves),
  // so the promising splits are tried before the budget is spent elsewhere.
  const d1s = [];
  for (let d1 = d1lo; d1 <= d1hi; d1++) d1s.push(d1);
  d1s.sort((a, b) => Math.abs((L - a) - 11) - Math.abs((L - b) - 11) || a - b);
  for (const d1 of d1s) {
    const d2 = L - d1;
    if (d2 < 0 || nodes >= deadline || nodes >= nodeLimit) return null;
    const sols = getP1Paths(tw, fl, sl, d1, p1limit);
    if (nodes >= nodeLimit) return null;
    for (const r of rankPathsByGap(cube, sols, d2)) {
      if (r.h > d2) continue;
      const sol = tryP1Exact(r.p1, d1, d2, cube, 100000);
      if (sol !== null) return sol;
      if (nodes >= deadline || nodes >= nodeLimit) return null;
    }
  }
  return null;
}

// Verify a move list solves the cube (replay on cubie state).
function verify(cube, moves) {
  const cp = cube.cp.slice(), co = cube.co.slice(), ep = cube.ep.slice(), eo = cube.eo.slice();
  for (const m of moves) applyMove(cp, co, ep, eo, m);
  return isSolved(cp, co, ep, eo);
}

// Inverse of a cubie state: the state whose moves undo this one.
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
// Inverse of one move number (quarter turns swap direction, half turns stay).
const invertMove = (m) => ((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1);
// Inverse of a move sequence (reverse order, each move inverted).
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = invertMove(moves[moves.length - 1 - i]);
  return out;
}

// Solve a cube from both directions: the cube itself and its inverse. The
// two-phase search is not symmetric — the inverse cube's phase-2 states
// differ — so the shorter of the two solutions wins. (A solution M for the
// inverse cube gives invertMoves(M) as a solution for the cube itself.)
function solveCubeBoth(cube, budget) {
  const fwd = solveCube(cube, budget);
  const bwd = solveCube(invertCube(cube), budget);
  let best = fwd;
  let viaInverse = false;
  if (bwd !== null) {
    const inv = invertMoves(bwd.moves);
    if (best === null || inv.length < best.moves.length) {
      if (verify(cube, inv)) { best = { moves: inv, nodesUsed: (fwd ? fwd.nodesUsed : 0) + bwd.nodesUsed }; viaInverse = true; }
    }
  }
  if (best === null) return null;
  return { moves: best.moves, nodesUsed: best.nodesUsed, viaInverse };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Fixed, deterministic node budget per cube per direction (never the clock).
const NODE_BUDGET = 8000000;

function main() {
  buildMoveTables();
  buildPruneTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const res = solveCubeBoth(cube, NODE_BUDGET);
    let text;
    if (res === null || !verify(cube, res.moves)) {
      // Fallback: empty answer is invalid-scored but valid format; this
      // should never happen (pass 1 always finds a solution within budget).
      text = '\n';
    } else {
      text = res.moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n';
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), text);
  }
}

main();
