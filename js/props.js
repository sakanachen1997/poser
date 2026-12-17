import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const PROP_COLORS = {
  plaster: { label: '素描石膏', color: 0xdce4f3, roughness: 0.74, metalness: 0.05 },
  charcoal: { label: '深炭灰', color: 0x3b404c, roughness: 0.64, metalness: 0.12 },
  wood: { label: '暖木色', color: 0x9c7a5b, roughness: 0.78, metalness: 0.04 },
  metal: { label: '金属银', color: 0xb8c2d0, roughness: 0.34, metalness: 0.68 },
};

export const PROP_GROUPS = [
  { id: 'all', name: '全部' },
  { id: 'furniture', name: '家具' },
  { id: 'geometry', name: '几何体' },
  { id: 'weapon', name: '武器' },
  { id: 'everyday', name: '日常' },
];

/**
 * Normalize geometry before merging: ensure non-indexed and consistent attributes (position, normal, uv).
 */
function _prepGeo(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const n = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      g.deleteAttribute(key);
    }
  }
  return g;
}

function _buildMerged(parts) {
  const prepped = parts.map((p) => {
    const g = p.geo.clone();
    if (p.rx) g.rotateX(p.rx);
    if (p.ry) g.rotateY(p.ry);
    if (p.sx || p.sy || p.sz) g.scale(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1);
    if (p.rz) g.rotateZ(p.rz);
    if (p.tx || p.ty || p.tz) g.translate(p.tx ?? 0, p.ty ?? 0, p.tz ?? 0);
    return _prepGeo(g);
  });
  const merged = mergeGeometries(prepped, false);
  for (const g of prepped) g.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/** Procedural stand-in for a GLB prop (only used if its .glb fails to load): a box of the prop's size. */
function _boxFallback(w, h, d, onFloor) {
  return _buildMerged([{ geo: new THREE.BoxGeometry(w, h, d), ty: onFloor ? h / 2 : 0 }]);
}

/** Furniture backed by a Poly Haven CC0 GLB (tools/build_polyhaven_props.py): floor-centred, front = +Z. */
function _hqScene(key, name, file, size, defaultPos, defaultColor = 'wood') {
  return {
    key,
    name,
    group: 'furniture',
    category: 'scene',
    glbFile: file,
    defaultColor,
    defaultPos,
    recommendedHand: null,
    buildGeometry: () => _boxFallback(size[0], size[1], size[2], true),
  };
}

/** Hand-held prop backed by a Poly Haven CC0 GLB; `grip` = { hand, offset, rot: { r, l } } as for the specs below. */
function _hqHand(key, name, group, file, size, defaultColor, grip) {
  return {
    key,
    name,
    group,
    category: 'hand',
    glbFile: file,
    defaultColor,
    defaultPos: [0.45, 1.0, 0.2],
    recommendedHand: grip.hand,
    handOffsetLocal: grip.offset,
    handRotDeg: grip.rot,
    buildGeometry: () => _boxFallback(size[0], size[1], size[2], false),
  };
}

// Hand bone frame (measured with ?probe=hand_axes): right hand +X = thumb (radial) side, +Y = towards the fingers,
// +Z = palm side; the left hand is mirrored (+X = little-finger side), hence the different left rotations.
// Grip conventions: SWORD = long axis (+X) across the palm, business end on the thumb side; MUG = upright prop
// (+Y) across the palm, top on the thumb side; GUN = barrel (+X) along the fingers, grip across the palm, top of
// the slide on the thumb side; BOOK = flat slab held like the sketchbook.
const GRIP_MUG = { hand: 'grip', offset: [0, 0.070, 0.042], rot: { r: [0, 0, -90], l: [0, 180, -90] } };
const GRIP_SWORD = { hand: 'hold_sword', offset: [0, 0.072, 0.026], rot: { r: [0, 0, 0], l: [0, 180, 0] } };
const GRIP_GUN = { hand: 'trigger_gun', offset: [0, 0.075, 0.032], rot: { r: [180, 0, -90], l: [0, 0, 90] } };
const GRIP_BOOK = { hand: 'hold_phone', offset: [0.02, 0.075, 0.036], rot: { r: [90, 0, 0], l: [90, 180, 0] } };
const GRIP_THICK_BOOK = { ...GRIP_BOOK, offset: [0.02, 0.075, 0.052] }; // 4 cm thick: keep the curled fingers outside

export const PROP_CATALOG = {
  // === 1. Furniture (CC0 .glb from Poly Haven / Kenney, see assets/props/LICENSE_CC0.md; procedural fallback) ===
  wooden_chair: {
    key: 'wooden_chair',
    name: '软包餐椅',
    group: 'furniture',
    category: 'scene',
    glbFile: 'hq_dining_chair.glb',
    defaultColor: 'wood',
    defaultPos: [0, 0, -0.05],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.40, 0.04, 0.40), ty: 0.45 },
        { geo: new THREE.BoxGeometry(0.036, 0.44, 0.036), tx: -0.17, ty: 0.22, tz: 0.17 },
        { geo: new THREE.BoxGeometry(0.036, 0.44, 0.036), tx: 0.17, ty: 0.22, tz: 0.17 },
        { geo: new THREE.BoxGeometry(0.036, 0.94, 0.036), tx: -0.17, ty: 0.47, tz: -0.17 },
        { geo: new THREE.BoxGeometry(0.036, 0.94, 0.036), tx: 0.17, ty: 0.47, tz: -0.17 },
        { geo: new THREE.BoxGeometry(0.38, 0.24, 0.032), ty: 0.80, tz: -0.17 },
      ]);
    },
  },
  office_chair: {
    key: 'office_chair',
    name: '办公转椅',
    group: 'furniture',
    category: 'scene',
    glbFile: 'office_chair.glb',
    defaultColor: 'charcoal',
    defaultPos: [0, 0, -0.05],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.24, 0.26, 0.04, 16), ty: 0.03 },
        { geo: new THREE.CylinderGeometry(0.03, 0.03, 0.40, 12), ty: 0.24 },
        { geo: new THREE.BoxGeometry(0.46, 0.06, 0.44), ty: 0.46 },
        { geo: new THREE.BoxGeometry(0.44, 0.42, 0.06), ty: 0.69, tz: -0.20 },
      ]);
    },
  },
  lounge_sofa: {
    key: 'lounge_sofa',
    name: '三人沙发',
    group: 'furniture',
    category: 'scene',
    glbFile: 'hq_sofa.glb',
    defaultColor: 'plaster',
    defaultPos: [0, 0, -0.10],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(1.60, 0.36, 0.68), ty: 0.18 },
        { geo: new THREE.BoxGeometry(1.60, 0.42, 0.14), ty: 0.54, tz: -0.27 },
        { geo: new THREE.BoxGeometry(0.14, 0.28, 0.68), tx: -0.73, ty: 0.46 },
        { geo: new THREE.BoxGeometry(0.14, 0.28, 0.68), tx: 0.73, ty: 0.46 },
      ]);
    },
  },
  wooden_table: {
    key: 'wooden_table',
    name: '办公书桌',
    group: 'furniture',
    category: 'scene',
    glbFile: 'hq_office_desk.glb',
    defaultColor: 'wood',
    defaultPos: [0, 0, 0.72],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(1.40, 0.05, 0.74), ty: 0.725 },
        { geo: new THREE.BoxGeometry(0.06, 0.71, 0.68), tx: -0.65, ty: 0.355 },
        { geo: new THREE.BoxGeometry(0.06, 0.71, 0.68), tx: 0.65, ty: 0.355 },
      ]);
    },
  },
  single_bed: {
    key: 'single_bed',
    name: '四柱木床',
    group: 'furniture',
    category: 'scene',
    glbFile: 'hq_bed.glb',
    defaultColor: 'plaster',
    defaultPos: [0, 0, 0],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(1.00, 0.36, 1.96), ty: 0.18 },
        { geo: new THREE.BoxGeometry(1.02, 0.68, 0.08), ty: 0.34, tz: -0.96 },
        { geo: new THREE.BoxGeometry(0.54, 0.09, 0.32), ty: 0.40, tz: -0.70 },
      ]);
    },
  },
  bookshelf: {
    key: 'bookshelf',
    name: '木质书架',
    group: 'furniture',
    category: 'scene',
    glbFile: 'hq_bookshelf.glb',
    defaultColor: 'wood',
    defaultPos: [0, 0, -0.62],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.78, 1.72, 0.03), ty: 0.86, tz: -0.22 },
        { geo: new THREE.BoxGeometry(0.04, 1.72, 0.46), tx: -0.37, ty: 0.86 },
        { geo: new THREE.BoxGeometry(0.04, 1.72, 0.46), tx: 0.37, ty: 0.86 },
        { geo: new THREE.BoxGeometry(0.74, 0.03, 0.44), ty: 0.42 },
        { geo: new THREE.BoxGeometry(0.74, 0.03, 0.44), ty: 0.86 },
        { geo: new THREE.BoxGeometry(0.74, 0.03, 0.44), ty: 1.30 },
        { geo: new THREE.BoxGeometry(0.78, 0.04, 0.48), ty: 1.70 },
      ]);
    },
  },

  // Poly Haven CC0 furniture (real-world scale)
  armchair: _hqScene('armchair', '木扶手椅', 'hq_armchair.glb', [0.82, 1.02, 0.99], [0, 0, -0.10], 'plaster'),
  rocking_chair: _hqScene('rocking_chair', '摇椅', 'hq_rocking_chair.glb', [0.71, 0.99, 0.83], [0, 0, -0.10]),
  plastic_chair: _hqScene('plastic_chair', '塑料椅', 'hq_plastic_chair.glb', [0.64, 0.88, 0.63], [0, 0, -0.05], 'plaster'),
  wooden_stool: _hqScene('wooden_stool', '木圆凳', 'hq_wooden_stool.glb', [0.43, 0.44, 0.44], [0, 0, -0.12]),
  bar_stool: _hqScene('bar_stool', '吧台高凳', 'hq_bar_stool.glb', [0.48, 0.75, 0.49], [0, 0, -0.12], 'charcoal'),
  ottoman: _hqScene('ottoman', '软墩脚凳', 'hq_ottoman.glb', [0.88, 0.62, 0.62], [0, 0, 0.45], 'plaster'),
  bench: _hqScene('bench', '靠背长椅', 'hq_bench.glb', [1.16, 0.89, 0.50], [0, 0, -0.10]),
  round_table: _hqScene('round_table', '圆木桌', 'hq_round_table.glb', [0.80, 0.75, 0.80], [0, 0, 0.62]),
  coffee_table: _hqScene('coffee_table', '矮茶几', 'hq_coffee_table.glb', [1.20, 0.39, 0.60], [0, 0, 0.55]),
  school_desk: _hqScene('school_desk', '学生课桌', 'hq_school_desk.glb', [0.71, 0.88, 0.55], [0, 0, 0.50]),
  side_table: _hqScene('side_table', '边几', 'hq_side_table.glb', [0.55, 0.55, 0.45], [0.55, 0, 0]),
  drawer_cabinet: _hqScene('drawer_cabinet', '抽屉柜', 'hq_drawer_cabinet.glb', [1.14, 1.88, 0.49], [0, 0, -0.60]),
  desk_lamp: _hqScene('desk_lamp', '摇臂台灯', 'hq_desk_lamp.glb', [0.61, 0.89, 0.20], [0.6, 0, 0], 'metal'),

  // === 2. Geometric Forms ===
  box_stool: {
    key: 'box_stool',
    name: '坐姿方箱',
    group: 'geometry',
    category: 'scene',
    defaultColor: 'plaster',
    defaultPos: [0, 0, -0.18],
    recommendedHand: null,
    buildGeometry() {
      // Main block + top trim + bottom plinth, resting cleanly at y = 0 (top = 0.42m)
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.44, 0.39, 0.42), ty: 0.195 },
        { geo: new THREE.BoxGeometry(0.46, 0.03, 0.44), ty: 0.405 },
        { geo: new THREE.BoxGeometry(0.46, 0.025, 0.44), ty: 0.0125 },
      ]);
    },
  },
  step_platform: {
    key: 'step_platform',
    name: '高低踏步台',
    group: 'geometry',
    category: 'scene',
    defaultColor: 'plaster',
    defaultPos: [0, 0, 0.22],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.66, 0.16, 0.56), ty: 0.08 },
        { geo: new THREE.BoxGeometry(0.66, 0.16, 0.28), ty: 0.24, tz: -0.14 },
      ]);
    },
  },
  pillar_pedestal: {
    key: 'pillar_pedestal',
    name: '圆柱石膏台',
    group: 'geometry',
    category: 'scene',
    defaultColor: 'plaster',
    defaultPos: [0.42, 0, 0.02],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.24, 0.25, 0.04, 28), ty: 0.02 },
        { geo: new THREE.CylinderGeometry(0.19, 0.20, 0.70, 28), ty: 0.39 },
        { geo: new THREE.CylinderGeometry(0.24, 0.22, 0.04, 28), ty: 0.76 },
      ]);
    },
  },
  plaster_sphere: {
    key: 'plaster_sphere',
    name: '石膏球体',
    group: 'geometry',
    category: 'scene',
    defaultColor: 'plaster',
    defaultPos: [-0.52, 0, 0.25],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.16, 0.18, 0.03, 24), ty: 0.015 },
        { geo: new THREE.SphereGeometry(0.20, 28, 22), ty: 0.22 },
      ]);
    },
  },
  geo_cone: {
    key: 'geo_cone',
    name: '圆锥石膏体',
    group: 'geometry',
    category: 'scene',
    defaultColor: 'plaster',
    defaultPos: [-0.56, 0, -0.15],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.22, 0.23, 0.03, 28), ty: 0.015 },
        { geo: new THREE.ConeGeometry(0.20, 0.58, 28), ty: 0.32 },
      ]);
    },
  },
  geo_wall: {
    key: 'geo_wall',
    name: '背景墙体板',
    group: 'geometry',
    category: 'scene',
    defaultColor: 'plaster',
    defaultPos: [0, 0, -0.34],
    recommendedHand: null,
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(1.16, 1.90, 0.08), ty: 0.95 },
        { geo: new THREE.BoxGeometry(1.20, 0.09, 0.11), ty: 0.045 },
      ]);
    },
  },

  // === 3. Weapons (grip centered at origin, barrel/blade along +X) ===
  longsword: {
    key: 'longsword',
    name: '双手长剑',
    group: 'weapon',
    category: 'hand',
    defaultColor: 'metal',
    defaultPos: [0.55, 0.9, 0.1],
    recommendedHand: 'hold_sword',
    handOffsetLocal: [0, 0.072, 0.026],
    handRotDeg: { r: [0, 0, 0], l: [0, 180, 0] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.SphereGeometry(0.022, 14, 12), tx: -0.145 },
        { geo: new THREE.CylinderGeometry(0.014, 0.016, 0.23, 14), rz: Math.PI / 2, tx: -0.02 },
        { geo: new THREE.BoxGeometry(0.022, 0.22, 0.032), tx: 0.105 },
        { geo: new THREE.BoxGeometry(0.76, 0.044, 0.010), tx: 0.495 },
        { geo: new THREE.ConeGeometry(0.031, 0.14, 4), ry: Math.PI / 4, sz: 0.23, rz: -Math.PI / 2, tx: 0.944 },
      ]);
    },
  },
  katana: {
    key: 'katana',
    name: '武士刀',
    group: 'weapon',
    category: 'hand',
    defaultColor: 'charcoal',
    defaultPos: [0.55, 0.9, 0.1],
    recommendedHand: 'hold_sword',
    handOffsetLocal: [0, 0.072, 0.026],
    handRotDeg: { r: [0, 0, 0], l: [0, 180, 0] },
    buildGeometry() {
      const parts = [
        { geo: new THREE.CylinderGeometry(0.015, 0.017, 0.26, 14), rz: Math.PI / 2, tx: -0.02 },
        { geo: new THREE.CylinderGeometry(0.045, 0.045, 0.012, 20), rz: Math.PI / 2, tx: 0.115 },
      ];
      const segs = 7;
      for (let i = 0; i < segs; i++) {
        const t = i / segs;
        const len = 0.72 / segs;
        const x = 0.12 + (i + 0.5) * len;
        const y = 0.026 * t * t;
        const w = 0.026 * (1 - 0.35 * t);
        parts.push({ geo: new THREE.BoxGeometry(len + 0.004, w, 0.008), tx: x, ty: y, rz: 0.055 * t });
      }
      parts.push({ geo: new THREE.ConeGeometry(0.013, 0.09, 4), ry: Math.PI / 4, sz: 0.32, rz: -Math.PI / 2 + 0.06, tx: 0.883, ty: 0.029 });
      return _buildMerged(parts);
    },
  },
  staff_spear: {
    key: 'staff_spear',
    name: '长棍法杖',
    group: 'weapon',
    category: 'hand',
    defaultColor: 'wood',
    defaultPos: [0.55, 0.86, 0.1],
    recommendedHand: 'hold_sword',
    handOffsetLocal: [0, 0.072, 0.026],
    handRotDeg: { r: [0, 0, 0], l: [0, 180, 0] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.015, 0.015, 1.72, 16), rz: Math.PI / 2, tx: 0.16 },
        { geo: new THREE.CylinderGeometry(0.021, 0.021, 0.05, 16), rz: Math.PI / 2, tx: 0.99 },
        { geo: new THREE.CylinderGeometry(0.020, 0.020, 0.05, 16), rz: Math.PI / 2, tx: -0.68 },
      ]);
    },
  },
  pistol_handgun: {
    key: 'pistol_handgun',
    name: '制式手枪',
    group: 'weapon',
    category: 'hand',
    glbFile: 'hq_pistol.glb',
    defaultColor: 'charcoal',
    defaultPos: [0.45, 1.0, 0.2],
    recommendedHand: 'trigger_gun',
    handOffsetLocal: [0, 0.075, 0.032],
    handRotDeg: { r: [180, 0, -90], l: [0, 0, 90] }, // same as GRIP_GUN: barrel along the hand, not across the palm
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.24, 0.044, 0.032), tx: 0.07, ty: 0.042 },
        { geo: new THREE.BoxGeometry(0.046, 0.11, 0.028), rz: 0.22, tx: -0.01, ty: -0.025 },
      ]);
    },
  },
  knight_shield: {
    key: 'knight_shield',
    name: '骑士盾牌',
    group: 'weapon',
    category: 'hand',
    glbFile: 'knight_shield.glb',
    defaultColor: 'metal',
    defaultPos: [0.45, 1.0, 0.2],
    recommendedHand: 'fist',
    handOffsetLocal: [0, 0.055, -0.048],
    handRotDeg: { r: [0, 90, 0], l: [0, -90, 0] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.46, 0.58, 0.045), ty: 0 },
        { geo: new THREE.SphereGeometry(0.065, 14, 10), sz: 0.45, tz: 0.022 },
      ]);
    },
  },
  recurve_bow: {
    key: 'recurve_bow',
    name: '反曲猎弓',
    group: 'weapon',
    category: 'hand',
    glbFile: 'recurve_bow.glb',
    defaultColor: 'wood',
    defaultPos: [0.45, 1.0, 0.2],
    recommendedHand: 'grip',
    handOffsetLocal: [0, 0.070, 0.035],
    handRotDeg: { r: [0, 0, 90], l: [0, 180, -90] },
    buildGeometry() {
      const parts = [
        { geo: new THREE.CylinderGeometry(0.013, 0.013, 0.24, 12) },
        { geo: new THREE.CylinderGeometry(0.0025, 0.0025, 1.04, 8), tx: -0.16 },
      ];
      for (const s of [1, -1]) {
        parts.push({ geo: new THREE.CylinderGeometry(0.009, 0.012, 0.46, 10), rz: s * 0.36, ty: s * 0.32, tx: -0.08 });
      }
      return _buildMerged(parts);
    },
  },

  rifle: _hqHand('rifle', '栓动步枪', 'weapon', 'hq_rifle.glb', [1.23, 0.20, 0.07], 'wood', GRIP_GUN),

  // === 4. Everyday & Music Props ===
  sketch_brush: {
    key: 'sketch_brush',
    name: '画笔魔杖',
    group: 'everyday',
    category: 'hand',
    defaultColor: 'wood',
    defaultPos: [0.45, 1.0, 0.1],
    recommendedHand: 'hold_pen',
    handOffsetLocal: [0, 0.076, 0.030],
    handRotDeg: { r: [0, 0, 22], l: [0, 180, -22] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.006, 0.0035, 0.22, 12), rz: Math.PI / 2, tx: -0.02 },
        { geo: new THREE.CylinderGeometry(0.007, 0.0065, 0.032, 12), rz: Math.PI / 2, tx: 0.105 },
        { geo: new THREE.ConeGeometry(0.007, 0.035, 12), rz: -Math.PI / 2, tx: 0.138 },
      ]);
    },
  },
  sketchbook: {
    key: 'sketchbook',
    name: '速写画板',
    group: 'everyday',
    category: 'hand',
    defaultColor: 'charcoal',
    defaultPos: [-0.45, 0.95, 0.15],
    recommendedHand: 'hold_phone',
    handOffsetLocal: [0.02, 0.075, 0.036],
    handRotDeg: { r: [90, 0, 0], l: [90, 180, 0] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.20, 0.015, 0.27), tx: 0.02 },
        { geo: new THREE.CylinderGeometry(0.009, 0.009, 0.27, 10), rx: Math.PI / 2, tx: -0.082 },
      ]);
    },
  },
  coffee_mug: {
    key: 'coffee_mug',
    name: '马克水杯',
    group: 'everyday',
    category: 'hand',
    glbFile: 'coffee_mug.glb',
    defaultColor: 'plaster',
    defaultPos: [-0.45, 0.95, 0.15],
    recommendedHand: 'grip',
    handOffsetLocal: [0, 0.070, 0.042],
    handRotDeg: { r: [0, 0, -90], l: [0, 180, -90] }, // top on the thumb side in both hands (was upside down in the right)
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.042, 0.038, 0.095, 20), ty: 0 },
        { geo: new THREE.TorusGeometry(0.026, 0.007, 10, 18, Math.PI), rz: -Math.PI / 2, tx: 0.040 },
      ]);
    },
  },
  smartphone: {
    key: 'smartphone',
    name: '智能手机',
    group: 'everyday',
    category: 'hand',
    defaultColor: 'charcoal',
    defaultPos: [0.35, 1.0, 0.2],
    recommendedHand: 'hold_phone',
    handOffsetLocal: [0, 0.080, 0.036],
    handRotDeg: { r: [82, 0, 0], l: [82, 180, 0] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.BoxGeometry(0.074, 0.009, 0.152) },
        { geo: new THREE.BoxGeometry(0.026, 0.004, 0.028), tx: -0.018, ty: -0.005, tz: -0.054 },
      ]);
    },
  },
  acoustic_guitar: {
    key: 'acoustic_guitar',
    name: '原声吉他',
    group: 'everyday',
    category: 'hand',
    defaultColor: 'wood',
    defaultPos: [0.25, 0.9, 0.2],
    recommendedHand: 'grip',
    handOffsetLocal: [0, 0.070, 0.035],
    handRotDeg: { r: [0, 0, 12], l: [0, 180, -12] },
    buildGeometry() {
      return _buildMerged([
        // Lower bout & upper bout along X
        { geo: new THREE.CylinderGeometry(0.185, 0.185, 0.095, 24), rx: Math.PI / 2, tx: -0.18 },
        { geo: new THREE.CylinderGeometry(0.140, 0.140, 0.095, 22), rx: Math.PI / 2, tx: 0.04 },
        // Neck & headstock
        { geo: new THREE.BoxGeometry(0.46, 0.048, 0.024), tx: 0.36, tz: 0.026 },
        { geo: new THREE.BoxGeometry(0.14, 0.068, 0.020), rz: -0.14, tx: 0.64, tz: 0.022 },
      ]);
    },
  },
  baseball_bat: {
    key: 'baseball_bat',
    name: '棒球球棒',
    group: 'everyday',
    category: 'hand',
    defaultColor: 'wood',
    defaultPos: [0.55, 0.9, 0.1],
    recommendedHand: 'hold_sword',
    handOffsetLocal: [0, 0.072, 0.026],
    handRotDeg: { r: [0, 0, 0], l: [0, 180, 0] },
    buildGeometry() {
      return _buildMerged([
        { geo: new THREE.CylinderGeometry(0.022, 0.022, 0.018, 14), rz: Math.PI / 2, tx: -0.14 },
        { geo: new THREE.CylinderGeometry(0.015, 0.013, 0.28, 16), rz: Math.PI / 2, tx: 0.00 },
        { geo: new THREE.CylinderGeometry(0.033, 0.015, 0.56, 18), rz: Math.PI / 2, tx: 0.42 },
        { geo: new THREE.SphereGeometry(0.033, 16, 12), tx: 0.70 },
      ]);
    },
  },
  teacup: _hqHand('teacup', '瓷茶杯', 'everyday', 'hq_teacup.glb', [0.11, 0.07, 0.13], 'plaster', GRIP_MUG),
  teapot: _hqHand('teapot', '瓷茶壶', 'everyday', 'hq_teapot.glb', [0.16, 0.16, 0.27], 'plaster', GRIP_MUG),
  wine_bottle: _hqHand('wine_bottle', '红酒瓶', 'everyday', 'hq_wine_bottle.glb', [0.075, 0.30, 0.075], 'charcoal', GRIP_MUG),
  book: _hqHand('book', '精装书', 'everyday', 'hq_book.glb', [0.16, 0.04, 0.24], 'wood', GRIP_THICK_BOOK),
  ukulele: _hqHand('ukulele', '尤克里里', 'everyday', 'hq_ukulele.glb', [0.53, 0.18, 0.05], 'wood', {
    hand: 'grip', offset: [0, 0.070, 0.035], rot: { r: [0, 0, 12], l: [0, 180, -12] },
  }),
  camera: _hqHand('camera', '旁轴相机', 'everyday', 'hq_camera.glb', [0.15, 0.08, 0.09], 'charcoal', GRIP_BOOK),
  lantern: _hqHand('lantern', '煤油提灯', 'everyday', 'hq_lantern.glb', [0.12, 0.29, 0.10], 'metal', {
    hand: 'fist', offset: [0, 0.065, 0.030], rot: { r: [0, 0, 180], l: [0, 180, 180] },
  }),
  magnifier: _hqHand('magnifier', '放大镜', 'everyday', 'hq_magnifier.glb', [0.13, 0.27, 0.03], 'metal', GRIP_MUG),
  binoculars: _hqHand('binoculars', '望远镜', 'everyday', 'hq_binoculars.glb', [0.15, 0.06, 0.12], 'charcoal', GRIP_BOOK),
};

export class PropManager {
  // per-axis scale range for 长 / 宽 / 高 (2 % – 50× of the catalogue size)
  static MIN_SCALE = 0.02;
  static MAX_SCALE = 50;

  constructor(studioScene) {
    this.studioScene = studioScene;
    this.scene = studioScene.scene;
    this.loader = new GLTFLoader();
    this.props = [];
    this._nextId = 1;
    this.selectedPropId = null;
    this._geoCache = new Map();
    this.glbLoaded = new Set(); // keys whose geometry came from their .glb (not the procedural fallback)
    this._preloadPromise = null;
    this._tmpMat = new THREE.Matrix4();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpEuler = new THREE.Euler();
    this._tmpPos = new THREE.Vector3();
    this._tmpScale = new THREE.Vector3(1, 1, 1);
  }

  /** Preload normalized CC0 .glb geometries from assets/props/ cleanly at startup. */
  async preload() {
    if (this._preloadPromise) return this._preloadPromise;
    const specs = Object.values(PROP_CATALOG).filter((s) => s.glbFile);
    this._preloadPromise = Promise.all(
      specs.map(async (spec) => {
        try {
          const gltf = await this.loader.loadAsync(`./assets/props/${spec.glbFile}`);
          let geo = null;
          gltf.scene.traverse((obj) => {
            if (!geo && obj.isMesh && obj.geometry) geo = obj.geometry;
          });
          if (geo) {
            geo.computeBoundingBox();
            geo.computeBoundingSphere();
            this._geoCache.set(spec.key, geo);
            this.glbLoaded.add(spec.key);
          }
        } catch (err) {
          console.warn(`CC0 prop GLB fallback to procedural for ${spec.key}:`, err);
        }
      })
    );
    return this._preloadPromise;
  }

  _getGeometry(typeKey) {
    if (!this._geoCache.has(typeKey)) {
      const spec = PROP_CATALOG[typeKey];
      if (!spec) throw new Error(`Unknown prop type: ${typeKey}`);
      this._geoCache.set(typeKey, spec.buildGeometry());
    }
    return this._geoCache.get(typeKey);
  }

  _makeMaterial(colorKey = 'plaster') {
    const c = PROP_COLORS[colorKey] || PROP_COLORS.plaster;
    return new THREE.MeshStandardMaterial({
      color: c.color,
      roughness: c.roughness,
      metalness: c.metalness,
      envMapIntensity: this.studioScene.envIntensity ?? 0.3,
    });
  }

  addProp(typeKey, opts = {}) {
    const spec = PROP_CATALOG[typeKey];
    if (!spec) return null;
    const id = opts.id || `prop-${this._nextId++}`;
    const colorKey = opts.colorKey || spec.defaultColor || 'plaster';
    const mesh = new THREE.Mesh(this._getGeometry(typeKey), this._makeMaterial(colorKey));
    mesh.name = `Prop_${id}_${typeKey}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const pos = opts.position || spec.defaultPos || [0, 0, 0];
    mesh.position.set(pos[0], pos[1], pos[2]);
    if (opts.rotation) {
      mesh.rotation.set(opts.rotation[0], opts.rotation[1], opts.rotation[2]);
    }
    if (opts.scale) {
      mesh.scale.set(opts.scale[0], opts.scale[1], opts.scale[2]);
    }

    const prop = {
      id,
      typeKey,
      label: spec.name,
      category: spec.category,
      colorKey,
      mesh,
      attachTo: opts.attachTo || null, // null | 'hand_l' | 'hand_r'
      figureId: opts.figureId || null,
      visible: opts.visible !== false,
      groupId: opts.groupId || null, // v10.18 成组
    };
    mesh.visible = prop.visible;
    mesh.userData.propId = id;
    this.scene.add(mesh);
    this.props.push(prop);
    this.selectedPropId = id;
    return prop;
  }

  getProp(propId) {
    return this.props.find((p) => p.id === propId) || null;
  }

  getSelectedProp() {
    return this.selectedPropId ? this.getProp(this.selectedPropId) : null;
  }

  selectProp(propId) {
    this.selectedPropId = propId && this.getProp(propId) ? propId : null;
    return this.getSelectedProp();
  }

  setPropVisible(propId, visible) {
    const prop = this.getProp(propId);
    if (!prop) return false;
    prop.visible = !!visible;
    prop.mesh.visible = prop.visible;
    return prop.visible;
  }

  togglePropVisible(propId) {
    const prop = this.getProp(propId);
    if (!prop) return false;
    return this.setPropVisible(propId, !prop.visible);
  }

  setPropColor(propId, colorKey) {
    const prop = this.getProp(propId);
    const spec = PROP_COLORS[colorKey];
    if (!prop || !spec) return;
    prop.colorKey = colorKey;
    prop.mesh.material.color.setHex(spec.color);
    prop.mesh.material.roughness = spec.roughness;
    prop.mesh.material.metalness = spec.metalness;
    prop.mesh.material.needsUpdate = true;
  }

  static isHoldable(typeKey) {
    const spec = PROP_CATALOG[typeKey];
    return !!spec && spec.category !== 'scene';
  }

  attachPropToHand(propId, fig, side) {
    const prop = this.getProp(propId);
    if (!prop) return false;
    if (!side || !fig) {
      prop.attachTo = null;
      prop.figureId = null;
      return true;
    }
    // furniture / scene props (chairs, tables, ...) stand on the floor; only hand props can be held
    if (!PropManager.isHoldable(prop.typeKey)) return false;
    const boneName = side === 'l' ? 'hand_l' : 'hand_r';
    if (!fig.bones || !fig.bones[boneName]) return false;
    prop.attachTo = boneName;
    prop.figureId = fig.id;
    this._syncOneAttachedProp(prop, fig);
    return true;
  }

  _syncOneAttachedProp(prop, fig) {
    const bone = fig && fig.bones && prop.attachTo ? fig.bones[prop.attachTo] : null;
    if (!bone) return;
    fig.rootGroup.updateMatrixWorld(true);
    const spec = PROP_CATALOG[prop.typeKey] || {};
    const side = prop.attachTo.endsWith('_l') ? 'l' : 'r';
    const off = spec.handOffsetLocal || [0, 0.072, 0.026];
    const rotDeg = (spec.handRotDeg && spec.handRotDeg[side]) || (side === 'l' ? [0, 180, 0] : [0, 0, 0]);

    this._tmpPos.set(off[0], off[1], off[2]);
    this._tmpEuler.set(
      THREE.MathUtils.degToRad(rotDeg[0]),
      THREE.MathUtils.degToRad(rotDeg[1]),
      THREE.MathUtils.degToRad(rotDeg[2])
    );
    this._tmpQuat.setFromEuler(this._tmpEuler);
    // Grip frame without the prop's own scale: reading a rotation out of a scaled matrix gives a
    // non-unit quaternion (wrong size and, for 长 ≠ 宽 ≠ 高, a skewed orientation). mesh.scale is
    // left as it is and applied in the prop's own axes.
    this._tmpScale.set(1, 1, 1);
    this._tmpMat.compose(this._tmpPos, this._tmpQuat, this._tmpScale);
    this._tmpMat.premultiply(bone.matrixWorld);
    this._tmpMat.decompose(prop.mesh.position, prop.mesh.quaternion, this._tmpScale);
    prop.mesh.updateMatrixWorld(true);
  }

  updateAttachedProps(mannequinMgr) {
    if (!mannequinMgr || !this.props.length) return;
    for (const prop of this.props) {
      if (!prop.attachTo) continue;
      const fig =
        mannequinMgr.figures.find((f) => f.id === prop.figureId) ||
        mannequinMgr.getActiveFigure();
      if (fig) {
        prop.figureId = fig.id;
        this._syncOneAttachedProp(prop, fig);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // v10.21 长宽高独立调节
  //   按道具自身的局部轴各自缩放（mesh.scale.x / y / z）。Y 是高；面板上的长 / 宽是 X、Z 里
  //   原始尺寸较长 / 较短的那个（ui.syncPropSizeControls）。尺寸 = 几何包围盒 × mesh.scale。
  //   手持道具同样生效，且保持这个真实尺寸，不随人偶的整体身高缩放（_syncOneAttachedProp）。
  // ---------------------------------------------------------------------------

  /** Size of the prop type's geometry at scale 1, in metres (local X / Y / Z). */
  getPropBaseSize(typeKey) {
    const geo = this._getGeometry(typeKey);
    if (!geo.boundingBox) geo.computeBoundingBox();
    return geo.boundingBox.getSize(new THREE.Vector3());
  }

  /** Current size of a prop in metres along its own X (宽) / Y (高) / Z (长). */
  getPropSize(propId) {
    const prop = this.getProp(propId);
    if (!prop) return null;
    const s = prop.mesh.scale;
    return this.getPropBaseSize(prop.typeKey).multiply(new THREE.Vector3(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z)));
  }

  /**
   * Set a prop's per-axis scale. Free props keep their lowest point where it was, so a chair
   * that gets taller grows upward instead of sinking into the floor. Held props follow the hand
   * on the next updateAttachedProps().
   */
  setPropScale(propId, sx, sy, sz) {
    const prop = this.getProp(propId);
    if (!prop) return false;
    const clamp = (v) => THREE.MathUtils.clamp(Math.abs(Number(v)) || 1, PropManager.MIN_SCALE, PropManager.MAX_SCALE);
    const mesh = prop.mesh;
    let bottom = null;
    if (!prop.attachTo) {
      mesh.updateMatrixWorld(true);
      bottom = new THREE.Box3().setFromObject(mesh).min.y;
    }
    mesh.scale.set(clamp(sx), clamp(sy), clamp(sz));
    mesh.updateMatrixWorld(true);
    if (bottom !== null && Number.isFinite(bottom)) {
      const box = new THREE.Box3().setFromObject(mesh);
      if (!box.isEmpty()) {
        mesh.position.y += bottom - box.min.y;
        mesh.updateMatrixWorld(true);
      }
    }
    return true;
  }

  /** Keep gizmo-driven scales positive and within range (TransformControls can drag through 0). */
  sanitizePropScale(propId) {
    const prop = this.getProp(propId);
    if (!prop) return;
    const s = prop.mesh.scale;
    const clamp = (v) => THREE.MathUtils.clamp(Math.abs(v) || PropManager.MIN_SCALE, PropManager.MIN_SCALE, PropManager.MAX_SCALE);
    s.set(clamp(s.x), clamp(s.y), clamp(s.z));
  }

  snapPropToGround(propId) {
    const prop = this.getProp(propId);
    if (!prop || prop.attachTo) return;
    prop.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(prop.mesh);
    if (!box.isEmpty()) {
      prop.mesh.position.y -= box.min.y;
      prop.mesh.updateMatrixWorld(true);
    }
  }

  removeProp(propId) {
    const idx = this.props.findIndex((p) => p.id === propId);
    if (idx < 0) return false;
    const [prop] = this.props.splice(idx, 1);
    this.scene.remove(prop.mesh);
    prop.mesh.material.dispose();
    if (this.selectedPropId === propId) this.selectedPropId = null;
    return true;
  }

  clearAll() {
    while (this.props.length) {
      const p = this.props.pop();
      this.scene.remove(p.mesh);
      p.mesh.material.dispose();
    }
    this.selectedPropId = null;
  }

  exportSnapshot() {
    return this.props.map((p) => ({
      id: p.id,
      typeKey: p.typeKey,
      colorKey: p.colorKey,
      attachTo: p.attachTo,
      figureId: p.figureId,
      visible: p.visible,
      ...(p.groupId ? { groupId: p.groupId } : {}),
      position: p.mesh.position.toArray().map((v) => Number(v.toFixed(4))),
      rotation: [p.mesh.rotation.x, p.mesh.rotation.y, p.mesh.rotation.z].map((v) => Number(v.toFixed(4))),
      scale: p.mesh.scale.toArray().map((v) => Number(v.toFixed(4))),
    }));
  }

  applySnapshot(snapList, mannequinMgr = null) {
    this.clearAll();
    if (!Array.isArray(snapList)) return;
    let maxNum = 0;
    for (const item of snapList) {
      if (!PROP_CATALOG[item.typeKey]) continue;
      const m = /^prop-(\d+)$/.exec(item.id || '');
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
      this.addProp(item.typeKey, {
        id: item.id,
        colorKey: item.colorKey,
        position: item.position,
        rotation: item.rotation,
        scale: item.scale,
        attachTo: item.attachTo || null,
        figureId: item.figureId || null,
        visible: item.visible !== false,
        groupId: item.groupId || null,
      });
    }
    this._nextId = Math.max(this._nextId, maxNum + 1);
    this.selectedPropId = null;
    if (mannequinMgr) this.updateAttachedProps(mannequinMgr);
  }
}
