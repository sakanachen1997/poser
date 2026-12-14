// ?probe=worst_edges&ymin=0&ymax=2&n=8 : the posed mesh edges with the largest length ratio vs rest
// (optionally limited to a rest-height band), with both end vertices' skin weights. Read the result
// from <pre id="debug-out"> (e.g. headless Edge --dump-dom).
export default async function (ps, params) {
  const { mannequinMgr } = ps;
  const fig = mannequinMgr.getActiveFigure();
  if (params.has('dqs')) mannequinMgr.setSkinningBlend(Number(params.get('dqs'))); // 0 = plain LBS
  const { g, posAttr: P, outPos: out } = mannequinMgr._bakeFigureMeshCPU(fig);
  const idx = g.index;
  const names = fig.skinnedMesh.skeleton.bones.map((b) => b.name);
  const ji = g.attributes.skinIndex;
  const wi = g.attributes.skinWeight;
  const ymin = Number(params.get('ymin') ?? -1e9);
  const ymax = Number(params.get('ymax') ?? 1e9);
  const w = (i) => {
    const o = {};
    for (let k = 0; k < 4; k++) if (wi.getComponent(i, k) > 0.005) o[names[ji.getComponent(i, k)]] = +wi.getComponent(i, k).toFixed(2);
    return o;
  };
  const e = [];
  for (let t = 0; t < idx.count; t++) {
    const a = idx.getX(t);
    const b = idx.getX(t % 3 === 2 ? t - 2 : t + 1);
    if (P.getY(a) < ymin || P.getY(a) > ymax) continue;
    const l0 = Math.hypot(P.getX(a) - P.getX(b), P.getY(a) - P.getY(b), P.getZ(a) - P.getZ(b));
    if (l0 < 1e-4) continue;
    const l1 = Math.hypot(out[a * 3] - out[b * 3], out[a * 3 + 1] - out[b * 3 + 1], out[a * 3 + 2] - out[b * 3 + 2]);
    e.push([l1 / l0, l0, a, b]);
  }
  e.sort((x, y) => y[0] - x[0]);
  return e.slice(0, Number(params.get('n') || 8)).map(([r, l0, a, b]) => ({
    ratio: +r.toFixed(2),
    restLenMm: +(l0 * 1000).toFixed(1),
    restA: [P.getX(a), P.getY(a), P.getZ(a)].map((v) => +v.toFixed(3)),
    weightsA: w(a),
    weightsB: w(b),
  }));
}
