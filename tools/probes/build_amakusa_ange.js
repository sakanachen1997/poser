// ?probe=build_amakusa_ange
// Builds the two-figure scene:
//   - Figure 1 (studio_male, Amakusa): crookedly sitting flat ON the ground, left hand clutching his
//     mid-abdomen, right hand bracing on the ground beside/behind his leaning hip.
//   - Figure 2 (studio_female, Ange): standing in the distance facing Amakusa, calm cold stance, aiming an
//     upright pistol slightly downward toward him.
import { composeSwingTwistY, getLimitForBone } from '../../js/joints.js';
import { applyHandState, HAND_PRESETS } from '../../js/presets.js';

function applyBoneDegs(mannequinMgr, fig, joints, boneMap) {
  for (const [bname, deg] of Object.entries(boneMap)) {
    const bone = fig.bones[bname];
    const restQ = fig.restQuats[bname];
    if (!bone || !restQ) continue;
    let [tx, ty, tz] = deg;
    const meta = fig.restPoseMeta;
    if (meta) {
      if (bname === 'lowerarm_l' || bname === 'lowerarm_r') {
        const s = bname.endsWith('_l') ? 'l' : 'r';
        const e0 = meta.elbowDeg && typeof meta.elbowDeg[s] === 'number' ? meta.elbowDeg[s] : 40;
        tx += 40 - e0;
      } else if (bname === 'upperarm_l' || bname === 'upperarm_r') {
        const s = bname.endsWith('_l') ? 'l' : 'r';
        const a0 = meta.armDownDeg && typeof meta.armDownDeg[s] === 'number' ? meta.armDownDeg[s] : 44;
        tz += (s === 'l' ? 1 : -1) * (a0 - 44);
      }
    }
    bone.quaternion.copy(restQ).multiply(composeSwingTwistY(tx, ty, tz)).normalize();
    if (joints && joints.limitsEnabled && getLimitForBone(fig, bname)) {
      joints.clampBoneSwingTwist(fig, bname);
    }
  }
  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);
}

export default async function (ps) {
  const { THREE, studioScene, mannequinMgr, propMgr, joints, lighting } = ps;

  // Ensure Figure 1 is studio_male (Amakusa)
  let amakusa = mannequinMgr.figures[0];
  if (amakusa.modelKey !== 'studio_male') {
    mannequinMgr.setActiveFigure(amakusa.id);
    amakusa = await mannequinMgr.switchActiveModel('studio_male');
  }

  // Ensure Figure 2 is studio_female (Ange)
  while (mannequinMgr.figures.length > 1) {
    mannequinMgr.removeFigure(mannequinMgr.figures[mannequinMgr.figures.length - 1].id);
  }
  const ange = await mannequinMgr.addFigure('studio_female');

  // === 1. Pose Amakusa: crooked slumped sit flat ON the ground, left hand holding abdomen, right hand bracing floor ===
  mannequinMgr.resetFigurePose(amakusa);
  amakusa.rootGroup.position.set(0, 0, 0);
  amakusa.rootGroup.rotation.y = 0; // faces +Z (toward Ange)
  mannequinMgr.setFigureScale(amakusa, 1.0);

  applyBoneDegs(mannequinMgr, amakusa, joints, {
    // Pelvis rolled back onto sit-bones and crookedly tilted onto his right hip
    pelvis: [-20, -16, 18],
    // Spine curls slightly forward in abdominal pain, leaning right with slight counter-twist toward Ange
    spine_01: [16, 6, 4],
    spine_02: [14, 6, 2],
    spine_03: [10, 6, -4],
    neck_01: [-8, -4, -6],
    head: [-6, -6, -6],
    // Asymmetric seated legs flush with ground plane (so buttocks, heel, and left foot all touch y = 0):
    // Left leg: knee bent high and fallen outward so abdomen stays visible; foot resting near ground
    thigh_l: [-106, -38, -36],
    calf_l: [92, 0, 0],
    foot_l: [8, 0, 0],
    // Right leg: stretched forward-right, slightly bent knee resting flat along ground
    thigh_r: [-88, 22, 22],
    calf_r: [24, 0, 0],
    foot_r: [22, 0, 0],
    // Shoulders
    clavicle_l: [6, 0, -4],
    clavicle_r: [-8, 0, -12],
  });

  // Snap seated hips & legs cleanly onto y = 0 first
  mannequinMgr.snapFeetToGround(amakusa);
  amakusa.rootGroup.updateMatrixWorld(true);

  const pelPos = amakusa.bones.pelvis.getWorldPosition(new THREE.Vector3());
  const sp2Pos = amakusa.bones.spine_02.getWorldPosition(new THREE.Vector3());
  const sp3Pos = amakusa.bones.spine_03.getWorldPosition(new THREE.Vector3());

  // Left hand: clearly clutching his mid-abdomen (navel / below ribcage)
  const spAbd = sp2Pos.clone().lerp(sp3Pos, 0.20);
  const spQ = amakusa.bones.spine_02.getWorldQuaternion(new THREE.Quaternion());
  const spFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(spQ).normalize();
  const spLeft = new THREE.Vector3(1, 0, 0).applyQuaternion(spQ).normalize();
  const abdomenTarget = spAbd
    .clone()
    .addScaledVector(spFwd, 0.155)
    .addScaledVector(spLeft, -0.015);

  joints.poleAngles.arm_l = -24;
  for (let i = 0; i < 6; i++) {
    joints.solveTwoBoneIK(amakusa, 'arm_l', abdomenTarget);
  }
  amakusa.bones.lowerarm_twist_l.quaternion
    .copy(amakusa.restQuats.lowerarm_twist_l)
    .multiply(composeSwingTwistY(0, 36, 0))
    .normalize();
  amakusa.bones.hand_l.quaternion
    .copy(amakusa.restQuats.hand_l)
    .multiply(composeSwingTwistY(10, 0, -6))
    .normalize();
  applyHandState(amakusa, 'l', [26, 32, 38, 42, 46], 14);

  // Right arm: bracing palm-flat on the floor beside/behind his leaning right hip
  const floorBraceTarget = new THREE.Vector3(pelPos.x - 0.36, 0.055, pelPos.z - 0.15);
  joints.poleAngles.arm_r = 16;
  for (let i = 0; i < 6; i++) {
    joints.solveTwoBoneIK(amakusa, 'arm_r', floorBraceTarget);
  }
  amakusa.bones.lowerarm_twist_r.quaternion
    .copy(amakusa.restQuats.lowerarm_twist_r)
    .multiply(composeSwingTwistY(0, -28, 0))
    .normalize();
  amakusa.bones.hand_r.quaternion
    .copy(amakusa.restQuats.hand_r)
    .multiply(composeSwingTwistY(-76, 0, 10))
    .normalize();
  applyHandState(amakusa, 'r', [12, 4, 6, 8, 10], 22);

  mannequinMgr.updateTwistBones(amakusa);
  mannequinMgr.snapFeetToGround(amakusa);
  amakusa.rootGroup.updateMatrixWorld(true);

  // === 2. Pose Ange: standing in the distance facing Amakusa, calm cold stance, aiming upright pistol slightly down ===
  mannequinMgr.resetFigurePose(ange);
  ange.rootGroup.position.set(0.28, 0, 3.85);
  ange.rootGroup.rotation.y = Math.PI; // faces -Z (toward Amakusa)
  mannequinMgr.setFigureScale(ange, 0.96);

  applyBoneDegs(mannequinMgr, ange, joints, {
    pelvis: [2, -6, -3],
    spine_01: [-1, 3, 2],
    spine_02: [0, 3, 1],
    spine_03: [2, 4, 1],
    neck_01: [5, -4, -1],
    head: [9, -4, -1],
    // Cold, steady, subtly weighted stance
    thigh_l: [-4, 4, -3],
    calf_l: [4, 0, 0],
    foot_l: [-2, 0, 0],
    thigh_r: [7, -6, 5],
    calf_r: [10, 0, 0],
    foot_r: [-6, 0, 0],
    // Left arm hanging naturally & closely by her hip (-Z adducts left arm downward toward body)
    clavicle_l: [0, 0, -6],
    upperarm_l: [-4, 4, -22],
    lowerarm_l: [-26, 0, 0],
    // Right arm extended straight forward & slightly downward aiming right at sitting Amakusa
    clavicle_r: [2, 0, -2],
    upperarm_r: [62, 6, 12],
    lowerarm_r: [-36, 0, 0],
    lowerarm_twist_r: [0, 54, 0],
    hand_r: [-8, 0, -4],
  });

  applyHandState(ange, 'l', [14, 18, 24, 30, 36], 8);
  const triggerPreset = HAND_PRESETS.find((h) => h.id === 'trigger_gun');
  applyHandState(ange, 'r', triggerPreset.fingers, triggerPreset.spread);

  mannequinMgr.updateTwistBones(ange);
  mannequinMgr.snapFeetToGround(ange);
  ange.rootGroup.updateMatrixWorld(true);

  // Attach handgun prop to Ange's right hand
  propMgr.clearAll();
  const gun = propMgr.addProp('pistol_handgun');
  if (gun) {
    propMgr.attachPropToHand(gun.id, ange, 'r');
    propMgr.selectProp(null);
  }
  propMgr.updateAttachedProps(mannequinMgr);

  const gunBarrelDir = gun ? new THREE.Vector3(1, 0, 0).applyQuaternion(gun.mesh.quaternion).normalize() : new THREE.Vector3();
  const gunUpDir = gun ? new THREE.Vector3(0, 1, 0).applyQuaternion(gun.mesh.quaternion).normalize() : new THREE.Vector3();

  // Default camera: behind Amakusa's back, slightly left-offset so Amakusa's slumped back fills foreground
  // while Ange standing in the distance is clearly visible past his shoulder/torso!
  const camPos = [-0.52, 0.72, -2.05];
  const camTarget = [0.10, 0.64, 1.95];
  studioScene.camera.position.set(...camPos);
  studioScene.controls.target.set(...camTarget);
  studioScene.camera.fov = 40;
  studioScene.camera.updateProjectionMatrix();
  studioScene.controls.update();

  mannequinMgr.setActiveFigure(amakusa.id);

  const sceneSnap = {
    mannequins: mannequinMgr.exportAllSnapshot(),
    props: propMgr.exportSnapshot(),
    lighting: lighting.getState(),
    camera: { pos: camPos, target: camTarget, fov: 40 },
  };

  return {
    scene: sceneSnap,
    poseAmakusa: mannequinMgr.exportFigurePose(amakusa),
    poseAnge: mannequinMgr.exportFigurePose(ange),
    debug: {
      amakusaPelvisY: +amakusa.bones.pelvis.getWorldPosition(new THREE.Vector3()).y.toFixed(3),
      amakusaFootLY: +amakusa.bones.foot_l.getWorldPosition(new THREE.Vector3()).y.toFixed(3),
      amakusaFootRY: +amakusa.bones.foot_r.getWorldPosition(new THREE.Vector3()).y.toFixed(3),
      amakusaHandL: amakusa.bones.hand_l.getWorldPosition(new THREE.Vector3()).toArray().map((n) => +n.toFixed(3)),
      abdomenTarget: abdomenTarget.toArray().map((n) => +n.toFixed(3)),
      amakusaHandR: amakusa.bones.hand_r.getWorldPosition(new THREE.Vector3()).toArray().map((n) => +n.toFixed(3)),
      gunBarrelDir: gunBarrelDir.toArray().map((n) => +n.toFixed(3)),
      gunUpDir: gunUpDir.toArray().map((n) => +n.toFixed(3)),
    },
  };
}
