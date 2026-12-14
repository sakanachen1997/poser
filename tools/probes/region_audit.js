// ?probe=region_audit&model=studio_male[&poses=seated,kneel][&top=3]
// Sweeps pose presets (all by default) and reports, per joint region, the worst skin edge stretch ratio and
// the worst local area compression (vertex one-ring area posed / rest). A vertex belongs to a region when its
// two strongest bone groups are that region's pair (e.g. pelvis/spine + thigh = hip). Use it to find which
// joint, in which pose, deforms worst before choosing a fix (TROUBLESHOOTING.md section 1), and to compare
// the same numbers before / after a change.
import { POSE_PRESETS, applyPosePreset } from '../../js/presets.js';

const GROUP = [
  [/^(pelvis|spine_0[12])$/, 'trunkLow'],
  [/^(spine_03|neck_01)$/, 'trunkHigh'],
  [/^head$/, 'head'],
  [/^clavicle_/, 'girdle'],
  [/^(upperarm|shoulder_helper)/, 'upperarm'],
  [/^lowerarm/, 'forearm'],
  [/^(hand_|thumb|index|middle|ring|pinky)/, 'hand'],
  [/^(thigh|hip_helper)/, 'thigh'],
  [/^(calf|knee_helper)/, 'calf'],
  [/^(foot|ball)/, 'foot'],
];
const REGION = {
  'trunkLow|thigh': 'hip',
  'thigh|calf': 'knee',
  'calf|foot': 'ankle',
  'forearm|hand': 'wrist',
  'upperarm|forearm': 'elbow',
  'girdle|upperarm': 'shoulder', 'trunkHigh|upperarm': 'shoulder', 'girdle|trunkHigh': 'shoulder',
  'head|trunkHigh': 'neck',
  'trunkLow|trunkHigh': 'waist',
};

export default async function (ps, params) {
  const { mannequinMgr, joints } = ps;
  const fig = mannequinMgr.getActiveFigure();
  if (params.has('dqs')) mannequinMgr.setSkinningBlend(Number(params.get('dqs'))); // 0 = plain LBS
  const g = fig.skinnedMesh.geometry;
  const names = fig.skinnedMesh.skeleton.bones.map((b) => b.name);
  const grpOf = names.map((n) => (GROUP.find(([re]) => re.test(n)) || [null, null])[1]);
  const ji = g.attributes.skinIndex, wi = g.attributes.skinWeight;
  const n = g.attributes.position.count;
  const side = new Int8Array(n); // -1 right, +1 left (by rest x), 0 midline
  const region = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const acc = {};
    for (let k = 0; k < 4; k++) {
      const gname = grpOf[ji.getComponent(i, k)];
      if (gname) acc[gname] = (acc[gname] || 0) + wi.getComponent(i, k);
    }
    const top = Object.entries(acc).sort((a, b) => b[1] - a[1]);
    if (top.length < 2 || top[1][1] < 0.08) continue;
    const key = [top[0][0], top[1][0]];
    const r = REGION[key.join('|')] || REGION[key.slice().reverse().join('|')];
    if (r) region[i] = r;
    const x = g.attributes.position.getX(i);
    side[i] = Math.abs(x) < 0.01 ? 0 : x > 0 ? 1 : -1;
  }
  const idx = g.index;
  const list = params.get('poses') ? params.get('poses').split(',') : POSE_PRESETS.map((p) => p.id);
  const tri = (A, i, j, k) => {
    const ax = A[j * 3] - A[i * 3], ay = A[j * 3 + 1] - A[i * 3 + 1], az = A[j * 3 + 2] - A[i * 3 + 2];
    const bx = A[k * 3] - A[i * 3], by = A[k * 3 + 1] - A[i * 3 + 1], bz = A[k * 3 + 2] - A[i * 3 + 2];
    return 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  };
  const worst = {};
  const perPose = {};
  for (const id of list) {
    applyPosePreset(mannequinMgr, fig, id, joints);
    mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    const { restPosArr: R0, outPos: P } = mannequinMgr._bakeFigureMeshCPU(fig);
    const R = g.attributes.position.array;
    const aR = new Float64Array(n), aP = new Float64Array(n);
    const stretch = {};
    for (let f = 0; f < idx.count; f += 3) {
      const v = [idx.getX(f), idx.getX(f + 1), idx.getX(f + 2)];
      const r = tri(R, ...v), p = tri(P, ...v);
      for (const a of v) { aR[a] += r; aP[a] += p; }
      for (let e = 0; e < 3; e++) {
        const a = v[e], b = v[(e + 1) % 3];
        const reg = region[a] || region[b];
        if (!reg) continue;
        const l0 = Math.hypot(R[a * 3] - R[b * 3], R[a * 3 + 1] - R[b * 3 + 1], R[a * 3 + 2] - R[b * 3 + 2]);
        if (l0 < 1e-4) continue;
        const l1 = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
        if (!(l1 / l0 <= (stretch[reg] || 0))) stretch[reg] = l1 / l0;
      }
    }
    const comp = {};
    for (let i = 0; i < n; i++) {
      const reg = region[i];
      if (!reg || aR[i] < 1e-10) continue;
      const c = aP[i] / aR[i];
      if (!(c >= (comp[reg] ?? 9))) comp[reg] = c;
    }
    perPose[id] = {};
    for (const reg of new Set([...Object.keys(stretch), ...Object.keys(comp)])) {
      const s = stretch[reg] || 1, c = comp[reg] ?? 1;
      perPose[id][reg] = [+s.toFixed(2), +c.toFixed(2)];
      const w = worst[reg] || (worst[reg] = { stretch: [], squash: [] });
      w.stretch.push([+s.toFixed(2), id]);
      w.squash.push([+c.toFixed(2), id]);
    }
    void R0;
  }
  const top = Number(params.get('top') || 3);
  const summary = {};
  for (const [reg, w] of Object.entries(worst)) {
    summary[reg] = {
      maxStretch: w.stretch.sort((a, b) => b[0] - a[0]).slice(0, top),
      minArea: w.squash.sort((a, b) => a[0] - b[0]).slice(0, top),
    };
  }
  mannequinMgr.resetFigurePose(fig);
  return params.get('full') === '1' ? { summary, perPose } : summary;
}
