import * as THREE from 'three';

/**
 * Clothed mannequin outfit registry and runtime skirt helper-bone attachment.
 *
 * Instead of extruding runtime shells over naked mannequins, each outfit swaps the figure to a dedicated
 * offline-modeled Blender 4.2 character GLB (tailored patterns + Cloth Physics Simulation + 3D shoes, with
 * covered skin deleted underneath) sharing the exact 59-bone skeleton.
 */

export const OUTFITS = {
  none: { label: '无衣服', pieces: [] },
  tee_shorts: {
    label: '休闲短袖 · 短裤',
    maleModel: 'studio_male_tee_shorts',
    femaleModel: 'studio_female_tee_shorts',
  },
  longsleeve_pants: {
    label: '休闲长袖 · 长裤',
    maleModel: 'studio_male_longsleeve_pants',
    femaleModel: 'studio_female_longsleeve_pants',
  },
  suit: {
    label: '修身西装',
    maleModel: 'studio_male_suit',
    femaleModel: 'studio_female_suit',
  },
  uniform: {
    label: '女学院制服 · 百褶短裙',
    maleModel: 'studio_male_suit',
    femaleModel: 'studio_female_uniform',
  },
  formal: {
    label: '正装（男西装 / 女制服）',
    byGender: { male: 'suit', female: 'uniform' },
  },
};

/** v10.16: base models without modelled outfits (children keep their painted shorts / top). */
export const NO_OUTFIT_MODELS = new Set(['child_male', 'child_female']);

const OUTFIT_ALIASES = {
  dress: 'uniform',
  tank_shorts: 'tee_shorts',
};

/** Resolve aliases and gender-dependent outfit keys (e.g. `formal`). */
export function resolveOutfit(fig, outfitKey) {
  const canonical = OUTFIT_ALIASES[outfitKey] || outfitKey;
  const o = OUTFITS[canonical];
  if (!o) return 'none';
  if (o.byGender) return o.byGender[fig.gender] || o.byGender.male;
  return canonical;
}

/** Resolve the target GLB modelKey for a figure wearing `outfitKey` (`none` -> baseModelKey). */
export function resolveClothedModelKey(fig, outfitKey) {
  const resolved = resolveOutfit(fig, outfitKey);
  const fallbackBase = fig.gender === 'female' ? 'studio_female' : 'studio_male';
  const baseKey = fig.baseModelKey || fallbackBase;
  if (resolved === 'none' || NO_OUTFIT_MODELS.has(baseKey)) return baseKey;
  const spec = OUTFITS[resolved];
  if (!spec) return baseKey;
  return fig.gender === 'female' ? spec.femaleModel : spec.maleModel;
}

/** Infer canonical outfit key from a clothed modelKey ('none' for naked models). */
export function inferOutfitFromModelKey(modelKey) {
  for (const [k, spec] of Object.entries(OUTFITS)) {
    if (spec.maleModel === modelKey || spec.femaleModel === modelKey) return k;
  }
  return 'none';
}

const smoothstep = (a, b, x) => {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Attach 4 procedural skirt helper bones (`garment_skirt_front/back/l/r`) under `pelvis` for clothed
 * models with a pleated skirt (`uv.x` in `(0.75, 0.92)`), so thighs never poke through during walking/sitting
 * while keeping `fig.bones` unchanged at 59 bones.
 */
export function attachSkirtHelpers(fig) {
  const mesh = fig.skinnedMesh;
  const g = mesh.geometry;
  const uv = g.attributes.uv;
  const P = g.attributes.position;
  const ji = g.attributes.skinIndex;
  const wi = g.attributes.skinWeight;
  if (!uv || !P || !ji || !wi) return [];

  const skel = mesh.skeleton;
  const pelvis = fig.bones.pelvis;
  const thigh = { l: fig.bones.thigh_l, r: fig.bones.thigh_r };
  const calf = { l: fig.bones.calf_l, r: fig.bones.calf_r };
  if (!pelvis || !thigh.l || !thigh.r || !calf.l || !calf.r) return [];

  const pelvisIdx = skel.bones.indexOf(pelvis);
  fig.rootGroup.updateMatrixWorld(true);
  const toMeshLocal = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  const pInv = pelvis.matrixWorld.clone().invert();
  const wp = (b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
  const hip = { l: wp(thigh.l).applyMatrix4(pInv), r: wp(thigh.r).applyMatrix4(pInv) };
  const hipMid = hip.l.clone().add(hip.r).multiplyScalar(0.5);
  const hipLocalY = 0.5 * (wp(thigh.l).applyMatrix4(toMeshLocal).y + wp(thigh.r).applyMatrix4(toMeshLocal).y);
  const pelLocal = wp(pelvis).applyMatrix4(toMeshLocal);

  const restDir = {};
  for (const s of ['l', 'r']) restDir[s] = wp(calf[s]).sub(wp(thigh[s])).transformDirection(pInv);
  const D = restDir.l.clone().add(restDir.r).normalize();
  const F = new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld).transformDirection(pInv);
  F.addScaledVector(D, -F.dot(D)).normalize();
  const A = new THREE.Vector3().crossVectors(D, F);
  const pitch0 = {
    l: Math.atan2(restDir.l.dot(F), restDir.l.dot(D)),
    r: Math.atan2(restDir.r.dot(F), restDir.r.dot(D)),
  };

  const skirtBase = skel.bones.length;
  const mk = (name, at) => {
    const b = new THREE.Bone();
    b.name = `garment_skirt_${name}`;
    b.position.copy(at);
    pelvis.add(b);
    return b;
  };
  const front = mk('front', hipMid);
  const back = mk('back', hipMid);
  const side = { l: mk('l', hip.l), r: mk('r', hip.r) };
  const rig = [front, back, side.l, side.r];
  const pivots = [hipMid, hipMid, hip.l, hip.r];
  const Linv = pivots.map((p) => new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z));
  const inv = rig.map(() => new THREE.Matrix4());
  const tmpInv = new THREE.Matrix4(), cur = new THREE.Vector3(), tmp = new THREE.Vector3();
  const qFull = new THREE.Quaternion(), qIdent = new THREE.Quaternion();

  const R = new THREE.Vector3().crossVectors(F, D).normalize(); // pelvis lateral axis (+left or +right)
  const leftLatSign = Math.sign(hip.l.clone().sub(hip.r).dot(R)) || 1;
  const sideAxis = new THREE.Vector3();
  const gPel = new THREE.Vector3();
  const WORLD_DOWN = new THREE.Vector3(0, -1, 0);

  const update = () => {
    tmpInv.copy(pelvis.matrixWorld).invert();
    // World-space gravity direction in pelvis local frame (so lying / leaning / lifting legs all drape naturally!)
    gPel.copy(WORLD_DOWN).transformDirection(tmpInv).normalize();
    const gPitch = Math.atan2(gPel.dot(F), gPel.dot(D));

    const pitch = { l: 0, r: 0 };
    for (const s of ['l', 'r']) {
      cur.setFromMatrixPosition(calf[s].matrixWorld).sub(tmp.setFromMatrixPosition(thigh[s].matrixWorld)).transformDirection(tmpInv);
      cur.normalize();
      const p = Math.atan2(cur.dot(F), cur.dot(D)) - pitch0[s];
      pitch[s] = p;
      const latSign = s === 'l' ? leftLatSign : -leftLatSign;
      const abd = (cur.dot(R) - restDir[s].dot(R)) * latSign;
      qFull.setFromUnitVectors(restDir[s], cur);
      const halfAng = Math.acos(Math.min(1, Math.max(-1, qFull.w)));
      const ang = 2 * halfAng;
      if (ang > 1e-4) {
        const sInv = 1 / Math.sin(halfAng);
        sideAxis.set(qFull.x * sInv, qFull.y * sInv, qFull.z * sInv);
        // Subtract the skirt's built-in ~10.5 deg resting A-line flare as the thigh lifts so the skirt
        // settles flush ON TOP of the thigh instead of hovering 4-5 cm in mid-air when seated/squatting!
        let effAng;
        if (p > 0.02 || abd > 0.02) {
          const flareSlack = 0.135 * smoothstep(0.10, 0.90, Math.max(0, p));
          effAng = Math.max(0, ang * 0.99 - flareSlack);
        } else {
          effAng = ang * 0.84;
        }
        side[s].quaternion.setFromAxisAngle(sideAxis, Math.min(Math.PI * 0.72, effAng));
      } else {
        side[s].quaternion.identity();
      }
    }

    const pMax = Math.max(pitch.l, pitch.r);
    const pMin = Math.min(pitch.l, pitch.r);
    // Center-front bridge between legs: subtract built-in A-line flare + gravity sag so when seated/squatting
    // the skirt settles cleanly onto the thighs and dips gently into the valley between the knees!
    const legSpan = Math.max(0, pMax - Math.max(-0.15, pMin));
    const avgLift = 0.5 * (Math.max(0, pMax) + Math.max(0, pMin));
    const centerFlareSlack = 0.165 * smoothstep(0.12, 0.95, avgLift);
    let fwLift = pMax > 0 ? Math.max(0, avgLift + 0.10 * legSpan - centerFlareSlack) : (pMax * 0.70);
    // Apply world-space gravity drape on front & back hem (clamped strictly so cloth never penetrates thighs)
    const gFrontDelta = THREE.MathUtils.clamp(gPitch - fwLift, -0.32, 0.34);
    fwLift += gFrontDelta * (gFrontDelta < 0 ? 0.34 : 0.28);
    fwLift = Math.max(fwLift, Math.max(0, pMin - 0.18));

    let bwLift = pMin * 0.88 + (pMin > 0.25 ? (pMin - 0.25) * 0.22 : 0);
    const gBackDelta = THREE.MathUtils.clamp(gPitch - bwLift, -0.32, 0.26);
    bwLift += gBackDelta * 0.26;
    bwLift = Math.min(bwLift, pMin * 0.86 + 0.06);

    front.quaternion.setFromAxisAngle(A, fwLift);
    back.quaternion.setFromAxisAngle(A, bwLift);
    rig.forEach((_, i) => inv[i].multiplyMatrices(Linv[i], skel.boneInverses[pelvisIdx]));
  };
  front.updateMatrixWorld = function (force) {
    update();
    THREE.Bone.prototype.updateMatrixWorld.call(this, force);
  };
  update();

  // Reassign weights on pleated skirt vertices (`uv.x` in (0.75, 0.92)) below waist:
  // Each thigh's front+outer quadrant is owned primarily by its own side[s] bone (zero poke-through!),
  // while the narrow center-front bridge between legs is owned by gravity-draped `front` (zero tented hump!).
  const hipLMesh = wp(thigh.l).applyMatrix4(toMeshLocal);
  const hipRMesh = wp(thigh.r).applyMatrix4(toMeshLocal);
  const leftSign = Math.sign(hipLMesh.x - pelLocal.x) || 1;
  const hipHalfX = Math.max(0.055, 0.5 * Math.abs(hipLMesh.x - hipRMesh.x));
  for (let v = 0; v < P.count; v++) {
    const ck = uv.getX(v);
    if (ck <= 0.75 || ck >= 0.92) continue;
    const y = P.getY(v);
    const dx = P.getX(v) - pelLocal.x, dz = P.getZ(v) - pelLocal.z;
    const r = Math.hypot(dx, dz) || 1;
    const lat = (dx / r) * leftSign, fwd = dz / r;
    const ls = 0.98 * smoothstep(hipLocalY + 0.056, hipLocalY - 0.022, y);
    if (ls <= 0.01) continue;
    // Narrow Gaussian center-front bridge between thighs -> gravity catenary; thighs themselves -> side[l/r]
    const centerBell = Math.exp(-((dx / (0.66 * hipHalfX)) ** 2));
    const wF = Math.pow(Math.max(0, fwd), 1.5) * centerBell;
    const wB = Math.pow(Math.max(0, -fwd), 1.5) * (0.45 + 0.55 * centerBell);
    const wS = Math.pow(Math.abs(lat), 0.72) * (1.0 - 0.45 * centerBell);
    const wTot = wF + wB + wS || 1;
    const map = new Map();
    const add = (idx, w) => { if (w > 1e-4) map.set(idx, (map.get(idx) || 0) + w); };
    add(pelvisIdx, 1 - ls);
    add(skirtBase, ls * (wF / wTot));
    add(skirtBase + 1, ls * (wB / wTot));
    add(lat >= 0 ? skirtBase + 2 : skirtBase + 3, ls * (wS / wTot));
    const top = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((acc, e) => acc + e[1], 0) || 1;
    for (let k = 0; k < 4; k++) {
      ji.setComponent(v, k, top[k] ? top[k][0] : 0);
      wi.setComponent(v, k, top[k] ? top[k][1] / sum : 0);
    }
  }
  ji.needsUpdate = true;
  wi.needsUpdate = true;

  const newSkel = new THREE.Skeleton([...skel.bones, ...rig], [...skel.boneInverses, ...inv]);
  mesh.bind(newSkel, mesh.bindMatrix);
  if (fig.outline) fig.outline.bind(newSkel, mesh.bindMatrix);
  fig.skirtRigBones = rig;
  return rig;
}

/** Dispose any runtime skirt helper bones attached to a figure. */
export function disposeFigureOutfits(fig) {
  if (fig.skirtRigBones) {
    for (const b of fig.skirtRigBones) b.removeFromParent();
    fig.skirtRigBones = null;
  }
}
