import * as THREE from 'three';

/**
 * 接触与放置（v10.5）：
 *  1. sitOnProp(fig, prop)：让人偶坐到椅子 / 沙发 / 床 / 方箱等道具上（未处于坐姿时先套「自然坐姿」）。
 *     朝向跟随道具正面（道具统一 +Z 朝前），坐面高度用向下射线在道具网格上测，臀部与大腿下沿
 *     （CPU 蒙皮后的最低点）落在坐面上，膝窝停在坐面前沿稍前。
 *  2. 触碰：选中手腕 / 脚踝后点「触碰表面」，再点视口里的任意表面（另一个人偶、自己身上、道具、地面），
 *     手掌 / 脚底贴到点击处：掌心 / 脚底朝向表面，手臂 / 腿用现有双骨 IK 够过去。
 *  3. 重心与支撑面：按 Winter 人体节段质量表求全身重心，投影到地面；贴地（或坐在家具上）的身体顶点求凸包作为支撑面。
 *     重心投影在支撑面内为绿色，在外为橙色（姿势会倒），完全离地为灰色。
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
    // 方向：掌心一侧 = 手指弯向的一侧（中指末节相对中指根的偏移）；手指几乎伸直时按左右手的镜像关系判定
    // （fingers × thumb 在右手指向手背、在左手指向掌心，实测于 A-Pose 放松手）
    const tip = fig.bones[find(/^middle_03/)];
    const curl = tip ? wp(tip).sub(m).dot(palm) : 0;
    if (Math.abs(curl) > 0.004) {
      if (curl < 0) palm.negate();
    } else if (side === 'r') {
      palm.negate();
    }
    const palmCenter = h.clone().lerp(m, 0.55).addScaledVector(palm, width * 0.28);
    return { fingers, thumb, palm, palmCenter };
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

  startTouch(fig, boneName, onDone) {
    if (!fig || !['hand_l', 'hand_r', 'foot_l', 'foot_r'].includes(boneName)) return false;
    this.touch = { fig, bone: boneName, onDone };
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
        const { fig, bone, onDone } = this.touch;
        this.touch = null;
        canvas.classList.remove('touch-picking');
        let result = null;
        if (hit) result = this.placeLimbOn(fig, bone, hit.point, hit.normal, hit.label);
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
    for (const p of this.propMgr?.props || []) {
      if (!p.visible) continue;
      // 拿在这只手上的道具不能当作目标
      if (movingFig && p.figureId === movingFig.id && p.attachTo && movingBone && movingBone.startsWith('hand') && p.attachTo === `hand_${movingBone.slice(-1)}`) continue;
      candidates.push(p.mesh);
      labels.set(p.mesh, `道具「${p.label}」`);
    }
    const box = new THREE.Box3();
    for (const f of this.mannequinMgr.figures) {
      if (f.visible === false) continue;
      box.setFromObject(f.skinnedMesh).expandByScalar(0.28);
      if (!rc.ray.intersectsBox(box)) continue;
      candidates.push(f.skinnedMesh);
      labels.set(f.skinnedMesh, f === movingFig ? '自己身上' : '另一个人偶');
    }
    const hits = rc.intersectObjects(candidates, false);
    if (hits.length) {
      const h = hits[0];
      let normal;
      if (h.face) {
        normal = h.face.normal.clone();
        if (h.object.isSkinnedMesh) {
          // 蒙皮后的面法线：用三个顶点的蒙皮位置重算
          const a = new THREE.Vector3();
          const b = new THREE.Vector3();
          const c = new THREE.Vector3();
          h.object.getVertexPosition(h.face.a, a).applyMatrix4(h.object.matrixWorld);
          h.object.getVertexPosition(h.face.b, b).applyMatrix4(h.object.matrixWorld);
          h.object.getVertexPosition(h.face.c, c).applyMatrix4(h.object.matrixWorld);
          normal = b.sub(a).cross(c.sub(a)).normalize();
        } else {
          normal.transformDirection(h.object.matrixWorld);
        }
        if (normal.dot(rc.ray.direction) > 0) normal.negate();
      } else {
        normal = rc.ray.direction.clone().negate();
      }
      return { point: h.point.clone(), normal, label: labels.get(h.object) || '表面' };
    }
    // 地面 y = 0
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = rc.ray.intersectPlane(plane, new THREE.Vector3());
    // 视线几乎平行地面时交点会在几十米外：当作没点到
    if (p && p.distanceTo(rc.ray.origin) < 12) return { point: p, normal: new THREE.Vector3(0, 1, 0), label: '地面' };
    return null;
  }

  _savePose(fig) {
    const out = {};
    for (const [k, b] of Object.entries(fig.bones)) out[k] = [b.quaternion.clone(), b.position.clone()];
    return out;
  }

  _restorePose(fig, saved) {
    for (const [k, [q, p]] of Object.entries(saved)) {
      const b = fig.bones[k];
      if (!b) continue;
      b.quaternion.copy(q);
      b.position.copy(p);
    }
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
  placeLimbOn(fig, boneName, point, normal, label = '表面') {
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
    const basis = (f, pDir) => {
      const x = f.clone().normalize();
      const z = pDir.clone().addScaledVector(x, -pDir.dot(x)).normalize();
      const y = new THREE.Vector3().crossVectors(z, x);
      return new THREE.Matrix4().makeBasis(x, y, z);
    };
    const surfaceOffset = 0.004 * scale;
    const goal = point.clone().addScaledVector(n, surfaceOffset);
    let best = null;
    for (let ci = 0; ci < cands.length; ci++) {
      this._restorePose(fig, start);
      const Ft = cands[ci];
      const corr = new THREE.Vector3();
      for (let it = 0; it < 4; it++) {
        // 以当前手的掌心坐标为起点，求把它转到（Ft, -n）的世界朝向
        const fr = this._palmFrame(fig, side);
        const curQ = bone.getWorldQuaternion(new THREE.Quaternion());
        const R = new THREE.Quaternion().setFromRotationMatrix(basis(Ft, Pt).multiply(basis(fr.fingers, fr.palm).transpose()));
        const desiredQ = R.multiply(curQ);
        const offLocal = fr.palmCenter.clone().sub(bone.getWorldPosition(_v)).applyQuaternion(curQ.clone().invert());
        const wrist = goal.clone().sub(offLocal.applyQuaternion(desiredQ)).sub(corr);
        this._ikTo(fig, boneName, wrist);
        this._setBoneWorldQuat(fig, boneName, desiredQ, true);
        fig.rootGroup.updateMatrixWorld(true);
        // 手腕被限位夹住后掌心偏了：把残差加回腕目标再解一次
        const after = this._palmFrame(fig, side);
        corr.add(after.palmCenter.clone().sub(goal));
      }
      const fr = this._palmFrame(fig, side);
      const posErr = fr.palmCenter.distanceTo(goal);
      const facing = fr.palm.dot(Pt);
      const keep = (1 - Ft.dot(cur)) * 0.5; // 0..1，偏离原来手指方向的程度
      const score = (posErr / scale) * 20 + (1 - facing) + keep * 0.15;
      if (!best || score < best.score) best = { score, posErr, facing, pose: this._savePose(fig) };
    }
    this._restorePose(fig, best.pose);
    this._finishPlace(fig);
    const res = { ok: true, reached: best.posErr, facing: best.facing };
    if (best.posErr > 0.04 * scale) {
      return { ...res, partial: true, message: `手够不到${label}（差 ${(best.posErr * 100).toFixed(0)} cm）：已尽量伸过去，可以移动人偶再试` };
    }
    if (best.facing < 0.75) {
      return { ...res, partial: true, message: `手已碰到${label}，但手腕转到极限，掌心没能完全贴平（可调整肘部或身体朝向后再试）` };
    }
    return { ...res, message: `手已贴到${label}` };
  }

  _finishPlace(fig) {
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
    this.requestRender();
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
