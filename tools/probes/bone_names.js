// ?probe=bone_names : skeleton bone names of the active figure, with bind-pose positions (mesh space, metres).
import * as THREE from 'three';

export default async function (ps) {
  const fig = ps.mannequinMgr.getActiveFigure();
  const sk = fig.skinnedMesh.skeleton;
  const g = fig.skinnedMesh.geometry;
  return {
    verts: g.attributes.position.count,
    attrs: Object.keys(g.attributes),
    morphs: (g.morphAttributes.position || []).length,
    bones: sk.bones.map((b, i) => {
      const p = new THREE.Vector3().setFromMatrixPosition(sk.boneInverses[i].clone().invert());
      return `${b.name} ${p.toArray().map((v) => v.toFixed(3)).join(',')}`;
    }),
  };
}
