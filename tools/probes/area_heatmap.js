// ?probe=area_heatmap : recolour the posed figure by local skin area change vs rest (red = compressed,
// blue = stretched, log2 scale clamped at 2x). Use with &ao=0 for clean colours.
export default async function (ps, params) {
  const { mannequinMgr, studioScene, THREE } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const mesh = fig.skinnedMesh, g = mesh.geometry;
  mannequinMgr.updateDynamicMuscles(fig);
  const bake = mannequinMgr._bakeFigureMeshCPU(fig);
  const n = g.attributes.position.count, idx = g.index;
  const R = bake.restPosArr, Pp = bake.outPos;
  const aR = new Float32Array(n), aP = new Float32Array(n);
  const tri = (A, i, j, k) => { const ax = A[j*3]-A[i*3], ay = A[j*3+1]-A[i*3+1], az = A[j*3+2]-A[i*3+2], bx = A[k*3]-A[i*3], by = A[k*3+1]-A[i*3+1], bz = A[k*3+2]-A[i*3+2]; return 0.5 * Math.hypot(ay*bz-az*by, az*bx-ax*bz, ax*by-ay*bx); };
  for (let f = 0; f < idx.count; f += 3) { const i = idx.getX(f), j = idx.getX(f+1), k = idx.getX(f+2); const r = tri(R, i, j, k), p = tri(Pp, i, j, k); for (const v of [i, j, k]) { aR[v] += r; aP[v] += p; } }
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = Math.max(-1, Math.min(1, Math.log2(aR[i] > 1e-12 ? aP[i] / aR[i] : 1)));
    if (t < 0) { cols[i*3] = 0.75 - 0.25*t; cols[i*3+1] = 0.75 + 0.75*t; cols[i*3+2] = 0.75 + 0.75*t; }
    else { cols[i*3] = 0.75 - 0.6*t; cols[i*3+1] = 0.75 - 0.3*t; cols[i*3+2] = 0.75 + 0.25*t; }
  }
  const M = mesh.matrixWorld, v = new THREE.Vector3();
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { v.set(Pp[i*3], Pp[i*3+1], Pp[i*3+2]).applyMatrix4(M); pos[i*3] = v.x; pos[i*3+1] = v.y; pos[i*3+2] = v.z; }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.setIndex(idx); geo.computeVertexNormals();
  studioScene.scene.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true })));
  mesh.visible = false;
  studioScene.render();
  return 'ok';
}
