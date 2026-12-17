// v10.20 躺稳：把身体当刚体，按重力在地面（y = 0）上“放稳”。
//
// 以前落地只把最低点贴到地面：很多躺、坐地的姿势整体有一点倾斜，结果只有脚后跟或手肘着地，背和臀部悬空几厘米。
// 这里从最低点开始，看重心落在不在着地点围成的范围里；不在，就绕着离重心最近的着地边（或点）往重心那边转，
// 转到下一个点碰地为止，重复到重心落进支撑范围。整体只做旋转 + 平移，不改任何关节角度。
//
// 重心用身体网格的体积重心（均匀密度的闭合网格：每个三角形和一个参考点组成的四面体按有向体积加权）。

import * as THREE from 'three';

const EPS_CONTACT = 0.003; // 离地 3 mm 以内算着地
const COM_MARGIN = 0.01; // 重心离支撑边 1 cm 以内算稳（不为毫米级晃动反复转）
const MAX_STEPS = 24;

/** 世界坐标的身体顶点（Float32Array xyz）。和屏幕上的蒙皮一致。 */
function worldPoints(mgr, fig) {
  fig.rootGroup.updateMatrixWorld(true);
  const mesh = fig.skinnedMesh;
  const baked = mgr._bakeFigureMeshCPU(fig);
  const src = baked.outPos;
  const n = src.length / 3;
  const P = new Float32Array(n * 3);
  const e = mesh.matrixWorld.elements;
  for (let i = 0; i < n; i++) {
    const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
    P[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
    P[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    P[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  return P;
}

/** 体积重心；网格没有索引或体积太小时退回顶点平均。 */
function volumeCentroid(P, index) {
  const n = P.length / 3;
  let ox = 0, oy = 0, oz = 0;
  for (let i = 0; i < n; i++) { ox += P[i * 3]; oy += P[i * 3 + 1]; oz += P[i * 3 + 2]; }
  ox /= n; oy /= n; oz /= n;
  if (!index) return new THREE.Vector3(ox, oy, oz);
  const I = index.array;
  let V = 0, cx = 0, cy = 0, cz = 0;
  for (let t = 0; t + 2 < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a] - ox, ay = P[a + 1] - oy, az = P[a + 2] - oz;
    const bx = P[b] - ox, by = P[b + 1] - oy, bz = P[b + 2] - oz;
    const qx = P[c] - ox, qy = P[c + 1] - oy, qz = P[c + 2] - oz;
    const v = (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
    V += v;
    cx += v * (ax + bx + qx) / 4;
    cy += v * (ay + by + qy) / 4;
    cz += v * (az + bz + qz) / 4;
  }
  if (Math.abs(V) < 1e-6) return new THREE.Vector3(ox, oy, oz);
  return new THREE.Vector3(ox + cx / V, oy + cy / V, oz + cz / V);
}

function hull2(points) {
  if (points.length < 3) return points.slice();
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const p of pts) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  const up = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
    up.push(p);
  }
  up.pop();
  lo.pop();
  return lo.concat(up);
}

/** 点 c 到凸包的最近点；c 在凸包内（含 margin）时返回 null。 */
function closestOutside(hull, c, margin) {
  const segClosest = (a, b) => {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L = dx * dx + dz * dz;
    const t = L > 0 ? Math.max(0, Math.min(1, ((c[0] - a[0]) * dx + (c[1] - a[1]) * dz) / L)) : 0;
    return [a[0] + dx * t, a[1] + dz * t];
  };
  let best = null;
  let bestD = Infinity;
  if (hull.length === 1) {
    best = hull[0];
    bestD = Math.hypot(c[0] - best[0], c[1] - best[1]);
  } else {
    const m = hull.length === 2 ? 1 : hull.length;
    for (let i = 0; i < m; i++) {
      const q = segClosest(hull[i], hull[(i + 1) % hull.length]);
      const d = Math.hypot(c[0] - q[0], c[1] - q[1]);
      if (d < bestD) { bestD = d; best = q; }
    }
  }
  if (hull.length >= 3) {
    // 逆时针凸包：在所有边左侧即在内部
    let inside = true;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0) { inside = false; break; }
    }
    if (inside) return null;
  }
  if (bestD <= margin) return null;
  return best;
}

/**
 * 算出把 fig 放稳需要的刚体变换（世界坐标的 Matrix4），不改动人偶。
 * maxTilt：总倾转上限（弧度）；超过就停在上限（姿势本身就是靠别的东西撑着时，不会被整个翻倒）。
 * 返回 { matrix, angle, steps, supported }；supported 为 false 表示到上限或步数用完还没放稳。
 */
export function computeSettle(mgr, fig, { maxTilt = THREE.MathUtils.degToRad(35) } = {}) {
  const P = worldPoints(mgr, fig);
  const n = P.length / 3;
  const com = volumeCentroid(P, fig.skinnedMesh.geometry.index);
  const T = new THREE.Matrix4();
  const R = new THREE.Matrix4();
  const tmp = new THREE.Matrix4();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const nDir = new THREE.Vector3();
  const u = new THREE.Vector3();

  // 先整体落到地面
  let minY = Infinity;
  for (let i = 0; i < n; i++) minY = Math.min(minY, P[i * 3 + 1]);
  const drop = new THREE.Matrix4().makeTranslation(0, -minY, 0);
  for (let i = 0; i < n; i++) P[i * 3 + 1] -= minY;
  com.y -= minY;
  T.premultiply(drop);

  let total = 0;
  let steps = 0;
  let supported = false;
  for (; steps < MAX_STEPS; steps++) {
    const contacts = [];
    for (let i = 0; i < n; i++) if (P[i * 3 + 1] < EPS_CONTACT) contacts.push([P[i * 3], P[i * 3 + 2]]);
    const hull = hull2(contacts);
    const q = closestOutside(hull, [com.x, com.z], COM_MARGIN);
    if (!q) { supported = true; break; }
    nDir.set(com.x - q[0], 0, com.z - q[1]).normalize();
    // 往 nDir 一侧倒：u = y × n，绕 u 转 +θ 时 n → n cosθ − y sinθ
    u.crossVectors(yAxis, nDir).normalize();
    let theta = Infinity;
    for (let i = 0; i < n; i++) {
      const y = P[i * 3 + 1];
      if (y < EPS_CONTACT) continue;
      const h = (P[i * 3] - q[0]) * nDir.x + (P[i * 3 + 2] - q[1]) * nDir.z;
      if (h <= 1e-4) continue;
      const a = Math.atan2(y, h);
      if (a < theta) theta = a;
    }
    if (!Number.isFinite(theta)) break;
    let stop = false;
    if (total + theta > maxTilt) { theta = maxTilt - total; stop = true; }
    if (theta <= 1e-6) break;
    total += theta;
    R.makeTranslation(q[0], 0, q[1])
      .multiply(tmp.makeRotationAxis(u, theta))
      .multiply(new THREE.Matrix4().makeTranslation(-q[0], 0, -q[1]));
    const e = R.elements;
    for (let i = 0; i < n; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      P[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
      P[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      P[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    com.applyMatrix4(R);
    T.premultiply(R);
    // 数值误差：重新压回地面
    let lo = Infinity;
    for (let i = 0; i < n; i++) lo = Math.min(lo, P[i * 3 + 1]);
    if (Math.abs(lo) > 1e-5) {
      for (let i = 0; i < n; i++) P[i * 3 + 1] -= lo;
      com.y -= lo;
      T.premultiply(new THREE.Matrix4().makeTranslation(0, -lo, 0));
    }
    if (stop) { steps++; break; }
  }
  return { matrix: T, angle: total, steps, supported };
}

/**
 * 把刚体变换 T（世界坐标）作用到人偶上：只改骨盆骨（整棵骨架的根）的位置和朝向。
 * amount < 1 时按比例做一部分（预设混合滑杆用）。之后整体再贴一次地。
 */
export function applyWorldTransform(mgr, fig, T, amount = 1) {
  const pelvis = fig.bones.pelvis;
  if (!pelvis || !pelvis.parent) return;
  fig.rootGroup.updateMatrixWorld(true);
  let M = T;
  if (amount < 1) {
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    T.decompose(pos, quat, scl);
    const c = pelvis.getWorldPosition(new THREE.Vector3());
    const moved = c.clone().applyMatrix4(T);
    const qf = new THREE.Quaternion().slerp(quat, Math.max(0, amount));
    const target = c.clone().lerp(moved, Math.max(0, amount));
    // x → qf (x − c) + target
    M = new THREE.Matrix4().makeTranslation(target.x, target.y, target.z)
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(qf))
      .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  }
  const world = new THREE.Matrix4().multiplyMatrices(M, pelvis.matrixWorld);
  const local = new THREE.Matrix4().copy(pelvis.parent.matrixWorld).invert().multiply(world);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  local.decompose(pos, quat, scl);
  pelvis.position.copy(pos);
  pelvis.quaternion.copy(quat).normalize();
  fig.rootGroup.updateMatrixWorld(true);
  mgr.snapFeetToGround(fig);
}

/** 放稳 fig；返回 computeSettle 的结果（含 angle，弧度；applied：真的动了没有）。 */
export function settleOnGround(mgr, fig, opts = {}) {
  if (!fig || !fig.skinnedMesh) return null;
  const res = computeSettle(mgr, fig, opts);
  // 转到上限还放不稳：这个姿势本来就靠沙发、墙之类撑着，保持原样
  res.applied = res.supported && res.angle > 1e-4;
  if (res.applied) applyWorldTransform(mgr, fig, res.matrix, opts.amount ?? 1);
  fig._settle = { angleDeg: +(res.angle * 180 / Math.PI).toFixed(2), steps: res.steps, supported: res.supported, applied: res.applied };
  return res;
}

/**
 * 预设落地后要不要放稳：躺姿，以及骨盆贴近地面的席地坐（椅子坐、站姿、动作姿势不动——
 * 它们本来就可能靠道具撑着或在半空中）。
 */
export function wantsSettle(fig, preset) {
  if (!preset) return false;
  if (preset.pelvisY && preset.pelvisY > 0.05) return false;
  if (preset.category === 'lying') return true;
  if (preset.category !== 'sitting') return false;
  const pelvis = fig.bones.pelvis;
  const head = fig.bones.head;
  if (!pelvis || !head) return false;
  fig.rootGroup.updateMatrixWorld(true);
  const py = pelvis.getWorldPosition(new THREE.Vector3()).y;
  const hy = head.getWorldPosition(new THREE.Vector3()).y;
  // 坐在地上：骨盆离地远低于头高；坐椅子时骨盆在膝盖高度附近
  return hy > 0 && py < 0.28 * hy;
}
