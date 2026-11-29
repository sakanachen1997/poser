import * as THREE from 'three';
import { composeSwingTwistY, getLimitForBone } from './joints.js';

/**
 * Biomechanical pose presets using bone-local [flexionX, twistY, swingZ] degrees
 * aligned to the calibrated 59-bone anatomical rig (eliminating gimbal/axis coupling).
 *
 * Sign reminders from rest A-pose:
 * - Spine/Neck/Head: +X bows forward, -X arches back; +Y turns left; +Z tilts right
 * - Upperarm: +X swings forward, -X swings back; +Z lifts left arm up (-Z lifts right arm up)
 * - Lowerarm (1-DOF hinge, ~42 deg rest bend): +X flexes forearm onto bicep, -38 deg straightens arm
 * - Lowerarm_twist: +Y pronates/supinates forearm cleanly without wrist pinching
 * - Thigh: -X raises thigh forward, +X extends leg backward; +Z abducts left leg (-Z abducts right leg)
 * - Calf (1-DOF hinge): +X bends knee backward toward -Z
 * - Foot: +X points toes down (plantarflexion), -X lifts toes up (dorsiflexion)
 */
export const POSE_PRESETS = [
  {
    id: 'a_pose',
    name: '标准 A-Pose',
    sub: '默认对称参考站姿',
    pelvisY: 0,
    bones: {},
  },
  {
    id: 't_pose',
    name: '标准 T-Pose',
    sub: '水平平举对照比例',
    pelvisY: 0,
    bones: {
      clavicle_l: [0, 0, 8],
      clavicle_r: [0, 0, -8],
      upperarm_l: [0, 0, 44],
      upperarm_r: [0, 0, -44],
      lowerarm_l: [-36, 0, 0],
      lowerarm_r: [-36, 0, 0],
      lowerarm_twist_l: [0, 35, 0],
      lowerarm_twist_r: [0, -35, 0],
    },
  },
  {
    id: 'contrapposto',
    name: '重心站姿',
    sub: '经典重心偏移曲线',
    pelvisY: 0,
    bones: {
      pelvis: [2, -8, -7],
      spine_01: [-2, 4, 4],
      spine_02: [-1, 4, 4],
      spine_03: [2, 6, 3],
      neck_01: [2, -4, -3],
      head: [3, -8, -3],
      thigh_l: [-6, 6, -4],
      calf_l: [6, 0, 0],
      thigh_r: [10, -8, 6],
      calf_r: [22, 0, 0],
      foot_r: [-16, 0, 0],
      upperarm_l: [-8, 6, -8],
      lowerarm_l: [-18, 0, 0],
      upperarm_r: [12, -10, 10],
      lowerarm_r: [18, 0, 0],
      lowerarm_twist_r: [0, -25, 0],
    },
  },
  {
    id: 'hero_hips',
    name: '英雄叉腰',
    sub: '挺胸叉腰自信立姿',
    pelvisY: 0,
    bones: {
      pelvis: [-4, 0, 0],
      spine_01: [-4, 0, 0],
      spine_02: [-4, 0, 0],
      spine_03: [-6, 0, 0],
      head: [5, 8, 0],
      thigh_l: [0, 6, 7],
      thigh_r: [0, -6, -7],
      upperarm_l: [12, 24, 18],
      lowerarm_l: [62, 0, 0],
      lowerarm_twist_l: [0, -35, 0],
      hand_l: [-22, 0, 0],
      upperarm_r: [12, -24, -18],
      lowerarm_r: [62, 0, 0],
      lowerarm_twist_r: [0, 35, 0],
      hand_r: [-22, 0, 0],
    },
  },
  {
    id: 'sprint',
    name: '全力奔跑',
    sub: '自然屈肘前冲动态',
    pelvisY: 0,
    bones: {
      pelvis: [14, -10, 0],
      spine_01: [8, 8, 0],
      spine_02: [6, 8, 0],
      spine_03: [8, 10, 0],
      neck_01: [-12, -8, 0],
      head: [-16, -10, 0],
      thigh_l: [-62, 0, 3],
      calf_l: [68, 0, 0],
      foot_l: [-10, 0, 0],
      thigh_r: [34, 0, -3],
      calf_r: [54, 0, 0],
      foot_r: [28, 0, 0],
      // Right arm drives forward, elbow bent forward naturally
      upperarm_r: [48, -12, 10],
      lowerarm_r: [52, 0, 0],
      lowerarm_twist_r: [0, 22, 0],
      hand_r: [8, 0, 0],
      // Left arm swings backward with natural forward-flexed elbow (NEVER backward)
      upperarm_l: [-42, 12, -10],
      lowerarm_l: [45, 0, 0],
      lowerarm_twist_l: [0, -18, 0],
      hand_l: [6, 0, 0],
    },
  },
  {
    id: 'jump_air',
    name: '腾空跃起',
    sub: '大动态舒展滞空',
    pelvisY: 0.28,
    bones: {
      pelvis: [-8, 10, 4],
      spine_01: [-6, -5, -3],
      spine_02: [-6, -5, -3],
      spine_03: [-8, -8, -4],
      head: [8, 12, 0],
      thigh_l: [-74, 8, 10],
      calf_l: [92, 0, 0],
      foot_l: [28, 0, 0],
      thigh_r: [26, -8, -8],
      calf_r: [46, 0, 0],
      foot_r: [34, 0, 0],
      clavicle_l: [0, 0, 18],
      upperarm_l: [68, -14, 62],
      lowerarm_l: [24, 0, 0],
      upperarm_r: [-26, 8, -26],
      lowerarm_r: [38, 0, 0],
    },
  },
  {
    id: 'combat_guard',
    name: '格斗警戒',
    sub: '侧身屈膝攻防架势',
    pelvisY: 0,
    bones: {
      pelvis: [8, 34, 0],
      spine_01: [6, 8, 0],
      spine_02: [5, 8, 0],
      spine_03: [6, 10, 0],
      neck_01: [-6, -18, 0],
      head: [-10, -26, 0],
      thigh_l: [-44, 18, 8],
      calf_l: [48, 0, 0],
      foot_l: [-8, 0, 0],
      thigh_r: [26, -18, -10],
      calf_r: [36, 0, 0],
      foot_r: [-16, 0, 0],
      upperarm_l: [54, 18, 14],
      lowerarm_l: [64, 0, 0],
      lowerarm_twist_l: [0, -25, 0],
      upperarm_r: [42, -20, -16],
      lowerarm_r: [74, 0, 0],
      lowerarm_twist_r: [0, 25, 0],
    },
  },
  {
    id: 'seated',
    name: '自然坐姿',
    sub: '高凳/台阶坐姿结构',
    pelvisY: 0,
    bones: {
      pelvis: [-6, 0, 0],
      spine_01: [6, 0, 0],
      spine_02: [4, 0, 0],
      spine_03: [4, 0, 0],
      head: [5, -8, 0],
      thigh_l: [-86, 6, 6],
      calf_l: [86, 0, 0],
      thigh_r: [-84, -6, -6],
      calf_r: [84, 0, 0],
      upperarm_l: [18, -12, -10],
      lowerarm_l: [22, 0, 0],
      lowerarm_twist_l: [0, 28, 0],
      upperarm_r: [16, 12, 10],
      lowerarm_r: [26, 0, 0],
      lowerarm_twist_r: [0, -28, 0],
    },
  },
  {
    id: 'kneel',
    name: '单膝蹲姿',
    sub: '重心下沉透视压缩',
    pelvisY: 0,
    bones: {
      pelvis: [10, 16, 0],
      spine_01: [8, 0, 0],
      spine_02: [6, 0, 0],
      spine_03: [6, -8, 0],
      head: [-14, -12, 0],
      thigh_l: [-90, 8, 8],
      calf_l: [90, 0, 0],
      thigh_r: [12, -6, -6],
      calf_r: [96, 0, 0],
      foot_r: [38, 0, 0],
      upperarm_l: [28, -12, 8],
      lowerarm_l: [26, 0, 0],
      upperarm_r: [-18, 10, -16],
      lowerarm_r: [24, 0, 0],
    },
  },
  {
    id: 'twist_lookback',
    name: '回眸大扭转',
    sub: '脊柱扭转动态张力',
    pelvisY: 0,
    bones: {
      pelvis: [4, 20, -4],
      spine_01: [2, -16, 3],
      spine_02: [0, -16, 3],
      spine_03: [-4, -20, 4],
      neck_01: [0, -22, 0],
      head: [-4, -32, 4],
      thigh_l: [-12, 8, 4],
      calf_l: [14, 0, 0],
      thigh_r: [16, -10, -5],
      calf_r: [22, 0, 0],
      upperarm_l: [-16, 8, -10],
      lowerarm_l: [16, 0, 0],
      upperarm_r: [34, -18, -12],
      lowerarm_r: [46, 0, 0],
    },
  },
];

export const HAND_PRESETS = [
  { id: 'relaxed', name: '自然放松', curl: 22, spread: 14, fingers: [14, 16, 22, 28, 34] },
  { id: 'fist', name: '握拳', curl: 92, spread: -6, fingers: [78, 94, 96, 96, 94] },
  { id: 'open', name: '五指张开', curl: 0, spread: 85, fingers: [0, 0, 0, 0, 0] },
  { id: 'point', name: '食指指向', curl: 85, spread: 10, fingers: [58, 4, 92, 94, 94] },
  { id: 'grip', name: '持握武器/画笔', curl: 68, spread: 8, fingers: [48, 65, 72, 74, 72] },
  { id: 'grace', name: '兰花微曲', curl: 30, spread: 26, fingers: [22, 10, 38, 46, 26] },
];

export const FINGER_LABELS = [
  { key: 'thumb', name: '拇指' },
  { key: 'index', name: '食指' },
  { key: 'middle', name: '中指' },
  { key: 'ring', name: '无名指' },
  { key: 'pinky', name: '小指' },
];

export function applyPosePreset(mannequinMgr, fig, presetId, jointCtrl = null) {
  const preset = POSE_PRESETS.find((p) => p.id === presetId);
  if (!fig || !preset) return;

  mannequinMgr.resetFigurePose(fig);
  fig.rootGroup.updateMatrixWorld(true);

  for (const [bname, rawDegs] of Object.entries(preset.bones)) {
    const bone = fig.bones[bname];
    const restQ = fig.restQuats[bname];
    if (!bone || !restQ) continue;
    let [tx, ty, tz] = rawDegs;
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
    if (jointCtrl && jointCtrl.limitsEnabled && getLimitForBone(fig, bname)) {
      jointCtrl.clampBoneSwingTwist(fig, bname);
    }
  }

  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);

  if (preset.pelvisY && preset.pelvisY > 0.1) {
    mannequinMgr.snapFeetToGround(fig);
    fig.rootGroup.position.y += preset.pelvisY;
    fig.rootGroup.updateMatrixWorld(true);
  } else {
    mannequinMgr.snapFeetToGround(fig);
  }
}

/**
 * Apply curl (0..100) and spread (-20..100) to Left, Right, or Both hands.
 * Calibrated finger rest frames guarantee +X curls directly into the palm on both L and R hands.
 */
export function applyHandState(fig, targetSide, fingerCurls, spreadPct) {
  if (!fig) return;
  const sides = targetSide === 'both' ? ['l', 'r'] : [targetSide === 'left' ? 'l' : 'r'];
  const fingerNames = ['thumb', 'index', 'middle', 'ring', 'pinky'];
  const spreadOffsets = [0.24, 0.14, 0.0, -0.14, -0.26];

  for (const s of sides) {
    const sign = s === 'l' ? 1 : -1;
    fingerNames.forEach((fname, fIdx) => {
      const curlNorm = Math.max(0, Math.min(1, fingerCurls[fIdx] / 100));
      const spreadDeg = (spreadPct / 100) * 24 * spreadOffsets[fIdx] * sign;

      for (let seg = 1; seg <= 3; seg++) {
        const bname = `${fname}_0${seg}_${s}`;
        const bone = fig.bones[bname];
        const restQ = fig.restQuats[bname];
        if (!bone || !restQ) continue;

        const segWeight = fname === 'thumb'
          ? (seg === 1 ? 0.38 : seg === 2 ? 0.62 : 0.72)
          : (seg === 1 ? 0.88 : seg === 2 ? 1.05 : 0.78);
        const curlDeg = curlNorm * 68 * segWeight;
        const abducDeg = seg === 1 ? spreadDeg : 0;

        bone.quaternion
          .copy(restQ)
          .multiply(composeSwingTwistY(curlDeg, 0, abducDeg))
          .normalize();
      }
    });
  }
  fig.rootGroup.updateMatrixWorld(true);
}
