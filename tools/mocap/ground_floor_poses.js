const { chromium } = require('playwright');
const fs = require('fs');
const SPEC = {
  floor_lean_back: { flat: ['hand_l', 'hand_r', 'foot_l', 'foot_r'] },
  floor_one_knee: { flat: ['hand_l', 'hand_r'] },
  floor_side_tuck: { flat: ['hand_r'] },
  floor_mermaid: { flat: ['hand_l', 'hand_r'] },
  floor_legs_apart: { flat: ['hand_l'] },
  floor_knee_up: { flat: ['hand_l'] },
  lie_elbows: { flat: [] },
  fallen_sit: { flat: ['hand_l', 'hand_r', 'foot_l', 'foot_r'] },
  lounge_elbow: { flat: [], fromMocap: true },
  hug_knees: { flat: ['foot_l', 'foot_r'], hug: true },
  cross_legged: { flat: [] },
};
(async () => {
  const only = process.argv[2] ? process.argv[2].split(',') : Object.keys(SPEC);
  const OW = JSON.parse(fs.readFileSync((process.env.MOCAP_DIR || 'tools/.cache/mocap') + '/override_world.json', 'utf8'));
  const spec = Object.fromEntries(only.map((k) => [k, { ...SPEC[k], world: SPEC[k].fromMocap ? OW[k] : null }]));
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 700, height: 700 } });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(process.env.APP_URL || 'http://localhost:8765/');
  await page.waitForFunction(() => window.__poseStudio && window.__poseStudio.mannequinMgr.figures.length > 0, null, { timeout: 90000 });
  const res = await page.evaluate(async (spec) => {
    const S = window.__poseStudio; const THREE = S.THREE; const M = S.mannequinMgr; const J = S.joints; const C = S.contact;
    const P = await import('./js/presets.js');
    const { decomposeSwingTwistY } = await import('./js/joints.js');
    const { makePoseThumbnail } = await import('./js/pose_library.js');
    const fig = M.figures[0];
    const geo = fig.skinnedMesh.geometry; const si = geo.attributes.skinIndex; const sw = geo.attributes.skinWeight;
    const bones = fig.skinnedMesh.skeleton.bones;
    const grp = (n) => { const m = n.match(/^(lowerarm|hand|thumb|index|middle|ring|pinky)_.*?([lr])$/); if (m) return (m[1] === 'lowerarm' ? 'farm_' : 'hand_') + m[2]; const m2 = n.match(/^(calf|foot|ball)_.*?([lr])$/); if (m2) return (m2[1] === 'calf' ? 'shin_' : 'foot_') + m2[2]; return 'torso'; };
    const G = bones.map((bn) => grp(bn.name));
    const dom = new Array(si.count);
    for (let i = 0; i < si.count; i++) { let best = null, bw = 0; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = G[si.getComponent(i, k)]; } } dom[i] = best; }
    const lows = () => {
      fig.rootGroup.updateMatrixWorld(true);
      const baked = M._bakeFigureMeshCPU(fig); const mw = fig.skinnedMesh.matrixWorld; const v = new THREE.Vector3(); const low = {};
      for (let i = 0; i < si.count; i++) { v.set(baked.outPos[i * 3], baked.outPos[i * 3 + 1], baked.outPos[i * 3 + 2]).applyMatrix4(mw); if (v.y < (low[dom[i]] ?? 9)) low[dom[i]] = v.y; }
      return low;
    };
    const NAMES = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'clavicle_r', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'lowerarm_twist_l', 'lowerarm_twist_r', 'hand_l', 'hand_r', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r', 'ball_l', 'ball_r'];
    const meta = fig.restPoseMeta;
    const exportBones = () => {
      const out = {};
      for (const n of NAMES) {
        const b = fig.bones[n]; if (!b) continue;
        const dq = fig.restQuats[n].clone().invert().multiply(b.quaternion).normalize();
        let { tx, ty, tz } = decomposeSwingTwistY(dq);
        const s = n.endsWith('_l') ? 'l' : 'r';
        if (n.startsWith('lowerarm_') && !n.includes('twist')) tx -= 40 - ((meta.elbowDeg && meta.elbowDeg[s]) ?? 40);
        if (n.startsWith('upperarm_')) tz -= (s === 'l' ? 1 : -1) * (((meta.armDownDeg && meta.armDownDeg[s]) ?? 44) - 44);
        const r = [tx, ty, tz].map((x) => Math.round(x * 10) / 10);
        if (r.some((x) => x !== 0)) out[n] = r;
      }
      return out;
    };
    const fmt = (l) => Object.entries(l).map(([k, y]) => `${k}:${Math.round((y - l.torso) * 100)}`).join(' ');
    const result = {}; const imgs = [];
    for (const [id, sp] of Object.entries(spec)) {
      P.applyPosePreset(M, fig, id, J);
      fig.rootGroup.position.x = 0; fig.rootGroup.position.z = 0;
      if (sp.world) {
        const { applyDetectionToFigure } = await import('./js/photo_pose.js');
        fig.rootGroup.rotation.y = 0;
        applyDetectionToFigure(fig, { world: sp.world.map((v) => new THREE.Vector3(...v)), vis: new Array(33).fill(1), lifted: true }, { mannequinMgr: M, joints: J, faceCamera: false, lift: false });
      }
      fig.rootGroup.updateMatrixWorld(true);
      const origQ = {};
      for (const n of NAMES) if (fig.bones[n]) origQ[n] = fig.bones[n].quaternion.clone();
      const { HAND_PRESETS, applyHandState } = P;
      const flatHands = sp.flat.filter((b) => b.startsWith('hand'));
      const pf = HAND_PRESETS.find((h) => h.id === 'press_flat');
      const rl = HAND_PRESETS.find((h) => h.id === 'relaxed');
      applyHandState(fig, 'both', rl.fingers, rl.spread);
      for (const b of flatHands) applyHandState(fig, b === 'hand_l' ? 'left' : 'right', pf.fingers, pf.spread);
      const dy = {};
      const before = lows();
      const log = [`before torso ${Math.round(before.torso * 100)} | ${fmt(before)}`];
      for (let it = 0; it < 5; it++) {
        let l = lows();
        fig.rootGroup.position.y -= l.torso; fig.rootGroup.updateMatrixWorld(true);
        l = lows();
        for (const s of ['l', 'r']) for (const kind of ['hand', 'foot']) {
          const bone = `${kind}_${s}`;
          const low = Math.min(l[bone] ?? 9, kind === 'foot' ? (l[`shin_${s}`] ?? 9) : 9);
          const flat = sp.flat.includes(bone);
          if (flat) {
            if (it > 0 && kind === 'hand') dy[bone] = (dy[bone] || 0) - Math.min(0.12, low) * 0.9;
            const p = fig.bones[bone].getWorldPosition(new THREE.Vector3()); p.y = dy[bone] || 0;
            C.placeLimbOn(fig, bone, p, new THREE.Vector3(0, 1, 0), '地面');
          } else if (low < -0.005) {
            const p = fig.bones[bone].getWorldPosition(new THREE.Vector3()); p.y += -low + 0.004;
            const q = fig.bones[bone].getWorldQuaternion(new THREE.Quaternion());
            J.solveTwoBoneIK(fig, kind === 'hand' ? `arm_${s}` : `leg_${s}`, p, { poleMode: 'current' });
            fig.rootGroup.updateMatrixWorld(true);
            const pq = fig.bones[bone].parent.getWorldQuaternion(new THREE.Quaternion());
            fig.bones[bone].quaternion.copy(pq.invert().multiply(q)); fig.rootGroup.updateMatrixWorld(true);
          }
        }
        M.updateTwistBones(fig);
      }
      if (sp.hug) {
        const wp = (n) => fig.bones[n].getWorldPosition(new THREE.Vector3());
        for (let k = 0; k < 3; k++) for (const s2 of ['l', 'r']) {
          const knee = wp(`calf_${s2}`); const ank = wp(`foot_${s2}`); const pel = wp('pelvis');
          const fwd = knee.clone().sub(pel); fwd.y = 0; fwd.normalize();
          const t = knee.clone().lerp(ank, 0.38).addScaledVector(fwd, 0.075);
          J.solveTwoBoneIK(fig, `arm_${s2}`, t, {});
          fig.rootGroup.updateMatrixWorld(true);
        }
        // wrists: palms toward the shins
        M.updateTwistBones(fig);
      }
      const allOut = exportBones();
      const bonesOut = {};
      const changed = [];
      for (const n of NAMES) {
        if (!fig.bones[n]) continue;
        const ang = sp.world ? 1 : fig.bones[n].quaternion.angleTo(origQ[n]);
        if (ang > 0.004) { changed.push(n); if (allOut[n]) bonesOut[n] = allOut[n]; else bonesOut[n] = [0, 0, 0]; }
      }
      // round trip through the preset path
      const merged = sp.world ? { ...bonesOut } : { ...P.POSE_PRESETS.find((q) => q.id === id).bones, ...bonesOut };
      P.POSE_PRESETS.push({ id: '__g', category: 'x', name: 'x', pelvisY: 0, bones: merged });
      P.applyPosePreset(M, fig, '__g', J);
      P.POSE_PRESETS.pop();
      const after = lows();
      log.push(`after  torso ${Math.round(after.torso * 100)} | ${fmt(after)}`);
      const vl = P.POSE_PRESETS.find((p) => p.id === id).category === 'lying' ? new THREE.Vector3(0.46, 0.72, 0.78) : new THREE.Vector3(0.9, 0.15, 0.4);
      imgs.push(makePoseThumbnail({ studioScene: S.studioScene, mannequinMgr: M, propMgr: S.propMgr, joints: J, lighting: S.lighting, contact: C }, fig, 200, { viewLocal: vl }));
      P.applyPosePreset(M, fig, id, J);
      imgs.push(makePoseThumbnail({ studioScene: S.studioScene, mannequinMgr: M, propMgr: S.propMgr, joints: J, lighting: S.lighting, contact: C }, fig, 200, { viewLocal: vl }));
      result[id] = { bones: bonesOut, replaceAll: !!sp.world, log, stretch: M.measureMaxEdgeStretch(fig).maxStretchMeters };
    }
    const cv = document.createElement('canvas'); cv.width = 800; cv.height = Math.ceil(imgs.length / 4) * 200;
    const g = cv.getContext('2d');
    for (let k = 0; k < imgs.length; k++) { const im = new Image(); im.src = imgs[k]; await im.decode(); g.drawImage(im, (k % 4) * 200, Math.floor(k / 4) * 200); }
    return { result, url: cv.toDataURL('image/png') };
  }, spec);
  for (const [id, r] of Object.entries(res.result)) console.log(id, '\n  ' + r.log.join('\n  '));
  fs.writeFileSync((process.env.MOCAP_DIR || 'tools/.cache/mocap') + '/grounded.json', JSON.stringify(res.result, null, 1));
  fs.writeFileSync((process.env.MOCAP_DIR || 'tools/.cache/mocap') + '/grounded.png', Buffer.from(res.url.split(',')[1], 'base64'));
  console.log('errs', errs);
  await browser.close();
})();
