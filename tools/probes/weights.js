// ?probe=weights&r=calf_l&g=foot_l&b=ball_l : paint skin weights (sum of the listed bones per channel;
// comma-separated, a trailing * matches a prefix, e.g. r=spine*). Yellow dots mark the listed joints.
export default async function (ps, params) {
  const { mannequinMgr, studioScene, THREE } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const mesh = fig.skinnedMesh;
  const g = mesh.geometry;
  const names = mesh.skeleton.bones.map((b) => b.name);
  const sel = ['r', 'g', 'b'].map((c) => (params.get(c) || '').split(',').filter(Boolean));
  const hit = (pats, nm) => pats.some((p) => (p.endsWith('*') ? nm.startsWith(p.slice(0, -1)) : nm === p));
  const ji = g.attributes.skinIndex;
  const wi = g.attributes.skinWeight;
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      const nm = names[ji.getComponent(i, k)];
      const w = wi.getComponent(i, k);
      for (let c = 0; c < 3; c++) if (nm && hit(sel[c], nm)) cols[i * 3 + c] += w;
    }
  }
  g.setAttribute('probeWeightColor', new THREE.BufferAttribute(cols, 3));
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 probeWeightColor;\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = probeWeightColor;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( 0.12 + 0.88 * vW, opacity );');
  };
  mesh.material = mat;
  fig.rootGroup.updateMatrixWorld(true);
  for (const nm of sel.flat()) {
    const b = fig.bones[nm];
    if (!b) continue;
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.008), new THREE.MeshBasicMaterial({ color: 0xffff00, depthTest: false }));
    s.renderOrder = 999;
    b.getWorldPosition(s.position);
    studioScene.scene.add(s);
  }
  studioScene.render();
  return 'ok';
}
