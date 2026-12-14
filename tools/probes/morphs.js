// ?probe=morphs[&zero=deltoid_r,overcross_r | &zero=*] : lists the corrective / muscle morph targets active in
// the current pose (weight > 0.01). zero= switches the listed ones (or all) off from now on, so a screenshot of
// the same URL shows whether an artefact comes from a corrective shape or from the skeleton / weights
// (TROUBLESHOOTING.md 1.3).
export default async function (ps, params) {
  const { mannequinMgr, studioScene } = ps;
  const fig = mannequinMgr.getActiveFigure();
  mannequinMgr.updateDynamicMuscles(fig);
  const mesh = fig.skinnedMesh;
  const dict = mesh.morphTargetDictionary || {};
  const inf = mesh.morphTargetInfluences || [];
  const active = Object.fromEntries(
    Object.entries(dict).filter(([, i]) => inf[i] > 0.01).map(([n, i]) => [n, +inf[i].toFixed(2)])
  );
  const zero = (params.get('zero') || '').split(',').filter(Boolean);
  if (zero.length) {
    const orig = mannequinMgr.updateDynamicMuscles.bind(mannequinMgr);
    mannequinMgr.updateDynamicMuscles = (f) => {
      orig(f);
      const m = f.skinnedMesh;
      for (const [n, i] of Object.entries(m.morphTargetDictionary || {})) {
        if (zero.includes('*') || zero.includes(n)) m.morphTargetInfluences[i] = 0;
      }
    };
    mannequinMgr.updateDynamicMuscles(fig);
    studioScene.render();
  }
  return active;
}
