// ?probe=foot_drag_cross[&leg=l|r][&steps=30][&free=1]
// Simulates a user dragging one foot into a cross-legged sit: the figure is put in the "盘腿静坐" preset
// with that leg stretched out forward on the floor, then the foot handle is dragged (the real handle drag
// path, IK + pins) in `steps` steps to where the preset puts that foot. Reports where the knee ends up
// vs the preset knee, the knee's lateral opening along the way and the hip joint coordinates.
// free=1 skips the drag and leaves the stretched start pose (for a "before" screenshot).
import { applyPosePreset } from '../../js/presets.js';
import { composeSwingTwistY, decomposeSwingTwistY, hipJCSFromST } from '../../js/joints.js';

export default async function (ps, params) {
  const { THREE, mannequinMgr, joints } = ps;
  const fig = mannequinMgr.getActiveFigure();
  const s = params.get('leg') === 'r' ? 'r' : 'l';
  const m = s === 'l' ? 1 : -1;
  const steps = Number(params.get('steps') || 30);
  const W = (n) => fig.bones[n].getWorldPosition(new THREE.Vector3());

  applyPosePreset(mannequinMgr, fig, 'cross_legged', joints);
  fig.rootGroup.updateMatrixWorld(true);
  const footGoal = W(`foot_${s}`);
  const kneeGoal = W(`calf_${s}`);
  const hipGoal = W(`thigh_${s}`);

  // stretch that leg out forward along the floor
  fig.bones[`thigh_${s}`].quaternion.copy(fig.restQuats[`thigh_${s}`]).multiply(composeSwingTwistY(-74, 0, -6 * m));
  fig.bones[`calf_${s}`].quaternion.copy(fig.restQuats[`calf_${s}`]).multiply(composeSwingTwistY(4, 0, 0));
  fig.bones[`foot_${s}`].quaternion.copy(fig.restQuats[`foot_${s}`]);
  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);
  const lateral = Math.sign(hipGoal.x - W('pelvis').x);
  const out = { leg: s, start: { foot: W(`foot_${s}`).toArray().map((v) => +v.toFixed(3)) } };
  if (params.get('free') === '1') return out;

  if (params.get('nolimit') === '1') joints.limitsEnabled = false;
  joints.beginHandleDrag(fig, `foot_${s}`);
  const h0 = joints.handleWorldPosition(fig, `foot_${s}`);
  const hGoal = footGoal.clone().add(h0.clone().sub(W(`foot_${s}`)));
  const path = [];
  const kneeSteps = [];
  let kPrev = W(`calf_${s}`);
  for (let i = 1; i <= steps; i++) {
    joints.dragHandleTo(fig, `foot_${s}`, h0.clone().lerp(hGoal, i / steps));
    const k = W(`calf_${s}`);
    kneeSteps.push(+(k.distanceTo(kPrev) * 100).toFixed(1));
    kPrev = k;
    path.push(+((k.x - W(`thigh_${s}`).x) * lateral * 100).toFixed(1));
  }
  joints._drag = null;
  fig.rootGroup.updateMatrixWorld(true);
  const st = decomposeSwingTwistY(fig.restQuats[`thigh_${s}`].clone().invert().multiply(fig.bones[`thigh_${s}`].quaternion));
  const r = (o) => Object.fromEntries(Object.entries(o).map(([a, b]) => [a, +b.toFixed(1)]));
  out.footErrCm = +(W(`foot_${s}`).distanceTo(footGoal) * 100).toFixed(1);
  out.kneeErrCm = +(W(`calf_${s}`).distanceTo(kneeGoal) * 100).toFixed(1);
  out.kneeLateralCmAlongDrag = path.filter((_, i) => i % 3 === 2 || i === path.length - 1);
  out.kneeLateralGoalCm = +((kneeGoal.x - hipGoal.x) * lateral * 100).toFixed(1);
  out.kneeStepCm = kneeSteps;
  out.hipJCS = r(hipJCSFromST(st));
  out.kneeX = +decomposeSwingTwistY(fig.restQuats[`calf_${s}`].clone().invert().multiply(fig.bones[`calf_${s}`].quaternion)).tx.toFixed(1);
  joints.limitsEnabled = true;
  return out;
}
