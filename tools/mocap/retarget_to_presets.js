const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const D = (process.env.MOCAP_DIR || 'tools/.cache/mocap') + '/';
  const cands = JSON.parse(fs.readFileSync(D + 'cands.json', 'utf8'));
  const picks = JSON.parse(fs.readFileSync(D + 'picks.json', 'utf8')).map((p) => ({ ...p, world: cands[p.i].world, src: `${cands[p.i].clip}@${cands[p.i].frame}` }));
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 600, height: 600 } });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(process.env.APP_URL || 'http://localhost:8765/');
  await page.waitForFunction(() => window.__poseStudio && window.__poseStudio.mannequinMgr.figures.length > 0, null, { timeout: 60000 });
  const res = await page.evaluate(async (picks) => {
    const S = window.__poseStudio; const THREE = S.THREE;
    const { applyDetectionToFigure } = await import('./js/photo_pose.js');
    const { decomposeSwingTwistY } = await import('./js/joints.js');
    const P = await import('./js/presets.js');
    const M = S.mannequinMgr; const fig = M.figures[0];
    const NAMES = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'clavicle_r', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'lowerarm_twist_l', 'lowerarm_twist_r', 'hand_l', 'hand_r', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r', 'ball_l', 'ball_r'];
    const meta = fig.restPoseMeta;
    const out = [];
    for (const p of picks) {
      fig.rootGroup.rotation.y = 0; fig.rootGroup.position.set(0, 0, 0);
      const det = { world: p.world.map((v) => new THREE.Vector3(...v)), vis: new Array(33).fill(1), lifted: true };
      applyDetectionToFigure(fig, det, { mannequinMgr: M, joints: S.joints, faceCamera: false, lift: false });
      const bones = {};
      for (const n of NAMES) {
        const b = fig.bones[n]; if (!b) continue;
        const dq = fig.restQuats[n].clone().invert().multiply(b.quaternion).normalize();
        let { tx, ty, tz } = decomposeSwingTwistY(dq);
        const s = n.endsWith('_l') ? 'l' : 'r';
        if (n.startsWith('lowerarm_') && !n.includes('twist')) tx -= 40 - ((meta.elbowDeg && meta.elbowDeg[s]) ?? 40);
        if (n.startsWith('upperarm_')) tz -= (s === 'l' ? 1 : -1) * (((meta.armDownDeg && meta.armDownDeg[s]) ?? 44) - 44);
        const r = [tx, ty, tz].map((x) => Math.round(x * 10) / 10);
        if (r.some((x) => x !== 0)) bones[n] = r;
      }
      // round trip: world positions of key joints vs applying the preset
      const keys = ['head', 'hand_l', 'hand_r', 'foot_l', 'foot_r', 'ball_l', 'ball_r', 'calf_l', 'calf_r', 'lowerarm_l', 'lowerarm_r'];
      fig.rootGroup.updateMatrixWorld(true);
      const before = keys.map((k) => fig.bones[k].getWorldPosition(new THREE.Vector3()));
      P.POSE_PRESETS.push({ id: '__tmp', category: 'x', name: 'x', pelvisY: 0, bones });
      P.applyPosePreset(M, fig, '__tmp', S.joints);
      P.POSE_PRESETS.pop();
      fig.rootGroup.updateMatrixWorld(true);
      const after = keys.map((k) => fig.bones[k].getWorldPosition(new THREE.Vector3()));
      // compare relative to pelvis
      const pb = before[0], pa = after[0];
      let err = 0; for (let i = 0; i < keys.length; i++) err = Math.max(err, before[i].clone().sub(pb).distanceTo(after[i].clone().sub(pa)));
      out.push({ id: p.id, bones, rtErrCm: +(err * 100).toFixed(2) });
    }
    return out;
  }, picks);
  for (const r of res) console.log(r.id, 'rt', r.rtErrCm, 'cm', Object.keys(r.bones).length, 'bones');
  fs.writeFileSync(D + 'converted.json', JSON.stringify(res.map((r, k) => ({ ...picks[k], world: undefined, bones: r.bones })), null, 1));
  console.log('errs', errs);
  await browser.close();
})();
