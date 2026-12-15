/**
 * v10.7 从照片识别姿势（MediaPipe Pose Landmarker，完全离线）。
 *
 * - 识别：vendor/mediapipe（@mediapipe/tasks-vision 1.4.0，Apache-2.0）+ pose_landmarker_full.task。
 *   第一次用时才加载（约 25 MB，本机读盘 1–3 s），之后单张约 0.1–0.4 s（CPU / WASM）。
 * - 输出 33 个关键点：图像坐标（画骨架预览）+ 以髋部中点为原点的 3D「世界」坐标（米），
 *   后者用来摆人偶：只用方向，不用长度，所以和人偶的身材比例无关。
 * - 套到人偶上（retarget）：自上而下逐骨骼算世界朝向，再换算成局部旋转并按现有关节限位夹紧：
 *   骨盆 / 胸廓用左右髋、左右肩连线 + 躯干方向定坐标系，差值按 1/3 分给 3 节脊柱；
 *   头用双耳连线 + 鼻尖方向，45% 分给颈；四肢的方向直接对准，大臂 / 大腿绕自身轴的扭转
 *   靠搜索：让肘 / 膝这个单轴铰链能把前臂 / 小腿（以及脚尖）摆到照片里的方向；
 *   手掌用腕 → 食指 / 小指根；脚用踝 → 脚尖。看不清的部位（可见度低）保持 A-Pose。
 * - 照片的拍摄高度未知：默认按"平视拍摄"处理；画面朝向按当前视口镜头对齐，
 *   摆完后在当前镜头里看起来和照片一致。
 */
import * as THREE from 'three';

const BASE = './vendor/mediapipe';

// MediaPipe Pose 关键点编号（"左"= 被拍者自己的左边）
const L = {
  nose: 0, earL: 7, earR: 8,
  shL: 11, shR: 12, elL: 13, elR: 14, wrL: 15, wrR: 16,
  pinkyL: 17, pinkyR: 18, indexL: 19, indexR: 20,
  hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankL: 27, ankR: 28,
  heelL: 29, heelR: 30, toeL: 31, toeR: 32,
};

/** 画预览骨架用的连线 */
export const POSE_EDGES = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [15, 19], [15, 17], [17, 19], [16, 20], [16, 18], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32],
  [0, 7], [0, 8],
];

// 中立头位时，鼻尖相对双耳中点略向下（A-Pose 渲染图上实测约 9°）
const HEAD_NOSE_PITCH = THREE.MathUtils.degToRad(-9);
// 可见度门槛：低于它的关键点当作"看不见"
const VIS_MIN = 0.5;

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

/** 以 a 为主轴、b 为参考的正交坐标系（a → X，a×b → Z，Y = Z×X）。 */
function frameAB(a, b) {
  const X = a.clone().normalize();
  const Z = new THREE.Vector3().crossVectors(X, b).normalize();
  const Y = new THREE.Vector3().crossVectors(Z, X).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(X, Y, Z));
}

/** X 为主轴、Z 尽量朝 fwd 的坐标系 */
function frameXZ(x, fwd) {
  const X = x.clone().normalize();
  const Z = fwd.clone().addScaledVector(X, -fwd.dot(X)).normalize();
  const Y = new THREE.Vector3().crossVectors(Z, X).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(X, Y, Z));
}

/** 把 rest 坐标系映射到 target 坐标系的世界旋转 */
function deltaQ(target, rest) {
  return target.clone().multiply(rest.clone().invert());
}

function mid(a, b) {
  return a.clone().add(b).multiplyScalar(0.5);
}

function angleBetween(a, b) {
  return a.angleTo(b);
}

export class PhotoPoseDetector {
  constructor({ model = 'full' } = {}) {
    this.model = model;
    this._landmarker = null;
    this._loading = null;
  }

  get loaded() {
    return !!this._landmarker;
  }

  /** 第一次调用时加载 WASM 与模型（之后复用） */
  load() {
    if (this._landmarker) return Promise.resolve(this._landmarker);
    if (!this._loading) {
      this._loading = (async () => {
        const mp = await import(`../vendor/mediapipe/vision_bundle.mjs`);
        const fileset = await mp.FilesetResolver.forVisionTasks(`${BASE}/wasm`);
        this._landmarker = await mp.PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${BASE}/pose_landmarker_${this.model}.task`, delegate: 'CPU' },
          runningMode: 'IMAGE',
          numPoses: 1,
          minPoseDetectionConfidence: 0.4,
          minPosePresenceConfidence: 0.4,
        });
        return this._landmarker;
      })().catch((err) => {
        this._loading = null;
        throw err;
      });
    }
    return this._loading;
  }

  /**
   * 原图 + 水平翻转图各检测一次，翻转结果左右换回后与原图平均（可见度取较大者），
   * 能抵消一部分模型的随机误差。耗时约 2 倍（一张 0.1–0.4 s）。
   */
  async detectRefined(source) {
    const a = await this.detect(source);
    if (!a) return null;
    const w = a.width;
    const h = a.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(source, 0, 0, w, h);
    const bRaw = await this.detect(c);
    if (!bRaw) return a;
    const b = mirrorDetection(bRaw);
    return {
      ...a,
      ms: a.ms + b.ms,
      image: a.image.map((p, i) => {
        const wa = a.vis[i] + 1e-3;
        const wb = b.vis[i] + 1e-3;
        return { x: (p.x * wa + b.image[i].x * wb) / (wa + wb), y: (p.y * wa + b.image[i].y * wb) / (wa + wb) };
      }),
      world: a.world.map((p, i) => {
        const wa = a.vis[i] + 1e-3;
        const wb = b.vis[i] + 1e-3;
        return p.clone().multiplyScalar(wa).addScaledVector(b.world[i], wb).divideScalar(wa + wb);
      }),
      vis: a.vis.map((v, i) => Math.max(v, b.vis[i])),
      refined: true,
    };
  }

  /**
   * source: HTMLImageElement / HTMLCanvasElement / ImageBitmap。
   * 返回 null（没找到人）或 { image: [{x,y}] 0–1, world: Vector3[]（右手系，y 上，z 指向镜头）, vis: number[] }
   */
  async detect(source) {
    const lm = await this.load();
    const t0 = performance.now();
    const res = lm.detect(source);
    const ms = performance.now() - t0;
    if (!res.landmarks || !res.landmarks.length) return null;
    const img = res.landmarks[0];
    const wl = res.worldLandmarks[0];
    return {
      ms,
      width: source.naturalWidth || source.videoWidth || source.width,
      height: source.naturalHeight || source.videoHeight || source.height,
      image: img.map((p) => ({ x: p.x, y: p.y })),
      // MediaPipe：x 向右（图像）、y 向下、z 越小越靠近镜头 → three.js：x 右、y 上、z 朝镜头
      world: wl.map((p) => new THREE.Vector3(p.x, -p.y, -p.z)),
      vis: img.map((p, i) => Math.min(p.visibility ?? 1, wl[i].visibility ?? 1)),
    };
  }
}


/**
 * 深度重建。MediaPipe 的 3D「世界」坐标和它自己的 2D 点并不一致：正对镜头坐着时大腿在照片里只剩
 * 站姿时的 64% 长，3D 结果却几乎没把大腿朝镜头倾斜，坐姿还原出来像站着。改用经典的
 * "2D 点 + 骨段长度"重建（弱透视）：平面内坐标取 2D 点（准），每段的长度取 MediaPipe 3D 的
 * （左右取平均，人自己的比例），深度差 = √(L² − 平面长度²)，MediaPipe 3D 只用来定朝前还是朝后。
 * 像素→米的比例 s 由 2D 点与 MediaPipe 3D 平面坐标的最小二乘求出。
 * 头、手、脚尖这些短段直接用 MediaPipe 3D 的深度差。
 */
const LIFT_EDGES = [
  // [父, 子, 长度组]；长度组 null = 深度直接用 MediaPipe 3D
  [-1, 23, 'hipHalf'], [-1, 24, 'hipHalf'],
  [23, 11, 'torso'], [24, 12, 'torso'],
  [11, 13, 'uarm'], [13, 15, 'farm'], [12, 14, 'uarm'], [14, 16, 'farm'],
  [23, 25, 'thigh'], [25, 27, 'calf'], [24, 26, 'thigh'], [26, 28, 'calf'],
  [27, 31, 'foot'], [28, 32, 'foot'], [27, 29, null], [28, 30, null],
  [15, 17, null], [15, 19, null], [15, 21, null], [16, 18, null], [16, 20, null], [16, 22, null],
  [-2, 0, null], [-2, 7, null], [-2, 8, null], [-2, 2, null], [-2, 5, null], [-2, 9, null], [-2, 10, null],
];

export function liftDetection(det, { lengths = null, hybrid = true } = {}) {
  if (!det.width || !det.height) return det;
  const W = det.width;
  const H = det.height;
  const img = det.image.map((p) => new THREE.Vector2(p.x * W, -p.y * H)); // y 向上
  const mpW = det.world;
  const vis = det.vis;
  const get = (i, arr) => {
    if (i === -1) return arr === img ? img[23].clone().add(img[24]).multiplyScalar(0.5) : mid(mpW[23], mpW[24]);
    if (i === -2) return arr === img ? img[11].clone().add(img[12]).multiplyScalar(0.5) : mid(mpW[11], mpW[12]);
    return arr[i];
  };
  // 每组长度：MediaPipe 3D 里左右两段的平均
  const lens = {};
  const cnt = {};
  for (const [a, b, g] of LIFT_EDGES) {
    if (!g) continue;
    const l = get(b, mpW).distanceTo(get(a, mpW));
    lens[g] = (lens[g] || 0) + l;
    cnt[g] = (cnt[g] || 0) + 1;
  }
  for (const g of Object.keys(lens)) lens[g] /= cnt[g];
  // 用人偶自己的比例（解剖学先验）替代 MediaPipe 3D 的长度：后者各段之间不一致（上臂偏短约 20%）。
  // 只取比例，整体按躯干长度对齐到 MediaPipe 的米制，方便和 3D 深度差混用
  if (lengths) {
    const k = lens.torso / lengths.torso;
    for (const g of Object.keys(lengths)) lens[g] = lengths[g] * k;
  }
  // 比例：2D 点与 MediaPipe 3D 的平面坐标（都相对髋中点）做最小二乘，比"取最大比值"稳——
  // 透视会让离镜头远的段在照片里变短，最大比值会把其它段都算成朝镜头倾斜
  let num = 0;
  let den = 0;
  const r2 = get(-1, img);
  const r3 = get(-1, mpW);
  for (const i of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    if (vis[i] < VIS_MIN) continue;
    const ix = img[i].x - r2.x;
    const iy = img[i].y - r2.y;
    const wx = mpW[i].x - r3.x;
    const wy = mpW[i].y - r3.y;
    num += ix * wx + iy * wy;
    den += wx * wx + wy * wy;
  }
  const s = den > 1e-9 ? num / den : 0;
  if (!(s > 0)) return det;
  const out = new Array(33);
  const root = get(-1, img);
  const z = new Array(33).fill(null);
  const pos2 = (i) => get(i, img).clone().sub(root).divideScalar(s);
  const zOf = (i) => (i === -1 ? 0 : i === -2 ? (z[11] + z[12]) * 0.5 : z[i]);
  for (const [a, b, g] of LIFT_EDGES) {
    const pa = a === -2 ? pos2(-2) : pos2(a);
    const pb = pos2(b);
    const mpDz = get(b, mpW).z - get(a, mpW).z;
    let dz;
    if (g) {
      const d2 = pb.distanceTo(pa);
      const L = lens[g];
      dz = Math.sign(mpDz || 1) * Math.sqrt(Math.max(0, L * L - d2 * d2));
      if (hybrid) {
        // MediaPipe 对"朝前 / 朝后"不确定（深度差小）时，重建会把不可靠的符号放大成完整深度：
        // 只在它明确倾斜时用重建值，否则按比例退回它自己的深度差
        const Lmp = get(b, mpW).distanceTo(get(a, mpW)) || L;
        const t = THREE.MathUtils.smoothstep(Math.abs(mpDz) / Lmp, 0.2, 0.5);
        dz = dz * t + mpDz * (L / Lmp) * (1 - t);
      }
    } else {
      dz = mpDz;
    }
    z[b] = zOf(a) + dz;
    out[b] = new THREE.Vector3(pb.x, pb.y, z[b]);
  }
  for (let i = 0; i < 33; i++) if (!out[i]) out[i] = mpW[i].clone();
  return { ...det, world: out, lifted: true, liftScale: s };
}

/** 左右互换（自拍 / 镜像照片） */
function mirrorDetection(det) {
  const swap = (arr, clone) => {
    const out = arr.map(clone);
    for (let i = 1; i <= 32; i++) {
      const j = mirrorIndex(i);
      if (j !== i) out[i] = clone(arr[j]);
    }
    return out;
  };
  return {
    ...det,
    world: swap(det.world, (p) => new THREE.Vector3(-p.x, p.y, p.z)),
    vis: swap(det.vis, (v) => v),
    image: swap(det.image, (p) => ({ x: 1 - p.x, y: p.y })),
  };
}

function mirrorIndex(i) {
  if (i >= 1 && i <= 6) return i <= 3 ? i + 3 : i - 3; // eyes
  if (i >= 7 && i <= 32) return i % 2 === 1 ? i + 1 : i - 1;
  return i;
}

/**
 * 把识别结果套到人偶上。
 * opts.mirror：左右互换；opts.faceCamera：true = 按当前视口镜头对齐朝向（摆完看起来和照片一样），
 * false = 保持人偶现在的朝向。返回 { applied: string[], skipped: string[] }。
 */
export function figureSegmentLengths(fig) {
  const B = fig.bones;
  fig.rootGroup.updateMatrixWorld(true);
  const w = (n) => (B[n] ? B[n].getWorldPosition(new THREE.Vector3()) : null);
  const d = (a, b) => {
    const pa = w(a);
    const pb = w(b);
    return pa && pb ? pa.distanceTo(pb) : null;
  };
  const avg = (x, y) => (x != null && y != null ? (x + y) / 2 : x ?? y);
  return {
    hipHalf: d('thigh_l', 'thigh_r') / 2,
    torso: avg(d('thigh_l', 'upperarm_l'), d('thigh_r', 'upperarm_r')),
    uarm: avg(d('upperarm_l', 'lowerarm_l'), d('upperarm_r', 'lowerarm_r')),
    farm: avg(d('lowerarm_l', 'hand_l'), d('lowerarm_r', 'hand_r')),
    thigh: avg(d('thigh_l', 'calf_l'), d('thigh_r', 'calf_r')),
    calf: avg(d('calf_l', 'foot_l'), d('calf_r', 'foot_r')),
    foot: avg(d('foot_l', 'ball_l'), d('foot_r', 'ball_r')) * 1.4,
  };
}

export function applyDetectionToFigure(fig, det, { mannequinMgr, joints, camera, controlsTarget, mirror = false, faceCamera = true, lift = true, liftLengths = 'mp', hybrid = true, cameraPitchDeg = 0 }) {
  if (mirror) det = mirrorDetection(det);
  if (lift && !det.lifted) {
    // 骨段长度只和骨架有关，与当前姿势无关（骨骼平移不变）
    const lengths = liftLengths === 'figure' ? figureSegmentLengths(fig) : null;
    det = liftDetection(det, { lengths, hybrid });
  }
  const vis = det.vis;
  const seen = (...ids) => ids.every((i) => vis[i] >= VIS_MIN);
  // 拍摄俯仰角：照片是俯拍（镜头向下 α）时，水平的大腿在画面里看起来往下斜、直立的躯干看起来朝镜头倾。
  // 单张照片推算不出 α，由用户在微调条里给；照片坐标绕镜头 X 轴转 −α 变回水平世界
  const pitchQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -THREE.MathUtils.degToRad(cameraPitchDeg));
  const P0 = cameraPitchDeg ? det.world.map((p) => p.clone().applyQuaternion(pitchQ)) : det.world;

  // ---- 1. 朝向：被拍者骨盆在照片里的偏航角 ----
  const hipX0 = P0[L.hipL].clone().sub(P0[L.hipR]);
  const up0 = mid(P0[L.shL], P0[L.shR]).sub(mid(P0[L.hipL], P0[L.hipR]));
  const fwd0 = new THREE.Vector3().crossVectors(hipX0, up0);
  let faceYaw;
  const hipH = Math.hypot(hipX0.x, hipX0.z);
  if (hipH > 0.5 * hipX0.length()) {
    faceYaw = Math.atan2(-hipX0.z, hipX0.x); // Ry(θ) 把 +X 转到 (cosθ, 0, -sinθ)
  } else {
    faceYaw = Math.atan2(fwd0.x, fwd0.z); // 侧躺：髋连线接近竖直，用正面方向
  }

  let rootYaw = fig.rootGroup.rotation.y;
  if (faceCamera && camera) {
    const tgt = controlsTarget || new THREE.Vector3();
    const back = camera.position.clone().sub(tgt);
    const camYaw = Math.hypot(back.x, back.z) > 1e-4 ? Math.atan2(back.x, back.z) : 0;
    rootYaw = camYaw + faceYaw;
  }
  // 照片坐标 → 世界：先转到"骨盆朝 +Z"，再乘人偶根节点的偏航
  const toWorld = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rootYaw - faceYaw);
  const P = P0.map((p) => p.clone().applyQuaternion(toWorld));
  const dir = (a, b) => P[b].clone().sub(P[a]).normalize();

  // ---- 2. 复位（保留手指和根节点位置），记录静止姿势的世界坐标 ----
  const keepLocal = {};
  const prevLocal = {};
  for (const [name, bone] of Object.entries(fig.bones)) {
    prevLocal[name] = bone.quaternion.clone();
    if (/^(thumb|index|middle|ring|pinky)_/.test(name)) keepLocal[name] = bone.quaternion.clone();
  }
  /** 照片里看不清的部位：保留人偶原来的局部姿势（而不是退回 A-Pose） */
  const keepPrev = (...names) => {
    for (const n of names) {
      if (!n) continue;
      if (fig.bones[n] && prevLocal[n]) {
        fig.bones[n].quaternion.copy(prevLocal[n]);
        fig.bones[n].updateMatrixWorld(true);
      }
    }
  };
  const rootPos = fig.rootGroup.position.clone();
  mannequinMgr.resetFigurePose(fig);
  fig.rootGroup.position.x = rootPos.x;
  fig.rootGroup.position.z = rootPos.z;
  fig.rootGroup.rotation.y = rootYaw;
  for (const [name, q] of Object.entries(keepLocal)) fig.bones[name].quaternion.copy(q);
  fig.rootGroup.updateMatrixWorld(true);

  const B = fig.bones;
  const has = (n) => !!B[n];
  const wq = (n) => B[n].getWorldQuaternion(new THREE.Quaternion());
  const wp = (n) => B[n].getWorldPosition(new THREE.Vector3());
  const restQ = {};
  const restP = {};
  for (const n of Object.keys(B)) {
    restQ[n] = wq(n);
    restP[n] = wp(n);
  }
  const findBone = (re) => Object.keys(B).find((n) => re.test(n));

  const limits = joints && joints.limitsEnabled !== false;
  /** 设世界朝向；clamp: 'none' | 'pure'（只夹紧本骨）| 'full'（含扭转转移到前臂旋前） */
  const setWorld = (n, q, clamp = 'pure') => {
    const bone = B[n];
    bone.parent.getWorldQuaternion(_q);
    bone.quaternion.copy(_q.invert().multiply(q)).normalize();
    if (limits && clamp === 'pure' && joints._clampedLocal) {
      bone.quaternion.copy(joints._clampedLocal(fig, n, bone.quaternion).q);
    } else if (limits && clamp === 'full') {
      joints.clampBoneSwingTwist(fig, n, null, { skipTwistBones: true });
    }
    bone.updateMatrixWorld(true);
  };

  const applied = [];
  const skipped = [];

  // ---- 3. 躯干 ----
  const hipMid = mid(P[L.hipL], P[L.hipR]);
  const shMid = mid(P[L.shL], P[L.shR]);
  const torsoUp = shMid.clone().sub(hipMid).normalize();
  const restHipX = restP.thigh_l.clone().sub(restP.thigh_r);
  const restUp = mid(restP.upperarm_l, restP.upperarm_r).sub(mid(restP.thigh_l, restP.thigh_r)).normalize();
  const restShX = restP.upperarm_l.clone().sub(restP.upperarm_r);

  // 骨盆的前后倾：大部分随躯干，另有 1/4 随大腿（坐姿骨盆后倾、弯腰时髋多屈一些）
  let pelvisUp = torsoUp.clone();
  if (seen(L.kneeL, L.kneeR)) {
    const thighUp = hipMid.clone().sub(mid(P[L.kneeL], P[L.kneeR])).normalize();
    pelvisUp = torsoUp.clone().multiplyScalar(0.75).addScaledVector(thighUp, 0.25).normalize();
  }
  const hipX = P[L.hipL].clone().sub(P[L.hipR]);
  const Dp = deltaQ(frameAB(hipX, pelvisUp), frameAB(restHipX, restUp));
  setWorld('pelvis', Dp.clone().multiply(restQ.pelvis), 'none');

  const shX = P[L.shL].clone().sub(P[L.shR]);
  const Dc = deltaQ(frameAB(shX, torsoUp), frameAB(restShX, restUp));
  const rel = Dp.clone().invert().multiply(Dc);
  const spines = ['spine_01', 'spine_02', 'spine_03'].filter(has);
  spines.forEach((n, i) => {
    const k = (i + 1) / spines.length;
    const Dk = Dp.clone().multiply(new THREE.Quaternion().slerp(rel, k));
    setWorld(n, Dk.multiply(restQ[n]));
  });
  applied.push('躯干');

  // ---- 4. 头颈 ----
  if (seen(L.nose, L.earL, L.earR) && has('head')) {
    const earMid = mid(P[L.earL], P[L.earR]);
    const Ft = frameXZ(P[L.earL].clone().sub(P[L.earR]), P[L.nose].clone().sub(earMid));
    const restX = restHipX.clone().normalize();
    const restFwd = new THREE.Vector3().crossVectors(restX, restUp).normalize();
    // 鼻尖在耳线下方 HEAD_NOSE_PITCH：绕 restX 把正前方压下去
    restFwd.applyAxisAngle(restX, -HEAD_NOSE_PITCH);
    const Dh = deltaQ(Ft, frameXZ(restX, restFwd));
    if (has('neck_01')) {
      const Dn = Dc.clone().multiply(new THREE.Quaternion().slerp(Dc.clone().invert().multiply(Dh), 0.45));
      setWorld('neck_01', Dn.multiply(restQ.neck_01));
    }
    setWorld('head', Dh.clone().multiply(restQ.head));
    applied.push('头');
  } else {
    // 看不到脸：头颈保持原来的局部姿势
    keepPrev('neck_01', 'head');
    skipped.push('头');
  }

  // ---- 5. 四肢 ----
  /**
   * 两节肢体：先把上段转到目标方向（最小旋转），再绕上段自身轴搜扭转角，
   * 让下段（单轴铰链）+ 末端能摆到照片方向。twistPenalty 让伸直时不乱扭。
   */
  const solveLimb = (upper, lower, end, dirA, dirB, endFn) => {
    const cur = wp(lower).sub(wp(upper)).normalize();
    const baseQ = new THREE.Quaternion().setFromUnitVectors(cur, dirA).multiply(wq(upper));
    const lowerRest = B[lower].quaternion.clone();
    const evalTheta = (deg) => {
      setWorld(upper, _q2.setFromAxisAngle(dirA, THREE.MathUtils.degToRad(deg)).multiply(baseQ));
      B[lower].quaternion.copy(lowerRest);
      B[lower].updateMatrixWorld(true);
      let err = angleBetween(wp(lower).sub(wp(upper)).normalize(), dirA) * 1.5;
      if (dirB) {
        const c = wp(end).sub(wp(lower)).normalize();
        setWorld(lower, new THREE.Quaternion().setFromUnitVectors(c, dirB).multiply(wq(lower)));
        err += angleBetween(wp(end).sub(wp(lower)).normalize(), dirB);
      }
      if (endFn) err += endFn(false);
      return err + 0.06 * (Math.abs(deg) / 180);
    };
    let best = 0;
    let bestErr = evalTheta(0);
    for (const step of [15, 4, 1]) {
      const span = step === 15 ? 180 : step * 4;
      const center = best;
      for (let d = -span; d <= span; d += step) {
        if (d === 0 && step !== 15) continue;
        const th = step === 15 ? d : center + d;
        const e = evalTheta(th);
        if (e < bestErr - 1e-6) {
          bestErr = e;
          best = th;
        }
      }
    }
    evalTheta(best);
    return bestErr;
  };

  for (const s of ['l', 'r']) {
    const up = s === 'l';
    const sh = up ? L.shL : L.shR;
    const el = up ? L.elL : L.elR;
    const wr = up ? L.wrL : L.wrR;
    const ix = up ? L.indexL : L.indexR;
    const pk = up ? L.pinkyL : L.pinkyR;
    const side = up ? '左' : '右';
    const ua = `upperarm_${s}`;
    const la = `lowerarm_${s}`;
    const hd = `hand_${s}`;
    if (has(ua) && has(la) && has(hd) && seen(sh, el)) {
      const dirA = dir(sh, el);
      const dirB = seen(wr) ? dir(el, wr) : null;
      solveLimb(ua, la, hd, dirA, dirB);
      // 肩胛节律：抬臂时锁骨随之上提，手臂世界方向保持
      if (limits && joints._applyClavicleRhythm) {
        joints._applyClavicleRhythm(fig, s, { compensate: true });
        fig.rootGroup.updateMatrixWorld(true);
        if (dirB) {
          const c = wp(hd).sub(wp(la)).normalize();
          setWorld(la, new THREE.Quaternion().setFromUnitVectors(c, dirB).multiply(wq(la)));
        }
      }
      // 手掌：腕 → 食指 / 小指根
      const mid01 = findBone(new RegExp(`^middle_01_${s}$`)) || findBone(new RegExp(`^middle_01.*${s}$`));
      const idx01 = findBone(new RegExp(`^index_01_${s}$`));
      const pk01 = findBone(new RegExp(`^pinky_01_${s}$`));
      if (dirB && seen(wr, ix, pk) && mid01 && idx01 && pk01) {
        const fingers = mid(P[ix], P[pk]).sub(P[wr]);
        const across = P[ix].clone().sub(P[pk]);
        const restF = restP[mid01].clone().sub(restP[hd]);
        const restA = restP[idx01].clone().sub(restP[pk01]);
        const D = deltaQ(frameAB(fingers, across), frameAB(restF, restA));
        setWorld(hd, D.multiply(restQ[hd]), 'full');
        applied.push(`${side}臂`, `${side}手`);
      } else if (dirB) {
        // 手看不清：手腕保持原来的弯曲
        keepPrev(hd);
        applied.push(`${side}臂`);
      } else {
        // 手腕看不清：前臂和手保持原来的局部姿势
        keepPrev(la, `lowerarm_twist_${s}`, hd);
        applied.push(`${side}上臂`);
        skipped.push(`${side}前臂`);
      }
    } else {
      keepPrev(`clavicle_${s}`, ua, la, `lowerarm_twist_${s}`, hd);
      skipped.push(`${side}臂`);
    }
  }

  for (const s of ['l', 'r']) {
    const lf = s === 'l';
    const hp = lf ? L.hipL : L.hipR;
    const kn = lf ? L.kneeL : L.kneeR;
    const ak = lf ? L.ankL : L.ankR;
    const tl = lf ? L.toeL : L.toeR;
    const side = lf ? '左' : '右';
    const th = `thigh_${s}`;
    const cf = `calf_${s}`;
    const ft = `foot_${s}`;
    const toeBone = has(`ball_${s}`) ? `ball_${s}` : null;
    if (has(th) && has(cf) && has(ft) && seen(hp, kn)) {
      const dirA = dir(hp, kn);
      const dirB = seen(ak) ? dir(kn, ak) : null;
      const footDir = dirB && seen(ak, tl) ? dir(ak, tl) : null;
      // 脚：踝 → 脚尖。伸直腿时大腿扭转主要靠脚尖朝向来定
      const footFn = footDir && toeBone
        ? () => {
            const c = wp(toeBone).sub(wp(ft)).normalize();
            setWorld(ft, new THREE.Quaternion().setFromUnitVectors(c, footDir).multiply(wq(ft)));
            return 0.5 * angleBetween(wp(toeBone).sub(wp(ft)).normalize(), footDir);
          }
        : null;
      solveLimb(th, cf, ft, dirA, dirB, footFn);
      if (!dirB) {
        keepPrev(cf, ft, toeBone);
        skipped.push(`${side}小腿`);
      } else if (!footDir) {
        keepPrev(ft, toeBone);
      }
      applied.push(`${side}腿`);
    } else {
      keepPrev(th, cf, ft, toeBone);
      skipped.push(`${side}腿`);
    }
  }

  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);
  mannequinMgr.snapFeetToGround(fig);
  return { applied, skipped, mirrored: mirror };
}

/** 在 canvas 上画照片 + 识别出的骨架（预览用） */
export function drawDetection(canvas, img, det, { mirror = false } = {}) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  if (mirror) {
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, 0, 0, W, H);
  ctx.restore();
  if (!det) return;
  const d = mirror ? mirrorDetection(det) : det;
  const lw = Math.max(2, Math.round(W / 220));
  ctx.lineCap = 'round';
  for (const [a, b] of POSE_EDGES) {
    const va = d.vis[a];
    const vb = d.vis[b];
    const ok = va >= VIS_MIN && vb >= VIS_MIN;
    // 被拍者的左侧（编号奇数）橙色、右侧蓝色、中线白色；看不清的段画虚线
    const leftSide = a % 2 === 1 && b % 2 === 1 && a > 10;
    const rightSide = a % 2 === 0 && b % 2 === 0 && a > 10;
    ctx.strokeStyle = leftSide ? '#ffa94d' : rightSide ? '#4dabf7' : '#ffffff';
    ctx.globalAlpha = ok ? 0.95 : 0.45;
    ctx.setLineDash(ok ? [] : [lw * 2, lw * 2]);
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(d.image[a].x * W, d.image[a].y * H);
    ctx.lineTo(d.image[b].x * W, d.image[b].y * H);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  for (let i = 11; i <= 32; i++) {
    if (d.vis[i] < VIS_MIN) continue;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(d.image[i].x * W, d.image[i].y * H, lw * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

export { mirrorDetection, VIS_MIN };
