// ?probe=foot_grab&pose=seated&leg=l&knee=40&dx=0.01
// "Grab the ankle and nudge it": applies preset `pose`, swings that leg's knee `knee` deg outward about the
// hip->ankle line (foot stays put, like a user turning the hip out), then drags the ankle handle by a few
// small steps totalling `dx` metres sideways through the real drag path. Reports how far the knee moved:
// it should move about as much as the foot, never snap back toward the default (forward) direction.
import { applyPosePreset } from '../../js/presets.js';

export default async function (ps, params) {
  const { THREE, mannequinMgr, joints } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const s = params.get('leg') === 'r' ? 'r' : 'l';
  const W = (n) => fig.bones[n].getWorldPosition(new THREE.Vector3());
  applyPosePreset(mannequinMgr, fig, params.get('pose') || 'seated', joints);
  fig.rootGroup.updateMatrixWorld(true);
  const lateral = Math.sign(W(`thigh_${s}`).x - W('pelvis').x);
  const kneeDeg = Number(params.get('knee') ?? 40);
  if (kneeDeg) {
    const thigh = fig.bones[`thigh_${s}`];
    const axis = W(`foot_${s}`).sub(W(`thigh_${s}`)).normalize();
    const k0 = W(`calf_${s}`).x * lateral;
    const turn = (deg) => {
      const pw = thigh.parent.getWorldQuaternion(new THREE.Quaternion());
      const tw = thigh.getWorldQuaternion(new THREE.Quaternion());
      const nw = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg)).multiply(tw);
      thigh.quaternion.copy(pw.invert().multiply(nw));
      fig.rootGroup.updateMatrixWorld(true);
    };
    turn(kneeDeg);
    if (W(`calf_${s}`).x * lateral < k0) turn(-2 * kneeDeg);
    mannequinMgr.updateTwistBones(fig);
  }
  const knee0 = W(`calf_${s}`);
  const foot0 = W(`foot_${s}`);
  if (params.get('nolimit') === '1') joints.limitsEnabled = false;
  joints.beginHandleDrag(fig, `foot_${s}`);
  const h0 = joints.handleWorldPosition(fig, `foot_${s}`);
  const dx = Number(params.get('dx') ?? 0.01);
  for (let i = 1; i <= 4; i++) joints.dragHandleTo(fig, `foot_${s}`, h0.clone().add(new THREE.Vector3(dx * lateral * i / 4, 0, 0)));
  joints._drag = null;
  joints.limitsEnabled = true;
  fig.rootGroup.updateMatrixWorld(true);
  return {
    leg: s,
    footMovedCm: +(W(`foot_${s}`).distanceTo(foot0) * 100).toFixed(1),
    kneeMovedCm: +(W(`calf_${s}`).distanceTo(knee0) * 100).toFixed(1),
    kneeLateralBeforeCm: +((knee0.x - W(`thigh_${s}`).x) * lateral * 100).toFixed(1),
    kneeLateralAfterCm: +((W(`calf_${s}`).x - W(`thigh_${s}`).x) * lateral * 100).toFixed(1),
  };
}
