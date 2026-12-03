import * as THREE from 'three';
import { composeSwingTwistY, getLimitForBone } from './joints.js';

export const POSE_CATEGORIES = [
  { id: 'all', name: '全部' },
  { id: 'standing', name: '站姿' },
  { id: 'sitting', name: '坐蹲' },
  { id: 'lying', name: '卧躺' },
  { id: 'everyday', name: '日常' },
  { id: 'locomotion', name: '运动' },
  { id: 'action', name: '格斗' },
  { id: 'aerial', name: '腾空' },
];

const FINGER_BONE_RE = /^(thumb|index|middle|ring|pinky)_0[123]_[lr]$/;

/**
 * Biomechanical pose presets using bone-local [flexionX, twistY, swingZ] degrees
 * aligned to the calibrated 59-bone anatomical rig (eliminating gimbal/axis coupling).
 *
 * Sign reminders from rest A-pose:
 * - Spine/Neck/Head: +X bows forward, -X arches back; +Y turns left; +Z tilts right
 * - Upperarm: +X swings forward, -X swings back; +Z lifts left arm up (-Z lifts right arm up)
 * - Lowerarm (1-DOF hinge, ~42 deg rest bend): +X flexes forearm onto bicep, -38 deg straightens arm
 * - Lowerarm_twist: +Y pronates/supinates forearm cleanly without wrist pinching
 * - Thigh: -X raises thigh forward, +X extends leg backward; -Z abducts left leg outward (+Z abducts right leg outward)
 * - Calf (1-DOF hinge): +X bends knee backward toward -Z
 * - Foot: +X points toes down (plantarflexion), -X lifts toes up (dorsiflexion)
 */
export const POSE_PRESETS = [
  {
    id: 'a_pose',
    category: 'standing',
    name: '标准 A-Pose',
    sub: '默认对称参考站姿',
    pelvisY: 0,
    bones: {},
  },
  {
    id: 't_pose',
    category: 'standing',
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
    category: 'standing',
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
    id: 'casual_stand',
    category: 'standing',
    name: '休闲自然站',
    sub: '微歪头 · 单手插袋感',
    pelvisY: 0,
    bones: {
      pelvis: [0, 8, 4],
      spine_01: [2, -4, -2],
      spine_02: [2, -4, -2],
      spine_03: [0, -6, -2],
      neck_01: [3, 6, 4],
      head: [4, 10, 5],
      thigh_l: [6, 4, -4],
      calf_l: [12, 0, 0],
      foot_l: [-10, 0, 0],
      thigh_r: [-4, -5, 4],
      calf_r: [4, 0, 0],
      upperarm_l: [8, 12, -6],
      lowerarm_l: [28, 0, 0],
      upperarm_r: [-10, -8, 12],
      lowerarm_r: [8, 0, 0],
    },
  },
  {
    id: 'fashion_s',
    category: 'standing',
    name: 'S 曲线时尚',
    sub: '模特单手叉腰跨步',
    pelvisY: 0,
    bones: {
      pelvis: [-4, -14, -9],
      spine_01: [-2, 6, 5],
      spine_02: [-2, 6, 5],
      spine_03: [-4, 10, 4],
      neck_01: [4, -10, -4],
      head: [6, -14, -4],
      thigh_l: [-14, 10, -6],
      calf_l: [8, 0, 0],
      thigh_r: [12, -12, 8],
      calf_r: [28, 0, 0],
      foot_r: [18, 0, 0],
      upperarm_l: [10, 22, 16],
      lowerarm_l: [58, 0, 0],
      lowerarm_twist_l: [0, -30, 0],
      hand_l: [-18, 0, 0],
      upperarm_r: [-8, -10, 8],
      lowerarm_r: [-16, 0, 0],
    },
  },
  {
    id: 'hero_hips',
    category: 'standing',
    name: '英雄叉腰',
    sub: '挺胸叉腰自信立姿',
    pelvisY: 0,
    bones: {
      pelvis: [-4, 0, 0],
      spine_01: [-4, 0, 0],
      spine_02: [-4, 0, 0],
      spine_03: [-6, 0, 0],
      head: [5, 8, 0],
      thigh_l: [0, -6, -8],
      thigh_r: [0, 6, 8],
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
    id: 'arms_crossed',
    category: 'everyday',
    name: '抱臂胸前',
    sub: '双臂交叉稳重站姿',
    pelvisY: 0,
    bones: {
      pelvis: [0, -6, 0],
      spine_01: [-2, 4, 0],
      spine_03: [-3, 6, 0],
      head: [4, -10, 0],
      thigh_l: [0, 5, 5],
      thigh_r: [0, -5, -5],
      upperarm_l: [36, -34, -18],
      lowerarm_l: [72, 0, 0],
      lowerarm_twist_l: [0, 42, 0],
      upperarm_r: [42, 34, 18],
      lowerarm_r: [74, 0, 0],
      lowerarm_twist_r: [0, -42, 0],
    },
  },
  {
    id: 'wall_lean',
    category: 'everyday',
    name: '倚靠支柱',
    sub: '侧肩轻靠 · 交叉踝',
    pelvisY: 0,
    bones: {
      pelvis: [-6, 12, -6],
      spine_01: [4, -4, 4],
      spine_02: [4, -4, 4],
      spine_03: [3, -6, 5],
      head: [6, -12, -4],
      thigh_l: [-12, 4, 2],
      calf_l: [16, 0, 0],
      thigh_r: [-24, -18, 12],
      calf_r: [48, 0, 0],
      foot_r: [24, 0, 0],
      upperarm_l: [-6, 10, -8],
      lowerarm_l: [22, 0, 0],
      upperarm_r: [14, -16, -24],
      lowerarm_r: [48, 0, 0],
    },
  },
  {
    id: 'seated',
    category: 'sitting',
    name: '自然坐姿',
    sub: '方箱/高凳坐姿结构',
    pelvisY: 0,
    bones: {
      pelvis: [-6, 0, 0],
      spine_01: [6, 0, 0],
      spine_02: [4, 0, 0],
      spine_03: [4, 0, 0],
      head: [5, -8, 0],
      thigh_l: [-86, -6, -8],
      calf_l: [86, 0, 0],
      thigh_r: [-84, 6, 8],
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
    id: 'chair_relax',
    category: 'sitting',
    name: '休闲搭膝坐',
    sub: '前倾搭肘 · 松弛重心',
    pelvisY: 0,
    bones: {
      pelvis: [-8, 10, 0],
      spine_01: [12, -4, 0],
      spine_02: [10, -4, 0],
      spine_03: [8, -4, 0],
      neck_01: [-8, 4, 0],
      head: [-10, 6, 0],
      thigh_l: [-88, -10, -14],
      calf_l: [92, 0, 0],
      thigh_r: [-86, 12, 16],
      calf_r: [88, 0, 0],
      upperarm_l: [48, -14, -10],
      lowerarm_l: [42, 0, 0],
      upperarm_r: [46, 14, 10],
      lowerarm_r: [46, 0, 0],
    },
  },
  {
    id: 'thinker',
    category: 'sitting',
    name: '托腮沉思',
    sub: '罗丹式前倾支肘构图',
    pelvisY: 0,
    bones: {
      pelvis: [-6, 0, 0],
      spine_01: [16, 4, 0],
      spine_02: [14, 4, 0],
      spine_03: [12, 4, 0],
      neck_01: [8, -6, 0],
      head: [14, -8, 4],
      thigh_l: [-88, -8, -10],
      calf_l: [94, 0, 0],
      thigh_r: [-90, 8, 10],
      calf_r: [96, 0, 0],
      upperarm_r: [68, -12, 6],
      lowerarm_r: [88, 0, 0],
      lowerarm_twist_r: [0, -35, 0],
      hand_r: [-18, 0, 0],
      upperarm_l: [36, 12, -12],
      lowerarm_l: [32, 0, 0],
    },
  },
  {
    id: 'cross_legged',
    category: 'sitting',
    name: '盘腿静坐',
    sub: '盘膝席地 · 骨盆稳定',
    pelvisY: 0,
    bones: {
      // pelvis rolled back onto the sit bones; thighs (joint coordinates, hipJCSFromST) flexed ~88,
      // abducted ~44, externally rotated ~80 with the knees a little above the hips, so the shins slope
      // down across each other and the feet rest on their outer edges
      // (tools/probes/cross_legged.js abd=45 elev=-10 knee=140 cross=0.35 tilt=-14 foot=-30,0,0).
      // Arms stay at rest: the hands then fall onto the knees.
      pelvis: [-14, 0, 0],
      spine_01: [10, 0, 0],
      spine_02: [6, 0, 0],
      spine_03: [4, 0, 0],
      head: [6, 0, 0],
      thigh_l: [-63, -123, -62],
      calf_l: [137, 0, 0],
      foot_l: [-30, 0, 0],
      thigh_r: [-62, 120, 61],
      calf_r: [134, 0, 0],
      foot_r: [-30, 0, 0],
      lowerarm_l: [10, 0, 0],
      lowerarm_r: [10, 0, 0],
    },
  },
  {
    id: 'kneel',
    category: 'sitting',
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
    id: 'crouch_low',
    category: 'sitting',
    name: '低姿潜伏蹲',
    sub: '深蹲蓄力压缩动态',
    pelvisY: 0,
    bones: {
      pelvis: [24, -10, 0],
      spine_01: [16, 4, 0],
      spine_02: [14, 4, 0],
      spine_03: [12, 4, 0],
      neck_01: [-18, -6, 0],
      head: [-22, -6, 0],
      thigh_l: [-108, -14, -18],
      calf_l: [128, 0, 0],
      foot_l: [-28, 0, 0],
      thigh_r: [-102, 14, 18],
      calf_r: [122, 0, 0],
      foot_r: [-22, 0, 0],
      upperarm_l: [42, 10, 14],
      lowerarm_l: [58, 0, 0],
      upperarm_r: [-22, -10, -16],
      lowerarm_r: [44, 0, 0],
    },
  },
  {
    id: 'reach_high',
    category: 'everyday',
    name: '仰头高举伸手',
    sub: '锁骨联动 · 伸展纵深',
    pelvisY: 0,
    bones: {
      pelvis: [-4, -10, -3],
      spine_01: [-4, 6, 3],
      spine_02: [-6, 6, 3],
      spine_03: [-8, 8, 4],
      neck_01: [-16, -6, 0],
      head: [-22, -6, 0],
      thigh_l: [-8, 4, 3],
      calf_l: [6, 0, 0],
      foot_l: [22, 0, 0],
      thigh_r: [10, -4, -3],
      calf_r: [18, 0, 0],
      foot_r: [28, 0, 0],
      clavicle_r: [0, 0, -24],
      upperarm_r: [122, -18, -32],
      lowerarm_r: [-28, 0, 0],
      upperarm_l: [-14, 8, -8],
      lowerarm_l: [12, 0, 0],
    },
  },
  {
    id: 'twist_lookback',
    category: 'everyday',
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
  {
    id: 'walk_stride',
    category: 'locomotion',
    name: '自然大步迈行',
    sub: '肩胯反扭行走周期',
    pelvisY: 0,
    bones: {
      pelvis: [4, -12, 0],
      spine_01: [2, 8, 0],
      spine_02: [2, 8, 0],
      spine_03: [2, 8, 0],
      neck_01: [-2, -6, 0],
      head: [-2, -8, 0],
      thigh_l: [-32, 0, 2],
      calf_l: [16, 0, 0],
      foot_l: [-8, 0, 0],
      thigh_r: [24, 0, -2],
      calf_r: [26, 0, 0],
      foot_r: [22, 0, 0],
      upperarm_r: [26, -8, 6],
      lowerarm_r: [18, 0, 0],
      upperarm_l: [-22, 8, -6],
      lowerarm_l: [12, 0, 0],
    },
  },
  {
    id: 'sprint',
    category: 'locomotion',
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
      upperarm_r: [48, -12, 10],
      lowerarm_r: [52, 0, 0],
      lowerarm_twist_r: [0, 22, 0],
      hand_r: [8, 0, 0],
      upperarm_l: [-42, 12, -10],
      lowerarm_l: [45, 0, 0],
      lowerarm_twist_l: [0, -18, 0],
      hand_l: [6, 0, 0],
    },
  },
  {
    id: 'combat_guard',
    category: 'action',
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
    id: 'sword_slash',
    category: 'action',
    name: '斜劈挥剑',
    sub: '弓步前压 · 适配长剑道具',
    pelvisY: 0,
    bones: {
      pelvis: [14, 24, 0],
      spine_01: [10, -14, 4],
      spine_02: [8, -14, 4],
      spine_03: [8, -18, 4],
      neck_01: [-10, 12, 0],
      head: [-12, 18, 0],
      thigh_l: [-64, 12, 12],
      calf_l: [68, 0, 0],
      foot_l: [-14, 0, 0],
      thigh_r: [32, -16, -10],
      calf_r: [22, 0, 0],
      foot_r: [12, 0, 0],
      clavicle_r: [0, 0, -14],
      upperarm_r: [68, -16, -64],
      lowerarm_r: [-16, 0, 0],
      lowerarm_twist_r: [0, -28, 0],
      hand_r: [24, 0, -16],
      upperarm_l: [-28, 12, 18],
      lowerarm_l: [28, 0, 0],
    },
  },
  {
    id: 'archery_draw',
    category: 'action',
    name: '开弓瞄准',
    sub: '双肩水平拉扯张力',
    pelvisY: 0,
    bones: {
      pelvis: [0, 42, 0],
      spine_01: [0, 8, 0],
      spine_02: [0, 8, 0],
      spine_03: [0, 12, 0],
      neck_01: [0, -28, 0],
      head: [2, -36, 0],
      thigh_l: [-14, -10, -12],
      calf_l: [18, 0, 0],
      thigh_r: [12, 10, 12],
      calf_r: [16, 0, 0],
      clavicle_l: [0, 0, 12],
      upperarm_l: [12, 0, 44],
      lowerarm_l: [-34, 0, 0],
      clavicle_r: [0, 0, -10],
      upperarm_r: [18, -32, -46],
      lowerarm_r: [78, 0, 0],
      lowerarm_twist_r: [0, -45, 0],
    },
  },
  {
    id: 'hero_landing',
    category: 'action',
    name: '砸地俯冲姿',
    sub: '单拳撑地 · 强透视张力',
    pelvisY: 0,
    bones: {
      pelvis: [22, 18, 0],
      spine_01: [18, -10, 0],
      spine_02: [16, -10, 0],
      spine_03: [14, -12, 0],
      neck_01: [-22, 10, 0],
      head: [-26, 14, 0],
      thigh_l: [-100, -12, -16],
      calf_l: [108, 0, 0],
      foot_l: [-12, 0, 0],
      thigh_r: [16, 10, 12],
      calf_r: [96, 0, 0],
      foot_r: [32, 0, 0],
      upperarm_r: [78, 12, -8],
      lowerarm_r: [-30, 0, 0],
      hand_r: [-52, 0, 0],
      upperarm_l: [-42, 16, 46],
      lowerarm_l: [36, 0, 0],
    },
  },
  {
    id: 'jump_air',
    category: 'aerial',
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
    id: 'high_kick',
    category: 'aerial',
    name: '凌空侧踢',
    sub: '高抬腿踢击大动态',
    pelvisY: 0.12,
    bones: {
      pelvis: [-12, 26, -24],
      spine_01: [-4, -10, 12],
      spine_02: [-4, -10, 10],
      spine_03: [-4, -14, 10],
      neck_01: [4, 12, -6],
      head: [6, 18, -8],
      thigh_r: [-82, 16, 48],
      calf_r: [6, 0, 0],
      foot_r: [26, 0, 0],
      thigh_l: [-14, -10, -10],
      calf_l: [32, 0, 0],
      foot_l: [-12, 0, 0],
      upperarm_l: [42, 16, 22],
      lowerarm_l: [64, 0, 0],
      upperarm_r: [-24, -12, -32],
      lowerarm_r: [48, 0, 0],
    },
  },
  // === Standing (+2) ===
  {
    id: 'hands_pockets',
    category: 'standing',
    name: '双手插兜站',
    pelvisY: 0,
    thumbHand: 'relaxed',
    bones: {
      pelvis: [3, -6, -3],
      spine_01: [-2, 3, 2],
      spine_02: [-1, 3, 2],
      spine_03: [2, 2, 1],
      neck_01: [4, -4, 0],
      head: [5, -6, -2],
      thigh_l: [-4, -4, -5],
      calf_l: [4, 0, 0],
      thigh_r: [8, 6, 7],
      calf_r: [14, 0, 0],
      upperarm_l: [-10, 14, -16],
      lowerarm_l: [46, 0, 0],
      lowerarm_twist_l: [0, -35, 0],
      upperarm_r: [-10, -14, 16],
      lowerarm_r: [46, 0, 0],
      lowerarm_twist_r: [0, 35, 0],
    },
  },
  {
    id: 'shy_stand',
    category: 'standing',
    name: '内敛微侧站',
    pelvisY: 0,
    thumbHand: 'grace',
    bones: {
      pelvis: [0, 14, 4],
      spine_01: [2, -6, -3],
      spine_02: [3, -6, -2],
      spine_03: [3, -4, -2],
      neck_01: [6, 8, 5],
      head: [8, 12, 6],
      thigh_l: [-8, 16, -2],
      calf_l: [10, 0, 0],
      thigh_r: [-14, -18, 6],
      calf_r: [22, 0, 0],
      foot_r: [12, 0, 0],
      upperarm_l: [16, -12, -22],
      lowerarm_l: [42, 0, 0],
      upperarm_r: [18, 14, 22],
      lowerarm_r: [48, 0, 0],
    },
  },
  // === Sitting (+2) ===
  {
    id: 'ledge_sit',
    category: 'sitting',
    name: '高台垂腿坐',
    pelvisY: 0,
    thumbHand: 'press_flat',
    bones: {
      pelvis: [-8, 0, 0],
      spine_01: [6, 4, 0],
      spine_02: [6, 4, 0],
      spine_03: [4, 6, 0],
      head: [6, -10, 3],
      thigh_l: [-84, -4, -6],
      calf_l: [86, 0, 0],
      foot_l: [16, 0, 0],
      thigh_r: [-80, 6, 8],
      calf_r: [74, 0, 0],
      foot_r: [24, 0, 0],
      upperarm_l: [-12, 10, 12],
      lowerarm_l: [-24, 0, 0],
      hand_l: [-48, 0, 0],
      upperarm_r: [-10, -12, -14],
      lowerarm_r: [-22, 0, 0],
      hand_r: [-48, 0, 0],
    },
  },
  {
    id: 'hug_knees',
    category: 'sitting',
    name: '抱膝团坐',
    pelvisY: 0,
    thumbHand: 'relaxed',
    bones: {
      pelvis: [-14, 0, 0],
      spine_01: [18, 0, 0],
      spine_02: [16, 0, 0],
      spine_03: [14, 0, 0],
      neck_01: [12, 0, 0],
      head: [18, -6, 0],
      thigh_l: [-112, -10, -8],
      calf_l: [128, 0, 0],
      foot_l: [-18, 0, 0],
      thigh_r: [-112, 10, 8],
      calf_r: [128, 0, 0],
      foot_r: [-18, 0, 0],
      upperarm_l: [62, -24, -14],
      lowerarm_l: [72, 0, 0],
      upperarm_r: [62, 24, 14],
      lowerarm_r: [72, 0, 0],
    },
  },
  // === Lying / Reclining (+6) ===
  {
    id: 'supine_rest',
    category: 'lying',
    name: '仰卧枕臂躺',
    pelvisY: 0,
    thumbHand: 'relaxed',
    bones: {
      pelvis: [-86, 0, 0],
      spine_01: [-2, 0, 0],
      spine_02: [-2, 0, 0],
      spine_03: [-2, 0, 0],
      neck_01: [8, 12, 0],
      head: [10, 16, -4],
      thigh_l: [-48, -14, -12],
      calf_l: [92, 0, 0],
      foot_l: [-10, 0, 0],
      thigh_r: [-8, 8, 8],
      calf_r: [12, 0, 0],
      foot_r: [24, 0, 0],
      clavicle_l: [0, 0, 18],
      upperarm_l: [72, 24, 88],
      lowerarm_l: [86, 0, 0],
      lowerarm_twist_l: [0, 35, 0],
      upperarm_r: [4, -10, -18],
      lowerarm_r: [-14, 0, 0],
    },
  },
  {
    id: 'side_sleep',
    category: 'lying',
    name: '侧卧蜷睡姿',
    pelvisY: 0,
    thumbHand: 'relaxed',
    bones: {
      pelvis: [6, 16, 84],
      spine_01: [10, -4, -6],
      spine_02: [10, -4, -6],
      spine_03: [8, -4, -6],
      neck_01: [6, 6, -12],
      head: [8, 8, -10],
      thigh_l: [-58, -12, 10],
      calf_l: [88, 0, 0],
      foot_l: [18, 0, 0],
      thigh_r: [-44, 8, -6],
      calf_r: [68, 0, 0],
      foot_r: [22, 0, 0],
      upperarm_r: [56, 22, -16],
      lowerarm_r: [84, 0, 0],
      upperarm_l: [44, -22, -24],
      lowerarm_l: [72, 0, 0],
    },
  },
  {
    id: 'lounge_elbow',
    category: 'lying',
    name: '单肘斜倚躺',
    pelvisY: 0,
    thumbHand: 'grace',
    bones: {
      pelvis: [-54, 18, 22],
      spine_01: [12, -8, -8],
      spine_02: [10, -8, -8],
      spine_03: [8, -10, -8],
      neck_01: [8, 12, -8],
      head: [10, 16, -6],
      thigh_l: [-38, -12, -10],
      calf_l: [76, 0, 0],
      foot_l: [-8, 0, 0],
      thigh_r: [-12, 12, 8],
      calf_r: [16, 0, 0],
      foot_r: [28, 0, 0],
      upperarm_r: [-18, -18, -32],
      lowerarm_r: [74, 0, 0],
      lowerarm_twist_r: [0, 35, 0],
      upperarm_l: [34, -14, -8],
      lowerarm_l: [22, 0, 0],
    },
  },
  {
    id: 'prone_props',
    category: 'lying',
    name: '俯卧托腮趴',
    pelvisY: 0,
    thumbHand: 'chin_rest',
    bones: {
      pelvis: [84, 0, 0],
      spine_01: [-18, 0, 0],
      spine_02: [-18, 0, 0],
      spine_03: [-16, 0, 0],
      neck_01: [-16, 0, 0],
      head: [-14, -8, 0],
      thigh_l: [4, -4, -6],
      calf_l: [56, 0, 0],
      foot_l: [24, 0, 0],
      thigh_r: [6, 4, 6],
      calf_r: [78, 0, 0],
      foot_r: [26, 0, 0],
      upperarm_l: [66, -12, -8],
      lowerarm_l: [92, 0, 0],
      upperarm_r: [68, 12, 8],
      lowerarm_r: [96, 0, 0],
    },
  },
  {
    id: 'fallen_sit',
    category: 'lying',
    name: '跌坐后撑地',
    pelvisY: 0,
    thumbHand: 'press_flat',
    bones: {
      pelvis: [-36, 16, 4],
      spine_01: [-6, -8, 0],
      spine_02: [-4, -8, 0],
      spine_03: [4, -10, 0],
      neck_01: [12, 10, 0],
      head: [14, 14, -4],
      thigh_l: [-54, -18, -22],
      calf_l: [72, 0, 0],
      foot_l: [10, 0, 0],
      thigh_r: [-38, 12, 16],
      calf_r: [44, 0, 0],
      foot_r: [18, 0, 0],
      upperarm_l: [-38, 16, 22],
      lowerarm_l: [-28, 0, 0],
      hand_l: [-48, 0, 0],
      upperarm_r: [-36, -16, -24],
      lowerarm_r: [-28, 0, 0],
      hand_r: [-48, 0, 0],
    },
  },
  {
    id: 'sofa_slouch',
    category: 'lying',
    name: '葛优瘫后仰',
    pelvisY: 0,
    thumbHand: 'relaxed',
    bones: {
      pelvis: [-32, 0, 0],
      spine_01: [12, 0, 0],
      spine_02: [12, 0, 0],
      spine_03: [10, 0, 0],
      neck_01: [14, -6, 0],
      head: [12, -8, 4],
      thigh_l: [-64, -14, -16],
      calf_l: [66, 0, 0],
      foot_l: [14, 0, 0],
      thigh_r: [-58, 14, 18],
      calf_r: [56, 0, 0],
      foot_r: [18, 0, 0],
      upperarm_l: [14, 14, 24],
      lowerarm_l: [28, 0, 0],
      upperarm_r: [16, -14, -26],
      lowerarm_r: [32, 0, 0],
    },
  },
  // === Everyday (+4) ===
  {
    id: 'phone_check',
    category: 'everyday',
    name: '低头看手机',
    pelvisY: 0,
    thumbHand: 'hold_phone',
    bones: {
      pelvis: [0, 8, -3],
      spine_01: [4, -4, 2],
      spine_02: [4, -4, 2],
      spine_03: [4, 0, 0],
      neck_01: [18, 0, 0],
      head: [22, -4, 0],
      thigh_l: [-4, -4, -4],
      calf_l: [6, 0, 0],
      thigh_r: [6, 6, 5],
      calf_r: [12, 0, 0],
      upperarm_r: [42, -16, -10],
      lowerarm_r: [68, 0, 0],
      lowerarm_twist_r: [0, -38, 0],
      upperarm_l: [30, 22, -8],
      lowerarm_l: [58, 0, 0],
      lowerarm_twist_l: [0, 28, 0],
    },
  },
  {
    id: 'drink_toast',
    category: 'everyday',
    name: '举杯畅饮',
    pelvisY: 0,
    thumbHand: 'grip',
    bones: {
      pelvis: [-4, -10, -4],
      spine_01: [-2, 6, 3],
      spine_02: [-2, 6, 3],
      spine_03: [-4, 6, 3],
      neck_01: [-8, -8, 0],
      head: [-10, -10, 4],
      thigh_l: [-6, -6, -5],
      calf_l: [6, 0, 0],
      thigh_r: [8, 8, 6],
      calf_r: [14, 0, 0],
      upperarm_r: [64, -18, -18],
      lowerarm_r: [76, 0, 0],
      lowerarm_twist_r: [0, -25, 0],
      upperarm_l: [-10, 10, -10],
      lowerarm_l: [22, 0, 0],
    },
  },
  {
    id: 'play_guitar',
    category: 'everyday',
    name: '怀抱弹吉他',
    pelvisY: 0,
    thumbHand: 'grip',
    bones: {
      pelvis: [2, 16, 0],
      spine_01: [6, -8, 3],
      spine_02: [4, -8, 3],
      spine_03: [4, -10, 4],
      neck_01: [8, 12, 6],
      head: [10, 14, 6],
      thigh_l: [-12, -10, -8],
      calf_l: [16, 0, 0],
      thigh_r: [8, 10, 10],
      calf_r: [12, 0, 0],
      upperarm_l: [38, -28, 16],
      lowerarm_l: [68, 0, 0],
      lowerarm_twist_l: [0, 55, 0],
      upperarm_r: [28, 22, -12],
      lowerarm_r: [64, 0, 0],
      lowerarm_twist_r: [0, -35, 0],
    },
  },
  {
    id: 'read_standing',
    category: 'everyday',
    name: '捧书阅读',
    pelvisY: 0,
    thumbHand: 'hold_phone',
    bones: {
      pelvis: [0, -6, 3],
      spine_01: [4, 4, -2],
      spine_02: [4, 4, -2],
      spine_03: [6, 2, -2],
      neck_01: [16, 0, 0],
      head: [20, 4, 0],
      thigh_l: [-4, -4, -4],
      calf_l: [4, 0, 0],
      thigh_r: [4, 4, 4],
      calf_r: [8, 0, 0],
      upperarm_l: [36, -16, -6],
      lowerarm_l: [62, 0, 0],
      lowerarm_twist_l: [0, 48, 0],
      upperarm_r: [36, 16, 6],
      lowerarm_r: [62, 0, 0],
      lowerarm_twist_r: [0, -48, 0],
    },
  },
  // === Locomotion / Sports (+4) ===
  {
    id: 'basketball_shot',
    category: 'locomotion',
    name: '跃起投篮',
    pelvisY: 0.24,
    thumbHand: 'open',
    bones: {
      pelvis: [-8, 14, 0],
      spine_01: [-6, -6, 0],
      spine_02: [-6, -6, 0],
      spine_03: [-6, -8, 0],
      neck_01: [-14, 6, 0],
      head: [-18, 10, 0],
      thigh_l: [-42, -6, -6],
      calf_l: [68, 0, 0],
      foot_l: [28, 0, 0],
      thigh_r: [-16, 6, 6],
      calf_r: [34, 0, 0],
      foot_r: [32, 0, 0],
      clavicle_r: [0, 0, -18],
      upperarm_r: [108, -14, -24],
      lowerarm_r: [46, 0, 0],
      hand_r: [-42, 0, 0],
      clavicle_l: [0, 0, 14],
      upperarm_l: [92, 22, 16],
      lowerarm_l: [52, 0, 0],
    },
  },
  {
    id: 'soccer_kick',
    category: 'locomotion',
    name: '大力抽射',
    pelvisY: 0,
    thumbHand: 'fist',
    bones: {
      pelvis: [-10, 26, 14],
      spine_01: [4, -12, -8],
      spine_02: [4, -12, -8],
      spine_03: [4, -14, -8],
      neck_01: [6, 10, 4],
      head: [8, 16, 4],
      thigh_l: [-22, -6, -8],
      calf_l: [28, 0, 0],
      foot_l: [-8, 0, 0],
      thigh_r: [36, 12, 18],
      calf_r: [84, 0, 0],
      foot_r: [30, 0, 0],
      upperarm_l: [28, 14, 34],
      lowerarm_l: [36, 0, 0],
      upperarm_r: [-32, -12, -32],
      lowerarm_r: [24, 0, 0],
    },
  },
  {
    id: 'baseball_swing',
    category: 'locomotion',
    name: '转胯挥棒',
    pelvisY: 0,
    thumbHand: 'hold_sword',
    bones: {
      pelvis: [10, 36, 0],
      spine_01: [8, 12, 4],
      spine_02: [8, 14, 4],
      spine_03: [8, 16, 4],
      neck_01: [-10, -28, 0],
      head: [-12, -34, 0],
      thigh_l: [-34, -12, -18],
      calf_l: [38, 0, 0],
      foot_l: [-10, 0, 0],
      thigh_r: [-18, 14, 18],
      calf_r: [32, 0, 0],
      foot_r: [12, 0, 0],
      clavicle_r: [0, 0, -14],
      upperarm_r: [56, -24, -44],
      lowerarm_r: [52, 0, 0],
      clavicle_l: [0, 0, 12],
      upperarm_l: [66, 18, -14],
      lowerarm_l: [36, 0, 0],
    },
  },
  {
    id: 'ballet_arabesque',
    category: 'locomotion',
    name: '芭蕾燕式',
    pelvisY: 0,
    thumbHand: 'grace',
    bones: {
      pelvis: [26, -10, 0],
      spine_01: [-12, 4, 0],
      spine_02: [-12, 4, 0],
      spine_03: [-14, 6, 0],
      neck_01: [-10, 0, 0],
      head: [-12, 6, 0],
      thigh_l: [-22, -8, -4],
      calf_l: [4, 0, 0],
      foot_l: [22, 0, 0],
      thigh_r: [34, 14, 8],
      calf_r: [6, 0, 0],
      foot_r: [36, 0, 0],
      clavicle_r: [0, 0, -14],
      upperarm_r: [86, -12, -18],
      lowerarm_r: [-20, 0, 0],
      upperarm_l: [-24, 14, 48],
      lowerarm_l: [-16, 0, 0],
    },
  },
  // === Action / Combat (+3) ===
  {
    id: 'pistol_aim',
    category: 'action',
    name: '据枪瞄准',
    pelvisY: 0,
    thumbHand: 'trigger_gun',
    bones: {
      pelvis: [6, 32, 0],
      spine_01: [4, -12, 0],
      spine_02: [4, -12, 0],
      spine_03: [4, -12, 0],
      neck_01: [-6, 16, 0],
      head: [-6, 22, 0],
      thigh_l: [-28, -10, -14],
      calf_l: [34, 0, 0],
      thigh_r: [16, 10, 14],
      calf_r: [24, 0, 0],
      upperarm_r: [74, -12, -10],
      lowerarm_r: [-32, 0, 0],
      upperarm_l: [66, 28, -22],
      lowerarm_l: [28, 0, 0],
    },
  },
  {
    id: 'boxing_jab',
    category: 'action',
    name: '刺拳突进',
    pelvisY: 0,
    thumbHand: 'fist',
    bones: {
      pelvis: [12, 34, 0],
      spine_01: [8, 10, 0],
      spine_02: [6, 12, 0],
      spine_03: [8, 16, 0],
      neck_01: [-10, -24, 0],
      head: [-12, -32, 0],
      thigh_l: [-48, -12, -14],
      calf_l: [54, 0, 0],
      foot_l: [-10, 0, 0],
      thigh_r: [26, 12, 14],
      calf_r: [28, 0, 0],
      foot_r: [16, 0, 0],
      upperarm_l: [86, -18, 14],
      lowerarm_l: [-32, 0, 0],
      lowerarm_twist_l: [0, 62, 0],
      upperarm_r: [46, -24, -18],
      lowerarm_r: [86, 0, 0],
    },
  },
  {
    id: 'katana_stance',
    category: 'action',
    name: '太刀居合架势',
    pelvisY: 0,
    thumbHand: 'hold_sword',
    bones: {
      pelvis: [12, -28, 0],
      spine_01: [10, 10, 0],
      spine_02: [8, 10, 0],
      spine_03: [8, 12, 0],
      neck_01: [-10, -10, 0],
      head: [-12, -16, 0],
      thigh_l: [-56, -14, -18],
      calf_l: [64, 0, 0],
      foot_l: [-12, 0, 0],
      thigh_r: [24, 16, 18],
      calf_r: [32, 0, 0],
      foot_r: [10, 0, 0],
      upperarm_r: [64, -18, -14],
      lowerarm_r: [56, 0, 0],
      lowerarm_twist_r: [0, -25, 0],
      upperarm_l: [54, 24, -22],
      lowerarm_l: [62, 0, 0],
    },
  },
  // === Aerial (+3) ===
  {
    id: 'zero_g_float',
    category: 'aerial',
    name: '失重漂浮',
    pelvisY: 0.34,
    thumbHand: 'grace',
    bones: {
      pelvis: [-22, -12, 12],
      spine_01: [-10, 6, -4],
      spine_02: [-10, 6, -4],
      spine_03: [-12, 8, -4],
      neck_01: [10, -8, 0],
      head: [14, -10, 4],
      thigh_l: [-44, -12, -16],
      calf_l: [64, 0, 0],
      foot_l: [28, 0, 0],
      thigh_r: [-16, 10, 14],
      calf_r: [34, 0, 0],
      foot_r: [32, 0, 0],
      clavicle_l: [0, 0, 16],
      upperarm_l: [36, -16, 56],
      lowerarm_l: [22, 0, 0],
      clavicle_r: [0, 0, -14],
      upperarm_r: [18, 18, -46],
      lowerarm_r: [34, 0, 0],
    },
  },
  {
    id: 'parkour_vault',
    category: 'aerial',
    name: '跑酷单手翻越',
    pelvisY: 0.24,
    thumbHand: 'press_flat',
    bones: {
      pelvis: [16, -24, -28],
      spine_01: [12, 8, 12],
      spine_02: [10, 8, 10],
      spine_03: [8, 10, 8],
      neck_01: [-10, 10, 0],
      head: [-12, 14, -6],
      thigh_l: [-96, -14, -18],
      calf_l: [112, 0, 0],
      foot_l: [-12, 0, 0],
      thigh_r: [-56, 18, 22],
      calf_r: [96, 0, 0],
      foot_r: [24, 0, 0],
      upperarm_r: [38, 14, -36],
      lowerarm_r: [-26, 0, 0],
      hand_r: [-44, 0, 0],
      upperarm_l: [42, -16, 48],
      lowerarm_l: [58, 0, 0],
    },
  },
  {
    id: 'dive_catch',
    category: 'aerial',
    name: '飞身扑救',
    pelvisY: 0.22,
    thumbHand: 'open',
    bones: {
      pelvis: [58, -14, -18],
      spine_01: [-14, 6, 6],
      spine_02: [-14, 6, 6],
      spine_03: [-16, 8, 6],
      neck_01: [-18, -6, 0],
      head: [-22, -10, 0],
      thigh_l: [16, -8, -10],
      calf_l: [36, 0, 0],
      foot_l: [28, 0, 0],
      thigh_r: [-22, 8, 12],
      calf_r: [52, 0, 0],
      foot_r: [26, 0, 0],
      clavicle_r: [0, 0, -22],
      upperarm_r: [112, -14, -32],
      lowerarm_r: [-26, 0, 0],
      upperarm_l: [-18, 12, 26],
      lowerarm_l: [28, 0, 0],
    },
  },
];

export const HAND_PRESETS = [
  { id: 'relaxed', name: '自然放松', curl: 22, spread: 14, fingers: [14, 16, 22, 28, 34] },
  { id: 'fist', name: '握拳', curl: 92, spread: -6, fingers: [78, 94, 96, 96, 94] },
  { id: 'open', name: '五指张开', curl: 0, spread: 85, fingers: [0, 0, 0, 0, 0] },
  { id: 'point', name: '食指指向', curl: 85, spread: 10, fingers: [58, 4, 92, 94, 94] },
  { id: 'grip', name: '持握武器', curl: 68, spread: 8, fingers: [48, 65, 72, 74, 72] },
  { id: 'grace', name: '兰花微曲', curl: 30, spread: 26, fingers: [22, 10, 38, 46, 26] },
  { id: 'hold_sword', name: '紧握剑柄', curl: 88, spread: -4, fingers: [74, 90, 92, 92, 90] },
  { id: 'hold_pen', name: '三指执笔', curl: 62, spread: 6, fingers: [56, 48, 56, 84, 88] },
  { id: 'hold_phone', name: '托持书本', curl: 46, spread: 22, fingers: [28, 34, 42, 48, 52] },
  { id: 'hold_sphere', name: '抓握球体', curl: 54, spread: 48, fingers: [44, 52, 56, 56, 54] },
  { id: 'bowl', name: '捧水碗状', curl: 38, spread: -8, fingers: [26, 36, 40, 42, 42] },
  { id: 'press_flat', name: '按压平面', curl: 14, spread: 28, fingers: [24, 12, 14, 16, 18] },
  { id: 'claw', name: '张力鹰爪', curl: 60, spread: 65, fingers: [48, 62, 64, 62, 60] },
  { id: 'peace', name: '剪刀手 V', curl: 82, spread: 58, fingers: [70, 4, 6, 94, 94] },
  { id: 'pinch_ok', name: 'OK 拈指', curl: 64, spread: 32, fingers: [62, 68, 12, 16, 20] },
  { id: 'chin_rest', name: '托腮轻扶', curl: 42, spread: 12, fingers: [36, 28, 42, 66, 74] },
  { id: 'trigger_gun', name: '扣扳机指', curl: 76, spread: 8, fingers: [46, 26, 90, 94, 94] },
  { id: 'thumbs_up', name: '竖大拇指', curl: 86, spread: 18, fingers: [0, 92, 94, 94, 92] },
  { id: 'rock_horns', name: '摇滚手势', curl: 82, spread: 34, fingers: [62, 4, 92, 92, 6] },
  { id: 'call_six', name: '六六手势', curl: 84, spread: 52, fingers: [0, 92, 94, 94, 4] },
];

export const FINGER_LABELS = [
  { key: 'thumb', name: '拇指' },
  { key: 'index', name: '食指' },
  { key: 'middle', name: '中指' },
  { key: 'ring', name: '无名指' },
  { key: 'pinky', name: '小指' },
];

function _adjustedPresetBoneQuat(fig, bname, rawDegs) {
  const restQ = fig.restQuats[bname];
  if (!restQ) return null;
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
  return restQ.clone().multiply(composeSwingTwistY(tx, ty, tz)).normalize();
}

export function applyPosePreset(mannequinMgr, fig, presetId, jointCtrl = null) {
  const preset = POSE_PRESETS.find((p) => p.id === presetId);
  if (!fig || !preset) return;

  mannequinMgr.resetFigurePose(fig);
  fig.rootGroup.updateMatrixWorld(true);

  for (const [bname, rawDegs] of Object.entries(preset.bones)) {
    const bone = fig.bones[bname];
    if (!bone) continue;
    const targetQ = _adjustedPresetBoneQuat(fig, bname, rawDegs);
    if (!targetQ) continue;
    bone.quaternion.copy(targetQ);
    if (jointCtrl && jointCtrl.limitsEnabled && getLimitForBone(fig, bname)) {
      jointCtrl.clampBoneSwingTwist(fig, bname);
    }
  }

  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);

  if (preset.pelvisY && preset.pelvisY > 0.05) {
    mannequinMgr.snapFeetToGround(fig);
    fig.rootGroup.position.y += preset.pelvisY;
    fig.rootGroup.updateMatrixWorld(true);
  } else {
    mannequinMgr.snapFeetToGround(fig);
  }
}

/**
 * Blend from a captured base pose toward a target preset (blendWeight in [0, 1.2]).
 */
export function blendPosePreset(mannequinMgr, fig, presetId, blendWeight, basePoseData, jointCtrl = null) {
  const preset = POSE_PRESETS.find((p) => p.id === presetId);
  if (!fig || !preset) return;

  if (basePoseData) {
    mannequinMgr.applyFigurePose(fig, basePoseData, { ignoreRoot: true });
  }
  const w = Math.max(0, Math.min(1.2, blendWeight));
  const tmpAxis = new THREE.Vector3();

  for (const [bname, bone] of Object.entries(fig.bones)) {
    if (bname === 'Root' || FINGER_BONE_RE.test(bname)) continue;
    const restQ = fig.restQuats[bname];
    if (!restQ) continue;
    const baseQ = bone.quaternion.clone();
    const rawDegs = preset.bones[bname];
    const targetQ = rawDegs ? _adjustedPresetBoneQuat(fig, bname, rawDegs) : restQ.clone();
    if (!targetQ) continue;

    if (w <= 1.0) {
      bone.quaternion.slerpQuaternions(baseQ, targetQ, w);
    } else {
      // Gentle extrapolation above 100% up to 120%, protected by anatomical limits below
      const dq = baseQ.clone().invert().multiply(targetQ).normalize();
      if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
      const half = Math.acos(THREE.MathUtils.clamp(dq.w, -1, 1));
      const sinH = Math.sin(half);
      if (sinH > 1e-5) {
        tmpAxis.set(dq.x / sinH, dq.y / sinH, dq.z / sinH);
        const scaledQ = new THREE.Quaternion().setFromAxisAngle(tmpAxis, 2 * half * w);
        bone.quaternion.copy(baseQ).multiply(scaledQ).normalize();
      }
    }

    if (jointCtrl && jointCtrl.limitsEnabled && getLimitForBone(fig, bname)) {
      jointCtrl.clampBoneSwingTwist(fig, bname);
    }
  }

  fig._clavRhythm = undefined;
  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);

  mannequinMgr.snapFeetToGround(fig);
  if (preset.pelvisY && preset.pelvisY > 0.05) {
    fig.rootGroup.position.y += preset.pelvisY * Math.min(1.1, w);
    fig.rootGroup.updateMatrixWorld(true);
  }
}

/**
 * Apply curl (0..100) and spread (-20..100) to Left, Right, or Both hands.
 * Calibrated finger rest frames guarantee +X curls directly into the palm on both L and R hands.
 */
export function applyHandState(fig, targetSide, fingerCurls, spreadPct) {
  if (!fig) return;
  const sides = targetSide === 'both' ? ['l', 'r'] : [targetSide === 'left' || targetSide === 'l' ? 'l' : 'r'];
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

export function captureHandBaseQuats(fig, targetSide) {
  const map = {};
  if (!fig) return map;
  const sides = targetSide === 'both' ? ['l', 'r'] : [targetSide === 'left' || targetSide === 'l' ? 'l' : 'r'];
  const fingerNames = ['thumb', 'index', 'middle', 'ring', 'pinky'];
  for (const s of sides) {
    for (const fname of fingerNames) {
      for (let seg = 1; seg <= 3; seg++) {
        const bname = `${fname}_0${seg}_${s}`;
        if (fig.bones[bname]) map[bname] = fig.bones[bname].quaternion.clone();
      }
    }
  }
  return map;
}

export function blendHandState(fig, targetSide, targetFingers, targetSpread, blend01, baseBoneQuats) {
  if (!fig) return;
  const t = Math.max(0, Math.min(1, blend01));
  applyHandState(fig, targetSide, targetFingers, targetSpread);
  if (!baseBoneQuats || t >= 0.999) return;
  for (const [bname, baseQ] of Object.entries(baseBoneQuats)) {
    const bone = fig.bones[bname];
    if (!bone) continue;
    const targetQ = bone.quaternion.clone();
    bone.quaternion.slerpQuaternions(baseQ, targetQ, t);
  }
  fig.rootGroup.updateMatrixWorld(true);
}
