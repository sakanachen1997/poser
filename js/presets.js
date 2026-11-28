import * as THREE from 'three';

/**
 * Full-body drawing reference pose presets using world-space anatomical rotation deltas
 * so poses behave identically and cleanly across both Male and Female mannequins.
 * Each entry in `rotations` is [worldPitchXDeg, worldYawYDeg, worldRollZDeg].
 */
export const POSE_PRESETS = [
  {
    id: 'a_pose',
    name: '标准 A-Pose',
    sub: '默认对称参考站姿',
    pelvisY: 0,
    rotations: {},
  },
  {
    id: 't_pose',
    name: '标准 T-Pose',
    sub: '水平平举对照比例',
    pelvisY: 0,
    rotations: {
      upperarm_l: [0, 0, 48],
      upperarm_r: [0, 0, -48],
      lowerarm_l: [0, 0, 12],
      lowerarm_r: [0, 0, -12],
    },
  },
  {
    id: 'contrapposto',
    name: '重心站姿',
    sub: '经典三庭五眼重心偏移',
    pelvisY: -0.025,
    rotations: {
      pelvis: [3, -8, -7],
      spine_01: [-2, 4, 5],
      spine_03: [2, 6, 4],
      neck_01: [2, -4, -3],
      head: [4, -8, -3],
      thigh_l: [-8, 6, -5],
      calf_l: [8, 0, 0],
      thigh_r: [12, -10, 6],
      calf_r: [24, 0, 0],
      foot_r: [-18, 0, 0],
      upperarm_l: [8, 0, -10],
      lowerarm_l: [-22, 0, 0],
      upperarm_r: [-6, 8, 10],
      lowerarm_r: [-38, -20, 0],
    },
  },
  {
    id: 'hero_hips',
    name: '英雄叉腰',
    sub: '挺胸叉腰自信立姿',
    pelvisY: 0,
    rotations: {
      pelvis: [-4, 0, 0],
      spine_01: [-6, 0, 0],
      spine_03: [-8, 0, 0],
      head: [6, 10, 0],
      thigh_l: [0, 6, 7],
      thigh_r: [0, -6, -7],
      upperarm_l: [-12, 0, 16],
      lowerarm_l: [-82, 45, 0],
      hand_l: [0, 0, -20],
      upperarm_r: [-12, 0, -16],
      lowerarm_r: [-82, -45, 0],
      hand_r: [0, 0, 20],
    },
  },
  {
    id: 'sprint',
    name: '全力奔跑',
    sub: '强透视动感前倾',
    pelvisY: -0.08,
    rotations: {
      pelvis: [18, -14, 0],
      spine_01: [10, 12, 0],
      spine_03: [10, 14, 0],
      head: [-24, -12, 0],
      thigh_l: [-65, 0, 3],
      calf_l: [75, 0, 0],
      foot_l: [20, 0, 0],
      thigh_r: [42, 0, -3],
      calf_r: [58, 0, 0],
      foot_r: [32, 0, 0],
      upperarm_l: [45, 0, -10],
      lowerarm_l: [-85, 0, 0],
      upperarm_r: [-58, 0, 12],
      lowerarm_r: [-92, 0, 0],
    },
  },
  {
    id: 'jump_air',
    name: '腾空跃起',
    sub: '大动态舒展滞空',
    pelvisY: 0.28,
    rotations: {
      pelvis: [-10, 12, 4],
      spine_01: [-8, -6, -4],
      spine_03: [-10, -10, -4],
      head: [10, 14, 0],
      thigh_l: [-75, 10, 10],
      calf_l: [95, 0, 0],
      foot_l: [30, 0, 0],
      thigh_r: [28, -8, -8],
      calf_r: [48, 0, 0],
      foot_r: [36, 0, 0],
      upperarm_l: [-95, 0, 62],
      lowerarm_l: [-42, 0, 0],
      upperarm_r: [32, 0, -28],
      lowerarm_r: [-55, 0, 0],
    },
  },
  {
    id: 'combat_guard',
    name: '格斗警戒',
    sub: '侧身屈膝攻防架势',
    pelvisY: -0.14,
    rotations: {
      pelvis: [8, 36, 0],
      spine_01: [8, 10, 0],
      spine_03: [6, 12, 0],
      head: [-14, -42, 0],
      thigh_l: [-44, 22, 8],
      calf_l: [48, 0, 0],
      foot_l: [-8, 0, 0],
      thigh_r: [28, -22, -12],
      calf_r: [36, 0, 0],
      foot_r: [-18, 0, 0],
      upperarm_l: [-55, 22, 16],
      lowerarm_l: [-95, 25, 0],
      upperarm_r: [-42, -18, -18],
      lowerarm_r: [-108, -25, 0],
    },
  },
  {
    id: 'seated',
    name: '自然坐姿',
    sub: '高凳/台阶坐姿结构',
    pelvisY: -0.44,
    rotations: {
      pelvis: [-6, 0, 0],
      spine_01: [8, 0, 0],
      spine_03: [4, 0, 0],
      head: [5, -8, 0],
      thigh_l: [-86, 8, 6],
      calf_l: [86, 0, 0],
      thigh_r: [-84, -8, -6],
      calf_r: [84, 0, 0],
      upperarm_l: [-18, 0, -10],
      lowerarm_l: [-42, -25, 0],
      upperarm_r: [-16, 0, 10],
      lowerarm_r: [-46, 25, 0],
    },
  },
  {
    id: 'kneel',
    name: '单膝蹲姿',
    sub: '重心下沉透视压缩',
    pelvisY: -0.42,
    rotations: {
      pelvis: [10, 18, 0],
      spine_01: [12, 0, 0],
      spine_03: [6, -8, 0],
      head: [-16, -12, 0],
      thigh_l: [-92, 10, 8],
      calf_l: [92, 0, 0],
      thigh_r: [12, -8, -6],
      calf_r: [98, 0, 0],
      foot_r: [40, 0, 0],
      upperarm_l: [-28, 0, 8],
      lowerarm_l: [-45, 0, 0],
      upperarm_r: [16, 0, -18],
      lowerarm_r: [-35, 0, 0],
    },
  },
  {
    id: 'twist_lookback',
    name: '回眸大扭转',
    sub: '脊柱扭转动态张力',
    pelvisY: -0.02,
    rotations: {
      pelvis: [4, 24, -4],
      spine_01: [4, -22, 4],
      spine_03: [-4, -30, 4],
      neck_01: [0, -24, 0],
      head: [-4, -36, 4],
      thigh_l: [-12, 8, 4],
      calf_l: [14, 0, 0],
      thigh_r: [16, -10, -5],
      calf_r: [22, 0, 0],
      upperarm_l: [18, 0, -10],
      lowerarm_l: [-28, 0, 0],
      upperarm_r: [-34, 18, -14],
      lowerarm_r: [-74, -18, 0],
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

export function applyPosePreset(mannequinMgr, fig, presetId) {
  const preset = POSE_PRESETS.find((p) => p.id === presetId);
  if (!fig || !preset) return;

  mannequinMgr.resetFigurePose(fig);
  fig.rootGroup.updateMatrixWorld(true);

  const ordered = Object.keys(fig.bones);
  for (const name of ordered) {
    const spec = preset.rotations[name];
    if (!spec) continue;
    const bone = fig.bones[name];
    if (!bone || !bone.parent) continue;

    fig.rootGroup.updateMatrixWorld(true);
    const euler = new THREE.Euler(
      THREE.MathUtils.degToRad(spec[0]),
      THREE.MathUtils.degToRad(spec[1]),
      THREE.MathUtils.degToRad(spec[2]),
      'YXZ'
    );
    const worldDelta = new THREE.Quaternion().setFromEuler(euler);
    const curWQ = new THREE.Quaternion();
    bone.getWorldQuaternion(curWQ);
    const pwq = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(pwq);

    const nextWQ = worldDelta.multiply(curWQ).normalize();
    bone.quaternion.copy(pwq.invert().multiply(nextWQ).normalize());
    bone.updateMatrixWorld(true);
  }

  if (preset.pelvisY && preset.pelvisY > 0.1) {
    // Airborne jump pose keeps vertical elevation
    mannequinMgr.snapFeetToGround(fig);
    fig.rootGroup.position.y += preset.pelvisY;
    fig.rootGroup.updateMatrixWorld(true);
  } else {
    mannequinMgr.snapFeetToGround(fig);
  }
}

/**
 * Apply curl (0..100) and spread (-20..100) to Left, Right, or Both hands.
 * Uses each finger phalanx's anatomical local curl axis (flexion toward palm).
 */
export function applyHandState(fig, targetSide, fingerCurls, spreadPct) {
  if (!fig) return;
  const sides = targetSide === 'both' ? ['l', 'r'] : [targetSide === 'left' ? 'l' : 'r'];
  const fingerNames = ['thumb', 'index', 'middle', 'ring', 'pinky'];
  const spreadOffsets = [0.28, 0.14, 0.0, -0.13, -0.26];

  for (const s of sides) {
    const sign = s === 'l' ? 1 : -1;
    fingerNames.forEach((fname, fIdx) => {
      const curlNorm = Math.max(0, Math.min(1, fingerCurls[fIdx] / 100));
      const spreadRad = THREE.MathUtils.degToRad((spreadPct / 100) * 28 * spreadOffsets[fIdx] * sign);

      for (let seg = 1; seg <= 3; seg++) {
        const bname = `${fname}_0${seg}_${s}`;
        const bone = fig.bones[bname];
        const restQ = fig.restQuats[bname];
        if (!bone || !restQ) continue;

        const segWeight = fname === 'thumb' ? (seg === 1 ? 0.42 : 0.65) : (seg === 1 ? 0.95 : seg === 2 ? 1.1 : 0.8);
        const curlAngle = curlNorm * 1.18 * segWeight;

        // In MPFB2 hand rest pose (palm down/inward), curling toward palm is negative local X for fingers,
        // and thumb opposes inward along local Z + X.
        let localDelta;
        if (fname === 'thumb') {
          localDelta = new THREE.Euler(
            curlAngle * 0.45,
            0,
            sign * -curlAngle * 0.65 + (seg === 1 ? spreadRad * 1.4 : 0),
            'XYZ'
          );
        } else {
          localDelta = new THREE.Euler(
            -curlAngle,
            seg === 1 ? spreadRad : 0,
            0,
            'XYZ'
          );
        }
        bone.quaternion.copy(restQ).multiply(new THREE.Quaternion().setFromEuler(localDelta)).normalize();
      }
    });
  }
  fig.rootGroup.updateMatrixWorld(true);
}
