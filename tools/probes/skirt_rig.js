// ?probe=skirt_rig&outfit=dress[&pose=walk_stride] : swing angles of the skirt bones js/garments.js adds
// (attachSkirtRig), and where the posed body pokes through the skirt: skirt vertices (CPU-skinned, LBS) with a body
// vertex within 4 cm that lies outside them along the skirt normal, grouped by ring height / angle with their
// dominant bones. Use it when a leg shows through a skirt in some pose.
import * as THREE from 'three';

export default async function (ps) {
  const fig = ps.mannequinMgr.getActiveFigure();
  fig.rootGroup.updateMatrixWorld(true);
  const out = { outfit: fig.outfitKey, pieces: [] };
  const body = fig.skinnedMesh;
  const bodyPts = [];
  const v = new THREE.Vector3();
  const cell = 0.04, grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < body.geometry.attributes.position.count; i++) {
    body.getVertexPosition(i, v);
    const p = v.clone();
    bodyPts.push(p);
    const k = key(p.x, p.y, p.z);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  for (const gm of fig.garmentMeshes || []) {
    const rb = gm.userData.rigBones;
    if (!rb) continue;
    const ang = (b) => +((2 * Math.acos(Math.min(1, Math.abs(b.quaternion.w))) * 180) / Math.PI).toFixed(1);
    const g = gm.geometry;
    const n = g.attributes.position.count;
    const P = [];
    for (let i = 0; i < n; i++) P.push(gm.getVertexPosition(i, new THREE.Vector3()));
    // normals of the posed skirt from its triangles
    const N = P.map(() => new THREE.Vector3());
    const idx = g.index.array;
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
      const f = new THREE.Vector3().subVectors(P[b], P[a]).cross(new THREE.Vector3().subVectors(P[c], P[a]));
      N[a].add(f); N[b].add(f); N[c].add(f);
    }
    // outward = away from the pelvis axis
    const pel = new THREE.Vector3().setFromMatrixPosition(fig.bones.pelvis.matrixWorld);
    const hits = [];
    for (let i = 0; i < n; i++) {
      const nn = N[i].normalize();
      const radial = P[i].clone().sub(pel).setY(0);
      if (nn.dot(radial) < 0) nn.negate();
      const cx = Math.floor(P[i].x / cell), cy = Math.floor(P[i].y / cell), cz = Math.floor(P[i].z / cell);
      let worst = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) || []) {
          const d = bodyPts[j].clone().sub(P[i]);
          const along = d.dot(nn);
          const lateral = d.addScaledVector(nn, -along).length();
          if (lateral < 0.012 && along > worst) worst = along;
        }
      }
      if (worst > 0.003) hits.push(i);
    }
    const bones = gm.skeleton.bones.map((b) => b.name);
    const M = 96;
    const sample = hits.filter((_, k) => k % Math.max(1, Math.floor(hits.length / 12)) === 0).map((i) => {
      const w = [];
      for (let c = 0; c < 4; c++) {
        const wt = g.attributes.skinWeight.getComponent(i, c);
        if (wt > 0.05) w.push(`${bones[g.attributes.skinIndex.getComponent(i, c)]}:${wt.toFixed(2)}`);
      }
      return { ring: Math.floor(i / M), angDeg: Math.round(((i % M) / M) * 360), weights: w.join(' ') };
    });
    out.pieces.push({ name: gm.name, front: ang(rb[0]), back: ang(rb[1]), sideL: ang(rb[2]), sideR: ang(rb[3]), verts: n, through: hits.length, sample });
  }
  return out;
}
