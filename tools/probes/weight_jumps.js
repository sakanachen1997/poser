// ?probe=weight_jumps&n=12[&minjump=0.08][&maxlen=0.006] : rest-pose skin-weight discontinuities. For every mesh
// edge, jump = half the summed |w_a - w_b| over all bones (0 = identical weights, 1 = disjoint). Reports the
// edges with the largest jump per millimetre, grouped into clusters (5 cm), with both vertices' weights. A big jump
// over a short edge tears open as soon as the bones involved rotate apart (TROUBLESHOOTING.md 2.1 step 5, 2.2).
// &skip=_addShoulderHelpers loads a second copy of the model with that load-time step turned off, to see
// whether a jump comes from that step or was already there.
export default async function (ps, params) {
  const { mannequinMgr } = ps;
  let fig = mannequinMgr.getActiveFigure();
  if (params.get('skip') && /^_[A-Za-z]+$/.test(params.get('skip')) && mannequinMgr[params.get('skip')]) {
    mannequinMgr[params.get('skip')] = () => false;
    fig = await mannequinMgr.addFigure(fig.modelKey);
  }
  const g = fig.skinnedMesh.geometry;
  const names = fig.skinnedMesh.skeleton.bones.map((b) => b.name);
  const ji = g.attributes.skinIndex, wi = g.attributes.skinWeight, P = g.attributes.position;
  const idx = g.index;
  const minJump = Number(params.get('minjump') ?? 0.08);
  const weights = (i) => {
    const o = new Map();
    for (let k = 0; k < 4; k++) {
      const w = wi.getComponent(i, k);
      if (w > 0) o.set(ji.getComponent(i, k), (o.get(ji.getComponent(i, k)) || 0) + w);
    }
    return o;
  };
  const named = (m) => Object.fromEntries([...m.entries()].filter(([, w]) => w > 0.005).map(([b, w]) => [names[b], +w.toFixed(2)]));
  const seen = new Set();
  const out = [];
  for (let t = 0; t < idx.count; t++) {
    const a = idx.getX(t);
    const b = idx.getX(t % 3 === 2 ? t - 2 : t + 1);
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const len = Math.hypot(P.getX(a) - P.getX(b), P.getY(a) - P.getY(b), P.getZ(a) - P.getZ(b));
    const wa = weights(a), wb = weights(b);
    let d = 0;
    for (const bone of new Set([...wa.keys(), ...wb.keys()])) d += Math.abs((wa.get(bone) || 0) - (wb.get(bone) || 0));
    d *= 0.5;
    if (d < minJump) continue;
    out.push({ d, len, a, b, wa, wb });
  }
  // Rank by jump per length (a 0.2 jump over 1 mm is worse than over 2 cm), cluster by position
  out.sort((x, y) => y.d / Math.max(y.len, 5e-4) - x.d / Math.max(x.len, 5e-4));
  const clusters = [];
  for (const e of out) {
    const p = [P.getX(e.a), P.getY(e.a), P.getZ(e.a)];
    const c = clusters.find((cl) => Math.hypot(cl.p[0] - p[0], cl.p[1] - p[1], cl.p[2] - p[2]) < 0.05);
    if (c) { c.count++; continue; }
    clusters.push({ p, count: 1, e });
  }
  return {
    edgesOverThreshold: out.length,
    clusters: clusters.slice(0, Number(params.get('n') || 12)).map(({ p, count, e }) => ({
      at: p.map((v) => +v.toFixed(3)),
      edgesInCluster: count,
      jump: +e.d.toFixed(2),
      lenMm: +(e.len * 1000).toFixed(1),
      wA: named(e.wa),
      wB: named(e.wb),
    })),
  };
}
