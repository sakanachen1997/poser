// ?probe=garment_landmarks : rest-pose landmarks js/garments.js places hems and openings against (bone heights,
// crotch height = lowest torso point between the legs, body centre line, chest front), for tuning OUTFITS.
import { boneRestPositions } from '../../js/garments.js';

export default async function (ps) {
  const fig = ps.mannequinMgr.getActiveFigure();
  const g = fig.skinnedMesh.geometry;
  const B = boneRestPositions(fig);
  const r3 = (v) => [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)];
  const bones = {};
  for (const n of ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'thigh_l', 'calf_l', 'foot_l', 'upperarm_l', 'lowerarm_l', 'hand_l']) bones[n] = r3(B[n]);
  const P = g.attributes.position;
  const cx = B.pelvis.x;
  let crotch = 1e9, chestFront = -1e9, minY = 1e9, maxY = -1e9;
  for (let v = 0; v < P.count; v++) {
    const x = P.getX(v), y = P.getY(v), z = P.getZ(v);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    if (Math.abs(x - cx) < 0.01 && y < B.pelvis.y && y > B.calf_l.y && Math.abs(z - B.pelvis.z) < 0.12) crotch = Math.min(crotch, y);
    if (Math.abs(x - cx) < 0.02 && Math.abs(y - B.spine_03.y) < 0.03) chestFront = Math.max(chestFront, z);
  }
  return { model: fig.modelKey, bones, crotch: +crotch.toFixed(3), chestFront: +chestFront.toFixed(3), minY: +minY.toFixed(3), maxY: +maxY.toFixed(3) };
}
