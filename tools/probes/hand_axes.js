// ?probe=hand_axes[&side=r] : where the hand bone's local axes point, as cosines against anatomical directions of the
// posed hand: "fingers" (hand bone -> middle finger base), "thumb" (radial side: pinky base -> index base, made
// orthogonal to fingers) and "palm" (fingers x thumb, sign fixed so it points out of the palm towards the curled fingertips).
// Used to set handRotDeg conventions in js/props.js (prop axes are rotated into this bone frame).
import * as THREE from 'three';

export default async function (ps, params) {
  const fig = ps.mannequinMgr.getActiveFigure();
  const s = params.get('side') || 'r';
  fig.rootGroup.updateMatrixWorld(true);
  const names = Object.keys(fig.bones);
  const find = (re) => names.find((n) => re.test(n) && n.endsWith(`_${s}`));
  const hand = fig.bones[`hand_${s}`];
  const mid = fig.bones[find(/^middle_01/)];
  const thumb = fig.bones[find(/^thumb_01/)];
  const midTip = fig.bones[find(/^middle_03/)];
  const wp = (b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
  const h = wp(hand);
  const fingers = wp(mid).sub(h).normalize();
  // radial ("thumb side") axis = pinky base -> index base, orthogonal to fingers
  const thumbDir = wp(fig.bones[find(/^index_01/)]).sub(wp(fig.bones[find(/^pinky_01/)]));
  thumbDir.addScaledVector(fingers, -thumbDir.dot(fingers)).normalize();
  const palm = new THREE.Vector3().crossVectors(fingers, thumbDir).normalize();
  if (midTip && wp(midTip).sub(wp(mid)).dot(palm) < 0) palm.negate();
  const m = new THREE.Matrix3().setFromMatrix4(hand.matrixWorld);
  const out = { bones: { mid: mid && mid.name, thumb: thumb && thumb.name } };
  for (const [ax, v] of [['x', [1, 0, 0]], ['y', [0, 1, 0]], ['z', [0, 0, 1]]]) {
    const d = new THREE.Vector3(...v).applyMatrix3(m).normalize();
    out[ax] = { fingers: +d.dot(fingers).toFixed(2), thumb: +d.dot(thumbDir).toFixed(2), palm: +d.dot(palm).toFixed(2) };
  }
  return out;
}
