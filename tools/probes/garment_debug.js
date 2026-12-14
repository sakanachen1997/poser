// ?probe=garment_debug : geometry-space frame of the active figure used by js/garments.js (bind matrix, mesh bounds,
// bone rest positions) plus the vertices outside the visible body (above the head / below the floor / far out to
// the side), so a garment cut in the wrong place can be traced to a frame or data mismatch.
import * as THREE from 'three';

export default async function (ps) {
  const fig = ps.mannequinMgr.getActiveFigure();
  const mesh = fig.skinnedMesh;
  const g = mesh.geometry;
  g.computeBoundingBox();
  const sk = mesh.skeleton;
  const names = sk.bones.map((b) => b.name);
  const pick = ['pelvis', 'spine_01', 'neck_01', 'head', 'upperarm_l', 'lowerarm_l', 'hand_l', 'thigh_l', 'calf_l'];
  const bones = {};
  sk.bones.forEach((b, i) => {
    if (!pick.includes(b.name)) return;
    const m = sk.boneInverses[i].clone().invert().premultiply(mesh.bindMatrixInverse);
    bones[b.name] = new THREE.Vector3().setFromMatrixPosition(m).toArray().map((v) => +v.toFixed(3));
  });
  const P = g.attributes.position, ji = g.attributes.skinIndex, wi = g.attributes.skinWeight;
  const outliers = { above: 0, below: 0, side: 0, samples: [] };
  const top = bones.head[1] + 0.3;
  for (let v = 0; v < P.count; v++) {
    const x = P.getX(v), y = P.getY(v);
    const kind = y > top ? 'above' : y < -0.01 ? 'below' : Math.abs(x) > 0.5 ? 'side' : null;
    if (!kind) continue;
    outliers[kind]++;
    if (outliers.samples.length < 8) {
      let bk = 0;
      for (let k = 1; k < 4; k++) if (wi.getComponent(v, k) > wi.getComponent(v, bk)) bk = k;
      outliers.samples.push({ kind, v, p: [x, y, P.getZ(v)].map((c) => +c.toFixed(3)), bone: names[ji.getComponent(v, bk)] });
    }
  }
  return {
    model: fig.modelKey,
    verts: P.count,
    morphTargetsRelative: g.morphTargetsRelative,
    bindMatrix: mesh.bindMatrix.elements.map((v) => +v.toFixed(3)),
    bboxMin: g.boundingBox.min.toArray().map((v) => +v.toFixed(3)),
    bboxMax: g.boundingBox.max.toArray().map((v) => +v.toFixed(3)),
    bones,
    outliers,
  };
}
