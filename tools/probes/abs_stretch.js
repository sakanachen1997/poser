// ?probe=abs_stretch[&n=5] : the selftest's unclamped 170 deg abduction pose (v7.1 check 3) by default, or the
// pose already applied (&case=current, e.g. with &pose= or &posefile=), reporting the edges with the largest
// absolute stretch (cm) and both vertices' weights, so a change to unclamped170StretchCm can be traced to a place
// on the body.
import { composeSwingTwistY } from '../../js/joints.js';

export default async function (ps, params) {
  const { mannequinMgr, joints } = ps;
  const fig = mannequinMgr.getActiveFigure();
  if (params.get('case') !== 'current') {
    joints.limitsEnabled = false;
    mannequinMgr.resetFigurePose(fig);
    fig.bones.upperarm_l.quaternion.copy(fig.restQuats.upperarm_l).multiply(composeSwingTwistY(25, 0, 170)).normalize();
    fig.rootGroup.updateMatrixWorld(true);
  }
  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);
  const { g, posAttr: P, outPos: out } = mannequinMgr._bakeFigureMeshCPU(fig);
  const names = fig.skinnedMesh.skeleton.bones.map((b) => b.name);
  const ji = g.attributes.skinIndex, wi = g.attributes.skinWeight, idx = g.index;
  const w = (i) => {
    const o = {};
    for (let k = 0; k < 4; k++) if (wi.getComponent(i, k) > 0.005) o[names[ji.getComponent(i, k)]] = +wi.getComponent(i, k).toFixed(2);
    return o;
  };
  const e = [];
  for (let t = 0; t < idx.count; t++) {
    const a = idx.getX(t), b = idx.getX(t % 3 === 2 ? t - 2 : t + 1);
    const l0 = Math.hypot(P.getX(a) - P.getX(b), P.getY(a) - P.getY(b), P.getZ(a) - P.getZ(b));
    const l1 = Math.hypot(out[a * 3] - out[b * 3], out[a * 3 + 1] - out[b * 3 + 1], out[a * 3 + 2] - out[b * 3 + 2]);
    e.push([l1 - l0, l0, a, b]);
  }
  e.sort((x, y) => y[0] - x[0]);
  joints.limitsEnabled = true;
  return e.slice(0, Number(params.get('n') || 5)).map(([d, l0, a, b]) => ({
    stretchCm: +(d * 100).toFixed(2),
    restLenMm: +(l0 * 1000).toFixed(1),
    at: [P.getX(a), P.getY(a), P.getZ(a)].map((v) => +v.toFixed(3)),
    wA: w(a),
    wB: w(b),
  }));
}
