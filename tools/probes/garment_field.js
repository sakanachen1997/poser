// ?probe=garment_field[&outfit=tee_shorts&piece=0] : the inclusion field js/garments.js cuts a garment piece with,
// summarised per body region (vertices whose strongest bone is head / upperarm_l / lowerarm_l / spine_03 /
// thigh_l): share of vertices kept (field >= 0) and the field range. A region kept or dropped wholesale points at
// the term of pieceField() that is wrong for this model.
import { OUTFITS, boneRestPositions, pieceField } from '../../js/garments.js';

export default async function (ps, params) {
  const fig = ps.mannequinMgr.getActiveFigure();
  const mesh = fig.skinnedMesh;
  const g = mesh.geometry;
  const piece = OUTFITS[params.get('outfit') || 'tee_shorts'].pieces[Number(params.get('piece') || 0)];
  const boneIdx = {};
  mesh.skeleton.bones.forEach((b, i) => { boneIdx[b.name] = i; });
  const f = pieceField(piece, g, boneIdx, boneRestPositions(fig));
  const ji = g.attributes.skinIndex, wi = g.attributes.skinWeight;
  const names = mesh.skeleton.bones.map((b) => b.name);
  const regions = {};
  for (let v = 0; v < f.length; v++) {
    let bk = 0;
    for (let k = 1; k < 4; k++) if (wi.getComponent(v, k) > wi.getComponent(v, bk)) bk = k;
    const name = names[ji.getComponent(v, bk)];
    if (!['head', 'neck_01', 'upperarm_l', 'upperarm_roll_l', 'lowerarm_l', 'spine_03', 'thigh_l', 'pelvis'].includes(name)) continue;
    const r = (regions[name] = regions[name] || { n: 0, kept: 0, min: 1e9, max: -1e9 });
    r.n++;
    if (f[v] >= 0) r.kept++;
    r.min = Math.min(r.min, f[v]);
    r.max = Math.max(r.max, f[v]);
  }
  for (const r of Object.values(regions)) { r.min = +r.min.toFixed(3); r.max = +r.max.toFixed(3); }
  return { model: fig.modelKey, kind: piece.kind, regions };
}
