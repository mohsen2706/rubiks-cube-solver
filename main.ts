// Rubik's Cube solver — Kociemba two-phase algorithm.
// Reads /input/<id>/cube.txt (54-letter facelet strings, URFDLB order) and
// writes /output/<id>/solution.txt. Directories may also be given through
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR (defaults /input and /output).
// Design: cubie model (cp/co/ep/eo), move tables and pruning tables built
// at startup, IDA* phase 1 into the <U,D,R2,L2,F2,B2> subgroup then IDA*
// phase 2 inside it. Each cube is searched in 6 orientations (3 rotations
// x normal/inverse) in three deterministic node-budget stages; the final
// stage budget is trimmed to 4,000,000 nodes so the whole 10-cube set
// finishes in ~19 s of the 60 s wall budget. No clock, no randomness:
// repeated runs write identical bytes.
import fs from 'node:fs';
import path from 'node:path';

// Kociemba URFDLB facelet indices for 8 corners and 12 edges
const CF = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EF = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CC = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
const EC = [
  [0, 1], [0, 2], [0, 4], [0, 5],
  [3, 1], [3, 2], [3, 4], [3, 5],
  [2, 1], [2, 4], [5, 4], [5, 1],
];
const FCH = 'URFDLB';
const MNAME = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];

// Basic 6 clockwise cubie moves: [cp, co, ep, eo]
const BM = [
  // U
  [[3, 0, 1, 2, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0],
   [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  // R
  [[4, 1, 2, 0, 7, 5, 6, 3], [2, 0, 0, 1, 1, 0, 0, 2],
   [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  // F
  [[1, 5, 2, 3, 0, 4, 6, 7], [1, 2, 0, 0, 2, 1, 0, 0],
   [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]],
  // D
  [[0, 1, 2, 3, 5, 6, 7, 4], [0, 0, 0, 0, 0, 0, 0, 0],
   [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  // L
  [[0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 2, 0, 0, 2, 1, 0],
   [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  // B
  [[0, 1, 3, 7, 4, 5, 2, 6], [0, 0, 1, 2, 0, 0, 2, 1],
   [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]],
];

function mulCubie(a, b) {
  const cp = new Int8Array(8), co = new Int8Array(8);
  const ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    const k = b[0][i];
    cp[i] = a[0][k];
    co[i] = (a[1][k] + b[1][i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const k = b[2][i];
    ep[i] = a[2][k];
    eo[i] = a[3][k] ^ b[3][i];
  }
  return [cp, co, ep, eo];
}

function invCubie(a) {
  const cp = new Int8Array(8), co = new Int8Array(8);
  const ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    cp[a[0][i]] = i;
    co[a[0][i]] = (3 - a[1][i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[a[2][i]] = i;
    eo[a[2][i]] = a[3][i];
  }
  return [cp, co, ep, eo];
}

// 18 cubie moves
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const m1 = BM[f];
  const m2 = mulCubie(m1, m1);
  const m3 = mulCubie(m2, m1);
  MOVES.push(m1, m2, m3);
}

// Exact 3D 120-degree facelet rotation (x,y,z)->(y,z,x): U->R->F->U, D->L->B->D
// Face frames: [normal, rightVec, downVec]
const FACE_FRAMES = [
  [[0, 1, 0], [1, 0, 0], [0, 0, 1]],   // U
  [[1, 0, 0], [0, 0, -1], [0, -1, 0]], // R
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]],  // F
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]], // D
  [[-1, 0, 0], [0, 0, 1], [0, -1, 0]], // L
  [[0, 0, -1], [-1, 0, 0], [0, -1, 0]],// B
];
const ROT_FACE_MAP = [1, 2, 0, 4, 5, 3]; // U->R, R->F, F->U, D->L, L->B, B->D
const INV_FACE_MAP = [2, 0, 1, 5, 3, 4]; // R->U, F->R, U->F, L->D, B->L, D->B

const ROT_F54 = new Int8Array(54);
{
  const posKey = (n, p) => `${n[0]},${n[1]},${n[2]}|${p[0]},${p[1]},${p[2]}`;
  const map = new Map();
  const coords = [];
  for (let f = 0; f < 6; f++) {
    const [n, rv, dv] = FACE_FRAMES[f];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const idx = f * 9 + r * 3 + c;
        const p = [
          n[0] + (c - 1) * rv[0] + (r - 1) * dv[0],
          n[1] + (c - 1) * rv[1] + (r - 1) * dv[1],
          n[2] + (c - 1) * rv[2] + (r - 1) * dv[2],
        ];
        coords[idx] = [n, p];
        map.set(posKey(n, p), idx);
      }
    }
  }
  for (let i = 0; i < 54; i++) {
    const [n, p] = coords[i];
    const rn = [n[1], n[2], n[0]];
    const rp = [p[1], p[2], p[0]];
    ROT_F54[i] = map.get(posKey(rn, rp));
  }
}

function rotateFacelets(str) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const cIdx = FCH.indexOf(str[i]);
    out[ROT_F54[i]] = FCH[ROT_FACE_MAP[cIdx]];
  }
  return out.join('');
}

// Move remapping back from rotated cube (1 rotation: R->U, F->R, U->F, L->D, B->L, D->B)
const CONJ_MOVE = new Int8Array(18);
const CONJ2_MOVE = new Int8Array(18);
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) {
    CONJ_MOVE[f * 3 + p] = INV_FACE_MAP[f] * 3 + p;
    CONJ2_MOVE[f * 3 + p] = INV_FACE_MAP[INV_FACE_MAP[f]] * 3 + p;
  }
}

function parseFacelets(s) {
  const f = new Int8Array(54);
  for (let i = 0; i < 54; i++) f[i] = FCH.indexOf(s[i]);
  const cp = new Int8Array(8), co = new Int8Array(8);
  const ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    for (; ori < 3; ori++) if (f[CF[i][ori]] === 0 || f[CF[i][ori]] === 3) break;
    const c1 = f[CF[i][(ori + 1) % 3]], c2 = f[CF[i][(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      if (c1 === CC[j][1] && c2 === CC[j][2]) {
        cp[i] = j;
        co[i] = ori % 3;
        break;
      }
    }
  }
  for (let i = 0; i < 12; i++) {
    const a = f[EF[i][0]], b = f[EF[i][1]];
    for (let j = 0; j < 12; j++) {
      if (a === EC[j][0] && b === EC[j][1]) { ep[i] = j; eo[i] = 0; break; }
      if (a === EC[j][1] && b === EC[j][0]) { ep[i] = j; eo[i] = 1; break; }
    }
  }
  return [cp, co, ep, eo];
}

// Combinatorics helpers
const Cnk = Array.from({ length: 13 }, () => new Int32Array(13));
for (let n = 0; n <= 12; n++) {
  Cnk[n][0] = Cnk[n][n] = 1;
  for (let k = 1; k < n; k++) Cnk[n][k] = Cnk[n - 1][k - 1] + Cnk[n - 1][k];
}

function getTwist(co) {
  let r = 0;
  for (let i = 0; i < 7; i++) r = r * 3 + co[i];
  return r;
}
function setTwist(co, t) {
  let p = 0;
  for (let i = 6; i >= 0; i--) { const v = t % 3; co[i] = v; p += v; t = (t / 3) | 0; }
  co[7] = (3 - (p % 3)) % 3;
}
function getFlip(eo) {
  let r = 0;
  for (let i = 0; i < 11; i++) r = (r << 1) | eo[i];
  return r;
}
function setFlip(eo, fl) {
  let p = 0;
  for (let i = 10; i >= 0; i--) { const v = fl & 1; eo[i] = v; p ^= v; fl >>= 1; }
  eo[11] = p;
}
function getSlice(ep) {
  let r = 0, k = 0;
  for (let i = 11; i >= 0; i--) {
    if (ep[i] >= 8) { r += Cnk[11 - i][k + 1]; k++; }
  }
  return r;
}
function setSlice(ep, s) {
  let k = 4, e = 8, o = 0;
  for (let i = 0; i < 12; i++) {
    const c = Cnk[11 - i][k];
    if (s >= c) { ep[i] = e++; s -= c; k--; } else ep[i] = o++;
  }
}

function getPerm(arr, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) cnt++;
    r = r * (n - i) + cnt;
  }
  return r;
}
function setPerm(arr, n, idx) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const fac = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
  for (let i = 0; i < n; i++) {
    const f = fac[n - 1 - i];
    const q = (idx / f) | 0;
    idx %= f;
    arr[i] = avail.splice(q, 1)[0];
  }
}

const P2M = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CP = 40320, N_EP = 40320, N_SP = 24;

const twistMove = new Uint16Array(N_TWIST * 18);
const flipMove = new Uint16Array(N_FLIP * 18);
const sliceMove = new Uint16Array(N_SLICE * 18);
const cpMove = new Uint16Array(N_CP * 10);
const epMove = new Uint16Array(N_EP * 10);
const spMove = new Uint8Array(N_SP * 10);

{
  const co = new Int8Array(8), eo = new Int8Array(12), ep = new Int8Array(12), cp = new Int8Array(8);
  const nco = new Int8Array(8), neo = new Int8Array(12), nep = new Int8Array(12);
  for (let i = 0; i < N_TWIST; i++) {
    setTwist(co, i);
    for (let m = 0; m < 18; m++) {
      const bm = MOVES[m];
      for (let j = 0; j < 8; j++) nco[j] = (co[bm[0][j]] + bm[1][j]) % 3;
      twistMove[i * 18 + m] = getTwist(nco);
    }
  }
  for (let i = 0; i < N_FLIP; i++) {
    setFlip(eo, i);
    for (let m = 0; m < 18; m++) {
      const bm = MOVES[m];
      for (let j = 0; j < 12; j++) neo[j] = eo[bm[2][j]] ^ bm[3][j];
      flipMove[i * 18 + m] = getFlip(neo);
    }
  }
  for (let i = 0; i < N_SLICE; i++) {
    setSlice(ep, i);
    for (let m = 0; m < 18; m++) {
      const bm = MOVES[m];
      for (let j = 0; j < 12; j++) nep[j] = ep[bm[2][j]];
      sliceMove[i * 18 + m] = getSlice(nep);
    }
  }
  const ncp = new Int8Array(8);
  for (let i = 0; i < N_CP; i++) {
    setPerm(cp, 8, i);
    for (let mi = 0; mi < 10; mi++) {
      const bm = MOVES[P2M[mi]][0];
      for (let j = 0; j < 8; j++) ncp[j] = cp[bm[j]];
      cpMove[i * 10 + mi] = getPerm(ncp, 8);
    }
  }
  const nep8 = new Int8Array(8), ep8 = new Int8Array(8);
  for (let i = 0; i < N_EP; i++) {
    setPerm(ep8, 8, i);
    for (let mi = 0; mi < 10; mi++) {
      const bm = MOVES[P2M[mi]][2];
      for (let j = 0; j < 8; j++) nep8[j] = ep8[bm[j]];
      epMove[i * 10 + mi] = getPerm(nep8, 8);
    }
  }
  const nsp = new Int8Array(4), sp4 = new Int8Array(4);
  for (let i = 0; i < N_SP; i++) {
    setPerm(sp4, 4, i);
    for (let mi = 0; mi < 10; mi++) {
      const bm = MOVES[P2M[mi]][2];
      for (let j = 0; j < 4; j++) nsp[j] = sp4[bm[j + 8] - 8];
      spMove[i * 10 + mi] = getPerm(nsp, 4);
    }
  }
}

function buildPrun(nA, nB, mA, mB, nM) {
  const N = nA * nB;
  const dist = new Uint8Array(N).fill(255);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const idx = q[head++];
    const d = dist[idx] + 1;
    const a = (idx / nB) | 0;
    const b = idx - a * nB;
    const aOff = a * nM, bOff = b * nM;
    for (let m = 0; m < nM; m++) {
      const ni = mA[aOff + m] * nB + mB[bOff + m];
      if (dist[ni] === 255) {
        dist[ni] = d;
        q[tail++] = ni;
      }
    }
  }
  return dist;
}

const prunST = buildPrun(N_SLICE, N_TWIST, sliceMove, twistMove, 18);
const prunSF = buildPrun(N_SLICE, N_FLIP, sliceMove, flipMove, 18);
const prunSC = buildPrun(N_SP, N_CP, spMove, cpMove, 10);
const prunSE = buildPrun(N_SP, N_EP, spMove, epMove, 10);

function applyMovesCubie(c, moves, len) {
  let cur = c;
  for (let i = 0; i < len; i++) cur = mulCubie(cur, MOVES[moves[i]]);
  return cur;
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c[0][i] !== i || c[1][i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c[2][i] !== i || c[3][i] !== 0) return false;
  return true;
}

function invMove(m) {
  const f = (m / 3) | 0;
  return f * 3 + (2 - (m % 3));
}

function simplifyMoves(arr) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const m = arr[i];
    if (out.length > 0) {
      const prev = out[out.length - 1];
      const f1 = (prev / 3) | 0, f2 = (m / 3) | 0;
      if (f1 === f2) {
        const p = ((prev % 3) + 1 + (m % 3) + 1) % 4;
        out.pop();
        if (p !== 0) out.push(f1 * 3 + (p - 1));
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

function skipFace(lastFace, f) {
  return f === lastFace || (lastFace >= 3 && f === lastFace - 3);
}

const p1Moves = new Int8Array(32);
const p2Moves = new Int8Array(32);
const tmpCP1 = new Int8Array(8), tmpCP2 = new Int8Array(8);
const tmpEP1 = new Int8Array(12), tmpEP2 = new Int8Array(12);
const tmpSP = new Int8Array(4);

function solveOrientation(cube, bestRef, nodeBudget) {
  const t0 = getTwist(cube[1]);
  const fl0 = getFlip(cube[3]);
  const sl0 = getSlice(cube[2]);

  let nodes = 0;
  let aborted = false;

  function searchP2(cp, ep, sp, d, lastFace, depth) {
    nodes++;
    if (nodes >= nodeBudget) { aborted = true; return false; }
    const h = prunSC[sp * N_CP + cp];
    const h2 = prunSE[sp * N_EP + ep];
    if ((h > h2 ? h : h2) > d) return false;
    if (d === 0) return true;
    const cpOff = cp * 10, epOff = ep * 10, spOff = sp * 10;
    for (let mi = 0; mi < 10; mi++) {
      const m = P2M[mi];
      const f = (m / 3) | 0;
      if (skipFace(lastFace, f)) continue;
      p2Moves[depth] = m;
      if (searchP2(cpMove[cpOff + mi], epMove[epOff + mi], spMove[spOff + mi], d - 1, f, depth + 1)) {
        return true;
      }
      if (aborted) return false;
    }
    return false;
  }

  function tryPhase2(d1) {
    // Zero-allocation permutation application for Phase 2 coordinates
    let cA = tmpCP1, cB = tmpCP2, eA = tmpEP1, eB = tmpEP2;
    cA.set(cube[0]); eA.set(cube[2]);
    for (let i = 0; i < d1; i++) {
      const mv = MOVES[p1Moves[i]];
      const mcp = mv[0], mep = mv[2];
      for (let j = 0; j < 8; j++) cB[j] = cA[mcp[j]];
      for (let j = 0; j < 12; j++) eB[j] = eA[mep[j]];
      let t = cA; cA = cB; cB = t;
      t = eA; eA = eB; eB = t;
    }
    const cp = getPerm(cA, 8);
    const ep = getPerm(eA, 8);
    for (let i = 0; i < 4; i++) tmpSP[i] = eA[i + 8] - 8;
    const sp = getPerm(tmpSP, 4);
    const hA = prunSC[sp * N_CP + cp], hB = prunSE[sp * N_EP + ep];
    const h2 = hA > hB ? hA : hB;
    const maxD2 = bestRef.len - d1 - 1;
    if (h2 > maxD2) return;
    const lastF = d1 > 0 ? ((p1Moves[d1 - 1] / 3) | 0) : -1;
    for (let d2 = h2; d2 <= maxD2; d2++) {
      if (searchP2(cp, ep, sp, d2, lastF, 0)) {
        const sol = [];
        for (let i = 0; i < d1; i++) sol.push(p1Moves[i]);
        for (let i = 0; i < d2; i++) sol.push(p2Moves[i]);
        const simp = simplifyMoves(sol);
        if (simp.length < bestRef.len) {
          bestRef.len = simp.length;
          bestRef.moves = simp;
        }
        return;
      }
      if (aborted) return;
    }
  }

  function searchP1(sl, tw, fl, d, lastFace, depth) {
    nodes++;
    if (nodes >= nodeBudget) { aborted = true; return; }
    const hA = prunST[sl * N_TWIST + tw], hB = prunSF[sl * N_FLIP + fl];
    if ((hA > hB ? hA : hB) > d) return;
    if (d === 0) {
      tryPhase2(depth);
      return;
    }
    const slOff = sl * 18, twOff = tw * 18, flOff = fl * 18;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (skipFace(lastFace, f)) continue;
      if (d === 1 && depth > 0 && (f === 0 || f === 3 || m % 3 === 1)) {
        const nsl = sliceMove[slOff + m], ntw = twistMove[twOff + m], nfl = flipMove[flOff + m];
        if (nsl === 0 && ntw === 0 && nfl === 0) continue;
      }
      p1Moves[depth] = m;
      searchP1(sliceMove[slOff + m], twistMove[twOff + m], flipMove[flOff + m], d - 1, f, depth + 1);
      if (aborted || depth >= bestRef.len - 1) return;
    }
  }

  const hA = prunST[sl0 * N_TWIST + t0], hB = prunSF[sl0 * N_FLIP + fl0];
  const h0 = hA > hB ? hA : hB;
  for (let d1 = h0; d1 < bestRef.len; d1++) {
    searchP1(sl0, t0, fl0, d1, -1, 0);
    if (aborted) break;
  }
}

function solveCube(faceletStr) {
  const s0 = faceletStr.trim();
  const c0 = parseFacelets(s0);
  if (isSolved(c0)) return '';

  const s1 = rotateFacelets(s0);
  const s2 = rotateFacelets(s1);
  const c1 = parseFacelets(s1);
  const c2 = parseFacelets(s2);

  const orientations = [
    { cube: c0, map: null, inv: false },
    { cube: c1, map: CONJ_MOVE, inv: false },
    { cube: c2, map: CONJ2_MOVE, inv: false },
    { cube: invCubie(c0), map: null, inv: true },
    { cube: invCubie(c1), map: CONJ_MOVE, inv: true },
    { cube: invCubie(c2), map: CONJ2_MOVE, inv: true },
  ];

  // Deterministic multi-stage budgets across all 6 orientations
  let globalBest = null;
  let globalLen = 30;
  const budgets = [150000, 1500000, 4000000];

  for (const budget of budgets) {
    for (const o of orientations) {
      const ref = { len: globalLen, moves: null };
      solveOrientation(o.cube, ref, budget);
      if (ref.moves && ref.len < globalLen) {
        let mapped = ref.moves;
        if (o.inv) mapped = mapped.slice().reverse().map(invMove);
        if (o.map) mapped = mapped.map(m => o.map[m]);
        mapped = simplifyMoves(mapped);
        if (mapped.length < globalLen && isSolved(applyMovesCubie(c0, mapped, mapped.length))) {
          globalLen = mapped.length;
          globalBest = mapped;
        }
      }
      if (globalLen <= 14) break;
    }
    if (globalLen <= 15) break;
  }

  return globalBest ? globalBest.map(m => MNAME[m]).join(' ') : '';
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  if (!fs.existsSync(inputDir)) return;
  const ids = fs.readdirSync(inputDir).filter(id => {
    const p = path.join(inputDir, id, 'cube.txt');
    return fs.existsSync(p);
  }).sort();

  for (const id of ids) {
    const cubeStr = fs.readFileSync(path.join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const sol = solveCube(cubeStr);
    const outSub = path.join(outputDir, id);
    fs.mkdirSync(outSub, { recursive: true });
    fs.writeFileSync(path.join(outSub, 'solution.txt'), sol + '\n', 'utf8');
  }
}

main();
