import * as THREE from 'three';

/**
 * Pose-specific cloth simulation ("定格褶皱"): long trench coat.
 *
 * The browser does not simulate anything. It bakes the active figure's body for a short
 * stand-up -> target-pose transition (same CPU DQS + correctives as the OBJ export), packs those
 * frames with nearby furniture, and sends them to the local cloth server (tools/cloth_server.py),
 * which builds a coat around the rest-pose body and runs a Blender cloth simulation. The draped coat
 * comes back as a static mesh and is shown on top of the figure until the pose changes.
 */

const API = '/api/cloth';
const TRANSITION_KEYS = 24; // body keyframes for the stand -> pose transition (frame 0 = rest pose)

const smooth = (t) => t * t * (3 - 2 * t);

/** Map each skeleton bone name to a coarse body segment understood by the coat builder. */
function boneSegment(name) {
  const n = name.toLowerCase();
  if (n.startsWith('garment_')) return 'torso';
  if (/^(head|eye|jaw|tongue)/.test(n)) return 'head';
  if (n.startsWith('neck')) return 'neck';
  if (/^(thumb|index|middle|ring|pinky|hand)/.test(n)) return n.endsWith('_r') ? 'hand_r' : 'hand_l';
  if (n.startsWith('lowerarm')) return n.endsWith('_r') ? 'forearm_r' : 'forearm_l';
  if (n.startsWith('upperarm') || n.startsWith('shoulder')) return n.endsWith('_r') ? 'upperarm_r' : 'upperarm_l';
  if (n.startsWith('thigh')) return n.endsWith('_r') ? 'thigh_r' : 'thigh_l';
  if (n.startsWith('calf')) return n.endsWith('_r') ? 'calf_r' : 'calf_l';
  if (n.startsWith('foot') || n.startsWith('ball') || n.startsWith('toe')) return n.endsWith('_r') ? 'foot_r' : 'foot_l';
  return 'torso'; // pelvis, spine, clavicle, root, helpers
}

export const SEGMENTS = [
  'torso', 'neck', 'head',
  'upperarm_l', 'forearm_l', 'hand_l', 'upperarm_r', 'forearm_r', 'hand_r',
  'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r',
];

function bakeWorld(mgr, fig) {
  fig.rootGroup.updateMatrixWorld(true);
  fig.skinnedMesh.skeleton.update();
  // exact: the cloth must collide with the body exactly as it is drawn
  const { mesh, count, outPos } = mgr._bakeFigureMeshCPU(fig, { exact: true });
  const m = mesh.matrixWorld.elements;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = outPos[i * 3], y = outPos[i * 3 + 1], z = outPos[i * 3 + 2];
    out[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return out;
}

function boneWorldPositions(fig) {
  const out = {};
  const v = new THREE.Vector3();
  for (const [name, bone] of Object.entries(fig.bones)) {
    bone.getWorldPosition(v);
    out[name] = [v.x, v.y, v.z].map((x) => Number(x.toFixed(5)));
  }
  return out;
}

/** Set the figure to `s` of the way from the rest pose (at rootStart) to `target`. */
function applyBlend(mgr, fig, target, s, rootStart, dress = null) {
  const I = new THREE.Quaternion();
  const dq = new THREE.Quaternion();
  for (const [name, bone] of Object.entries(fig.bones)) {
    if (name === 'Root') continue;
    bone.quaternion.copy(fig.restQuats[name]);
    if (dress && dress[name] && s < 1) bone.quaternion.multiply(I.clone().slerp(dress[name], 1 - s));
    const d = target.deltas[name];
    if (d) {
      dq.set(d[0], d[1], d[2], d[3]).normalize();
      bone.quaternion.multiply(I.clone().slerp(dq, s));
    }
  }
  if (fig.bones.pelvis) {
    const po = target.pelvisOffset || [0, 0, 0];
    fig.bones.pelvis.position.copy(fig.restPos.pelvis).add(new THREE.Vector3(po[0] * s, po[1] * s, po[2] * s));
  }
  fig._clavRhythm = undefined;
  const rp = target.rootPos;
  fig.rootGroup.position.set(
    rootStart[0] + (rp[0] - rootStart[0]) * s,
    rootStart[1] + (rp[1] - rootStart[1]) * s,
    rootStart[2] + (rp[2] - rootStart[2]) * s,
  );
  fig.rootGroup.rotation.y = target.rootRotY;
  mgr.updateDynamicMuscles(fig);
  fig.rootGroup.updateMatrixWorld(true);
}

const DRESS_ABDUCTION = THREE.MathUtils.degToRad(24);

/** Local extra rotations for the upper arms that lift them sideways by `angle` (about the body's forward
 *  axis) from the rest pose. */
function dressingPose(mgr, fig, target, rootStart, fwd, angle) {
  const out = {};
  const wp = new THREE.Vector3();
  const pelvisW = new THREE.Vector3();
  for (const side of ['l', 'r']) {
    const name = `upperarm_${side}`;
    const bone = fig.bones[name];
    const elbow = fig.bones[`lowerarm_${side}`];
    if (!bone || !elbow || !bone.parent) continue;
    let best = null;
    for (const sign of [1, -1]) {
      applyBlend(mgr, fig, target, 0, rootStart);
      fig.bones.pelvis.getWorldPosition(pelvisW);
      const P = bone.parent.getWorldQuaternion(new THREE.Quaternion());
      const R = new THREE.Quaternion().setFromAxisAngle(fwd, sign * angle);
      const restQ = fig.restQuats[name];
      // rest * L = P^-1 R P rest  ->  L = rest^-1 P^-1 R P rest
      const L = restQ.clone().invert().multiply(P.clone().invert()).multiply(R).multiply(P).multiply(restQ);
      bone.quaternion.copy(restQ).multiply(L);
      fig.rootGroup.updateMatrixWorld(true);
      elbow.getWorldPosition(wp);
      const lateral = Math.hypot(wp.x - pelvisW.x, wp.z - pelvisW.z);
      if (!best || lateral > best.lateral) best = { lateral, L };
    }
    out[name] = best.L;
  }
  applyBlend(mgr, fig, target, 0, rootStart, out);
  return out;
}

function collectProps(propMgr, box) {
  const out = [];
  if (!propMgr || !Array.isArray(propMgr.props)) return out;
  const pb = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const prop of propMgr.props) {
    if (!prop.visible || !prop.mesh || prop.attachTo) continue;
    prop.mesh.updateMatrixWorld(true);
    pb.setFromObject(prop.mesh);
    if (!pb.intersectsBox(box)) continue;
    const g = prop.mesh.geometry;
    const pos = g.attributes.position;
    const verts = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(prop.mesh.matrixWorld);
      verts[i * 3] = v.x; verts[i * 3 + 1] = v.y; verts[i * 3 + 2] = v.z;
    }
    let tris;
    if (g.index) tris = Uint32Array.from(g.index.array);
    else tris = Uint32Array.from({ length: pos.count }, (_, i) => i);
    out.push({ name: prop.typeKey, verts, tris });
  }
  return out;
}

/** Pack {meta, buffers} into one ArrayBuffer: u32 header length, JSON header, 16-byte aligned blobs. */
function pack(meta, buffers) {
  const entries = [];
  let offset = 0;
  for (const [name, arr] of Object.entries(buffers)) {
    const dtype = arr instanceof Float32Array ? 'f4' : arr instanceof Uint32Array ? 'u4' : 'u1';
    entries.push({ name, dtype, offset, length: arr.length });
    offset += Math.ceil(arr.byteLength / 16) * 16;
  }
  const header = new TextEncoder().encode(JSON.stringify({ meta, buffers: entries }));
  const headPad = Math.ceil((4 + header.length) / 16) * 16;
  const out = new Uint8Array(headPad + offset);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  Object.values(buffers).forEach((arr, i) => {
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), headPad + entries[i].offset);
  });
  return out.buffer;
}

function unpack(buf) {
  const len = new DataView(buf).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len)));
  const base = Math.ceil((4 + len) / 16) * 16;
  const out = {};
  for (const e of head.buffers) {
    const C = e.dtype === 'f4' ? Float32Array : e.dtype === 'u4' ? Uint32Array : Uint8Array;
    out[e.name] = new C(buf.slice(base + e.offset, base + e.offset + e.length * C.BYTES_PER_ELEMENT));
  }
  return { meta: head.meta, buffers: out };
}

/**
 * Bake the stand -> pose transition of `fig` and pack it as a cloth job.
 * Leaves the figure exactly in its current pose.
 */
export function buildClothJob(mgr, propMgr, fig, { garment = 'trench_coat', style = 'balmacaan', fabric = 'gabardine', quality = 'normal' } = {}) {
  const target = mgr.exportFigurePose(fig);
  const mesh = fig.skinnedMesh;
  const g = mesh.geometry;

  // rest pose: where does the pelvis sit, and how far does the target pose lower it?
  mgr.resetFigurePose(fig);
  fig.rootGroup.position.x = target.rootPos[0];
  fig.rootGroup.position.z = target.rootPos[2];
  fig.rootGroup.rotation.y = target.rootRotY;
  fig.rootGroup.updateMatrixWorld(true);
  const restPelvis = new THREE.Vector3();
  fig.bones.pelvis.getWorldPosition(restPelvis);
  mgr.applyFigurePose(fig, target);
  mgr.updateDynamicMuscles(fig);
  const tgtPelvis = new THREE.Vector3();
  fig.bones.pelvis.getWorldPosition(tgtPelvis);

  // furniture near the final body (with margin for the coat skirt)
  const tgtBody = bakeWorld(mgr, fig);
  const count = g.attributes.position.count;
  const box = new THREE.Box3();
  const pv = new THREE.Vector3();
  for (let i = 0; i < count; i++) box.expandByPoint(pv.fromArray(tgtBody, i * 3));
  box.expandByScalar(0.35);
  const props = collectProps(propMgr, box);

  // Sitting down: start standing in front of the seat, so the body backs onto the chair instead of
  // rising out of it. The standing legs must clear everything the props have below the rest pelvis.
  const fwd = new THREE.Vector3(Math.sin(target.rootRotY), 0, Math.cos(target.rootRotY));
  const lat = new THREE.Vector3(fwd.z, 0, -fwd.x);
  let lead = 0;
  if (props.length && restPelvis.y - tgtPelvis.y > 0.05) {
    applyBlend(mgr, fig, target, 0, [target.rootPos[0], 0, target.rootPos[2]]);
    const rest = bakeWorld(mgr, fig);
    const o = new THREE.Vector3(target.rootPos[0], 0, target.rootPos[2]);
    let bodyBack = Infinity;
    let halfWidth = 0;
    for (let i = 0; i < count; i++) {
      pv.fromArray(rest, i * 3);
      if (pv.y > restPelvis.y) continue;
      pv.sub(o);
      bodyBack = Math.min(bodyBack, pv.dot(fwd));
      halfWidth = Math.max(halfWidth, Math.abs(pv.dot(lat)));
    }
    let propFront = -Infinity;
    for (const p of props) {
      for (let i = 0; i < p.verts.length; i += 3) {
        pv.fromArray(p.verts, i);
        if (pv.y > restPelvis.y + 0.05) continue;
        pv.sub(o);
        if (Math.abs(pv.dot(lat)) > halfWidth + 0.05) continue;
        propFront = Math.max(propFront, pv.dot(fwd));
      }
    }
    if (Number.isFinite(propFront)) lead = THREE.MathUtils.clamp(propFront - bodyBack + 0.06, 0, 0.8);
  }
  const rootStart = [
    target.rootPos[0] + fwd.x * lead,
    0,
    target.rootPos[2] + fwd.z * lead,
  ];

  // Dressing pose: the rig's rest pose holds the arms only ~20 degrees off the body, too close for a roomy
  // sleeve (sleeve and side would fuse). The coat is put on with the arms spread to ~45 degrees and the
  // arms come down into the target pose during the transition.
  const dress = dressingPose(mgr, fig, target, rootStart, fwd, DRESS_ABDUCTION);

  const frames = [];
  let restBones = null;
  for (let k = 0; k <= TRANSITION_KEYS; k++) {
    const s = smooth(k / TRANSITION_KEYS);
    applyBlend(mgr, fig, target, s, rootStart, dress);
    if (k === 0) restBones = boneWorldPositions(fig);
    frames.push(bakeWorld(mgr, fig));
  }
  const finalBones = boneWorldPositions(fig);

  // restore exactly
  mgr.applyFigurePose(fig, target);
  mgr.updateDynamicMuscles(fig);
  fig.rootGroup.updateMatrixWorld(true);
  fig.skinnedMesh.skeleton.update();

  const framesFlat = new Float32Array(frames.length * count * 3);
  frames.forEach((f, i) => framesFlat.set(f, i * count * 3));

  const tris = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: count }, (_, i) => i);

  // dominant-bone segment per vertex
  const segIdx = new Map(SEGMENTS.map((s, i) => [s, i]));
  const boneSeg = mesh.skeleton.bones.map((b) => segIdx.get(boneSegment(b.name)));
  const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
  const labels = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const acc = new Float32Array(SEGMENTS.length);
    acc[boneSeg[si.getX(i)]] += sw.getX(i);
    acc[boneSeg[si.getY(i)]] += sw.getY(i);
    acc[boneSeg[si.getZ(i)]] += sw.getZ(i);
    acc[boneSeg[si.getW(i)]] += sw.getW(i);
    let best = 0;
    for (let s = 1; s < SEGMENTS.length; s++) if (acc[s] > acc[best]) best = s;
    labels[i] = best;
  }

  const buffers = { frames: framesFlat, tris, labels };
  props.forEach((p, i) => {
    buffers[`prop${i}_verts`] = p.verts;
    buffers[`prop${i}_tris`] = p.tris;
  });

  const meta = {
    version: 1,
    garment,
    style,
    fabric,
    quality,
    modelKey: fig.modelKey,
    gender: fig.gender,
    scale: fig.scale,
    vertexCount: count,
    frameCount: frames.length,
    segments: SEGMENTS,
    forward: [fwd.x, 0, fwd.z],
    lead: Number(lead.toFixed(3)),
    floorY: 0,
    restBones,
    finalBones,
    props: props.map((p, i) => ({ name: p.name, index: i })),
  };
  return { meta, body: pack(meta, buffers) };
}

/** Stable string of the pose (and props) a coat was simulated for, to notice when it goes stale. */
export function poseSignature(mgr, propMgr, fig) {
  const p = mgr.exportFigurePose(fig);
  const props = (propMgr?.props || []).filter((q) => q.visible && !q.attachTo).map((q) => [
    q.typeKey, ...q.mesh.position.toArray().map((x) => x.toFixed(3)), q.mesh.rotation.y.toFixed(3),
    ...q.mesh.scale.toArray().map((x) => x.toFixed(3)),
  ]);
  return JSON.stringify([p.modelKey, p.rootPos.map((x) => x.toFixed(3)), p.rootRotY, p.scale, p.deltas, p.pelvisOffset, props]);
}

const GARMENT_COLORS = { trench_coat: 0xa88f68 };

/**
 * Keeps one simulated garment mesh per figure and talks to the cloth server.
 */
export class ClothSimManager {
  constructor(studioScene, mannequinMgr, propMgr) {
    this.scene = studioScene.scene || studioScene;
    this.mgr = mannequinMgr;
    this.propMgr = propMgr;
    this.results = new Map(); // figId -> { mesh, signature }
    this.busy = false;
  }

  async serverAvailable() {
    try {
      const r = await fetch(`${API}/health`, { cache: 'no-store' });
      if (!r.ok) return null;
      return await r.json();
    } catch {
      return null;
    }
  }

  /**
   * Run a simulation for `fig`. `onProgress({stage, progress, message})` is called while it runs.
   */
  async simulate(fig, opts = {}, onProgress = () => {}) {
    if (this.busy) throw new Error('已有一个模拟在进行');
    this.busy = true;
    try {
      onProgress({ stage: 'bake', progress: 0, message: '烘焙人体过渡动作…' });
      await new Promise((r) => setTimeout(r, 30));
      const signature = poseSignature(this.mgr, this.propMgr, fig);
      const { body } = buildClothJob(this.mgr, this.propMgr, fig, opts);
      onProgress({ stage: 'upload', progress: 0.02, message: `上传 ${(body.byteLength / 1048576).toFixed(1)} MB…` });
      const r = await fetch(`${API}/jobs`, { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } });
      if (!r.ok) throw new Error(`服务器拒绝了任务 (${r.status}) ${await r.text()}`);
      const { id } = await r.json();
      this.currentJob = id;
      for (;;) {
        await new Promise((res) => setTimeout(res, 800));
        const s = await (await fetch(`${API}/jobs/${id}`, { cache: 'no-store' })).json();
        onProgress(s);
        if (s.state === 'done') break;
        if (s.state === 'error') throw new Error(s.message || '模拟失败');
        if (s.state === 'cancelled') throw new Error('已取消');
      }
      const res = await fetch(`${API}/jobs/${id}/result`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`取结果失败 (${res.status})`);
      const { meta, buffers } = unpack(await res.arrayBuffer());
      this._show(fig, meta, buffers, signature);
      return meta;
    } finally {
      this.busy = false;
      this.currentJob = null;
    }
  }

  async cancel() {
    if (!this.currentJob) return;
    try { await fetch(`${API}/jobs/${this.currentJob}/cancel`, { method: 'POST' }); } catch { /* ignore */ }
  }

  _show(fig, meta, buffers, signature) {
    this.remove(fig);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(buffers.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(buffers.indices, 1));
    if (buffers.normals) geo.setAttribute('normal', new THREE.BufferAttribute(buffers.normals, 3));
    else geo.computeVertexNormals();
    // woven cotton / wool: rough, no plastic highlight, a little sheen at grazing angles
    const mat = new THREE.MeshPhysicalMaterial({
      color: GARMENT_COLORS[meta.garment] || 0xb59b72,
      roughness: 0.84,
      metalness: 0,
      sheen: 0.35,
      sheenRoughness: 0.8,
      sheenColor: new THREE.Color(0xfff4e0),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    if (buffers.buttonPositions && buffers.buttonPositions.length) {
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(buffers.buttonPositions, 3));
      bg.setIndex(new THREE.BufferAttribute(buffers.buttonIndices, 1));
      if (buffers.buttonNormals) bg.setAttribute('normal', new THREE.BufferAttribute(buffers.buttonNormals, 3));
      else bg.computeVertexNormals();
      const bm = new THREE.MeshStandardMaterial({ color: 0x3a2618, roughness: 0.45, metalness: 0 });
      const buttons = new THREE.Mesh(bg, bm);
      buttons.name = 'ClothSimButtons';
      buttons.castShadow = true;
      buttons.raycast = () => {};
      mesh.add(buttons);
    }
    mesh.name = `ClothSim_${fig.id}_${meta.garment}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.clothSim = { figId: fig.id, garment: meta.garment };
    mesh.raycast = () => {}; // never steal joint picking
    this.scene.add(mesh);
    this.results.set(fig.id, { mesh, signature, meta });
  }

  has(fig) {
    return !!(fig && this.results.has(fig.id));
  }

  /** True when the figure (or nearby furniture) changed since its coat was simulated. */
  isStale(fig) {
    const r = fig && this.results.get(fig.id);
    if (!r) return false;
    return r.signature !== poseSignature(this.mgr, this.propMgr, fig);
  }

  /** Hide coats whose figure moved; show them again if the pose returns (undo). */
  syncVisibility() {
    for (const [figId, r] of this.results) {
      const fig = this.mgr.getFigure(figId);
      if (!fig) { this.remove({ id: figId }); continue; }
      r.mesh.visible = fig.visible !== false && !this.isStale(fig);
    }
  }

  remove(fig) {
    const r = fig && this.results.get(fig.id);
    if (!r) return;
    this.scene.remove(r.mesh);
    r.mesh.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    this.results.delete(fig.id);
  }
}

export const __test = { pack, unpack, boneSegment };
