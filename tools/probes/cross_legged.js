// ?probe=cross_legged&abd=45&elev=-10&knee=140&cross=0.35&tilt=-14&foot=-30,0,0&clamp=1
// Builds a cross-legged (tailor) floor sit on the active figure by inverse geometry and reports, per leg,
// the hip angles it NEEDS (swing-twist `hip` and joint coordinates `hipJCS`: flex(-), abd, rot) and the
// knee flexion, plus what the current joint limits clamp the hip to (`hipClamped*`, `hipClampLossDeg`).
//   abd   = thigh angle out from the sagittal plane      elev = thigh slope below horizontal (- = knees up)
//   knee  = knee flexion                                 cross = how far the shin dips toward the floor
//   tilt  = pelvis rotation about its left-right axis (- = posterior tilt)
//   foot  = foot swing-twist tx,ty,tz (mirrored on the right)
//   clamp = 1 applies the limits (what a user can reach); 0 shows the unclamped target
// The figure is then grounded (lowest vertex at y = 0) for screenshots. See TROUBLESHOOTING.md 2.5.
import { composeSwingTwistY, decomposeSwingTwistY, hipJCSFromST } from '../../js/joints.js';

export default async function (ps, params) {
  const { THREE, mannequinMgr, joints } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const deg = THREE.MathUtils.degToRad;
  const abd = deg(Number(params.get('abd') ?? 50));
  const elev = deg(Number(params.get('elev') ?? 10));
  const knee = deg(Number(params.get('knee') ?? 135));
  const cross = Number(params.get('cross') ?? 0.25); // how far the shin dips below the knee plane
  // tilt = pelvis rotation about its medio-lateral axis (posterior tilt of a floor sit is ~10-25 deg)
  const tilt = Number(params.get('tilt') ?? 0);
  if (tilt) fig.bones.pelvis.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), deg(tilt)));
  fig.rootGroup.updateMatrixWorld(true);
  const fwd = new THREE.Vector3(0, 0, 1);
  const down = new THREE.Vector3(0, -1, 0);
  const out = {};
  const Y = new THREE.Vector3(0, 1, 0);
  for (const s of ['l', 'r']) {
    const thigh = fig.bones[`thigh_${s}`];
    const calf = fig.bones[`calf_${s}`];
    const foot = fig.bones[`foot_${s}`];
    const parentW = thigh.parent.getWorldQuaternion(new THREE.Quaternion());
    const lateral = new THREE.Vector3(Math.sign(thigh.getWorldPosition(new THREE.Vector3()).x - fig.bones.pelvis.getWorldPosition(new THREE.Vector3()).x), 0, 0);
    const d1 = new THREE.Vector3()
      .addScaledVector(lateral, Math.sin(abd) * Math.cos(elev))
      .addScaledVector(fwd, Math.cos(abd) * Math.cos(elev))
      .addScaledVector(down, Math.sin(elev))
      .normalize();
    // shin folds back toward the body and across the midline, dipping a little below the thigh
    const m = lateral.clone().negate().addScaledVector(down, cross);
    m.addScaledVector(d1, -m.dot(d1)).normalize();
    const d2 = d1.clone().multiplyScalar(Math.cos(knee)).addScaledVector(m, Math.sin(knee)).normalize();

    const thighAxisL = calf.position.clone().normalize(); // thigh direction in thigh-local space
    const shinAxisL = foot.position.clone().normalize(); // shin direction in calf-local space
    const restThighW = parentW.clone().multiply(fig.restQuats[`thigh_${s}`]);
    const restDirW = thighAxisL.clone().applyQuaternion(restThighW);
    const swing = new THREE.Quaternion().setFromUnitVectors(restDirW, d1);
    let best = { err: Infinity };
    const tw = new THREE.Quaternion();
    const calfL = new THREE.Quaternion();
    const tmp = new THREE.Quaternion();
    const v = new THREE.Vector3();
    for (let t = -180; t < 180; t += 1) {
      tw.setFromAxisAngle(d1, deg(t));
      const thighW = tw.clone().multiply(swing).multiply(restThighW);
      for (let f = -5; f <= 175; f += 1) {
        calfL.copy(fig.restQuats[`calf_${s}`]).multiply(tmp.setFromAxisAngle(new THREE.Vector3(1, 0, 0), deg(f)));
        v.copy(shinAxisL).applyQuaternion(calfL).applyQuaternion(thighW);
        const err = v.angleTo(d2);
        if (err < best.err) best = { err, t, f, thighW: thighW.clone(), calfL: calfL.clone() };
      }
    }
    thigh.quaternion.copy(parentW.clone().invert().multiply(best.thighW));
    calf.quaternion.copy(best.calfL);
    const st = decomposeSwingTwistY(fig.restQuats[`thigh_${s}`].clone().invert().multiply(thigh.quaternion));
    const cst = decomposeSwingTwistY(fig.restQuats[`calf_${s}`].clone().invert().multiply(calf.quaternion));
    const r = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, +x.toFixed(1)]));
    const need = { hip: r(st), hipJCS: r(hipJCSFromST(st)), kneeX: +cst.tx.toFixed(1), fitErrDeg: +THREE.MathUtils.radToDeg(best.err).toFixed(2) };
    const unQ = thigh.quaternion.clone();
    const c = joints._clampedLocal(fig, thigh.name, unQ).q;
    const cl = decomposeSwingTwistY(fig.restQuats[`thigh_${s}`].clone().invert().multiply(c));
    need.hipClamped = r(cl);
    need.hipClampedJCS = r(hipJCSFromST(cl));
    need.hipClampLossDeg = +THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(c.dot(unQ))))).toFixed(1);
    out[s] = need;
  }
  if (params.get('clamp') === '1') {
    for (const n of ['thigh_l', 'thigh_r', 'calf_l', 'calf_r']) joints.clampBoneSwingTwist(fig, n);
  }
  if (params.get('foot')) {
    const [fx, fy, fz] = params.get('foot').split(',').map(Number);
    for (const s of ['l', 'r']) {
      const m = s === 'l' ? 1 : -1;
      fig.bones[`foot_${s}`].quaternion.copy(fig.restQuats[`foot_${s}`]).multiply(composeSwingTwistY(fx || 0, m * (fy || 0), m * (fz || 0)));
    }
  }
  mannequinMgr.updateTwistBones(fig);
  // sit the figure on the floor: lowest skinned vertex at y = 0
  mannequinMgr.snapFeetToGround(fig);
  if (mannequinMgr.onPoseChanged) mannequinMgr.onPoseChanged(fig);
  return out;
}
