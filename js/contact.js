import * as THREE from 'three';
import { SKINNING_UNIFORMS } from './mannequin.js';

/**
 * 接触与放置（v10.5）：
 *  1. sitOnProp(fig, prop)：让人偶坐到椅子 / 沙发 / 床 / 方箱等道具上（未处于坐姿时先套「自然坐姿」）。
 *     朝向跟随道具正面（道具统一 +Z 朝前），坐面高度用向下射线在道具网格上测，臀部与大腿下沿
 *     （CPU 蒙皮后的最低点）落在坐面上，膝窝停在坐面前沿稍前。
 *  2. 触碰：选中手腕 / 脚踝后点「触碰表面」，再点视口里的任意表面（另一个人偶、自己身上、道具、地面），
 *     手掌 / 脚底贴到点击处：掌心 / 脚底朝向表面，手臂 / 腿用现有双骨 IK 够过去。
 *  3. 重心与支撑面：按 Winter 人体节段质量表求全身重心，投影到地面；贴地（或坐在家具上）的身体顶点求凸包作为支撑面。
 *     重心投影在支撑面内为绿色，在外为橙色（姿势会倒），完全离地为灰色。
 *  4. 接触锁定（v10.9）：触碰成功后把接触记在人偶上（fig.contacts），目标是另一个人偶的蒙皮三角形（重心坐标）、
 *     道具局部坐标里的点或地面。之后任何改变姿势 / 位置的操作（拖关节、移动旋转、预设、照片识别、撤销、比例）
 *     都由 enforceLocks() 用 IK 把手掌 / 脚底送回目标，并保持锁定时相对目标表面的朝向。
 */

// Winter (2009) 节段质量比例；位置 = 近端关节 → 远端关节的插值比例
const SEGMENTS = [
  { mass: 0.142, a: 'pelvis', b: 'pelvis', t: 0 },
  { mass: 0.139, a: 'spine_02', b: 'spine_02', t: 0 },
  { mass: 0.216, a: 'spine_03', b: 'neck_01', t: 0.5 },
  { mass: 0.081, head: true },
  ...['l', 'r'].flatMap((s) => [
    { mass: 0.028, a: `upperarm_${s}`, b: `lowerarm_${s}`, t: 0.436 },
    { mass: 0.016, a: `lowerarm_${s}`, b: `hand_${s}`, t: 0.43 },
    { mass: 0.006, a: `hand_${s}`, b: null, t: 0, hand: s },
    { mass: 0.1, a: `thigh_${s}`, b: `calf_${s}`, t: 0.433 },
    { mass: 0.0465, a: `calf_${s}`, b: `foot_${s}`, t: 0.433 },
    { mass: 0.0145, a: `foot_${s}`, b: `ball_${s}`, t: 0.5 },
  ]),
];

/** 可以坐上去的道具（家具 + 几何体里有平顶的）。 */
export const SITTABLE_PROPS = new Set([
  // 椅凳沙发床
  'wooden_chair',
  'office_chair',
  'lounge_sofa',
  'single_bed',
  'armchair',
  'rocking_chair',
  'plastic_chair',
  'wooden_stool',
  'bar_stool',
  'ottoman',
  'bench',
  // 也能坐的平面：桌子、茶几、几何体
  'wooden_table',
  'round_table',
  'coffee_table',
  'school_desk',
  'side_table',
  'box_stool',
  'step_platform',
  'pillar_pedestal',
]);


// ---------------------------------------------------------------- CPU 蒙皮（与着色器一致的 DQS）
// SkinnedMesh.getVertexPosition 只做 LBS；屏幕上的人偶用 DQS（mannequin.js 的 DQS_SKINNING），肩部等处两者差几毫米到
// 1 cm。接触锁定的目标点要落在看得见的皮肤上，所以照着色器逐行移植：形变目标 → LBS → 对偶四元数混合 → 防鼓包衰减。
const _skRest = new THREE.Vector3();
const _skIdx = new THREE.Vector4();
const _skW = new THREE.Vector4();
const _skM = new THREE.Matrix4();
const _skR = new THREE.Matrix4();
const _skQ = new THREE.Quaternion();
const _skT = new THREE.Vector3();
const _skS = new THREE.Vector3();
const _skC = new THREE.Vector3();
const _meshVertexPosition = THREE.Mesh.prototype.getVertexPosition;

/** 第 index 个顶点按 DQS 蒙皮后的世界坐标。 */
export function skinnedVertexWorld(mesh, index, out = new THREE.Vector3()) {
  _meshVertexPosition.call(mesh, index, _skRest); // 静止位置 + 形变目标（物体空间）
  out.copy(_skRest);
  mesh.applyBoneTransform(index, out); // LBS
  const blend = SKINNING_UNIFORMS.uDQSBlend.value;
  if (blend > 0) {
    const geom = mesh.geometry;
    _skIdx.fromBufferAttribute(geom.attributes.skinIndex, index);
    _skW.fromBufferAttribute(geom.attributes.skinWeight, index);
    let rx = 0, ry = 0, rz = 0, rw = 0, dx = 0, dy = 0, dz = 0, dw = 0, sc = 0;
    let first = true;
    for (let k = 0; k < 4; k++) {
      const w = _skW.getComponent(k);
      if (w === 0) continue;
      const bi = _skIdx.getComponent(k);
      _skM.multiplyMatrices(mesh.skeleton.bones[bi].matrixWorld, mesh.skeleton.boneInverses[bi]);
      _skM.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix);
      const s = _skC.setFromMatrixColumn(_skM, 0).length();
      _skR.extractRotation(_skM);
      _skQ.setFromRotationMatrix(_skR).normalize();
      _skT.setFromMatrixPosition(_skM).multiplyScalar(1 / s);
      // qd = 0.5 * (t * qr.w + t × qr.xyz, -t · qr.xyz)
      _skS.set(_skQ.x, _skQ.y, _skQ.z);
      const cx = _skT.y * _skS.z - _skT.z * _skS.y;
      const cy = _skT.z * _skS.x - _skT.x * _skS.z;
      const cz = _skT.x * _skS.y - _skT.y * _skS.x;
      const qdx = 0.5 * (_skT.x * _skQ.w + cx);
      const qdy = 0.5 * (_skT.y * _skQ.w + cy);
      const qdz = 0.5 * (_skT.z * _skQ.w + cz);
      const qdw = -0.5 * _skT.dot(_skS);
      // 依次与累加和对齐半球（着色器同样顺序）
      const sgn = !first && rx * _skQ.x + ry * _skQ.y + rz * _skQ.z + rw * _skQ.w < 0 ? -w : w;
      first = false;
      rx += sgn * _skQ.x; ry += sgn * _skQ.y; rz += sgn * _skQ.z; rw += sgn * _skQ.w;
      dx += sgn * qdx; dy += sgn * qdy; dz += sgn * qdz; dw += sgn * qdw;
      sc += w * s;
    }
    const len = Math.hypot(rx, ry, rz, rw);
    const inv = 1 / Math.max(len, 1e-6);
    rx *= inv; ry *= inv; rz *= inv; rw *= inv;
    dx *= inv; dy *= inv; dz *= inv; dw *= inv;
    const p = _skRest;
    // rp = p + 2 * cross(r, cross(r, p) + r.w * p)
    const ax = ry * p.z - rz * p.y + rw * p.x;
    const ay = rz * p.x - rx * p.z + rw * p.y;
    const az = rx * p.y - ry * p.x + rw * p.z;
    const rpx = p.x + 2 * (ry * az - rz * ay);
    const rpy = p.y + 2 * (rz * ax - rx * az);
    const rpz = p.z + 2 * (rx * ay - ry * ax);
    // tr = 2 * (r.w * d.xyz - d.w * r.xyz + cross(r, d))
    const tx = 2 * (rw * dx - dw * rx + (ry * dz - rz * dy));
    const ty = 2 * (rw * dy - dw * ry + (rz * dx - rx * dz));
    const tz = 2 * (rw * dz - dw * rz + (rx * dy - ry * dx));
    const qx = (rpx + tx) * sc - out.x;
    const qy = (rpy + ty) * sc - out.y;
    const qz = (rpz + tz) * sc - out.z;
    const safe = blend * THREE.MathUtils.smoothstep(len, 0.71, 0.85);
    const maxBulge = 0.025 * Math.max(sc, 0.5);
    const bulge = 1 / Math.sqrt(1 + (qx * qx + qy * qy + qz * qz) / (maxBulge * maxBulge));
    out.x += qx * safe * bulge;
    out.y += qy * safe * bulge;
    out.z += qz * safe * bulge;
  }
  return out.applyMatrix4(mesh.matrixWorld);
}

/**
 * 批量版 skinnedVertexWorld（v10.15 画笔用）：每根骨骼的蒙皮矩阵 / 对偶四元数只算一次。out[3i..3i+2] = 第 i 个顶点的
 * 世界坐标；indices 不给 = 全部顶点。与逐顶点版逐行同算法（selftest 比对两者）。
 */
export function skinVerticesWorld(mesh, out, indices = null) {
  const geom = mesh.geometry;
  const bones = mesh.skeleton.bones;
  const inv = mesh.skeleton.boneInverses;
  const nb = bones.length;
  const BM = new Float64Array(nb * 16);
  const BQ = new Float64Array(nb * 9); // qr xyzw, qd xyzw, scale
  for (let b = 0; b < nb; b++) {
    _skM.multiplyMatrices(bones[b].matrixWorld, inv[b]);
    _skM.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix);
    const e = _skM.elements;
    for (let k = 0; k < 16; k++) BM[b * 16 + k] = e[k];
    const s = _skC.setFromMatrixColumn(_skM, 0).length();
    _skR.extractRotation(_skM);
    _skQ.setFromRotationMatrix(_skR).normalize();
    _skT.setFromMatrixPosition(_skM).multiplyScalar(1 / s);
    _skS.set(_skQ.x, _skQ.y, _skQ.z);
    const cx = _skT.y * _skS.z - _skT.z * _skS.y;
    const cy = _skT.z * _skS.x - _skT.x * _skS.z;
    const cz = _skT.x * _skS.y - _skT.y * _skS.x;
    const o = b * 9;
    BQ[o] = _skQ.x; BQ[o + 1] = _skQ.y; BQ[o + 2] = _skQ.z; BQ[o + 3] = _skQ.w;
    BQ[o + 4] = 0.5 * (_skT.x * _skQ.w + cx);
    BQ[o + 5] = 0.5 * (_skT.y * _skQ.w + cy);
    BQ[o + 6] = 0.5 * (_skT.z * _skQ.w + cz);
    BQ[o + 7] = -0.5 * _skT.dot(_skS);
    BQ[o + 8] = s;
  }
  const blend = SKINNING_UNIFORMS.uDQSBlend.value;
  const SI = geom.attributes.skinIndex;
  const SW = geom.attributes.skinWeight;
  const W = mesh.matrixWorld.elements;
  const p = _skRest;
  const n = indices ? indices.length : geom.attributes.position.count;
  for (let j = 0; j < n; j++) {
    const index = indices ? indices[j] : j;
    _meshVertexPosition.call(mesh, index, p);
    let lx = 0, ly = 0, lz = 0;
    let rx = 0, ry = 0, rz = 0, rw = 0, dx = 0, dy = 0, dz = 0, dw = 0, sc = 0;
    let first = true;
    for (let k = 0; k < 4; k++) {
      const w = SW.getComponent(index, k);
      if (w === 0) continue;
      const b = SI.getComponent(index, k);
      const m = b * 16;
      lx += w * (BM[m] * p.x + BM[m + 4] * p.y + BM[m + 8] * p.z + BM[m + 12]);
      ly += w * (BM[m + 1] * p.x + BM[m + 5] * p.y + BM[m + 9] * p.z + BM[m + 13]);
      lz += w * (BM[m + 2] * p.x + BM[m + 6] * p.y + BM[m + 10] * p.z + BM[m + 14]);
      if (blend > 0) {
        const o = b * 9;
        const sgn = !first && rx * BQ[o] + ry * BQ[o + 1] + rz * BQ[o + 2] + rw * BQ[o + 3] < 0 ? -w : w;
        first = false;
        rx += sgn * BQ[o]; ry += sgn * BQ[o + 1]; rz += sgn * BQ[o + 2]; rw += sgn * BQ[o + 3];
        dx += sgn * BQ[o + 4]; dy += sgn * BQ[o + 5]; dz += sgn * BQ[o + 6]; dw += sgn * BQ[o + 7];
        sc += w * BQ[o + 8];
      }
    }
    if (blend > 0) {
      const len = Math.hypot(rx, ry, rz, rw);
      const iv = 1 / Math.max(len, 1e-6);
      rx *= iv; ry *= iv; rz *= iv; rw *= iv;
      dx *= iv; dy *= iv; dz *= iv; dw *= iv;
      const ax = ry * p.z - rz * p.y + rw * p.x;
      const ay = rz * p.x - rx * p.z + rw * p.y;
      const az = rx * p.y - ry * p.x + rw * p.z;
      const rpx = p.x + 2 * (ry * az - rz * ay);
      const rpy = p.y + 2 * (rz * ax - rx * az);
      const rpz = p.z + 2 * (rx * ay - ry * ax);
      const tx = 2 * (rw * dx - dw * rx + (ry * dz - rz * dy));
      const ty = 2 * (rw * dy - dw * ry + (rz * dx - rx * dz));
      const tz = 2 * (rw * dz - dw * rz + (rx * dy - ry * dx));
      const qx = (rpx + tx) * sc - lx;
      const qy = (rpy + ty) * sc - ly;
      const qz = (rpz + tz) * sc - lz;
      const safe = blend * THREE.MathUtils.smoothstep(len, 0.71, 0.85);
      const maxBulge = 0.025 * Math.max(sc, 0.5);
      const bulge = 1 / Math.sqrt(1 + (qx * qx + qy * qy + qz * qz) / (maxBulge * maxBulge));
      lx += qx * safe * bulge;
      ly += qy * safe * bulge;
      lz += qz * safe * bulge;
    }
    const o = index * 3;
    out[o] = W[0] * lx + W[4] * ly + W[8] * lz + W[12];
    out[o + 1] = W[1] * lx + W[5] * ly + W[9] * lz + W[13];
    out[o + 2] = W[2] * lx + W[6] * ly + W[10] * lz + W[14];
  }
  return out;
}

const LIMB_OF_END = { hand_l: 'arm_l', hand_r: 'arm_r', foot_l: 'leg_l', foot_r: 'leg_r' };
const LIMB_ROOT_OF_END = { hand_l: 'upperarm_l', hand_r: 'upperarm_r', foot_l: 'thigh_l', foot_r: 'thigh_r' };
const END_LABEL = { hand_l: '左手', hand_r: '右手', foot_l: '左脚', foot_r: '右脚' };
/**
 * 手的三种触碰方式（v10.10）：接触点都用射线打在手部皮肤上求出（不是骨骼附近的估计点），lift = 贴合时手指相对表面
 * 抬起的角度（掌根），pitch = 指尖方式下手掌轴线插向表面的角度。不给方式 = v10.5 的掌心点（皮肤内约 5 mm + 4 mm 间隙），保留给旧调用。
 */
export const TOUCH_MODES = {
  heel: { label: '掌根', t: 0.15, lift: 22 },
  palm: { label: '掌心', t: 0.68, lift: 0 },
  tips: { label: '指尖', pitch: 30 },
};
/** 骨骼名 → 身体部位（接触列表里显示目标位置）。 */
function regionLabel(boneName) {
  if (!boneName) return '身体';
  const side = /_l$/.test(boneName) ? '左' : /_r$/.test(boneName) ? '右' : '';
  const table = [
    [/^clavicle|shoulder/, '肩'],
    [/^upperarm/, '上臂'],
    [/^lowerarm/, '前臂'],
    [/^(hand|thumb|index|middle|ring|pinky)/, '手'],
    [/^head/, '头'],
    [/^neck/, '脖子'],
    [/^spine_03/, '胸背'],
    [/^spine_0[12]/, '腰腹'],
    [/^pelvis/, '髋部'],
    [/^thigh/, '大腿'],
    [/^calf/, '小腿'],
    [/^(foot|ball)/, '脚'],
  ];
  for (const [re, name] of table) if (re.test(boneName)) return side + name;
  return '身体';
}
const POS_OK = 3e-4; // 已贴合：0.3 mm
const ANG_OK = 0.01; // 约 0.6°
const MISS_WARN = 0.015; // 超过 1.5 cm 标红（够不到）

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class ContactTools {
  constructor({ studioScene, mannequinMgr, propMgr, joints, requestRender, applySeatedPose, isSeatedPose }) {
    this.studioScene = studioScene;
    this.mannequinMgr = mannequinMgr;
    this.propMgr = propMgr;
    this.joints = joints;
    this.requestRender = requestRender || (() => {});
    this.applySeatedPose = applySeatedPose;
    this.isSeatedPose = isSeatedPose;
    this.raycaster = new THREE.Raycaster();
    this.touch = null; // { fig, bone, onDone }
    this.comVisible = false;
    this.comGroup = new THREE.Group();
    this.comGroup.name = 'ContactHelpers';
    this.comGroup.visible = false;
    this.comGroup.renderOrder = 10;
    studioScene.scene.add(this.comGroup);
    this._comEntries = new Map(); // figId -> { group, ... }
    this._comLastAt = 0;
    this._helpersHidden = false;
    this.lastCom = [];
    // 接触锁定（v10.9）
    this.lockGroup = new THREE.Group();
    this.lockGroup.name = 'ContactLocks';
    this.lockGroup.renderOrder = 11;
    studioScene.scene.add(this.lockGroup);
    this._lockMarkers = [];
    this._suspend = 0; // >0 时不求解（撤销恢复快照的过程中）
    this._contactSeq = 0;
    this.onContactsChanged = null; // (message|null) => void：接触增删 / 目标被删除时通知界面
    this._bindTouchPick();
  }

  // ------------------------------------------------------------------ 共用
  _figHeight(fig) {
    return (fig.gender === 'female' ? 1.66 : 1.78) * (fig.rootGroup.scale.y || 1);
  }

  _bonePos(fig, name, out = new THREE.Vector3()) {
    const b = fig.bones[name];
    return b ? b.getWorldPosition(out) : null;
  }

  _middleFingerBase(fig, side) {
    if (!fig._middleBaseName) fig._middleBaseName = {};
    if (fig._middleBaseName[side] === undefined) {
      const name = Object.keys(fig.bones).find((n) => /^middle.*01.*_?[lr]$/.test(n) && n.endsWith(`_${side}`));
      fig._middleBaseName[side] = name || null;
    }
    return fig._middleBaseName[side];
  }

  /**
   * 骨骼在静止姿势下相对 rootGroup 的朝向：骨骼用 restQuats，非骨骼父节点（GLB 里的骨架节点等）用其当前值
   * （它们不参与摆姿势）。用于把「世界上方」换到骨骼局部坐标里，得到脚底法线。
   */
  _restQuatInRoot(fig, boneName) {
    const chain = [];
    let o = fig.bones[boneName];
    while (o && o !== fig.rootGroup) {
      chain.push(o);
      o = o.parent;
    }
    const q = new THREE.Quaternion();
    for (let i = chain.length - 1; i >= 0; i--) {
      const node = chain[i];
      const name = Object.keys(fig.bones).find((k) => fig.bones[k] === node);
      q.multiply(name && fig.restQuats[name] ? fig.restQuats[name] : node.quaternion);
    }
    return q;
  }

  /** 静止姿势时世界向上（脚底朝下的反方向）在骨骼局部坐标中的方向。 */
  _restUpLocal(fig, boneName) {
    fig._restUpLocal = fig._restUpLocal || {};
    if (!fig._restUpLocal[boneName]) {
      const qr = this._restQuatInRoot(fig, boneName);
      fig._restUpLocal[boneName] = new THREE.Vector3(0, 1, 0).applyQuaternion(qr.invert()).normalize();
    }
    return fig._restUpLocal[boneName];
  }

  /** 把骨骼的世界朝向设为 worldQ（换算成相对父骨骼的局部旋转），可选按关节限位夹紧。 */
  _setBoneWorldQuat(fig, boneName, worldQ, clamp = true) {
    const bone = fig.bones[boneName];
    if (!bone) return;
    bone.parent.getWorldQuaternion(_q);
    bone.quaternion.copy(_q.invert().multiply(worldQ));
    if (clamp && this.joints.limitsEnabled) this.joints.clampBoneSwingTwist(fig, boneName);
    bone.updateMatrixWorld(true);
  }

  /** 已摆好姿势的人偶，用 CPU 蒙皮取顶点世界坐标（抽样）。 */
  _sampleSkin(fig, step, fn) {
    const mesh = fig.skinnedMesh;
    const count = mesh.geometry.attributes.position.count;
    const p = new THREE.Vector3();
    for (let i = 0; i < count; i += step) {
      mesh.getVertexPosition(i, p);
      p.applyMatrix4(mesh.matrixWorld);
      fn(p, i);
    }
  }

  /**
   * 当前姿势下的手掌坐标：fingers = 手腕 → 中指根，thumb = 小指根 → 食指根（与 fingers 正交），
   * palm = 掌心外法线（指向弯曲指尖一侧）；palmCenter = 掌心皮肤表面上的点。
   */
  _palmFrame(fig, side) {
    const names = Object.keys(fig.bones);
    const find = (re) => names.find((nm) => re.test(nm) && nm.endsWith(`_${side}`));
    const hand = fig.bones[`hand_${side}`];
    const mid = fig.bones[find(/^middle_01/)];
    const idx = fig.bones[find(/^index_01/)];
    const pinky = fig.bones[find(/^pinky_01/)];
    if (!hand || !mid || !idx || !pinky) return null;
    const wp = (b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
    const h = wp(hand);
    const m = wp(mid);
    const fingers = m.clone().sub(h).normalize();
    const thumb = wp(idx).sub(wp(pinky));
    const width = thumb.length();
    thumb.addScaledVector(fingers, -thumb.dot(fingers)).normalize();
    const palm = new THREE.Vector3().crossVectors(fingers, thumb).normalize();
    // 方向只由左右手的旋向决定：fingers × thumb 在右手指向手背、在左手指向掌心（8 个模型族握拳时全部验证）。
    // v10.9 之前先看「中指弯向哪一侧」，但 studio_female 放松时中指微微反翘（往手背 8 mm），掌心被判成手背，
    // 触碰时手背贴到对方身上、手腕拧成怪姿势。旋向与手指弯曲无关，指根位置也不随手指动作变化。
    if (side === 'r') palm.negate();
    const palmCenter = h.clone().lerp(m, 0.55).addScaledVector(palm, width * 0.28);
    return { fingers, thumb, palm, palmCenter, width };
  }

  // ------------------------------------------------------------------ 1. 坐到道具上
  isSittable(prop) {
    return !!prop && SITTABLE_PROPS.has(prop.typeKey);
  }

  /** 在道具上取坐面：从上往下打射线，返回 { y, frontDist, backDist }（沿道具正面方向的距离，相对道具中心）。 */
  _measureSeat(prop) {
    const mesh = prop.mesh;
    mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(mesh);
    const center = box.getCenter(new THREE.Vector3());
    const yaw = mesh.rotation.y;
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const top = box.max.y + 0.2;
    const down = new THREE.Vector3(0, -1, 0);
    const castAt = (d) => {
      _v.copy(center).addScaledVector(fwd, d);
      _v.y = top;
      this.raycaster.set(_v, down);
      this.raycaster.far = top - box.min.y + 0.1;
      const hits = this.raycaster.intersectObject(mesh, false);
      return hits.length ? hits[0].point.y : null;
    };
    // 进深方向半径（道具在自身正面方向上的尺寸）
    const half = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 0.5;
    // 坐面高度：中心略靠前的若干点取中位数（避开扶手、靠背）
    const samples = [];
    for (const d of [0, 0.05, 0.1, -0.05]) {
      const y = castAt(d);
      if (y !== null) samples.push(y);
    }
    if (!samples.length) return null;
    samples.sort((a, b) => a - b);
    const seatY = samples[Math.floor(samples.length / 2)];
    // 前沿 / 后沿：沿正面方向往外走，直到射线高度离开坐面（±4 cm）
    const step = 0.01;
    let frontDist = 0;
    for (let d = 0; d <= half + 0.05; d += step) {
      const y = castAt(d);
      if (y === null || Math.abs(y - seatY) > 0.04) break;
      frontDist = d;
    }
    let backDist = 0;
    for (let d = 0; d <= half + 0.05; d += step) {
      const y = castAt(-d);
      if (y === null || Math.abs(y - seatY) > 0.04) break;
      backDist = d;
    }
    return { y: seatY, frontDist, backDist, center, fwd, yaw };
  }

  /**
   * 让人偶坐到道具上。返回 { ok, message }。
   */
  sitOnProp(fig, prop) {
    if (!fig || !prop) return { ok: false, message: '请先选中人偶和道具' };
    const seat = this._measureSeat(prop);
    if (!seat) return { ok: false, message: '这个道具上找不到可坐的平面' };
    let appliedPose = false;
    if (this.isSeatedPose && !this.isSeatedPose(fig)) {
      this.applySeatedPose(fig);
      appliedPose = true;
    }
    // 朝向：与道具正面一致
    fig.rootGroup.rotation.y = seat.yaw;
    fig.rootGroup.updateMatrixWorld(true);

    // 人偶前方（世界）
    const fwd = seat.fwd;
    const pelvis = this._bonePos(fig, 'pelvis');
    const kneeL = this._bonePos(fig, 'calf_l');
    const kneeR = this._bonePos(fig, 'calf_r');
    const knee = kneeL.clone().add(kneeR).multiplyScalar(0.5);
    const kneeAhead = knee.clone().sub(pelvis).dot(fwd); // 膝盖在骨盆前多远

    // 臀 / 大腿下沿：骨盆后 20 cm 到膝关节后 10 cm 之间、离中线 25 cm 内、高度在骨盆以下且不低于
    // 「膝 / 髋中较低者 − 16 cm」的顶点里最低的。膝后 10 cm 和高度下限用来排除垂下的小腿（腓肠肌在膝轴后方）。
    let minY = Infinity;
    let rearMost = Infinity;
    const lat = new THREE.Vector3(fwd.z, 0, -fwd.x);
    const scale = fig.rootGroup.scale.y || 1;
    const floorY = Math.min(knee.y, pelvis.y) - 0.16 * scale;
    this._sampleSkin(fig, 3, (p) => {
      _v2.copy(p).sub(pelvis);
      const f = _v2.dot(fwd);
      const s = Math.abs(_v2.dot(lat));
      if (f < -0.2 * scale || f > kneeAhead - 0.1 * scale || s > 0.25 * scale || _v2.y > 0.02 * scale) return;
      if (p.y < floorY) return;
      if (p.y < minY) minY = p.y;
      if (f < rearMost) rearMost = f;
    });
    if (!Number.isFinite(minY)) return { ok: false, message: '无法测量人偶的坐姿（换一个更标准的坐姿再试）' };

    // 水平：膝窝（膝关节后约 5 cm）落在坐面前沿稍前；但臀部最后端不能超出坐面后沿
    const kneeBackPad = 0.05 * scale;
    let pelvisDist = seat.frontDist - (kneeAhead - kneeBackPad) + 0.02 * scale; // 相对道具中心沿 fwd
    const minPelvisDist = -seat.backDist - rearMost; // rearMost 为负
    if (pelvisDist < minPelvisDist) pelvisDist = minPelvisDist;
    const targetPelvis = seat.center.clone().addScaledVector(fwd, pelvisDist);
    const dx = targetPelvis.x - pelvis.x;
    const dz = targetPelvis.z - pelvis.z;
    const dy = seat.y + 0.004 - minY;
    fig.rootGroup.position.x += dx;
    fig.rootGroup.position.z += dz;
    fig.rootGroup.position.y += dy;
    fig.rootGroup.updateMatrixWorld(true);

    // 脚：最低的皮肤顶点低于地面就提示（坐面太矮）；离地很多就提示悬空
    let footMin = Infinity;
    const pelvisY = this._bonePos(fig, 'pelvis').y;
    this._sampleSkin(fig, 4, (p) => {
      if (p.y < pelvisY - 0.3 * scale && p.y < footMin) footMin = p.y;
    });
    const parts = [`已坐到「${prop.label}」上`];
    if (appliedPose) parts.push('（先套用了自然坐姿）');
    if (footMin < -0.02) parts.push(`· 坐面较低，脚低于地面 ${Math.round(-footMin * 100)} cm：可拖脚踝把腿收回来`);
    else if (footMin > 0.05) parts.push(`· 坐面较高，双脚离地 ${Math.round(footMin * 100)} cm`);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
    this.requestRender();
    return { ok: true, message: parts.join(' '), seatY: seat.y, dy, footMin };
  }

  // ------------------------------------------------------------------ 2. 手 / 脚触碰表面
  get touchActive() {
    return !!this.touch;
  }

  startTouch(fig, boneName, onDone, mode = null) {
    if (!fig || !['hand_l', 'hand_r', 'foot_l', 'foot_r'].includes(boneName)) return false;
    this.touch = { fig, bone: boneName, onDone, mode };
    this.studioScene.canvas.classList.add('touch-picking');
    return true;
  }

  cancelTouch() {
    if (!this.touch) return;
    const done = this.touch.onDone;
    this.touch = null;
    this.studioScene.canvas.classList.remove('touch-picking');
    if (done) done(null);
  }

  _bindTouchPick() {
    const canvas = this.studioScene.canvas;
    let downX = 0;
    let downY = 0;
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        downX = e.clientX;
        downY = e.clientY;
      },
      true
    );
    canvas.addEventListener(
      'pointerup',
      (e) => {
        if (!this.touch || e.button !== 0) return;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return; // 转镜头，不算点选
        e.stopImmediatePropagation();
        const hit = this.pickSurface(e.clientX, e.clientY, this.touch.fig, this.touch.bone);
        const { fig, bone, onDone, mode } = this.touch;
        this.touch = null;
        canvas.classList.remove('touch-picking');
        let result = null;
        if (hit) result = this.touchAndLock(fig, bone, hit, mode);
        if (onDone) onDone(result || { ok: false, message: '没有点到表面' });
      },
      true
    );
  }

  /** 视口点选表面：道具、人偶（CPU 蒙皮）、地面。返回 { point, normal, label }。 */
  pickSurface(clientX, clientY, movingFig = null, movingBone = null) {
    const rect = this.studioScene.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const rc = this.raycaster;
    rc.far = Infinity;
    rc.setFromCamera(ndc, this.studioScene.camera);
    const candidates = [];
    const labels = new Map();
    const owners = new Map();
    for (const p of this.propMgr?.props || []) {
      if (!p.visible) continue;
      // 拿在这只手上的道具不能当作目标
      if (movingFig && p.figureId === movingFig.id && p.attachTo && movingBone && movingBone.startsWith('hand') && p.attachTo === `hand_${movingBone.slice(-1)}`) continue;
      candidates.push(p.mesh);
      labels.set(p.mesh, `道具「${p.label}」`);
      owners.set(p.mesh, { kind: 'prop', prop: p });
    }
    const box = new THREE.Box3();
    for (const f of this.mannequinMgr.figures) {
      if (f.visible === false) continue;
      box.setFromObject(f.skinnedMesh).expandByScalar(0.28);
      if (!rc.ray.intersectsBox(box)) continue;
      candidates.push(f.skinnedMesh);
      labels.set(f.skinnedMesh, f === movingFig ? '自己身上' : '另一个人偶');
      owners.set(f.skinnedMesh, { kind: 'figure', fig: f });
    }
    const hits = rc.intersectObjects(candidates, false);
    if (hits.length) return this._hitInfo(hits[0], rc.ray, labels.get(hits[0].object) || '表面', owners.get(hits[0].object));
    return this._groundHit(rc.ray);
  }

  /** 地面 y = 0；视线几乎平行地面时交点会在几十米外：当作没点到。 */
  _groundHit(ray) {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = ray.intersectPlane(plane, new THREE.Vector3());
    if (p && p.distanceTo(ray.origin) < 12) return { point: p, normal: new THREE.Vector3(0, 1, 0), label: '地面', kind: 'ground' };
    return null;
  }

  /**
   * 射线交点 → { point, normal, label, kind, fig|prop, face, bary }。人偶网格的射线检测按 LBS 算，这里换成与屏幕
   * 一致的 DQS 三角形：交点用重心坐标落到 DQS 三角形上，法线也取 DQS 三角形的。
   */
  _hitInfo(h, ray, label, owner = {}) {
    let normal;
    let point = h.point.clone();
    let bary = null;
    if (h.face) {
      normal = h.face.normal.clone();
      if (h.object.isSkinnedMesh) {
        const L = [h.face.a, h.face.b, h.face.c].map((i) => h.object.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(h.object.matrixWorld));
        const D = [h.face.a, h.face.b, h.face.c].map((i) => skinnedVertexWorld(h.object, i));
        bary = THREE.Triangle.getBarycoord(h.point, L[0], L[1], L[2], new THREE.Vector3());
        if (!bary || !Number.isFinite(bary.x)) bary = new THREE.Vector3(1 / 3, 1 / 3, 1 / 3);
        point = D[0].clone().multiplyScalar(bary.x).addScaledVector(D[1], bary.y).addScaledVector(D[2], bary.z);
        normal = D[1].clone().sub(D[0]).cross(D[2].clone().sub(D[0])).normalize();
      } else {
        normal.transformDirection(h.object.matrixWorld);
      }
      if (normal.dot(ray.direction) > 0) normal.negate();
    } else {
      normal = ray.direction.clone().negate();
    }
    return {
      point,
      normal,
      label,
      kind: owner.kind || 'surface',
      fig: owner.fig || null,
      prop: owner.prop || null,
      face: h.face ? { a: h.face.a, b: h.face.b, c: h.face.c } : null,
      bary: bary ? bary.toArray() : null,
    };
  }

  /** 锁骨节律记录（joints._applyClavicleRhythm）要和锁骨一起存 / 取，否则恢复后两者对不上，下一次 IK 会算错。 */
  _saveRhythm(fig) {
    const r = fig._clavRhythm;
    return r ? Object.fromEntries(Object.entries(r).map(([k, q]) => [k, q.clone()])) : undefined;
  }

  _savePose(fig) {
    const out = { bones: {}, rhythm: this._saveRhythm(fig) };
    for (const [k, b] of Object.entries(fig.bones)) out.bones[k] = [b.quaternion.clone(), b.position.clone()];
    return out;
  }

  _restorePose(fig, saved) {
    for (const [k, [q, p]] of Object.entries(saved.bones)) {
      const b = fig.bones[k];
      if (!b) continue;
      b.quaternion.copy(q);
      b.position.copy(p);
    }
    fig._clavRhythm = this._saveRhythm({ _clavRhythm: saved.rhythm });
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }

  /** 用拖拽同一套 IK（含够不着时锁骨 / 脊柱前探）把腕 / 踝关节移到 target，完成后清掉拖拽状态。 */
  _ikTo(fig, boneName, target) {
    this.joints.beginHandleDrag(fig, boneName);
    const eff = this.joints.effectorWorldPosition(fig, boneName);
    const handle = this.joints.handleWorldPosition(fig, boneName);
    this.joints.dragHandleTo(fig, boneName, target.clone().add(handle.sub(eff)));
    this.joints._drag = null;
  }

  /**
   * 手掌 / 脚底贴到 point（法线 normal 指向表面外）。
   * 手：掌心朝向和掌心中心由指骨位置实时求出（同 ?probe=hand_axes 的定义），不依赖左右手骨骼轴约定。
   *   在表面内试 9 个手指朝向（当前朝向的投影 + 每 45° 一个），每个朝向先定手的朝向、再迭代修正腕位置
   *   让掌心中心落到点上；按「掌心位置误差 + 掌心朝向误差」取最好的。手腕限位挡住时（推墙、举手过头）
   *   会自动换成手腕能做到的朝向，而不是硬拧到一半。
   * 脚：脚底法线用静止姿势的世界向上换算到脚骨局部坐标；踝关节在脚底以上约 0.05 H。
   */
  placeLimbOn(fig, boneName, point, normal, label = '表面', { mode = null } = {}) {
    const isHand = boneName.startsWith('hand');
    const n = normal.clone().normalize();
    const scale = fig.rootGroup.scale.y || 1;
    const H = this._figHeight(fig);
    const bone = fig.bones[boneName];
    if (!bone) return { ok: false, message: '找不到这个关节' };
    const what = isHand ? '手' : '脚';

    if (!isHand) {
      // 脚底法线（骨骼局部）转到 n，绕 n 的朝向保持不变：最小旋转
      const curQ = bone.getWorldQuaternion(new THREE.Quaternion());
      const upWorld = this._restUpLocal(fig, boneName).clone().applyQuaternion(curQ);
      const desiredQ = new THREE.Quaternion().setFromUnitVectors(upWorld, n).multiply(curQ);
      const target = point.clone().addScaledVector(n, 0.05 * H);
      for (let k = 0; k < 2; k++) {
        this._ikTo(fig, boneName, target);
        this._setBoneWorldQuat(fig, boneName, desiredQ, true);
        fig.rootGroup.updateMatrixWorld(true);
      }
      const reached = bone.getWorldPosition(new THREE.Vector3()).distanceTo(target);
      this._finishPlace(fig);
      if (reached > 0.04 * scale) {
        return { ok: true, partial: true, message: `${what}够不到${label}（差 ${(reached * 100).toFixed(0)} cm）：已尽量伸过去，可以移动人偶再试`, reached };
      }
      return { ok: true, message: `${what}已贴到${label}`, reached };
    }

    const side = boneName.slice(-1);
    const frame0 = this._palmFrame(fig, side);
    if (!frame0) return { ok: false, message: '找不到手指骨骼' };
    const spec = TOUCH_MODES[mode] || null;
    const part = spec ? spec.label : '手';
    // 接触点、接触处的手外法线 cn、手指方向：在当前姿势下求一次，换到手骨局部（贴合时手指不动，手是刚体）
    const tp = this._handTouchPoint(fig, side, mode);
    if (!tp) return { ok: false, message: '找不到手指骨骼' };
    const q0inv = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
    const ptLocal = bone.worldToLocal(tp.point.clone());
    const cnLocal = tp.cn.clone().applyQuaternion(q0inv);
    const fLocal = tp.fingers.clone().applyQuaternion(q0inv);
    const start = this._savePose(fig);
    const Pt = n.clone().negate();
    // 表面内的手指方向候选
    const cur = frame0.fingers.clone().addScaledVector(n, -frame0.fingers.dot(n));
    if (cur.lengthSq() < 1e-6) cur.copy(frame0.thumb).addScaledVector(n, -frame0.thumb.dot(n));
    cur.normalize();
    const v = new THREE.Vector3().crossVectors(n, cur).normalize();
    const cands = [cur.clone()];
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      cands.push(cur.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a)));
    }
    // z 轴严格取接触法线，x 轴取手指方向在垂直面内的分量（指尖方式两者成 45°，不能反过来正交化）
    const basis = (zDir, xHint) => {
      const z = zDir.clone().normalize();
      const x = xHint.clone().addScaledVector(z, -xHint.dot(z)).normalize();
      const y = new THREE.Vector3().crossVectors(z, x);
      return new THREE.Matrix4().makeBasis(x, y, z);
    };
    const surfaceOffset = (spec ? 0.0015 : 0.004) * scale;
    const goal = point.clone().addScaledVector(n, surfaceOffset);
    let best = null;
    const tried = [];
    for (let ci = 0; ci < cands.length; ci++) {
      this._restorePose(fig, start);
      const Ft = cands[ci];
      const corr = new THREE.Vector3();
      let lastQ = null;
      for (let it = 0; it < 4; it++) {
        // 以当前手的朝向为起点，求把（手指, 接触法线）转到（Ft, -n）的世界朝向
        const curQ = bone.getWorldQuaternion(new THREE.Quaternion());
        const cnW = cnLocal.clone().applyQuaternion(curQ);
        const fW = fLocal.clone().applyQuaternion(curQ);
        const R = new THREE.Quaternion().setFromRotationMatrix(basis(Pt, Ft).multiply(basis(cnW, fW).transpose()));
        const desiredQ = R.multiply(curQ);
        lastQ = desiredQ.clone();
        const wrist = goal.clone().sub(ptLocal.clone().applyQuaternion(desiredQ)).sub(corr);
        this._ikTo(fig, boneName, wrist);
        this._setBoneWorldQuat(fig, boneName, desiredQ, true);
        fig.rootGroup.updateMatrixWorld(true);
        // 手腕被限位夹住后接触点偏了：把残差加回腕目标再解一次
        corr.add(bone.localToWorld(ptLocal.clone()).sub(goal));
      }
      const posErr = bone.localToWorld(ptLocal.clone()).distanceTo(goal);
      const facing = cnLocal.clone().applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion())).dot(Pt);
      const keep = (1 - Ft.dot(cur)) * 0.5; // 0..1，偏离原来手指方向的程度
      const score = (posErr / scale) * 20 + (1 - facing) + keep * 0.15;
      const r = { score, posErr, facing, keep, Q: lastQ, pose: this._savePose(fig) };
      tried.push(r);
      if (!best || score < best.score) best = r;
    }
    // 手腕限位挡住时只调手腕不够（指尖离腕约 20 cm，差十几度就偏几厘米；推墙时掌心也够不到）：对得分最好的
    // 几个方向再用接触锁定的求解（肘向搜索 + 手指在表面内转一点）在同一目标上解一次
    if (best.posErr > 0.003 * scale || best.facing < 0.9) {
      tried.sort((a, b) => a.score - b.score);
      for (const r of tried.slice(0, mode === 'tips' ? tried.length : 3)) {
        this._restorePose(fig, r.pose);
        const tmp = { bone: boneName, limbPt: ptLocal.toArray(), relQ: r.Q.toArray(), gap: surfaceOffset, target: { kind: 'fixed', p: point.toArray(), n: n.toArray() } };
        this._solveContact(fig, tmp);
        fig.rootGroup.updateMatrixWorld(true);
        const posErr = bone.localToWorld(ptLocal.clone()).distanceTo(goal);
        const facing = cnLocal.clone().applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion())).dot(Pt);
        const score = (posErr / scale) * 20 + (1 - facing) + r.keep * 0.15;
        if (score < best.score) best = { score, posErr, facing, pose: this._savePose(fig) };
      }
    }
    this._restorePose(fig, best.pose);
    this._finishPlace(fig);
    // 接触点换到承载它的骨骼（指尖 = 中指末节）的局部坐标，锁定时用
    const carrier = fig.bones[tp.carrier] || bone;
    const place = {
      mode: spec ? mode : null,
      carrier: carrier.name,
      local: carrier.worldToLocal(bone.localToWorld(ptLocal.clone())).toArray(),
      gap: surfaceOffset,
    };
    const res = { ok: true, reached: best.posErr, facing: best.facing, place };
    if (best.posErr > 0.04 * scale) {
      return { ...res, partial: true, message: `${part}够不到${label}（差 ${(best.posErr * 100).toFixed(0)} cm）：已尽量伸过去，可以移动人偶再试` };
    }
    if (best.facing < 0.75) {
      const what2 = spec ? `${part}没能完全对准表面` : '掌心没能完全贴平';
      return { ...res, partial: true, message: `${part}已碰到${label}，但手腕转到极限，${what2}（可调整肘部或身体朝向后再试）` };
    }
    return { ...res, message: `${part}已贴到${label}` };
  }

  /**
   * 手在某种触碰方式下的接触点（世界坐标，在皮肤上）、接触处的手外法线 cn、手指方向、承载接触点的骨骼。
   * 掌根 / 掌心：沿「手腕 → 中指根」轴取 t，从掌心一侧往回打射线，只认手掌本身的三角形（studio 模型放松时拇指
   *   盖在掌面上，先打到的是拇指）；掌根的 cn 往手腕方向倾 lift 度，贴合后手指抬离表面。
   * 指尖：中指末节；沿指骨方向从外往回打射线量出指尖长度，再在「指尖 + 指腹」的 45° 方向上取皮肤点。
   *   接触点挂在末节骨骼上，之后改手势，接触点跟着手指走。
   */
  _handTouchPoint(fig, side, mode) {
    const fr = this._palmFrame(fig, side);
    if (!fr) return null;
    const handName = `hand_${side}`;
    const spec = TOUCH_MODES[mode];
    if (!spec) return { carrier: handName, point: fr.palmCenter.clone(), cn: fr.palm.clone(), fingers: fr.fingers.clone() };
    const scale = fig.rootGroup.scale.y || 1;
    const names = Object.keys(fig.bones);
    const find = (re) => names.find((nm) => re.test(nm) && nm.endsWith(`_${side}`));
    const wp = (nm) => fig.bones[nm].getWorldPosition(new THREE.Vector3());
    const mesh = fig.skinnedMesh;
    fig.rootGroup.updateMatrixWorld(true);
    mesh.boundingSphere = null; // 蒙皮网格的包围球按当时姿势缓存，手动过之后射线可能被它挡掉
    const rc = new THREE.Raycaster();
    const cast = (origin, dir, okBone) => {
      rc.set(origin, dir.clone().normalize());
      rc.far = 0.3 * scale;
      for (const h of rc.intersectObject(mesh, false)) {
        if (h.face && okBone(this._dominantBone(mesh, [h.face.a, h.face.b, h.face.c])?.name || '')) return this._hitInfo(h, rc.ray, '', { kind: 'figure', fig }).point;
      }
      return null;
    };
    if (mode !== 'tips') {
      const h = wp(handName);
      const L = h.distanceTo(wp(find(/^middle_01/)));
      const a = h.addScaledVector(fr.fingers, spec.t * L);
      const point =
        cast(a.clone().addScaledVector(fr.palm, 0.12 * scale), fr.palm.clone().negate(), (nm) => nm === handName) ||
        a.clone().addScaledVector(fr.palm, fr.width * 0.4);
      const lift = THREE.MathUtils.degToRad(spec.lift);
      const cn = fr.palm.clone().multiplyScalar(Math.cos(lift)).addScaledVector(fr.fingers, -Math.sin(lift)).normalize();
      return { carrier: handName, point, cn, fingers: fr.fingers.clone() };
    }
    // 指尖：手掌轴线朝表面压下 pitch 度（与手指弯曲无关：studio_female 放松时手指微微反翘，按指骨方向定倾角
    // 会要求手几乎竖着点下去，手腕做不到）；接触点 = 中指末节皮肤在这个方向上最突出的点（支撑点，DQS 蒙皮后）
    const n3 = find(/^middle_03/);
    if (!n3) return null;
    const pitch = THREE.MathUtils.degToRad(spec.pitch);
    const cn = fr.palm.clone().multiplyScalar(Math.cos(pitch)).addScaledVector(fr.fingers, Math.sin(pitch)).normalize();
    const bi = mesh.skeleton.bones.indexOf(fig.bones[n3]);
    const si = mesh.geometry.attributes.skinIndex;
    const sw = mesh.geometry.attributes.skinWeight;
    const v = new THREE.Vector3();
    const pts = [];
    for (let i = 0; i < si.count; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bi) w += sw.getComponent(i, k);
      if (w < 0.5) continue;
      skinnedVertexWorld(mesh, i, v);
      pts.push([v.dot(cn), v.clone()]);
    }
    let point;
    if (pts.length) {
      pts.sort((x, y) => y[0] - x[0]);
      // 最突出的几个顶点取平均，并放回到最突出的那一层上（免得单个顶点的网格噪声）
      const top = pts.slice(0, Math.min(4, pts.length));
      point = top.reduce((acc, [, p]) => acc.add(p), new THREE.Vector3()).multiplyScalar(1 / top.length);
      point.addScaledVector(cn, top[0][0] - point.dot(cn));
    } else {
      point = wp(n3).addScaledVector(cn, 0.008 * scale);
    }
    return { carrier: n3, point, cn, fingers: fr.fingers.clone() };
  }

  _finishPlace(fig) {
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
    this.requestRender();
  }


  // ------------------------------------------------------------------ 4. 接触锁定（v10.9）
  /** 触碰（贴合）并锁定：这只手 / 脚原来的锁定先解除；贴合成功后锁到点中的人偶 / 道具 / 地面。 */
  touchAndLock(fig, boneName, hit, mode = null) {
    this.unlockContact(fig, boneName, { silent: true });
    const check = this._lockAllowed(fig, boneName, hit);
    const result = this.placeLimbOn(fig, boneName, hit.point, hit.normal, hit.label, { mode: boneName.startsWith('hand') ? mode : null });
    if (!result.ok) return result;
    if (!check.ok) return { ...result, message: `${result.message}（${check.message}，没有锁定）` };
    const c = this.lockFromHit(fig, boneName, hit, result.place);
    if (c) {
      this.enforceLocks({ force: true });
      result.locked = true;
      result.message += ' · 已锁定接触（之后调整任一方都保持贴合；拖这只手会沿表面滑动）';
    }
    return result;
  }

  /** 同一条肢体上的皮肤不能当锁定目标（手动、目标也跟着动，永远追不上）。 */
  _lockAllowed(fig, boneName, hit) {
    if (!hit || !hit.kind || hit.kind === 'surface') return { ok: false, message: '这个表面不能锁定' };
    if (hit.kind !== 'figure' || hit.fig !== fig || !hit.face) return { ok: true };
    const mesh = fig.skinnedMesh;
    const root = fig.bones[LIMB_ROOT_OF_END[boneName]];
    if (!root) return { ok: true };
    const limbBones = new Set();
    root.traverse((o) => limbBones.add(o));
    const si = mesh.geometry.attributes.skinIndex;
    const sw = mesh.geometry.attributes.skinWeight;
    let w = 0;
    for (const vi of [hit.face.a, hit.face.b, hit.face.c]) {
      for (let k = 0; k < 4; k++) {
        if (limbBones.has(mesh.skeleton.bones[si.getComponent(vi, k)])) w += sw.getComponent(vi, k);
      }
    }
    if (w / 3 > 0.3) return { ok: false, message: `不能锁定在同一条${boneName.startsWith('hand') ? '手臂' : '腿'}上` };
    return { ok: true };
  }

  /** 人偶网格的标识：换模型 / 换装后顶点编号失效，需要重新锚定。 */
  _meshKey(fig) {
    return `${fig.modelKey}:${fig.skinnedMesh.geometry.attributes.position.count}`;
  }

  /** 三角形顶点权重最大的骨骼（锚点坐标系的朝向跟着它转）。 */
  _dominantBone(mesh, tri) {
    const si = mesh.geometry.attributes.skinIndex;
    const sw = mesh.geometry.attributes.skinWeight;
    const acc = new Map();
    for (const vi of tri) {
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(vi, k);
        if (!w) continue;
        const b = mesh.skeleton.bones[si.getComponent(vi, k)];
        acc.set(b, (acc.get(b) || 0) + w);
      }
    }
    let best = null;
    let bw = -1;
    for (const [b, w] of acc) if (w > bw) { best = b; bw = w; }
    return best;
  }

  /** 由点选结果建立锚点（target）。 */
  _makeTarget(hit) {
    if (hit.kind === 'figure' && hit.fig && hit.face) {
      const tfig = hit.fig;
      const mesh = tfig.skinnedMesh;
      tfig.rootGroup.updateMatrixWorld(true);
      const tri = [hit.face.a, hit.face.b, hit.face.c];
      const bary = hit.bary || [1 / 3, 1 / 3, 1 / 3];
      const D = tri.map((i) => skinnedVertexWorld(mesh, i));
      const raw = D[1].clone().sub(D[0]).cross(D[2].clone().sub(D[0])).normalize();
      const nSign = raw.dot(hit.normal) < 0 ? -1 : 1;
      const bone = this._dominantBone(mesh, tri) || tfig.bones.pelvis;
      const bq = bone.getWorldQuaternion(new THREE.Quaternion());
      const nLocal = raw.clone().multiplyScalar(nSign).applyQuaternion(bq.clone().invert());
      return {
        kind: 'figure',
        figId: tfig.id,
        tri,
        bary: bary.map((v) => Math.max(0, v)),
        bone: bone.name,
        nLocal: nLocal.toArray(),
        nSign,
        meshKey: this._meshKey(tfig),
        label: regionLabel(bone.name),
      };
    }
    if (hit.kind === 'prop' && hit.prop) {
      const mesh = hit.prop.mesh;
      mesh.updateMatrixWorld(true);
      const local = mesh.worldToLocal(hit.point.clone());
      // 法线换到局部：n_l ∝ Mᵀ n_w（世界法线 = (M⁻ᵀ n_l) 归一化）
      const m3 = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).transpose();
      const nl = hit.normal.clone().applyMatrix3(m3).normalize();
      return { kind: 'prop', propId: hit.prop.id, p: local.toArray(), n: nl.toArray(), label: `道具「${hit.prop.label}」` };
    }
    if (hit.kind === 'ground') return { kind: 'ground', p: hit.point.toArray(), n: [0, 1, 0], label: '地面' };
    return null;
  }

  _figById(id) {
    return this.mannequinMgr.figures.find((f) => f.id === id) || null;
  }

  _propById(id) {
    return (this.propMgr?.props || []).find((p) => p.id === id) || null;
  }

  /** 目标是否还存在（人偶 / 道具被删掉 → 接触作废）。 */
  _targetExists(t) {
    if (t.kind === 'figure') return !!this._figById(t.figId);
    if (t.kind === 'prop') return !!this._propById(t.propId);
    return t.kind === 'ground';
  }

  /** 目标暂时不可用（被隐藏）：接触保留但暂停求解。 */
  _targetHidden(t) {
    if (t.kind === 'figure') return this._figById(t.figId)?.visible === false;
    if (t.kind === 'prop') return this._propById(t.propId)?.visible === false;
    return false;
  }

  /** 换模型 / 换装后三角形编号失效：用上次的世界位置在新网格上找最近的顶点重新锚定，朝向按旧坐标系换算。 */
  _reanchor(t, tfig) {
    const mesh = tfig.skinnedMesh;
    const count = mesh.geometry.attributes.position.count;
    const lastP = t.lastP ? new THREE.Vector3().fromArray(t.lastP) : tfig.bones.pelvis.getWorldPosition(new THREE.Vector3());
    tfig.rootGroup.updateMatrixWorld(true);
    let best = -1;
    let bd = Infinity;
    const v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
      const d = v.distanceToSquared(lastP);
      if (d < bd) { bd = d; best = i; }
    }
    const index = mesh.geometry.index;
    let tri = null;
    if (index) {
      const arr = index.array;
      for (let k = 0; k < arr.length; k += 3) {
        if (arr[k] === best || arr[k + 1] === best || arr[k + 2] === best) { tri = [arr[k], arr[k + 1], arr[k + 2]]; break; }
      }
    } else {
      const k = best - (best % 3);
      tri = [k, k + 1, k + 2];
    }
    if (!tri) return false;
    const bary = tri.map((i) => (i === best ? 1 : 0));
    const D = tri.map((i) => skinnedVertexWorld(mesh, i));
    const raw = D[1].clone().sub(D[0]).cross(D[2].clone().sub(D[0])).normalize();
    const lastN = t.lastN ? new THREE.Vector3().fromArray(t.lastN) : raw;
    const nSign = raw.dot(lastN) < 0 ? -1 : 1;
    const bone = this._dominantBone(mesh, tri) || tfig.bones.pelvis;
    const bq = bone.getWorldQuaternion(new THREE.Quaternion());
    Object.assign(t, {
      tri,
      bary,
      bone: bone.name,
      nSign,
      nLocal: raw.clone().multiplyScalar(nSign).applyQuaternion(bq.clone().invert()).toArray(),
      meshKey: this._meshKey(tfig),
    });
    return true;
  }

  /**
   * 锚点当前的世界坐标系：{ p 点, n 外法线, q 朝向 }。
   * 人偶：点 = DQS 蒙皮三角形上的重心坐标点；朝向 = 主导骨骼的朝向，再按"锁定时法线在骨骼里的方向 → 现在的三角形法线"
   * 做最小旋转修正（跟随皮肤，又不受单个小三角形切向抖动影响）。道具：局部坐标；地面：固定点。
   */
  _anchorFrame(t) {
    if (t.kind === 'fixed') {
      // 贴合时的临时目标：世界坐标的点和法线，锚点朝向 = 单位（relQ 就是世界朝向）
      return { p: new THREE.Vector3().fromArray(t.p), n: new THREE.Vector3().fromArray(t.n).normalize(), q: new THREE.Quaternion() };
    }
    if (t.kind === 'ground') {
      return { p: new THREE.Vector3().fromArray(t.p), n: new THREE.Vector3(0, 1, 0), q: new THREE.Quaternion() };
    }
    if (t.kind === 'prop') {
      const prop = this._propById(t.propId);
      if (!prop) return null;
      const mesh = prop.mesh;
      const p = new THREE.Vector3().fromArray(t.p).applyMatrix4(mesh.matrixWorld);
      const n = new THREE.Vector3().fromArray(t.n).applyMatrix3(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)).normalize();
      const q = mesh.getWorldQuaternion(new THREE.Quaternion());
      return { p, n, q };
    }
    const tfig = this._figById(t.figId);
    if (!tfig) return null;
    if (t.meshKey !== this._meshKey(tfig) && !this._reanchor(t, tfig)) return null;
    tfig.rootGroup.updateMatrixWorld(true);
    const mesh = tfig.skinnedMesh;
    const D = t.tri.map((i) => skinnedVertexWorld(mesh, i));
    const p = D[0].clone().multiplyScalar(t.bary[0]).addScaledVector(D[1], t.bary[1]).addScaledVector(D[2], t.bary[2]);
    const n = D[1].clone().sub(D[0]).cross(D[2].clone().sub(D[0])).normalize().multiplyScalar(t.nSign);
    const bone = mesh.skeleton.getBoneByName(t.bone) || tfig.bones.pelvis;
    const bq = bone.getWorldQuaternion(new THREE.Quaternion());
    const nb = new THREE.Vector3().fromArray(t.nLocal).applyQuaternion(bq);
    const q = new THREE.Quaternion().setFromUnitVectors(nb, n).multiply(bq);
    t.lastP = p.toArray().map((x) => +x.toFixed(5));
    t.lastN = n.toArray().map((x) => +x.toFixed(4));
    return { p, n, q };
  }

  /** 手：掌心中心；脚：脚底（踝关节沿脚底法线往下 0.05 H），换到骨骼局部坐标。 */
  _limbContactPoint(fig, boneName) {
    const bone = fig.bones[boneName];
    if (boneName.startsWith('hand')) {
      const fr = this._palmFrame(fig, boneName.slice(-1));
      return fr ? fr.palmCenter : bone.getWorldPosition(new THREE.Vector3());
    }
    const q = bone.getWorldQuaternion(new THREE.Quaternion());
    const up = this._restUpLocal(fig, boneName).clone().applyQuaternion(q);
    return bone.getWorldPosition(new THREE.Vector3()).addScaledVector(up, -0.05 * this._figHeight(fig));
  }

  /** 按点选结果锁定当前手 / 脚的接触（姿势已贴好）。返回接触记录。 */
  lockFromHit(fig, boneName, hit, place = null) {
    if (!LIMB_OF_END[boneName] || !fig.bones[boneName]) return null;
    const target = this._makeTarget(hit);
    if (!target) return null;
    return this._lockTarget(fig, boneName, target, place);
  }

  /**
   * 按目标锁定当前手 / 脚（姿势已贴好）。place = placeLimbOn 返回的接触点（触碰方式、承载骨骼、局部坐标、间隙）；
   * 不给时用 v10.9 的掌心点 / 脚底点。接触点挂在手指骨骼上时记 ptBone，求解时再换回手骨局部。
   */
  _lockTarget(fig, boneName, target, place = null) {
    fig.rootGroup.updateMatrixWorld(true);
    const F = this._anchorFrame(target);
    if (!F) return null;
    const bone = fig.bones[boneName];
    const scale = fig.rootGroup.scale.y || 1;
    const carrier = place && fig.bones[place.carrier];
    const limbPt = carrier ? new THREE.Vector3().fromArray(place.local) : bone.worldToLocal(this._limbContactPoint(fig, boneName));
    const relQ = F.q.clone().invert().multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
    const c = {
      id: `ct${Date.now().toString(36)}${++this._contactSeq}`,
      bone: boneName,
      limbPt: limbPt.toArray(),
      relQ: relQ.toArray(),
      gap: place ? place.gap : boneName.startsWith('hand') ? 0.004 * scale : 0,
      target,
    };
    if (place?.mode) c.mode = place.mode;
    if (carrier && carrier !== bone) c.ptBone = carrier.name;
    this.unlockContact(fig, boneName, { silent: true });
    fig.contacts = [...(fig.contacts || []), c];
    this._notify();
    return c;
  }

  /** 接触点在手 / 脚骨局部坐标里的位置（挂在手指上的接触点按手指当前姿势换算）。 */
  _contactLocal(fig, c) {
    const v = new THREE.Vector3().fromArray(c.limbPt);
    const pb = c.ptBone && fig.bones[c.ptBone];
    if (!pb) return v;
    return fig.bones[c.bone].worldToLocal(pb.localToWorld(v));
  }

  /** 已锁定的手换一种触碰方式：目标不变，按新方式在原接触点重新贴合并锁定。 */
  changeTouchMode(fig, boneName, mode) {
    const c = this.getContact(fig, boneName);
    if (!c || !boneName.startsWith('hand') || !TOUCH_MODES[mode]) return null;
    fig.rootGroup.updateMatrixWorld(true);
    const F = this._anchorFrame(c.target);
    if (!F) return null;
    const target = JSON.parse(JSON.stringify(c.target, (k, v) => (k.startsWith('_') ? undefined : v)));
    const label = target.label || '表面';
    const result = this.placeLimbOn(fig, boneName, F.p, F.n, label, { mode });
    if (!result.ok) return result;
    this.unlockContact(fig, boneName, { silent: true });
    const nc = this._lockTarget(fig, boneName, target, result.place);
    if (nc) {
      this.enforceLocks({ force: true });
      result.locked = true;
    }
    return result;
  }

  getContact(fig, boneName) {
    return (fig?.contacts || []).find((c) => c.bone === boneName) || null;
  }

  isLocked(fig, boneName) {
    return !!this.getContact(fig, boneName);
  }

  unlockContact(fig, boneName, { silent = false } = {}) {
    if (!fig || !fig.contacts) return false;
    const n = fig.contacts.length;
    fig.contacts = fig.contacts.filter((c) => c.bone !== boneName);
    const changed = fig.contacts.length !== n;
    if (changed && !silent) this._notify();
    return changed;
  }

  unlockAll() {
    let n = 0;
    for (const f of this.mannequinMgr.figures) {
      n += (f.contacts || []).length;
      f.contacts = [];
    }
    if (n) this._notify();
    return n;
  }

  /** 场景里全部接触（给界面列表）：{ fig, contact, ownerLabel, targetLabel, state }。 */
  listContacts() {
    const out = [];
    const figs = this.mannequinMgr.figures;
    const figName = (f) => `人偶 ${figs.indexOf(f) + 1}`;
    for (const f of figs) {
      for (const c of f.contacts || []) {
        const t = c.target;
        let where = t.label || '';
        if (t.kind === 'figure') {
          const tf = this._figById(t.figId);
          where = tf === f ? `自己的${t.label}` : `${tf ? figName(tf) : '?'} 的${t.label}`;
        }
        out.push({ fig: f, contact: c, ownerLabel: `${figName(f)} ${END_LABEL[c.bone]}${TOUCH_MODES[c.mode] ? `·${TOUCH_MODES[c.mode].label}` : ''}`, targetLabel: where, state: c._state || null });
      }
    }
    return out;
  }

  _notify(message = null) {
    if (this.onContactsChanged) this.onContactsChanged(message);
  }

  /** 接触点误差：{ posMm, angDeg }（selftest 与列表显示用）。 */
  contactError(fig, c) {
    const F = this._anchorFrame(c.target);
    if (!F) return null;
    const bone = fig.bones[c.bone];
    fig.rootGroup.updateMatrixWorld(true);
    const goal = F.p.clone().addScaledVector(F.n, c.gap);
    const P = bone.localToWorld(this._contactLocal(fig, c));
    const Qd = F.q.clone().multiply(new THREE.Quaternion().fromArray(c.relQ));
    const Qc = bone.getWorldQuaternion(new THREE.Quaternion());
    const nHand = F.n.clone().applyQuaternion(Qd.clone().invert());
    return {
      posMm: P.distanceTo(goal) * 1000,
      angDeg: THREE.MathUtils.radToDeg(Qc.angleTo(Qd)), // 与锁定时相对朝向的总偏差
      tiltDeg: THREE.MathUtils.radToDeg(nHand.applyQuaternion(Qc).angleTo(F.n)), // 掌心 / 脚底法线偏离
    };
  }

  /**
   * 把一条接触送回目标：目标朝向 Qd = 锚点朝向 × 锁定时的相对朝向；腕 / 踝目标 = 目标点 − Qd 下的接触点偏移。
   * 1. 双骨 IK（保持当前肘 / 膝弯曲平面，与"钉住"同一套）+ 恢复手 / 脚朝向，腕限位造成的接触点残差加回腕目标再解。
   * 2. 腕 / 踝限位挡住了朝向时：肘 / 膝绕「肩→腕」轴转一转（肘、膝是铰链，前臂朝向只能靠这个自由度改），先粗后细；
   *    还不行就允许手指在表面内转一点（φ，掌心仍贴着表面），φ 记在接触上（随快照保存），下一帧从这里开始，
   *    不用每帧重新搜索；目标一动就先试试能否回到 φ = 0。
   * 评分：位置误差最重要，其次掌心 / 脚底法线，手指在表面内的方向最次。手臂够不着时先让锁骨 / 脊柱前探（_reachAssist）。
   * 返回是否改动了姿势。
   */
  _solveContact(fig, c) {
    const F = this._anchorFrame(c.target);
    if (!F) return false;
    const bone = fig.bones[c.bone];
    const limb = LIMB_OF_END[c.bone];
    if (!bone || !limb) return false;
    const goal = F.p.clone().addScaledVector(F.n, c.gap);
    const Qd = F.q.clone().multiply(new THREE.Quaternion().fromArray(c.relQ));
    const limbLocal = this._contactLocal(fig, c);
    const P = bone.localToWorld(limbLocal.clone());
    const Qc = bone.getWorldQuaternion(new THREE.Quaternion());
    const phi0 = c.phi || 0;
    const Q0 = phi0 ? new THREE.Quaternion().setFromAxisAngle(F.n, phi0).multiply(Qd) : Qd;
    const err0 = P.distanceTo(goal);
    if (err0 < POS_OK && Qc.angleTo(Q0) < ANG_OK) {
      c._state = { posMm: err0 * 1000, angDeg: THREE.MathUtils.radToDeg(Qc.angleTo(Qd)), tiltDeg: 0, miss: false };
      c._last = null;
      return false;
    }
    // 目标和这只手都没变（上次已尽力，例如够不到）：不重复求解，免得每帧都在改骨骼
    const L = c._last;
    if (L && L.goal.distanceTo(goal) < 1e-4 && L.Qd.angleTo(Qd) < 1e-3 && L.P.distanceTo(P) < 1e-4 && L.Qc.angleTo(Qc) < 1e-3) return false;

    const scale = fig.rootGroup.scale.y || 1;
    const bonePos = bone.getWorldPosition(new THREE.Vector3());
    // 接触点相对腕 / 踝骨原点的偏移（手的局部坐标）→ 任一目标朝向下的腕目标
    const offLocal = P.clone().sub(bonePos).applyQuaternion(Qc.clone().invert());
    const wristFor = (Qt) => goal.clone().sub(offLocal.clone().applyQuaternion(Qt));
    const targetQ = (phi) => (phi ? new THREE.Quaternion().setFromAxisAngle(F.n, phi).multiply(Qd) : Qd);
    if (c.bone.startsWith('hand')) this.joints._reachAssist(fig, limb, wristFor(Q0));
    const nHand = F.n.clone().applyQuaternion(Qd.clone().invert());
    const score = (r) => {
      r.tilt = nHand.clone().applyQuaternion(r.Qc).angleTo(F.n);
      r.ang = r.Qc.angleTo(Qd);
      return (r.err / scale) * 20 + r.tilt + 0.25 * r.ang + 0.1 * (Math.abs(r.d) / Math.PI);
    };
    const chain = this._chainBones(fig, limb);
    const save = () => ({ q: chain.map((b) => b.quaternion.clone()), rhythm: this._saveRhythm(fig) });
    const load = (st) => {
      chain.forEach((b, i) => b.quaternion.copy(st.q[i]));
      fig._clavRhythm = this._saveRhythm({ _clavRhythm: st.rhythm });
      fig.rootGroup.updateMatrixWorld(true);
    };
    const start = save();
    const attempt = (phi, poleDir, d, iters) => {
      load(start);
      const Qt = targetQ(phi);
      const r = this._ikAttempt(fig, c, limb, goal, Qt, limbLocal, wristFor(Qt), poleDir, iters);
      r.phi = phi;
      r.d = d;
      r.score = score(r);
      r.okQ = r.Qc.angleTo(Qt) < 0.035;
      r.state = save();
      return r;
    };
    let best = attempt(phi0, null, 0, 3);
    // 曾经让手指在表面内转过：先试试能不能回到原朝向
    if (phi0) {
      const r = attempt(0, null, 0, 3);
      if (r.okQ && r.err < 0.002 * scale) best = r;
    }
    if (!best.okQ || best.err > 0.002 * scale) {
      const spec = this._limbSpec(limb);
      load(start);
      const A = fig.bones[spec.root].getWorldPosition(new THREE.Vector3());
      const Bm = fig.bones[spec.mid].getWorldPosition(new THREE.Vector3());
      const axis = wristFor(Q0).sub(A).normalize();
      const bend = Bm.clone().sub(A);
      bend.addScaledVector(axis, -bend.dot(axis));
      if (bend.lengthSq() > 1e-8) {
        bend.normalize();
        const deg = THREE.MathUtils.degToRad;
        const consider = (r) => {
          if (r.score < best.score) best = r;
        };
        const pole = (d) => bend.clone().applyAxisAngle(axis, d);
        // v10.11 拖动时目标每帧只挪一点，上一帧已经搜到的肘向就是现在的弯曲平面（d = 0 附近）：
        // 目标离上次全范围搜索不到 2 cm 时只在附近搜；挪远了（或强制重解）才重新全范围搜索
        const wide = !c._wide || c._wide.distanceTo(goal) > 0.02 * scale;
        if (wide) c._wide = goal.clone();
        for (const d of wide ? [-50, -25, -10, 10, 25, 50] : [-10, 10]) consider(attempt(best.phi, pole(deg(d)), deg(d), 2));
        const d0 = best.d;
        for (const d of [-5, 5]) consider(attempt(best.phi, pole(d0 + deg(d)), d0 + deg(d), 2));
        if (best.ang > 0.06) {
          const p0 = best.phi;
          for (const dp of wide ? [-60, -40, -20, 20, 40, 60] : [-20, 20]) consider(attempt(p0 + deg(dp), pole(best.d), best.d, 2));
        }
      }
    }
    // 选定的肘向 / 手指朝向下再精修一次位置（保持当前弯曲平面）
    load(best.state);
    const Qb = targetQ(best.phi);
    const pol = this._ikAttempt(fig, c, limb, goal, Qb, limbLocal, wristFor(Qb), null, 3);
    pol.d = best.d;
    if (score(pol) > best.score + 1e-4) load(best.state);
    c.phi = +best.phi.toFixed(4);
    fig.rootGroup.updateMatrixWorld(true);
    const P2 = bone.localToWorld(limbLocal.clone());
    const Qc2 = bone.getWorldQuaternion(new THREE.Quaternion());
    const err = P2.distanceTo(goal);
    c._last = { goal, Qd, P: P2.clone(), Qc: Qc2 };
    c._state = {
      posMm: err * 1000,
      angDeg: THREE.MathUtils.radToDeg(Qc2.angleTo(Qd)),
      tiltDeg: THREE.MathUtils.radToDeg(nHand.clone().applyQuaternion(Qc2).angleTo(F.n)),
      miss: err > MISS_WARN * scale,
    };
    return true;
  }

  _limbSpec(limb) {
    const s = limb.slice(-1);
    return limb.startsWith('arm')
      ? { root: `upperarm_${s}`, mid: `lowerarm_${s}`, end: `hand_${s}`, twist: `lowerarm_twist_${s}` }
      : { root: `thigh_${s}`, mid: `calf_${s}`, end: `foot_${s}`, twist: null };
  }

  /** IK 会改到的骨骼（搜索时存 / 取状态）。 */
  _chainBones(fig, limb) {
    const spec = this._limbSpec(limb);
    return [spec.root, spec.mid, spec.end, spec.twist, limb.startsWith('arm') ? `clavicle_${limb.slice(-1)}` : null]
      .map((n) => n && fig.bones[n])
      .filter(Boolean);
  }

  /** 一次 IK 尝试：腕 / 踝送到 W，手 / 脚朝向 Qd，腕限位造成的接触点残差加回腕目标再解（最多 3 次）。 */
  _ikAttempt(fig, c, limb, goal, Qd, limbLocal, W0, poleDir, iters = 3) {
    const bone = fig.bones[c.bone];
    const W = W0.clone();
    const opts = poleDir ? { poleDir, endWorldQ: Qd, skipTwistBones: true } : { poleMode: 'current', endWorldQ: Qd, skipTwistBones: true };
    let P2 = null;
    for (let it = 0; it < iters; it++) {
      this.joints.solveTwoBoneIK(fig, limb, W, opts); // 结束时已刷新整个人偶的矩阵
      P2 = bone.localToWorld(limbLocal.clone());
      const res = goal.clone().sub(P2);
      if (res.length() < POS_OK) break;
      W.add(res);
    }
    return { err: P2.distanceTo(goal), Qc: bone.getWorldQuaternion(new THREE.Quaternion()) };
  }

  /**
   * 求解全部接触锁定。人偶之间可能互相搭着（A 的手在 B 肩上、B 的手在 A 肩上），按人偶轮流求解，
   * 最多 3 轮（每轮所有接触都已贴合或已尽力就提前结束）；剩下的残差下一帧继续。目标被删除的接触作废。
   * 渲染循环每帧调用（没有接触时立即返回）；拍快照前也调用一次，保证撤销历史 / 工程里存的是贴合后的姿势。
   */
  enforceLocks({ force = false, maxPasses = 3 } = {}) {
    if (this._suspend > 0) return false;
    const figs = this.mannequinMgr.figures;
    let any = false;
    let removed = 0;
    for (const f of figs) {
      if (!f.contacts || !f.contacts.length) continue;
      const keep = f.contacts.filter((c) => this._targetExists(c.target) && f.bones[c.bone]);
      removed += f.contacts.length - keep.length;
      f.contacts = keep;
      if (keep.length) any = true;
    }
    if (removed) this._notify(`目标已删除，解除了 ${removed} 个接触`);
    if (!any) {
      this._updateLockMarkers();
      return false;
    }
    if (force) for (const f of figs) for (const c of f.contacts || []) c._last = c._wide = null;
    let changed = false;
    for (let pass = 0; pass < maxPasses; pass++) {
      let moved = false;
      for (const f of figs) {
        if (!f.contacts || !f.contacts.length || f.visible === false) continue;
        let figMoved = false;
        for (const c of f.contacts) {
          if (this._targetHidden(c.target)) {
            c._state = { suspended: true };
            continue;
          }
          f.rootGroup.updateMatrixWorld(true);
          if (this._solveContact(f, c)) figMoved = true;
        }
        if (figMoved) {
          this.mannequinMgr.updateTwistBones(f);
          f.rootGroup.updateMatrixWorld(true);
          moved = true;
        }
      }
      if (!moved) break;
      changed = true;
    }
    if (changed) this.propMgr?.updateAttachedProps(this.mannequinMgr);
    this._updateLockMarkers();
    return changed;
  }

  /** 拖动被锁定的手 / 脚：沿目标表面滑动（射线打到目标上就重新锚定，打不到就不动）。返回是否滑动了。 */
  slideContactRay(fig, boneName, ray) {
    const c = this.getContact(fig, boneName);
    if (!c) return false;
    const t = c.target;
    let hit = null;
    if (t.kind === 'figure') {
      const tf = this._figById(t.figId);
      if (!tf) return false;
      this.raycaster.ray.copy(ray);
      this.raycaster.far = Infinity;
      const h = this.raycaster.intersectObject(tf.skinnedMesh, false)[0];
      if (h) hit = this._hitInfo(h, ray, '', { kind: 'figure', fig: tf });
    } else if (t.kind === 'prop') {
      const prop = this._propById(t.propId);
      if (!prop) return false;
      this.raycaster.ray.copy(ray);
      this.raycaster.far = Infinity;
      const h = this.raycaster.intersectObject(prop.mesh, false)[0];
      if (h) hit = this._hitInfo(h, ray, '', { kind: 'prop', prop });
    } else {
      hit = this._groundHit(ray);
    }
    if (!hit) return false;
    if (t.kind === 'figure' && !this._lockAllowed(fig, boneName, hit).ok) return false;
    const Fold = this._anchorFrame(t);
    const nt = this._makeTarget(hit);
    if (!Fold || !nt) return false;
    const Fnew = this._anchorFrame(nt);
    if (!Fnew) return false;
    // 手相对表面的朝向保持：旧法线 → 新法线的最小旋转作用在手现在的朝向上
    const Qcur = fig.bones[boneName].getWorldQuaternion(new THREE.Quaternion());
    const Qnew = new THREE.Quaternion().setFromUnitVectors(Fold.n, Fnew.n).multiply(Qcur);
    c.target = nt;
    c.relQ = Fnew.q.clone().invert().multiply(Qnew).toArray();
    c._last = null;
    c.phi = 0;
    this.enforceLocks();
    return true;
  }

  /** 按下被锁定的手 / 脚时：记下接触点在屏幕上相对指针的偏移，拖动时按偏移打射线，接触点不会一下跳到指针下。 */
  beginSlide(fig, boneName, clientX, clientY) {
    this._slideOffset = { x: 0, y: 0 };
    const c = this.getContact(fig, boneName);
    const F = c && this._anchorFrame(c.target);
    if (!F) return;
    const rect = this.studioScene.canvas.getBoundingClientRect();
    const p = F.p.clone().project(this.studioScene.camera);
    const sx = rect.left + ((p.x + 1) / 2) * rect.width;
    const sy = rect.top + ((1 - p.y) / 2) * rect.height;
    this._slideOffset = { x: sx - clientX, y: sy - clientY };
  }

  slideContact(fig, boneName, clientX, clientY) {
    const rect = this.studioScene.canvas.getBoundingClientRect();
    const off = this._slideOffset || { x: 0, y: 0 };
    clientX += off.x;
    clientY += off.y;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.studioScene.camera);
    return this.slideContactRay(fig, boneName, rc.ray);
  }

  /** 用旋转环 / 单关节旋转转了被锁定的手 / 脚：按新朝向更新相对朝向，接触点不动（手绕接触点转）。 */
  rebaseContactRotation(fig, boneName) {
    const c = this.getContact(fig, boneName);
    if (!c) return false;
    const F = this._anchorFrame(c.target);
    if (!F) return false;
    fig.rootGroup.updateMatrixWorld(true);
    const Qc = fig.bones[boneName].getWorldQuaternion(new THREE.Quaternion());
    c.relQ = F.q.clone().invert().multiply(Qc).toArray();
    c._last = null;
    c.phi = 0;
    this.enforceLocks();
    return true;
  }

  /** 视口里的接触标记：青色 = 已贴合，红色 = 够不到，灰色 = 目标被隐藏（暂停）。 */
  _updateLockMarkers() {
    const items = [];
    for (const f of this.mannequinMgr.figures) {
      if (f.visible === false) continue;
      for (const c of f.contacts || []) items.push({ f, c });
    }
    while (this._lockMarkers.length < items.length) {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.011, 14, 10),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false })
      );
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.016, 0.022, 24),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, side: THREE.DoubleSide })
      );
      m.add(ring);
      m.renderOrder = 21;
      ring.renderOrder = 21;
      m.frustumCulled = false;
      ring.frustumCulled = false;
      m.userData.ring = ring;
      this.lockGroup.add(m);
      this._lockMarkers.push(m);
    }
    const show = !this._helpersHidden && this.joints.handlesVisible !== false;
    for (let i = 0; i < this._lockMarkers.length; i++) {
      const m = this._lockMarkers[i];
      const it = items[i];
      if (!it || !show) {
        m.visible = false;
        continue;
      }
      const F = it.c.target && this._targetExists(it.c.target) ? this._anchorFrame(it.c.target) : null;
      if (!F) {
        m.visible = false;
        continue;
      }
      m.visible = true;
      m.position.copy(F.p);
      m.userData.ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), F.n);
      const st = it.c._state || {};
      const color = st.suspended ? 0x9aa3b2 : st.miss ? 0xff5a36 : 0x22d3ee;
      m.material.color.setHex(color);
      m.userData.ring.material.color.setHex(color);
    }
  }

  // ------------------------------------------------------------------ 3. 重心与支撑面
  setComVisible(on) {
    this.comVisible = !!on;
    this.comGroup.visible = this.comVisible && !this._helpersHidden;
    if (this.comVisible) this.updateCom(true);
    this.requestRender();
  }

  /** 导出 / 缩略图时隐藏。 */
  setHelpersHidden(hidden) {
    this._helpersHidden = !!hidden;
    this.comGroup.visible = this.comVisible && !this._helpersHidden;
    this.lockGroup.visible = !this._helpersHidden;
  }

  computeCom(fig) {
    const com = new THREE.Vector3();
    let total = 0;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (const seg of SEGMENTS) {
      let p;
      if (seg.head) {
        if (!fig.bones.head) continue;
        const hb = fig.bones.head.getWorldPosition(a);
        const hh = this.joints.handleWorldPosition(fig, 'head', b);
        p = hb.clone().lerp(hh, 0.5);
      } else if (seg.hand) {
        if (!this._bonePos(fig, seg.a, a)) continue;
        const mid = this._middleFingerBase(fig, seg.hand);
        p = mid && this._bonePos(fig, mid, b) ? a.clone().lerp(b, 0.5) : a.clone();
      } else {
        if (!this._bonePos(fig, seg.a, a)) continue;
        if (seg.b && this._bonePos(fig, seg.b, b)) p = a.clone().lerp(b, seg.t);
        else p = a.clone();
      }
      com.addScaledVector(p, seg.mass);
      total += seg.mass;
    }
    return total > 0 ? com.multiplyScalar(1 / total) : null;
  }

  /**
   * 支撑点：贴地（y < 2.5 cm）的顶点，以及落在可坐道具包围盒内（上沿放宽 2.5 cm）的顶点
   * ——坐在椅子 / 床上时支撑面是坐面而不是脚。
   */
  _groundContacts(fig) {
    const pts = [];
    const tol = 0.025 * (fig.rootGroup.scale.y || 1);
    const boxes = [];
    for (const p of this.propMgr?.props || []) {
      if (!p.visible || p.attachTo || !SITTABLE_PROPS.has(p.typeKey)) continue;
      const b = new THREE.Box3().setFromObject(p.mesh);
      b.max.y += tol;
      boxes.push(b);
    }
    let onProp = 0;
    this._sampleSkin(fig, 5, (p) => {
      if (p.y < tol) {
        pts.push([p.x, p.z]);
        return;
      }
      for (const b of boxes) {
        if (b.containsPoint(p)) {
          pts.push([p.x, p.z]);
          onProp++;
          return;
        }
      }
    });
    pts.onProp = onProp;
    return pts;
  }

  _entry(fig) {
    let e = this._comEntries.get(fig.id);
    if (e) return e;
    const group = new THREE.Group();
    const mk = (color, opacity) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.022, 16, 12), mk(0xff8a00, 0.95));
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.045, 32).rotateX(-Math.PI / 2), mk(0x22c55e, 0.95));
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.012, 16).rotateX(-Math.PI / 2), mk(0x22c55e, 0.95));
    const lineMat = new THREE.LineDashedMaterial({ color: 0xff8a00, dashSize: 0.03, gapSize: 0.02, transparent: true, opacity: 0.9, depthTest: false });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]), lineMat);
    const hullFill = new THREE.Mesh(new THREE.BufferGeometry(), mk(0x22c55e, 0.18));
    hullFill.material.side = THREE.DoubleSide;
    const hullLine = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.9, depthTest: false }));
    for (const o of [ball, ring, dot, line, hullFill, hullLine]) {
      o.renderOrder = 20;
      o.frustumCulled = false;
      o.castShadow = false;
      o.receiveShadow = false;
      group.add(o);
    }
    this.comGroup.add(group);
    e = { group, ball, ring, dot, line, hullFill, hullLine };
    this._comEntries.set(fig.id, e);
    return e;
  }

  /** 每帧调用（场景有变化时）；交互中最多每 80 ms 重算一次。 */
  updateCom(force = false) {
    if (!this.comVisible) return;
    const now = performance.now();
    if (!force && now - this._comLastAt < 80) {
      this._comPending = true;
      return;
    }
    this._comLastAt = now;
    this._comPending = false;
    const alive = new Set();
    this.lastCom = [];
    for (const fig of this.mannequinMgr.figures) {
      if (fig.visible === false) continue;
      alive.add(fig.id);
      const e = this._entry(fig);
      fig.rootGroup.updateMatrixWorld(true);
      const com = this.computeCom(fig);
      if (!com) continue;
      const contacts = this._groundContacts(fig);
      const hull = convexHull(contacts);
      const inside = hull.length >= 3 ? pointInHull([com.x, com.z], hull) : hull.length > 0 && nearHull([com.x, com.z], hull, 0.02);
      const color = contacts.length === 0 ? 0x9aa3b2 : inside ? 0x22c55e : 0xff5a36;
      const y0 = 0.004;
      e.ball.position.copy(com);
      e.ring.position.set(com.x, y0, com.z);
      e.dot.position.set(com.x, y0, com.z);
      e.ring.material.color.setHex(color);
      e.dot.material.color.setHex(color);
      e.line.geometry.setFromPoints([com.clone(), new THREE.Vector3(com.x, y0, com.z)]);
      e.line.computeLineDistances();
      if (hull.length >= 3) {
        const shape = new THREE.Shape(hull.map(([x, z]) => new THREE.Vector2(x, -z)));
        const g = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2);
        g.translate(0, y0 * 0.5, 0);
        e.hullFill.geometry.dispose();
        e.hullFill.geometry = g;
        e.hullFill.visible = true;
        e.hullLine.geometry.setFromPoints(hull.map(([x, z]) => new THREE.Vector3(x, y0, z)));
        e.hullLine.visible = true;
        e.hullFill.material.color.setHex(inside ? 0x22c55e : 0xff5a36);
        e.hullLine.material.color.setHex(inside ? 0x22c55e : 0xff5a36);
      } else {
        e.hullFill.visible = false;
        e.hullLine.visible = false;
      }
      this.lastCom.push({
        figId: fig.id,
        com: com.toArray().map((v) => +v.toFixed(4)),
        contacts: contacts.length,
        onProp: contacts.onProp || 0,
        hullPoints: hull.length,
        inside: contacts.length ? !!inside : null,
      });
    }
    for (const [id, e] of this._comEntries) {
      if (alive.has(id)) continue;
      this.comGroup.remove(e.group);
      this._comEntries.delete(id);
    }
  }

  /** 交互停下后补一次被节流掉的重算。 */
  flushCom() {
    if (this.comVisible && this._comPending) this.updateCom(true);
  }
}

/** 2D 凸包（Andrew 单调链），点为 [x, z]。 */
export function convexHull(points) {
  if (points.length < 3) return points.slice();
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function pointInHull(p, hull) {
  // 逆时针凸包：点在每条边左侧
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < 0) return false;
  }
  return true;
}

function nearHull(p, pts, tol) {
  return pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < tol);
}
