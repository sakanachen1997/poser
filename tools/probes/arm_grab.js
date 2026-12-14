// ?probe=arm_grab&pose=thinker&arm=l&elbow=40&dx=0.01[&nooffset=1]
// Arm counterpart of foot_grab: applies preset `pose`, swings that arm's elbow `elbow` deg about the
// shoulder->wrist line (hand stays put, like a user who turned the elbow out with the rotation ring), then drags
// the wrist handle a few small steps totalling `dx` metres sideways through the real drag path. Reports how far
// the elbow moved: it should move about as much as the hand, never snap back to the default elbow direction.
// nooffset=1 disables the v8.6 pole offset, to see the jump it prevents.
import { applyPosePreset } from '../../js/presets.js';

export default async function (ps, params) {
  const { THREE, mannequinMgr, joints } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const s = params.get('arm') === 'r' ? 'r' : 'l';
  const W = (n) => fig.bones[n].getWorldPosition(new THREE.Vector3());
  applyPosePreset(mannequinMgr, fig, params.get('pose') || 'thinker', joints);
  fig.rootGroup.updateMatrixWorld(true);
  const deg = Number(params.get('elbow') ?? 40);
  if (deg) {
    const ua = fig.bones[`upperarm_${s}`];
    const axis = W(`hand_${s}`).sub(W(`upperarm_${s}`)).normalize();
    const pw = ua.parent.getWorldQuaternion(new THREE.Quaternion());
    const tw = ua.getWorldQuaternion(new THREE.Quaternion());
    const nw = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg)).multiply(tw);
    ua.quaternion.copy(pw.invert().multiply(nw));
    fig.rootGroup.updateMatrixWorld(true);
    mannequinMgr.updateTwistBones(fig);
  }
  if (params.get('nooffset') === '1') joints._limbPoleOffset = () => 0;
  const elbow0 = W(`lowerarm_${s}`);
  const hand0 = W(`hand_${s}`);
  joints.beginHandleDrag(fig, `hand_${s}`);
  const h0 = joints.handleWorldPosition(fig, `hand_${s}`);
  const dx = Number(params.get('dx') ?? 0.01);
  const steps = [];
  for (let i = 1; i <= 4; i++) {
    joints.dragHandleTo(fig, `hand_${s}`, h0.clone().add(new THREE.Vector3(dx * i / 4, 0, 0)));
    steps.push(+(W(`lowerarm_${s}`).distanceTo(elbow0) * 100).toFixed(1));
  }
  joints._drag = null;
  fig.rootGroup.updateMatrixWorld(true);
  return {
    arm: s,
    handMovedCm: +(W(`hand_${s}`).distanceTo(hand0) * 100).toFixed(1),
    elbowMovedCm: +(W(`lowerarm_${s}`).distanceTo(elbow0) * 100).toFixed(1),
    elbowPerStepCm: steps,
  };
}
