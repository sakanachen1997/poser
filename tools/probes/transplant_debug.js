// ?model=studio_male_tee_shorts&probe=transplant_debug&pose=reach_high : clothed-model rig transplant (v9.2).
// Worst-stretched edges with each end's distance to the nearest naked-skin vertex (d0Mm), whether it is cloth
// (free: blended from a skin neighbourhood) or exposed skin (copied), its UV.x cloth kind and skin weights.
// transplantMs is only meaningful without --virtual-time-budget (the console line has it too).
export default async function (ps, params) {
  const { mannequinMgr } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const data = mannequinMgr._transplantCache && mannequinMgr._transplantCache.get(fig.modelKey);
  if (!data) return { error: 'not a transplanted clothed model' };
  const { g, posAttr: P, outPos: out } = mannequinMgr._bakeFigureMeshCPU(fig);
  const idx = g.index;
  const uv = g.attributes.uv;
  const names = fig.skinnedMesh.skeleton.bones.map((b) => b.name);
  const ji = g.attributes.skinIndex;
  const wi = g.attributes.skinWeight;
  const ymin = Number(params.get('ymin') ?? -1e9);
  const ymax = Number(params.get('ymax') ?? 1e9);
  const info = (i) => {
    const o = {};
    for (let k = 0; k < 4; k++) if (wi.getComponent(i, k) > 0.005) o[names[ji.getComponent(i, k)]] = +wi.getComponent(i, k).toFixed(2);
    return { i, d0Mm: +(data.d0[i] * 1000).toFixed(2), free: data.free[i], kind: uv ? +uv.getX(i).toFixed(2) : null, w: o };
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
  let nFree = 0;
  for (let i = 0; i < data.n; i++) nFree += data.free[i];
  return {
    verts: data.n,
    freeVerts: nFree,
    morphs: data.morphs.map((m) => m.name),
    transplantMs: Math.round(data.ms),
    worst: e.slice(0, Number(params.get('n') || 6)).map(([r, l0, a, b]) => ({
      ratio: +r.toFixed(2),
      restLenMm: +(l0 * 1000).toFixed(1),
      restA: [P.getX(a), P.getY(a), P.getZ(a)].map((v) => +v.toFixed(3)),
      a: info(a),
      b: info(b),
    })),
  };
}
