import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { composeSwingTwistY, decomposeSwingTwistY, hipJCSFromST } from './joints.js';
import { OUTFITS, resolveOutfit, resolveClothedModelKey, inferOutfitFromModelKey, attachSkirtHelpers, disposeFigureOutfits } from './garments.js';

export const MODEL_CATALOG = {
  // detailMap: multires level 1<-3 sculpt bake (tools/bake_studio_detail_maps.py): RG = normal, B = cavity
  // fixHeadPivot: the automatic rig placed the head joint ~6 cm too far forward (inside the cheek) and
  // ~3 cm too low; it is moved to the atlanto-occipital joint at load time (see _refineHeadRig).
  // fixShoulderPivot: the shoulder joint sat ~11 cm under the top of the shoulder (in the armpit
  // region), so a raised arm swung up beneath a stationary shoulder cap; see _fixShoulderPivot.
  studio_male: { key: 'studio_male', gender: 'male', label: 'Blender 精雕男性', file: 'studio_male.glb', pro: true, family: 'studio', detailMap: 'studio_male_detail.webp', garmentAnchor: 'crotch', fixHeadPivot: true, fixShoulderPivot: true, fixAnklePivot: true },
  studio_female: { key: 'studio_female', gender: 'female', label: 'Blender 精雕女性', file: 'studio_female.glb', pro: true, family: 'studio', detailMap: 'studio_female_detail.webp', garmentAnchor: 'crotch', fixHeadPivot: true, fixShoulderPivot: true, fixAnklePivot: true },
  studio_male_tee_shorts: { key: 'studio_male_tee_shorts', gender: 'male', label: '休闲短袖男性', file: 'studio_male_tee_shorts.glb', pro: true, family: 'studio', clothed: true, hidden: true, fixHeadPivot: true },
  studio_male_longsleeve_pants: { key: 'studio_male_longsleeve_pants', gender: 'male', label: '休闲长袖男性', file: 'studio_male_longsleeve_pants.glb', pro: true, family: 'studio', clothed: true, hidden: true, fixHeadPivot: true },
  studio_male_suit: { key: 'studio_male_suit', gender: 'male', label: '西装男性', file: 'studio_male_suit.glb', pro: true, family: 'studio', clothed: true, hidden: true, fixHeadPivot: true },
  studio_female_tee_shorts: { key: 'studio_female_tee_shorts', gender: 'female', label: '休闲短袖女性', file: 'studio_female_tee_shorts.glb', pro: true, family: 'studio', clothed: true, hidden: true, fixHeadPivot: true },
  studio_female_longsleeve_pants: { key: 'studio_female_longsleeve_pants', gender: 'female', label: '休闲长袖女性', file: 'studio_female_longsleeve_pants.glb', pro: true, family: 'studio', clothed: true, hidden: true, fixHeadPivot: true },
  studio_female_suit: { key: 'studio_female_suit', gender: 'female', label: '西装女性', file: 'studio_female_suit.glb', pro: true, family: 'studio', clothed: true, hidden: true, fixHeadPivot: true },
  studio_female_uniform: { key: 'studio_female_uniform', gender: 'female', label: '制服短裙女性', file: 'studio_female_uniform.glb', pro: true, family: 'studio', clothed: true, hasSkirt: true, hidden: true, fixHeadPivot: true },
  male_anat: { key: 'male_anat', gender: 'male', label: '写实男性 解剖版', file: 'male_anat.glb', pro: true, family: 'anat' },
  female_anat: { key: 'female_anat', gender: 'female', label: '写实女性 解剖版', file: 'female_anat.glb', pro: true, family: 'anat' },
  male_pro: { key: 'male_pro', gender: 'male', label: '写实男性 Pro', file: 'male_pro.glb', pro: true, family: 'pro' },
  female_pro: { key: 'female_pro', gender: 'female', label: '写实女性 Pro', file: 'female_pro.glb', pro: true, family: 'pro' },
  male: { key: 'male', gender: 'male', label: '经典男性', file: 'male.glb', pro: false, family: 'classic' },
  // v10.16 children (tools/build_child_mannequins.py): MakeHuman / MPFB2 CC0 age targets, one GLB per gender
  // covering ages 3-14; the age is baked into the rest pose at load time (_applyChildAge). No outfits.
  child_male: { key: 'child_male', gender: 'male', label: '儿童 男孩', file: 'child_male.glb', pro: false, family: 'child', child: true, garmentAnchor: 'crotch' },
  child_female: { key: 'child_female', gender: 'female', label: '儿童 女孩', file: 'child_female.glb', pro: false, family: 'child', child: true, garmentAnchor: 'crotch' },
  female: { key: 'female', gender: 'female', label: '经典女性', file: 'female.glb', pro: false, family: 'classic' },
};

export const DEFAULT_MODEL = 'studio_male';

/** v10.16 child models: integer ages, default when a child figure is first created. */
export const CHILD_AGE_RANGE = [3, 14];
export const CHILD_DEFAULT_AGE = 8;
export function clampChildAge(a) {
  const v = Math.round(Number(a));
  return Number.isFinite(v) ? Math.min(CHILD_AGE_RANGE[1], Math.max(CHILD_AGE_RANGE[0], v)) : CHILD_DEFAULT_AGE;
}

/** Same model family (studio / anat / pro / classic) in the other gender. */
export function modelKeyFor(gender, family) {
  const hit = Object.values(MODEL_CATALOG).find((m) => !m.hidden && m.gender === gender && m.family === family);
  return hit ? hit.key : gender === 'female' ? 'studio_female' : 'studio_male';
}

export const MATERIAL_MODES = {
  plaster_shorts: {
    label: '石膏 + 运动短裤',
    color: 0xdce4f3,
    vertexColors: true,
    roughness: 0.76,
    metalness: 0.04,
  },
  pure_plaster: {
    label: '纯白素描石膏',
    color: 0xe6ebf5,
    vertexColors: false,
    roughness: 0.78,
    metalness: 0.03,
  },
  realistic_skin: {
    label: '自然写实肤色',
    color: 0xf1c8b1,
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.02,
  },
  dark_clay: {
    label: '深灰雕塑泥',
    color: 0x5c6472,
    vertexColors: false,
    roughness: 0.56,
    metalness: 0.14,
  },
};

/**
 * Dual-Quaternion Skinning (DQS) shader patch.
 * Linear blend skinning (three.js default) averages bone MATRICES, which shrinks volume wherever two
 * bones disagree: elbows/knees collapse, shoulders/hips deflate, and twisting forearms pinch into a
 * "candy wrapper". That collapse is the main source of the rubber/ragdoll look. DQS blends rigid
 * transforms instead, so limbs keep their thickness while bending and twisting.
 * uDQSBlend mixes LBS (0) -> DQS (1) and is shared by every figure.
 */
/**
 * v10.20: CPU skinning (_bakeFigureMeshCPU) builds the bone quaternions with the same convention as the GPU.
 * The old convention gave the inverse rotation (up to ~2.5 cm off once the torso rotates). `?legacyskin=1`
 * switches back for comparison.
 */
export const SKIN_OPTIONS = { exactCPU: true };

export const SKINNING_UNIFORMS = { uDQSBlend: { value: 1.0 } };

/** Sculpt detail (baked normal map + cavity) strength, shared by every figure. */
export const DETAIL_UNIFORMS = { uCavityStrength: { value: 1.0 } };

/**
 * Drawing-study shading, shared by every figure.
 * uToneSteps: 0 = normal render, 2 = two-value (light / shadow notan), 3 = three-value, -1 = silhouette.
 * uToneThreshold: light/shadow break, measured on lighting only (colour / shorts do not count).
 */
export const STUDY_UNIFORMS = {
  uToneSteps: { value: 0 },
  uToneThreshold: { value: 0.22 },
};

/** Contour outline (inverted hull) width, as a fraction of the camera distance. */
export const OUTLINE_UNIFORMS = { uOutlineWidth: { value: 0.0022 } };

/**
 * v10.8 bone-length / proportion controls. Each key scales the listed segments (base bone -> end bone)
 * along their own rest axis; `range` is the UI slider range. Defaults (1) leave the model untouched.
 */
export const PROPORTION_KEYS = {
  legs: { label: '腿长', range: [0.85, 1.2] },
  arms: { label: '臂长', range: [0.88, 1.15] },
  torso: { label: '躯干长（腰腹）', range: [0.85, 1.2] },
  neck: { label: '脖子长', range: [0.7, 1.5] },
  shoulders: { label: '肩宽', range: [0.85, 1.2] },
  // v10.16: not a bone length; a smooth swell around each breast apex baked into the same rest rebake
  bust: { label: '胸围', range: [0.7, 1.5], adultOnly: true },
};
const PROPORTION_SEGMENTS = [
  ['thigh_l', 'calf_l', 'legs'], ['calf_l', 'foot_l', 'legs'],
  ['thigh_r', 'calf_r', 'legs'], ['calf_r', 'foot_r', 'legs'],
  ['upperarm_l', 'lowerarm_l', 'arms'], ['lowerarm_l', 'hand_l', 'arms'],
  ['upperarm_r', 'lowerarm_r', 'arms'], ['lowerarm_r', 'hand_r', 'arms'],
  // waist and abdomen only: the rib cage + shoulder girdle (spine_03) stays rigid, so the chest keeps its shape
  ['pelvis', 'spine_01', 'torso'], ['spine_01', 'spine_02', 'torso'], ['spine_02', 'spine_03', 'torso'],
  ['neck_01', 'head', 'neck'],
  ['clavicle_l', 'upperarm_l', 'shoulders'], ['clavicle_r', 'upperarm_r', 'shoulders'],
];
// helper / twist bones deform with the segment they sit in
const PROPORTION_OWNER = {
  thigh_roll_l: 'thigh_l', thigh_roll_r: 'thigh_r',
  upperarm_roll_l: 'upperarm_l', upperarm_roll_r: 'upperarm_r',
  lowerarm_twist_l: 'lowerarm_l', lowerarm_twist_r: 'lowerarm_r',
  shoulder_helper_l: 'upperarm_l', shoulder_helper_r: 'upperarm_r',
};
export function defaultProportions() {
  return Object.fromEntries(Object.keys(PROPORTION_KEYS).map((k) => [k, 1]));
}
export function normalizeProportions(p) {
  const out = defaultProportions();
  if (p && typeof p === 'object') {
    for (const [k, def] of Object.entries(PROPORTION_KEYS)) {
      const v = Number(p[k]);
      if (Number.isFinite(v)) out[k] = Math.min(def.range[1], Math.max(def.range[0], v));
    }
  }
  return out;
}

const STUDY_FRAGMENT = /* glsl */ `
  if ( uToneSteps != 0.0 ) {
    // lighting-only value: divide out the albedo so the dark shorts follow the body's light/shadow
    vec3 _w = vec3( 0.2126, 0.7152, 0.0722 );
    float _shade = dot( outgoingLight, _w ) / max( dot( diffuseColor.rgb, _w ), 0.03 );
    vec3 _light = vec3( 0.78, 0.83, 0.93 );
    vec3 _mid = vec3( 0.25, 0.30, 0.42 );
    vec3 _dark = vec3( 0.045, 0.06, 0.11 );
    if ( uToneSteps < 0.0 ) {
      outgoingLight = vec3( 0.02, 0.025, 0.04 );
    } else if ( uToneSteps < 2.5 ) {
      outgoingLight = _shade > uToneThreshold ? _light : _dark;
    } else {
      outgoingLight = _shade > uToneThreshold + 0.38 ? _light : ( _shade > uToneThreshold ? _mid : _dark );
    }
  }
`;

/** Bone texture layout with per-bone dual quaternions (v10.12): matrices from texel 0, DQs from texel DQ_BASE. */
const DQ_TEX_SIZE = 32;
const DQ_BASE = 512; // 4 texels per matrix -> room for 128 bones; 3 texels per DQ up to texel 896

const DQS_PARS = /* glsl */ `
#ifdef USE_SKINNING
  uniform float uDQSBlend;
  vec4 dqsMatToQuat( const in mat3 m ) {
    float tr = m[0][0] + m[1][1] + m[2][2];
    vec4 q;
    if ( tr > 0.0 ) {
      float s = sqrt( tr + 1.0 ) * 2.0;
      q = vec4( ( m[1][2] - m[2][1] ) / s, ( m[2][0] - m[0][2] ) / s, ( m[0][1] - m[1][0] ) / s, 0.25 * s );
    } else if ( m[0][0] > m[1][1] && m[0][0] > m[2][2] ) {
      float s = sqrt( 1.0 + m[0][0] - m[1][1] - m[2][2] ) * 2.0;
      q = vec4( 0.25 * s, ( m[1][0] + m[0][1] ) / s, ( m[2][0] + m[0][2] ) / s, ( m[1][2] - m[2][1] ) / s );
    } else if ( m[1][1] > m[2][2] ) {
      float s = sqrt( 1.0 + m[1][1] - m[0][0] - m[2][2] ) * 2.0;
      q = vec4( ( m[1][0] + m[0][1] ) / s, 0.25 * s, ( m[2][1] + m[1][2] ) / s, ( m[2][0] - m[0][2] ) / s );
    } else {
      float s = sqrt( 1.0 + m[2][2] - m[0][0] - m[1][1] ) * 2.0;
      q = vec4( ( m[2][0] + m[0][2] ) / s, ( m[2][1] + m[1][2] ) / s, 0.25 * s, ( m[0][1] - m[1][0] ) / s );
    }
    return normalize( q );
  }
  // Rigid part of (uniformly scaled) bone matrix -> dual quaternion; scale returned separately
  void dqsFromMatrix( const in mat4 M, out vec4 qr, out vec4 qd, out float sc ) {
    sc = length( M[0].xyz );
    mat3 R = mat3( M[0].xyz / sc, M[1].xyz / sc, M[2].xyz / sc );
    qr = dqsMatToQuat( R );
    vec3 t = M[3].xyz / sc;
    qd = 0.5 * vec4( t * qr.w + cross( t, qr.xyz ), -dot( t, qr.xyz ) );
  }
  // v10.12: the same dual quaternion, converted once per bone on the CPU (writeBoneDQs) and stored in the
  // bone texture after the matrices; a skeleton without that block (texture narrower than 32) converts here.
  void dqsBone( const in float i, const in mat4 boneMat, out vec4 qr, out vec4 qd, out float sc ) {
    int size = textureSize( boneTexture, 0 ).x;
    if ( size >= ${DQ_TEX_SIZE} ) {
      int j = ${DQ_BASE} + int( i ) * 3;
      qr = texelFetch( boneTexture, ivec2( j % size, j / size ), 0 );
      qd = texelFetch( boneTexture, ivec2( ( j + 1 ) % size, ( j + 1 ) / size ), 0 );
      sc = texelFetch( boneTexture, ivec2( ( j + 2 ) % size, ( j + 2 ) / size ), 0 ).x;
    } else {
      dqsFromMatrix( bindMatrixInverse * boneMat * bindMatrix, qr, qd, sc );
    }
  }
#endif
`;

const DQS_SKINBASE = /* glsl */ `
#include <skinbase_vertex>
#ifdef USE_SKINNING
  vec4 dqR = vec4( 0.0 );
  vec4 dqD = vec4( 0.0 );
  float dqS = 0.0;
  float dqLen = 1.0;
  {
    vec4 r0; vec4 d0; float s0;
    vec4 r1; vec4 d1; float s1;
    vec4 r2; vec4 d2; float s2;
    vec4 r3; vec4 d3; float s3;
    dqsBone( skinIndex.x, boneMatX, r0, d0, s0 );
    dqsBone( skinIndex.y, boneMatY, r1, d1, s1 );
    dqsBone( skinIndex.z, boneMatZ, r2, d2, s2 );
    dqsBone( skinIndex.w, boneMatW, r3, d3, s3 );
    // Sequential hemisphere alignment against running weighted sum eliminates 3-bone equal-weight tears
    dqR = skinWeight.x * r0;
    dqD = skinWeight.x * d0;
    float sgn1 = dot( dqR, r1 ) < 0.0 ? -1.0 : 1.0;
    dqR += ( skinWeight.y * sgn1 ) * r1;
    dqD += ( skinWeight.y * sgn1 ) * d1;
    float sgn2 = dot( dqR, r2 ) < 0.0 ? -1.0 : 1.0;
    dqR += ( skinWeight.z * sgn2 ) * r2;
    dqD += ( skinWeight.z * sgn2 ) * d2;
    float sgn3 = dot( dqR, r3 ) < 0.0 ? -1.0 : 1.0;
    dqR += ( skinWeight.w * sgn3 ) * r3;
    dqD += ( skinWeight.w * sgn3 ) * d3;
    dqS = skinWeight.x * s0 + skinWeight.y * s1 + skinWeight.z * s2 + skinWeight.w * s3;
    dqLen = length( dqR );
    float invLen = 1.0 / max( dqLen, 1e-6 );
    dqR *= invLen;
    dqD *= invLen;
  }
#endif
`;

const DQS_SKINNORMAL = /* glsl */ `
#ifdef USE_SKINNING
  vec3 lbsNormal = objectNormal;
#endif
#include <skinnormal_vertex>
#ifdef USE_SKINNING
  {
    vec3 dqN = lbsNormal + 2.0 * cross( dqR.xyz, cross( dqR.xyz, lbsNormal ) + dqR.w * lbsNormal );
    float dqsSafe = uDQSBlend * smoothstep( 0.71, 0.85, dqLen );
    objectNormal = normalize( mix( objectNormal, dqN, dqsSafe ) );
  }
#endif
`;

const DQS_SKINNING = /* glsl */ `
#ifdef USE_SKINNING
  vec3 dqsRestPos = transformed;
#endif
#include <skinning_vertex>
#ifdef USE_SKINNING
  {
    vec3 p = dqsRestPos;
    vec3 rp = p + 2.0 * cross( dqR.xyz, cross( dqR.xyz, p ) + dqR.w * p );
    vec3 tr = 2.0 * ( dqR.w * dqD.xyz - dqD.w * dqR.xyz + cross( dqR.xyz, dqD.xyz ) );
    vec3 dqPos = ( rp + tr ) * dqS;
    // Attenuate DQS toward LBS near antipodal angles (dqLen -> 0.707) and soft-clamp screw-axis bulge
    float dqsSafe = uDQSBlend * smoothstep( 0.71, 0.85, dqLen );
    vec3 dqsDiff = dqPos - transformed;
    float maxBulge = 0.025 * max( dqS, 0.5 );
    float bulgeScale = inversesqrt( 1.0 + dot( dqsDiff, dqsDiff ) / ( maxBulge * maxBulge ) );
    transformed += dqsDiff * ( dqsSafe * bulgeScale );
  }
#endif
`;

/** Inject DQS into any built-in material shader (standard or depth). */
export function patchShaderForDQS(shader) {
  shader.uniforms.uDQSBlend = SKINNING_UNIFORMS.uDQSBlend;
  shader.vertexShader = shader.vertexShader
    .replace('#include <skinning_pars_vertex>', `#include <skinning_pars_vertex>\n${DQS_PARS}`)
    .replace('#include <skinbase_vertex>', DQS_SKINBASE)
    .replace('#include <skinnormal_vertex>', DQS_SKINNORMAL)
    .replace('#include <skinning_vertex>', DQS_SKINNING)
    .replace('#include <morphtarget_vertex>', MORPH_DELTA_POS)
    .replace('#include <morphnormal_vertex>', MORPH_DELTA_NRM);
  shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${MORPH_DELTA_PARS}`);
}

/*
 * Corrective morphs mixed on the CPU (v10.12).
 * Every corrective is pose-driven, about 14 of the 32 are non-zero in an ordinary pose, and three.js fetches
 * each non-zero target for every vertex (position + normal, two texelFetch each) although a target moves only
 * 0.2k-5k of the 47k vertices. The proxy sums influence x delta over each target's own vertices once per pose
 * change and hands the GPU two plain vec3 attributes instead. Only the renderer sees it: while
 * renderer.render runs, the body mesh and its outline borrow a geometry that shares every attribute buffer but
 * carries no morph targets; everywhere else (CPU skinning, contact, raycasts, selftest) mesh.geometry and
 * morphTargetInfluences are unchanged. A mesh rendered without the swap still gets three.js's own morphs.
 */
const MORPH_DELTA_PARS = /* glsl */ `
#ifdef USE_SKINNING
  attribute vec3 morphDeltaPos;
  attribute vec3 morphDeltaNrm;
#endif
`;
const MORPH_DELTA_POS = /* glsl */ `
#include <morphtarget_vertex>
#ifdef USE_SKINNING
  transformed += morphDeltaPos;
#endif
`;
const MORPH_DELTA_NRM = /* glsl */ `
#include <morphnormal_vertex>
#ifdef USE_SKINNING
  objectNormal += morphDeltaNrm;
#endif
`;

const _dqM = new THREE.Matrix4();

/**
 * Give `skeleton` a 32x32 bone texture whose texels DQ_BASE.. hold, per bone, the dual quaternion of
 * bindMatrixInverse x boneMatrix x bindMatrix (qr, qd, scale), refreshed whenever three.js refreshes the matrices.
 * Same arithmetic as the shader's dqsFromMatrix, in double precision.
 */
export function installBoneDQs(skeleton, mesh) {
  if (skeleton._dqMesh) {
    skeleton._dqMesh = mesh;
    return true;
  }
  const nb = skeleton.bones.length;
  if (nb * 4 > DQ_BASE || DQ_BASE + nb * 3 > DQ_TEX_SIZE * DQ_TEX_SIZE) return false;
  const arr = new Float32Array(DQ_TEX_SIZE * DQ_TEX_SIZE * 4);
  arr.set(skeleton.boneMatrices.subarray(0, nb * 16));
  const old = skeleton.boneTexture;
  const tex = new THREE.DataTexture(arr, DQ_TEX_SIZE, DQ_TEX_SIZE, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  skeleton.boneMatrices = arr;
  skeleton.boneTexture = tex;
  if (old) old.dispose();
  skeleton._dqMesh = mesh;
  const update = skeleton.update;
  skeleton.update = function updateWithDQs() {
    update.call(this);
    writeBoneDQs(this);
  };
  writeBoneDQs(skeleton);
  return true;
}

export function writeBoneDQs(skeleton) {
  const mesh = skeleton._dqMesh;
  const arr = skeleton.boneMatrices;
  const nb = skeleton.bones.length;
  for (let i = 0; i < nb; i++) {
    _dqM.fromArray(arr, i * 16);
    _dqM.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix);
    const e = _dqM.elements; // column-major: m[c][r] = e[c * 4 + r]
    const sc = Math.hypot(e[0], e[1], e[2]);
    const m00 = e[0] / sc, m01 = e[1] / sc, m02 = e[2] / sc;
    const m10 = e[4] / sc, m11 = e[5] / sc, m12 = e[6] / sc;
    const m20 = e[8] / sc, m21 = e[9] / sc, m22 = e[10] / sc;
    let x, y, z, w;
    const tr = m00 + m11 + m22;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      x = (m12 - m21) / s; y = (m20 - m02) / s; z = (m01 - m10) / s; w = 0.25 * s;
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
      x = 0.25 * s; y = (m10 + m01) / s; z = (m20 + m02) / s; w = (m12 - m21) / s;
    } else if (m11 > m22) {
      const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
      x = (m10 + m01) / s; y = 0.25 * s; z = (m21 + m12) / s; w = (m20 - m02) / s;
    } else {
      const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
      x = (m20 + m02) / s; y = (m21 + m12) / s; z = 0.25 * s; w = (m01 - m10) / s;
    }
    const ql = Math.hypot(x, y, z, w);
    x /= ql; y /= ql; z /= ql; w /= ql;
    const tx = e[12] / sc, ty = e[13] / sc, tz = e[14] / sc;
    const o = (DQ_BASE + i * 3) * 4;
    arr[o] = x; arr[o + 1] = y; arr[o + 2] = z; arr[o + 3] = w;
    // qd = 0.5 * ( t * qr.w + cross( t, qr.xyz ), -dot( t, qr.xyz ) )
    arr[o + 4] = 0.5 * (tx * w + (ty * z - tz * y));
    arr[o + 5] = 0.5 * (ty * w + (tz * x - tx * z));
    arr[o + 6] = 0.5 * (tz * w + (tx * y - ty * x));
    arr[o + 7] = -0.5 * (tx * x + ty * y + tz * z);
    arr[o + 8] = sc;
    arr[o + 9] = arr[o + 10] = arr[o + 11] = 0;
  }
}

export class MorphProxy {
  constructor() {
    this.geometry = null; // source geometry the sparse lists were built from
    this.renderGeo = null;
    this.sig = '';
    this.last = null; // influences the deltas were mixed for
    this.updates = 0;
  }

  static _sig(g) {
    const P = g.morphAttributes.position || [];
    const N = g.morphAttributes.normal || [];
    let v = `${P.length}/${N.length}`;
    for (const a of P) v += `,${a.version}`;
    for (const a of N) v += `,${a.version}`;
    return v;
  }

  /** Render geometry for `mesh`, with deltas mixed for its current influences; null = leave it to three.js. */
  sync(mesh) {
    const g = mesh.geometry;
    const P = g.morphAttributes.position;
    const infl = mesh.morphTargetInfluences;
    if (!P || !P.length || g.morphTargetsRelative === false || !infl || infl.length !== P.length) return null;
    const sig = MorphProxy._sig(g);
    if (this.geometry !== g || this.sig !== sig) this._build(g, sig);
    const rg = this.renderGeo;
    for (const name in g.attributes) {
      if (rg.attributes[name] !== g.attributes[name]) rg.setAttribute(name, g.attributes[name]);
    }
    if (rg.index !== g.index) rg.setIndex(g.index);
    let changed = false;
    for (let i = 0; i < infl.length; i++) {
      if (infl[i] !== this.last[i]) { changed = true; break; }
    }
    if (changed) this._mix(infl);
    return rg;
  }

  _build(g, sig) {
    const n = g.attributes.position.count;
    const P = g.morphAttributes.position;
    const N = g.morphAttributes.normal || [];
    this.targets = P.map((pa, t) => {
      const pArr = pa.array;
      const nArr = N[t] ? N[t].array : null;
      const idx = [];
      for (let v = 0; v < n; v++) {
        const k = v * 3;
        if (pArr[k] || pArr[k + 1] || pArr[k + 2] || (nArr && (nArr[k] || nArr[k + 1] || nArr[k + 2]))) idx.push(v);
      }
      const vals = new Float32Array(idx.length * 6);
      idx.forEach((v, j) => {
        for (let c = 0; c < 3; c++) {
          vals[j * 6 + c] = pArr[v * 3 + c];
          vals[j * 6 + 3 + c] = nArr ? nArr[v * 3 + c] : 0;
        }
      });
      return { idx: Int32Array.from(idx), vals };
    });
    const touched = new Uint8Array(n);
    for (const t of this.targets) for (const v of t.idx) touched[v] = 1;
    const union = [];
    for (let v = 0; v < n; v++) if (touched[v]) union.push(v);
    this.union = Int32Array.from(union);
    this.range = union.length ? [union[0], union[union.length - 1] + 1] : [0, 0];
    this.mixP = new Float64Array(n * 3);
    this.mixN = new Float64Array(n * 3);
    this.dispose();
    const rg = new THREE.BufferGeometry();
    rg.setIndex(g.index);
    for (const name in g.attributes) rg.setAttribute(name, g.attributes[name]);
    for (const grp of g.groups) rg.addGroup(grp.start, grp.count, grp.materialIndex);
    rg.setDrawRange(g.drawRange.start, g.drawRange.count);
    this.dPos = new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.dNrm = new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    rg.setAttribute('morphDeltaPos', this.dPos);
    rg.setAttribute('morphDeltaNrm', this.dNrm);
    this.renderGeo = rg;
    this.geometry = g;
    this.sig = sig;
    this.last = new Float32Array(P.length).fill(NaN);
  }

  /**
   * Free the proxy's own GPU buffers. The shared attributes are detached first: disposing a geometry makes
   * three.js delete the GPU buffers of every attribute on it, and the body geometry still draws with them.
   */
  dispose() {
    const rg = this.renderGeo;
    if (!rg) return;
    for (const name of Object.keys(rg.attributes)) {
      if (name !== 'morphDeltaPos' && name !== 'morphDeltaNrm') rg.deleteAttribute(name);
    }
    rg.setIndex(null);
    rg.dispose();
    this.renderGeo = null;
  }

  /** Same sum three.js does per vertex (relative targets): sum_i influence_i x delta_i, in double precision. */
  _mix(infl) {
    const { mixP, mixN, union } = this;
    for (let j = 0; j < union.length; j++) {
      const k = union[j] * 3;
      mixP[k] = mixP[k + 1] = mixP[k + 2] = 0;
      mixN[k] = mixN[k + 1] = mixN[k + 2] = 0;
    }
    for (let t = 0; t < this.targets.length; t++) {
      const w = infl[t];
      if (!w) continue;
      const { idx, vals } = this.targets[t];
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j] * 3;
        const o = j * 6;
        mixP[k] += w * vals[o];
        mixP[k + 1] += w * vals[o + 1];
        mixP[k + 2] += w * vals[o + 2];
        mixN[k] += w * vals[o + 3];
        mixN[k + 1] += w * vals[o + 4];
        mixN[k + 2] += w * vals[o + 5];
      }
    }
    const dp = this.dPos.array;
    const dn = this.dNrm.array;
    for (let j = 0; j < union.length; j++) {
      const k = union[j] * 3;
      dp[k] = mixP[k]; dp[k + 1] = mixP[k + 1]; dp[k + 2] = mixP[k + 2];
      dn[k] = mixN[k]; dn[k + 1] = mixN[k + 1]; dn[k + 2] = mixN[k + 2];
    }
    const [a, b] = this.range;
    if (b <= a) {
      this.last.set(infl);
      return;
    }
    for (const attr of [this.dPos, this.dNrm]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(a * 3, (b - a) * 3);
      attr.needsUpdate = true;
    }
    this.last.set(infl);
    this.updates++;
  }
}

/** k-th largest value of a Map<bone, weight> (0 if it has fewer entries). */
function kthLargest(map, k) {
  if (map.size < k) return 0;
  return [...map.values()].sort((x, y) => y - x)[k - 1];
}

/**
 * Reduce a bone -> weight map to at most n influences, continuously in the weights (v8.6). Truncating to the
 * top n is a step wherever the n-th and (n+1)-th weights swap rank, and neighbouring vertices then drop
 * different bones and tear apart. Here every kept weight gives up the (n+1)-th largest weight instead (a
 * continuous function of the weights), so the dropped bone fades to zero exactly where it leaves the top n.
 * Returns [[bone, weight], ...] sorted descending, normalized to 1.
 */
function softCapInfluences(map, n = 4) {
  const list = [...map.entries()].filter((e) => e[1] > 0).sort((x, y) => y[1] - x[1]);
  if (list.length > n) {
    const cut = list[n][1];
    list.length = n;
    for (const e of list) e[1] -= cut;
  }
  const sum = list.reduce((acc, e) => acc + e[1], 0);
  if (!(sum > 1e-9)) return list.slice(0, 1).map(([b]) => [b, 1]);
  return list.filter((e) => e[1] > 0).map(([b, w]) => [b, w / sum]);
}

export class MannequinManager {
  constructor(studioScene) {
    this.studioScene = studioScene;
    this.scene = studioScene.scene;
    this.morphProxyEnabled = true;
    this.boneDQEnabled = true;
    this._installMorphProxy(studioScene.renderer);
    this.loader = new GLTFLoader();
    this.bufferCache = new Map();
    this.figures = [];
    this.activeFigureId = null;
    this.materialMode = 'plaster_shorts';
    this.outfitKey = 'none'; // js/garments.js OUTFITS, worn by every figure
    this.wireframe = false;
    this.detailStrength = 1.3;
    this.outlineVisible = false;
    this.userOutlineWidth = 0.0022;
    this._suppressSelectionOutline = false;
    this.wholeSelectedFigureId = null;
    this.envIntensity = 0.5;
    this._nextId = 1;
    this._detailTextures = new Map();
    this._refinedWeightsCache = new Map();
    this._elbowCache = new Map(); // modelKey -> [{ idx, pos, nrm }]
    this._overheadCache = new Map(); // modelKey -> { targets: [{ name, disp }], meta }
    this._atlasPromise = null;
  }

  /**
   * Wrap renderer.render so every pass (main, shadow map, AO normals, outline, export) draws the figures with
   * CPU-mixed correctives (MorphProxy). The swap lasts exactly one render call.
   */
  _installMorphProxy(renderer) {
    if (!renderer || renderer._morphProxyInstalled) return;
    renderer._morphProxyInstalled = true;
    const render = renderer.render.bind(renderer);
    let depth = 0;
    renderer.render = (scene, camera) => {
      if (depth > 0) return render(scene, camera);
      const swapped = [];
      for (const fig of this.figures) {
        const mesh = fig.skinnedMesh;
        if (!mesh) continue;
        if (this.boneDQEnabled && mesh.skeleton) installBoneDQs(mesh.skeleton, mesh);
        if (!fig.morphProxy) fig.morphProxy = new MorphProxy();
        const rg = this.morphProxyEnabled ? fig.morphProxy.sync(mesh) : null;
        if (!rg) continue;
        for (const m of [mesh, fig.outline]) {
          if (m && m.geometry === fig.morphProxy.geometry) {
            swapped.push([m, m.geometry]);
            m.geometry = rg;
          }
        }
      }
      depth++;
      try {
        return render(scene, camera);
      } finally {
        depth--;
        for (const [m, g] of swapped) m.geometry = g;
      }
    };
  }

  _loadDetailAtlas() {
    if (!this._atlasPromise) {
      this._atlasPromise = fetch('./assets/models/studio_detail_atlas.json').then((r) => {
        if (!r.ok) throw new Error(`atlas ${r.status}`);
        return r.json();
      });
    }
    return this._atlasPromise;
  }

  _loadDetailTexture(file) {
    if (!this._detailTextures.has(file)) {
      const p = new THREE.TextureLoader().loadAsync(`./assets/models/${file}`).then((tex) => {
        tex.flipY = false; // glTF UV convention
        tex.colorSpace = THREE.NoColorSpace; // data, not colour
        tex.anisotropy = Math.min(8, this.studioScene.renderer.capabilities.getMaxAnisotropy());
        tex.needsUpdate = true;
        return tex;
      });
      this._detailTextures.set(file, p);
    }
    return this._detailTextures.get(file);
  }

  /**
   * Weld-aware topological weight de-cliffing (runs before _refineHeadRig).
   * Eliminates 5-to-4 glTF bone-slot truncation cliffs and heat-diffusion creases across armpit
   * and groin transitions while keeping UV-seam vertices bit-identical and leaving rigid skull,
   * eyeballs, and articulated fingers untouched.
   */
  _refineBodyWeights(mesh, bones, cacheKey, shoulderFixed = false) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    const col = g.attributes.color;
    const idx = g.index;
    if (!pos || !ji || !wi || !idx) return;

    const cached = cacheKey ? this._refinedWeightsCache.get(cacheKey) : null;
    if (cached && cached.ji.length === ji.array.length && cached.wi.length === wi.array.length) {
      ji.array.set(cached.ji);
      wi.array.set(cached.wi);
      ji.needsUpdate = true;
      wi.needsUpdate = true;
      return;
    }

    const n = pos.count;
    const skel = mesh.skeleton;
    const nB = skel.bones.length;
    if (!nB) return;

    // 1. Weld coincident UV-seam vertices by quantized 0.1 mm rest position
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
    }
    const bodyH = Math.max(maxY - minY, 0.5);
    const v2t = new Int32Array(n);
    const tRep = [];
    const weldMap = new Map();
    for (let i = 0; i < n; i++) {
      const qx = Math.min(131071, Math.max(0, Math.round((pos.getX(i) - minX) * 10000)));
      const qy = Math.min(131071, Math.max(0, Math.round((pos.getY(i) - minY) * 10000)));
      const qz = Math.min(131071, Math.max(0, Math.round((pos.getZ(i) - minZ) * 10000)));
      const key = (qx * 131072 + qy) * 131072 + qz;
      let t = weldMap.get(key);
      if (t === undefined) {
        t = tRep.length;
        weldMap.set(key, t);
        tRep.push(i);
      }
      v2t[i] = t;
    }
    const nTopo = tRep.length;

    // 2. Topological adjacency list from triangle indices (zero Set allocations)
    const triCount = Math.floor(idx.count / 3);
    const headEdge = new Int32Array(nTopo).fill(-1);
    const edgeTo = new Int32Array(triCount * 6);
    const edgeNext = new Int32Array(triCount * 6);
    let edgeCount = 0;
    const addDirEdge = (u, v) => {
      if (u === v) return;
      for (let e = headEdge[u]; e >= 0; e = edgeNext[e]) {
        if (edgeTo[e] === v) return;
      }
      edgeTo[edgeCount] = v;
      edgeNext[edgeCount] = headEdge[u];
      headEdge[u] = edgeCount++;
    };
    for (let t = 0; t < triCount; t++) {
      const ta = v2t[idx.getX(t * 3)];
      const tb = v2t[idx.getX(t * 3 + 1)];
      const tc = v2t[idx.getX(t * 3 + 2)];
      addDirEdge(ta, tb); addDirEdge(tb, ta);
      addDirEdge(tb, tc); addDirEdge(tc, tb);
      addDirEdge(tc, ta); addDirEdge(ta, tc);
    }

    // 3. Gather bone metadata (head, fingers, torso, and roll-twin pairs)
    const boneIdx = (name) => skel.bones.findIndex((bn) => bn.name === name);
    const bindWorld = (bi) => new THREE.Vector3().setFromMatrixPosition(skel.boneInverses[bi].clone().invert());
    const headIdx = boneIdx('head');
    const neckIdx = boneIdx('neck_01');
    const pelvisIdx = boneIdx('pelvis');
    const sp1Idx = boneIdx('spine_01');
    const sp2Idx = boneIdx('spine_02');
    const sp3Idx = boneIdx('spine_03');
    const fingerSet = new Uint8Array(nB);
    const FINGER_RE = /^(thumb|index|middle|ring|pinky)_0[123]_[lr]$/;
    for (let b = 0; b < nB; b++) {
      if (FINGER_RE.test(skel.bones[b].name)) fingerSet[b] = 1;
    }

    // 3b. Shoulder/torso + Magic-Poser elbow/forearm weight isolation & deltoid cap assignment
    const elbowMeta = mesh.userData && mesh.userData.elbowRigMeta;
    const capSides = [];
    for (const s of ['l', 'r']) {
      const ci = boneIdx(`clavicle_${s}`);
      const ui = boneIdx(`upperarm_${s}`);
      const ei = boneIdx(`lowerarm_${s}`);
      if (ci < 0 || ui < 0 || ei < 0) continue;
      const ri = boneIdx(`upperarm_roll_${s}`);
      const lti = boneIdx(`lowerarm_twist_${s}`);
      const hi = boneIdx(`hand_${s}`);
      const J = bindWorld(ui);
      const E = bindWorld(ei);
      const len = J.distanceTo(E);
      if (!(len > 1e-4)) continue;
      const axU = E.clone().sub(J).normalize();
      const lat = J.clone().sub(bindWorld(ci));
      lat.y = 0;
      if (lat.lengthSq() < 1e-10) continue;
      lat.normalize();
      const em = shoulderFixed && elbowMeta ? elbowMeta[s] : null;
      let elbowSpec = null;
      if (em && lti >= 0) {
        const NE = new THREE.Vector3().fromArray(em.NE);
        const W0 = new THREE.Vector3().fromArray(em.W0);
        const Cprox = new THREE.Vector3().fromArray(em.Cprox);
        const Cwrist = new THREE.Vector3().fromArray(em.Cwrist);
        const axF = new THREE.Vector3().fromArray(em.fY).normalize();
        const zN = new THREE.Vector3().fromArray(em.zN).normalize();
        const bis = axU.clone().add(axF).normalize();
        const ant = zN.clone().addScaledVector(bis, -zN.dot(bis)).normalize();
        const twAx = Cwrist.clone().sub(Cprox).normalize();
        elbowSpec = {
          ei,
          lti,
          hi,
          NE,
          Lfa: NE.distanceTo(W0),
          bis,
          ant,
          twAx,
          twSpan: Math.max(1e-4, Cwrist.clone().sub(NE).dot(twAx)),
          fossaShift: em.fossaShift || 0,
          olecShift: em.olecShift || 0,
        };
      }
      capSides.push({ s, ks: s === 'l' ? 1 : -1, ci, ui, target: ri >= 0 ? ri : ui, J, lat, axU, len, elbowSpec });
    }
    const legSides = ['l', 'r'].map((s) => ({
      ti: boneIdx(`thigh_${s}`),
      tr: boneIdx(`thigh_roll_${s}`),
    })).filter((e) => e.ti >= 0);

    const pelvisY = pelvisIdx >= 0 ? bindWorld(pelvisIdx).y : minY + 0.48 * bodyH;
    const neckP = neckIdx >= 0 ? bindWorld(neckIdx) : new THREE.Vector3(0, minY + 0.84 * bodyH, 0);
    const capV = new THREE.Vector3();
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };

    const partitionShoulderAndTorso = (i, off) => {
      if (!capSides.length) return 0; // bit 1 = inShoulder (30 passes), bit 2 = inElbowForearm (8 passes)
      capV.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
      let zoneMask = 0;

      if (shoulderFixed && sp1Idx >= 0) {
        const ribHigh = smooth01(pelvisY + 0.08 * bodyH, pelvisY + 0.15 * bodyH, capV.y);
        if (ribHigh > 1e-4) {
          for (const leg of legSides) {
            const mvT = W[off + leg.ti] * ribHigh;
            W[off + leg.ti] -= mvT;
            W[off + sp1Idx] += mvT;
            if (leg.tr >= 0) {
              const mvR = W[off + leg.tr] * ribHigh;
              W[off + leg.tr] -= mvR;
              W[off + sp1Idx] += mvR;
            }
          }
        }
      }

      for (const c of capSides) {
        const dx = capV.x - c.J.x, dy = capV.y - c.J.y, dz = capV.z - c.J.z;
        const r = Math.hypot(dx, dy, dz);
        const xSide = capV.x * c.ks;

        if (shoulderFixed) {
          if (r < 0.98 * c.len || (xSide > 0 && capV.y > pelvisY + 0.14 * bodyH && capV.y < neckP.y + 0.05 * bodyH)) {
            zoneMask |= 1;
          }
          // Calibrate elbow (upperarm <-> lowerarm) and concentric forearm twist (lowerarm <-> lowerarm_twist)
          const es = c.elbowSpec;
          if (es) {
            const wHum0 = W[off + c.ui] + (c.target !== c.ui ? W[off + c.target] : 0);
            const wFore0 = W[off + es.ei] + W[off + es.lti];
            const wArm = wHum0 + wFore0;
            if (wArm > 0.02) {
              const ex = capV.x - es.NE.x, ey = capV.y - es.NE.y, ez = capV.z - es.NE.z;
              const sElb = ex * es.bis.x + ey * es.bis.y + ez * es.bis.z;
              const aElb = ex * es.ant.x + ey * es.ant.y + ez * es.ant.z;
              const ant01 = smooth01(-0.018, 0.022, aElb);
              const sMid =
                Math.max(0.005, es.olecShift * 0.55) * (1 - ant01) +
                Math.min(-0.006, es.fossaShift * 0.75) * ant01;
              const halfW = (0.145 + 0.070 * ant01) * es.Lfa;
              const fForeMP = smooth01(sMid - halfW, sMid + halfW, sElb);
              const wHand = es.hi >= 0 ? W[off + es.hi] : 0;
              const elbZone =
                (1 - smooth01(0.28 * es.Lfa, 0.45 * es.Lfa, Math.abs(sElb))) *
                (1 - smooth01(0.05, 0.25, wHand));
              const curFore = wFore0 / wArm;
              const wFore = wArm * (curFore + elbZone * (fForeMP - curFore));
              const wHum = wArm - wFore;
              W[off + c.ui] = wHum;
              if (c.target !== c.ui) W[off + c.target] = 0;

              const tFa = (ex * es.twAx.x + ey * es.twAx.y + ez * es.twAx.z) / es.twSpan;
              const twFrac = smooth01(0.18, 0.90, tFa);
              W[off + es.ei] = wFore * (1 - twFrac);
              W[off + es.lti] = wFore * twFrac;
              if (elbZone > 0.01 || wFore > 0.05) zoneMask |= 2;
            }
          }
          // Re-grade humerus roll vs upperarm along the relocated upperarm shaft
          if (c.target !== c.ui) {
            const wHum = W[off + c.ui] + W[off + c.target];
            if (wHum > 1e-5) {
              const tAl = (dx * c.axU.x + dy * c.axU.y + dz * c.axU.z) / c.len;
              const rollFrac = 1 - smooth01(0.22, 0.88, tAl);
              W[off + c.target] = wHum * rollFrac;
              W[off + c.ui] = wHum * (1 - rollFrac);
            }
          }
          // Anchor medial chest, sternum, neck root & lower ribs to spine_03 / neck_01
          if (sp3Idx >= 0) {
            const jAbsX = Math.max(Math.abs(c.J.x), 0.05);
            const medAnchor = 1 - smooth01(0.22 * jAbsX, 0.68 * jAbsX, xSide);
            const lowRib = 1 - smooth01(c.J.y - 0.62 * c.len, c.J.y - 0.20 * c.len, capV.y);
            const clavFrac = Math.max(medAnchor * 0.92, lowRib * 0.78);
            const mvC = W[off + c.ci] * clavFrac;
            if (mvC > 1e-6) {
              W[off + c.ci] -= mvC;
              const toNeck = neckIdx >= 0
                ? smooth01(neckP.y - 0.035, neckP.y + 0.025, capV.y) * (1 - smooth01(0.42 * jAbsX, 0.62 * jAbsX, xSide))
                : 0;
              if (toNeck > 0 && neckIdx >= 0) W[off + neckIdx] += mvC * toNeck;
              W[off + sp3Idx] += mvC * (1 - toNeck);
            }
            // Guard lateral ribcage / serratus from upperarm_roll ripping ribs outward
            const torsoIn = 1 - smooth01(jAbsX - 0.13 * c.len, jAbsX + 0.05 * c.len, xSide);
            const torsoLow = 1 - smooth01(c.J.y - 0.46 * c.len, c.J.y - 0.10 * c.len, capV.y);
            const ribGuard = torsoIn * (0.55 + 0.40 * torsoLow);
            if (ribGuard > 1e-5) {
              const wR = W[off + c.target];
              const wU = c.target !== c.ui ? W[off + c.ui] : 0;
              const totArm = wR + wU;
              if (totArm > 1e-6) {
                const mvR = totArm * ribGuard;
                W[off + c.target] -= mvR * (wR / totArm);
                if (c.target !== c.ui) W[off + c.ui] -= mvR * (wU / totArm);
                W[off + sp3Idx] += mvR * 0.76;
                W[off + c.ci] += mvR * 0.24;
              }
            }
          }
          // Lateral deltoid cap transfer: skin lateral/around J_gh moves from clavicle -> upperarm_roll
          const lLat = dx * c.ks;
          const fCap =
            0.88 *
            smooth01(-0.12 * c.len, 0.16 * c.len, lLat) *
            (1 - 0.62 * smooth01(0.12 * c.len, 0.38 * c.len, Math.max(0, dy))) *
            (1 - smooth01(0.42 * c.len, 0.70 * c.len, r));
          if (fCap > 1e-4 && W[off + c.ci] > 1e-4) {
            const moved = W[off + c.ci] * fCap;
            W[off + c.ci] -= moved;
            W[off + c.target] += moved;
          }
        } else {
          if (r < 0.7 * c.len) zoneMask |= 1;
          const wc = W[off + c.ci];
          if (wc <= 1e-4) continue;
          const L = dx * c.lat.x + dz * c.lat.z;
          const f =
            0.85 *
            smooth01(-0.1 * c.len, 0.2 * c.len, L) *
            (1 - 0.6 * smooth01(0.25 * c.len, 0.6 * c.len, Math.max(0, dy))) *
            (1 - smooth01(0.42 * c.len, 0.7 * c.len, r));
          if (f <= 1e-4) continue;
          const moved = wc * f;
          W[off + c.ci] = wc - moved;
          W[off + c.target] += moved;
        }
      }
      return zoneMask;
    };

    // 4. Populate dense weights per topological vertex and select transition vertices to smooth
    const W = new Float32Array(nTopo * nB);
    const smoothIdx = [];
    const smoothDeg = [];
    const shoulderSmooth = []; // indices into smoothIdx
    for (let t = 0; t < nTopo; t++) {
      const i = tRep[t];
      const off = t * nB;
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const w = wi.getComponent(i, k);
        if (w > 0) {
          const b = ji.getComponent(i, k);
          if (b >= 0 && b < nB) {
            W[off + b] += w;
            sum += w;
          }
        }
      }
      let maxW = 0;
      let fingerW = 0;
      let zoneMask = 0;
      const headW = headIdx >= 0 ? W[off + headIdx] / (sum || 1) : 0;
      if (sum > 1e-6) {
        for (let b = 0; b < nB; b++) W[off + b] /= sum;
        zoneMask = partitionShoulderAndTorso(i, off);
        for (let b = 0; b < nB; b++) {
          const nw = W[off + b];
          if (nw > maxW) maxW = nw;
          if (fingerSet[b]) fingerW += nw;
        }
      }
      const isEye = col && col.getX(i) < 0.01 && headW > 0.99;
      if (!isEye && headW <= 0.5 && fingerW <= 0.02 && (maxW < 0.96 || zoneMask !== 0)) {
        let deg = 0;
        for (let e = headEdge[t]; e >= 0; e = edgeNext[e]) deg++;
        if (deg > 0) {
          smoothIdx.push(t);
          smoothDeg.push(deg);
          if (zoneMask & 1) shoulderSmooth.push(smoothIdx.length - 1);
        }
      }
    }

    // 5. Weld-aware Laplacian weight smoothing on joint transitions (8 global + 30 shoulder passes)
    const Wnext = new Float32Array(W);
    const acc = new Float32Array(nB);
    const sCount = smoothIdx.length;
    const allSmooth = Array.from({ length: sCount }, (_, k) => k);
    const GLOBAL_PASSES = shoulderFixed ? 8 : 5;
    const SHOULDER_PASSES = 30;
    for (let pass = 0; pass < GLOBAL_PASSES + SHOULDER_PASSES; pass++) {
      const list = pass < GLOBAL_PASSES ? allSmooth : shoulderSmooth;
      if (!list.length) break;
      for (const si of list) {
        const t = smoothIdx[si];
        const deg = smoothDeg[si];
        acc.fill(0);
        for (let e = headEdge[t]; e >= 0; e = edgeNext[e]) {
          const nbOff = edgeTo[e] * nB;
          for (let b = 0; b < nB; b++) acc[b] += W[nbOff + b];
        }
        const off = t * nB;
        const nbScale = 0.45 / deg;
        for (let b = 0; b < nB; b++) {
          Wnext[off + b] = 0.55 * W[off + b] + acc[b] * nbScale;
        }
      }
      for (const si of list) {
        const off = smoothIdx[si] * nB;
        for (let b = 0; b < nB; b++) W[off + b] = Wnext[off + b];
      }
    }

    // 6. C1-continuous post-smoothing folds (zero 5-to-4 truncation steps) & Top-4 extraction
    const topB = new Int32Array(nTopo * 4);
    const topW = new Float32Array(nTopo * 4);
    for (let t = 0; t < nTopo; t++) {
      const off = t * nB;
      if (sp1Idx >= 0 && sp2Idx >= 0 && sp3Idx >= 0) {
        const wTrunk = W[off + sp1Idx] + W[off + sp2Idx] + W[off + sp3Idx];
        for (const c of capSides) {
          if (c.target !== c.ui) {
            let foldIn = smooth01(0.015, 0.16, wTrunk + W[off + c.ci]);
            if (c.elbowSpec) {
              const wF = W[off + c.elbowSpec.ei] + W[off + c.elbowSpec.lti];
              foldIn = Math.max(foldIn, smooth01(0.02, 0.14, wF));
            }
            const mvU = W[off + c.ui] * foldIn;
            W[off + c.ui] -= mvU;
            W[off + c.target] += mvU;
            // Ensure upperarm_roll also folds into upperarm when close to forearm to prevent 5-to-4 cliff across elbow
            if (c.elbowSpec) {
              const wF = W[off + c.elbowSpec.ei] + W[off + c.elbowSpec.lti];
              const mvUR = W[off + c.target] * smooth01(0.02, 0.14, wF);
              W[off + c.target] -= mvUR;
              W[off + c.ui] += mvUR;
            }
          }
          const mvS = W[off + sp1Idx] * smooth01(0.015, 0.12, W[off + c.ci] + W[off + c.target] + W[off + c.ui]);
          W[off + sp1Idx] -= mvS;
          W[off + sp2Idx] += mvS;
        }
        if (pelvisIdx >= 0) {
          const wPelvisTrunk = W[off + pelvisIdx] + W[off + sp1Idx];
          for (const leg of legSides) {
            if (leg.tr >= 0) {
              const mvTh = W[off + leg.ti] * smooth01(0.015, 0.16, wPelvisTrunk);
              W[off + leg.ti] -= mvTh;
              W[off + leg.tr] += mvTh;
            }
          }
        }
      }

      let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
      let w0 = 0, w1 = 0, w2 = 0, w3 = 0;
      for (let b = 0; b < nB; b++) {
        const w = W[off + b];
        if (w <= w3) continue;
        if (w > w0) {
          b3 = b2; w3 = w2; b2 = b1; w2 = w1; b1 = b0; w1 = w0; b0 = b; w0 = w;
        } else if (w > w1) {
          b3 = b2; w3 = w2; b2 = b1; w2 = w1; b1 = b; w1 = w;
        } else if (w > w2) {
          b3 = b2; w3 = w2; b2 = b; w2 = w;
        } else {
          b3 = b; w3 = w;
        }
      }
      const sum4 = w0 + w1 + w2 + w3 || 1;
      const t4 = t * 4;
      topB[t4] = b0; topW[t4] = w0 / sum4;
      topB[t4 + 1] = b1; topW[t4 + 1] = w1 / sum4;
      topB[t4 + 2] = b2; topW[t4 + 2] = w2 / sum4;
      topB[t4 + 3] = b3; topW[t4 + 3] = w3 / sum4;
    }

    for (let i = 0; i < n; i++) {
      const t4 = v2t[i] * 4;
      for (let k = 0; k < 4; k++) {
        ji.setComponent(i, k, topB[t4 + k]);
        wi.setComponent(i, k, topW[t4 + k]);
      }
    }
    ji.needsUpdate = true;
    wi.needsUpdate = true;

    if (cacheKey) {
      this._refinedWeightsCache.set(cacheKey, {
        ji: ji.array.slice(),
        wi: wi.array.slice(),
      });
    }
  }

  /**
   * True sternoclavicular + glenohumeral + trochlear-elbow + concentric forearm-twist pivot
   * calibration (studio models, load time).
   *
   * Relocates NC (sternoclavicular notch), NJ (glenohumeral center under sculpted acromion),
   * NE (humeral trochlea detected between sculpted cubital fossa crease & olecranon tip), and
   * lTwist (concentric forearm core axis Cprox->Cwrist) in canonical frames while keeping inverse
   * bind products exact (zero rest-pose change) and hands/fingers pinned to their world transforms.
   */
  _fixShoulderPivot(mesh, bones) {
    const skel = mesh.skeleton;
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    const sp3 = bones.spine_03;
    if (!sp3 || !pos) return false;
    sp3.updateWorldMatrix(true, true);
    mesh.updateWorldMatrix(true, false);

    const n = pos.count;
    const toWorld = mesh.bindMatrix;
    const wp = new THREE.Vector3();
    const worldPts = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      wp.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
      worldPts[i * 3] = wp.x;
      worldPts[i * 3 + 1] = wp.y;
      worldPts[i * 3 + 2] = wp.z;
    }

    const percentile = (arr, q) => {
      if (!arr.length) return 0;
      arr.sort((a, b) => a - b);
      const idx = Math.max(0, Math.min(arr.length - 1, q * (arr.length - 1)));
      const lo = Math.floor(idx);
      const hi = Math.min(arr.length - 1, lo + 1);
      return arr[lo] + (arr[hi] - arr[lo]) * (idx - lo);
    };

    const buildArmWorldMat = (headPt, tailPt) => {
      const yAx = tailPt.clone().sub(headPt).normalize();
      const xAx = new THREE.Vector3().crossVectors(yAx, new THREE.Vector3(0, 0, 1)).normalize();
      const zAx = new THREE.Vector3().crossVectors(xAx, yAx).normalize();
      return new THREE.Matrix4().makeBasis(xAx, yAx, zAx).setPosition(headPt);
    };
    const tmpScale = new THREE.Vector3();
    const applyLocalMat = (bone, parentMatInv, worldMat) => {
      new THREE.Matrix4().multiplyMatrices(parentMatInv, worldMat).decompose(bone.position, bone.quaternion, tmpScale);
    };

    let changed = false;
    const elbowRigMeta = {};
    for (const s of ['l', 'r']) {
      const ks = s === 'l' ? 1 : -1;
      const clav = bones[`clavicle_${s}`];
      const ua = bones[`upperarm_${s}`];
      const la = bones[`lowerarm_${s}`];
      const lTwist = bones[`lowerarm_twist_${s}`];
      const hand = bones[`hand_${s}`];
      if (!clav || !ua || !la || !lTwist || !hand || la.parent !== ua || lTwist.parent !== la || hand.parent !== lTwist) {
        continue;
      }
      const roll = bones[`upperarm_roll_${s}`];
      clav.updateWorldMatrix(true, true);

      const moving = [clav, ua, la, lTwist];
      if (roll && roll.parent === ua) moving.push(roll);
      const products = moving.map((b) => {
        const i = skel.bones.indexOf(b);
        return i < 0 ? null : [i, new THREE.Matrix4().multiplyMatrices(b.matrixWorld, skel.boneInverses[i])];
      });
      const handWorld = hand.matrixWorld.clone();

      const C0 = new THREE.Vector3().setFromMatrixPosition(clav.matrixWorld);
      const J0 = new THREE.Vector3().setFromMatrixPosition(ua.matrixWorld);
      const E0 = new THREE.Vector3().setFromMatrixPosition(la.matrixWorld);
      const W0 = new THREE.Vector3().setFromMatrixPosition(hand.matrixWorld);
      const L0 = J0.distanceTo(E0);
      if (!(L0 > 1e-4)) continue;

      let acrY = -Infinity;
      const acrX = J0.x * 0.92;
      for (let i = 0; i < n; i++) {
        const wx = worldPts[i * 3], wy = worldPts[i * 3 + 1], wz = worldPts[i * 3 + 2];
        if (Math.abs(wx - acrX) < 0.025 && wy > J0.y && wy < J0.y + 0.22 && Math.abs(wz - J0.z) < 0.06) {
          if (wy > acrY) acrY = wy;
        }
      }
      if (!Number.isFinite(acrY)) acrY = J0.y + 0.125;

      const NJ = new THREE.Vector3(J0.x - ks * 0.06 * L0, acrY - 0.19 * L0, J0.z - 0.025 * L0);
      const NC = new THREE.Vector3(ks * Math.abs(C0.x) * 0.62, NJ.y - 0.015 * L0, NJ.z + 0.075 * L0);

      // Arm vertex mask for sculpted elbow & concentric forearm detection
      const armVids = [];
      if (ji && wi) {
        const armBoneIds = new Set(
          [ua, roll, la, lTwist, hand].filter(Boolean).map((b) => skel.bones.indexOf(b)).filter((id) => id >= 0)
        );
        const minXSide = Math.abs(J0.x) * 0.75;
        for (let i = 0; i < n; i++) {
          if (worldPts[i * 3] * ks <= minXSide) continue;
          let wSum = 0;
          for (let k = 0; k < 4; k++) {
            if (armBoneIds.has(ji.getComponent(i, k))) wSum += wi.getComponent(i, k);
          }
          if (wSum > 0.5) armVids.push(i);
        }
      }

      // Detect sculpted cubital fossa crease & olecranon tip along J0 -> W0
      const axJH = W0.clone().sub(J0);
      const Ltot = axJH.length();
      axJH.divideScalar(Ltot || 1);
      const antScan = new THREE.Vector3(0, 0.35, 0.94).addScaledVector(axJH, -axJH.y * 0.35 - axJH.z * 0.94).normalize();
      const latScan = new THREE.Vector3().crossVectors(axJH, antScan).normalize();

      let sFossa = 0.48, minFossa = Infinity;
      let sOlec = 0.48, minOlec = Infinity;
      if (armVids.length > 0) {
        for (let step = 0; step < 16; step++) {
          const sf = 0.39 + (0.15 * step) / 15;
          const ptX = J0.x + sf * Ltot * axJH.x;
          const ptY = J0.y + sf * Ltot * axJH.y;
          const ptZ = J0.z + sf * Ltot * axJH.z;
          const ac = [];
          for (let vi = 0; vi < armVids.length; vi++) {
            const idx = armVids[vi] * 3;
            const rx = worldPts[idx] - ptX, ry = worldPts[idx + 1] - ptY, rz = worldPts[idx + 2] - ptZ;
            if (Math.abs(rx * axJH.x + ry * axJH.y + rz * axJH.z) < 0.007) {
              ac.push(rx * antScan.x + ry * antScan.y + rz * antScan.z);
            }
          }
          if (ac.length < 12) continue;
          const acCopy = ac.slice();
          const aHi = percentile(ac, 0.97);
          const aLo = percentile(acCopy, 0.03);
          if (aHi < minFossa) { minFossa = aHi; sFossa = sf; }
          if (sf >= 0.44 && aLo < minOlec) { minOlec = aLo; sOlec = sf; }
        }
      }
      const sTroch = 0.5 * (sFossa + sOlec);
      const Ebase = J0.clone().addScaledVector(axJH, sTroch * Ltot);

      let NE = E0.clone();
      if (armVids.length > 0) {
        const acE = [], lcE = [];
        for (let vi = 0; vi < armVids.length; vi++) {
          const idx = armVids[vi] * 3;
          const rx = worldPts[idx] - Ebase.x, ry = worldPts[idx + 1] - Ebase.y, rz = worldPts[idx + 2] - Ebase.z;
          if (Math.abs(rx * axJH.x + ry * axJH.y + rz * axJH.z) < 0.014) {
            acE.push(rx * antScan.x + ry * antScan.y + rz * antScan.z);
            lcE.push(rx * latScan.x + ry * latScan.y + rz * latScan.z);
          }
        }
        if (acE.length >= 12) {
          const acCopy = acE.slice();
          const lcCopy = lcE.slice();
          const aMin = percentile(acE, 0.02);
          const aMax = percentile(acCopy, 0.98);
          const lMin = percentile(lcE, 0.03);
          const lMax = percentile(lcCopy, 0.97);
          const apDepth = Math.min(0.030, 0.36 * (aMax - aMin));
          NE = Ebase.clone()
            .addScaledVector(antScan, aMin + apDepth)
            .addScaledVector(latScan, 0.5 * (lMin + lMax));
        }
      }

      // Concentric forearm core axis from proximal shaft (0.24) to wrist (0.96)
      const f0 = W0.clone().sub(Ebase).normalize();
      const u1 = antScan.clone().addScaledVector(f0, -antScan.dot(f0)).normalize();
      const u2 = new THREE.Vector3().crossVectors(f0, u1);
      const sliceMid = (frac) => {
        const pt = Ebase.clone().lerp(W0, frac);
        if (!armVids.length) return pt;
        const d1 = [], d2 = [];
        for (let vi = 0; vi < armVids.length; vi++) {
          const idx = armVids[vi] * 3;
          const rx = worldPts[idx] - pt.x, ry = worldPts[idx + 1] - pt.y, rz = worldPts[idx + 2] - pt.z;
          if (Math.abs(rx * f0.x + ry * f0.y + rz * f0.z) < 0.012) {
            d1.push(rx * u1.x + ry * u1.y + rz * u1.z);
            d2.push(rx * u2.x + ry * u2.y + rz * u2.z);
          }
        }
        if (d1.length < 8) return pt;
        const c1 = 0.5 * (percentile(d1.slice(), 0.03) + percentile(d1, 0.97));
        const c2 = 0.5 * (percentile(d2.slice(), 0.03) + percentile(d2, 0.97));
        return pt.addScaledVector(u1, c1).addScaledVector(u2, c2);
      };
      const Cprox = sliceMid(0.24);
      const Cwrist = sliceMid(0.96);
      const twY = Cwrist.clone().sub(Cprox).normalize();

      const sp3Inv = sp3.matrixWorld.clone().invert();
      applyLocalMat(clav, sp3Inv, buildArmWorldMat(NC, NJ));
      clav.updateWorldMatrix(false, false);

      const clavInv = clav.matrixWorld.clone().invert();
      applyLocalMat(ua, clavInv, buildArmWorldMat(NJ, NE));
      if (roll && roll.parent === ua) {
        roll.position.set(0, 0, 0);
        roll.quaternion.identity();
      }
      ua.updateWorldMatrix(false, false);

      const uAx = NE.clone().sub(NJ).normalize();
      const fY = W0.clone().sub(NE).normalize();
      const xN = new THREE.Vector3().crossVectors(uAx, fY);
      if (xN.lengthSq() < 1e-8) continue;
      xN.normalize();
      const zN = new THREE.Vector3().crossVectors(xN, fY).normalize();
      if (zN.y * 0.25 + zN.z * 0.97 < 0) {
        xN.negate();
        zN.negate();
      }
      const mLa = new THREE.Matrix4().makeBasis(xN, fY, zN).setPosition(NE);
      const uaInv = ua.matrixWorld.clone().invert();
      applyLocalMat(la, uaInv, mLa);
      la.updateWorldMatrix(false, false);

      const twX = xN.clone().addScaledVector(twY, -xN.dot(twY)).normalize();
      const twZ = new THREE.Vector3().crossVectors(twX, twY).normalize();
      const mTw = new THREE.Matrix4().makeBasis(twX, twY, twZ).setPosition(Cprox);
      applyLocalMat(lTwist, mLa.clone().invert(), mTw);
      lTwist.updateWorldMatrix(false, false);

      applyLocalMat(hand, mTw.clone().invert(), handWorld);
      clav.updateWorldMatrix(false, true);

      for (const entry of products) {
        if (!entry) continue;
        const [i, prod] = entry;
        skel.boneInverses[i].copy(skel.bones[i].matrixWorld).invert().multiply(prod);
      }
      elbowRigMeta[s] = {
        NJ: NJ.toArray(),
        NE: NE.toArray(),
        W0: W0.toArray(),
        Cprox: Cprox.toArray(),
        Cwrist: Cwrist.toArray(),
        uAx: uAx.toArray(),
        fY: fY.toArray(),
        zN: zN.toArray(),
        xN: xN.toArray(),
        fossaShift: (sFossa - sTroch) * Ltot,
        olecShift: (sOlec - sTroch) * Ltot,
      };
      changed = true;
    }
    if (changed) {
      mesh.userData.elbowRigMeta = { ...(mesh.userData.elbowRigMeta || {}), ...elbowRigMeta };
    }
    return changed;
  }

  /**
   * Procedural deltoid contraction targets `deltoid_l` / `deltoid_r` (studio models, built at load).
   */
  _addDeltoidTargets(mesh, bones) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    if (!pos || !nrm || !ji || !wi || !g.index) return false;
    if (!g.morphAttributes.position || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return false;
    const skel = mesh.skeleton;
    const n = pos.count;
    const toWorld = mesh.bindMatrix;
    const toMesh3 = new THREE.Matrix3().setFromMatrix4(mesh.bindMatrixInverse);
    const nrm3 = new THREE.Matrix3().getNormalMatrix(toWorld);
    const bindWorld = (bone) => new THREE.Vector3().setFromMatrixPosition(skel.boneInverses[skel.bones.indexOf(bone)].clone().invert());
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const P = new THREE.Vector3();
    const N = new THREE.Vector3();
    const D = new THREE.Vector3();
    const added = [];

    for (const s of ['l', 'r']) {
      const clav = bones[`clavicle_${s}`];
      const ua = bones[`upperarm_${s}`];
      const la = bones[`lowerarm_${s}`];
      if (!clav || !ua || !la) continue;
      const ks = s === 'l' ? 1 : -1;
      const ids = new Set(
        [clav, ua, bones[`upperarm_roll_${s}`]].filter(Boolean).map((b) => skel.bones.indexOf(b)).filter((i) => i >= 0)
      );
      const J = bindWorld(ua);
      const E = bindWorld(la);
      const L = J.distanceTo(E);
      if (!(L > 1e-4)) continue;
      const axis = E.clone().sub(J).normalize();
      const lat = new THREE.Vector3(ks, 0, 0);
      lat.addScaledVector(axis, -lat.dot(axis));
      if (lat.lengthSq() < 1e-10) continue;
      lat.normalize();
      const fwd = new THREE.Vector3().crossVectors(axis, lat).normalize();
      if (fwd.z < 0) fwd.negate();

      const amp = 0.032 * L; // ~9.5 mm subtle anatomical contraction
      const disp = new Float32Array(n * 3);
      let any = false;
      for (let i = 0; i < n; i++) {
        let wArm = 0;
        for (let k = 0; k < 4; k++) if (ids.has(ji.getComponent(i, k))) wArm += wi.getComponent(i, k);
        const mask = smooth01(0.35, 0.75, wArm);
        if (mask <= 0) continue;
        P.fromBufferAttribute(pos, i).applyMatrix4(toWorld).sub(J);
        const t = P.dot(axis) / L;
        const u = (t + 0.12) / 0.58;
        if (u <= 0 || u >= 1) continue;
        const along = Math.pow(Math.sin(Math.PI * u), 1.5);
        const theta = THREE.MathUtils.radToDeg(Math.atan2(P.dot(fwd), P.dot(lat)));
        const halfW = 105 - 80 * u;
        const a = Math.abs(theta);
        let around = 0;
        if (a < halfW) around = Math.cos((Math.PI / 2) * (a / halfW)) ** 2;
        else if (a < halfW + 22) around = -0.22 * Math.sin((Math.PI * (a - halfW)) / 22);
        const h = amp * along * around * mask;
        if (Math.abs(h) < 1e-6) continue;
        N.fromBufferAttribute(nrm, i).applyMatrix3(nrm3).normalize();
        D.copy(N).multiplyScalar(h).applyMatrix3(toMesh3);
        disp[i * 3] = D.x;
        disp[i * 3 + 1] = D.y;
        disp[i * 3 + 2] = D.z;
        any = true;
      }
      if (!any) continue;
      added.push({ name: `deltoid_${s}`, disp });
    }
    if (!added.length) return false;

    for (const { name, disp } of added) this._pushMorphTarget(mesh, name, disp);
    return true;
  }

  /**
   * Procedural posterior-superior upper-trapezius targets `trapezius_l/r` (studio models).
   * Remains strictly 0 near the neck root (u <= 0.20) and front clavicle so elevation produces
   * subtle back-shoulder tone without artificial vertical horns beside the neck.
   */
  _addTrapeziusTargets(mesh, bones) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    if (!pos || !nrm || !ji || !wi) return false;
    if (!g.morphAttributes.position || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return false;
    const neck = bones.neck_01;
    if (!neck) return false;
    const skel = mesh.skeleton;
    const n = pos.count;
    const toWorld = mesh.bindMatrix;
    const toMesh3 = new THREE.Matrix3().setFromMatrix4(mesh.bindMatrixInverse);
    const nrm3 = new THREE.Matrix3().getNormalMatrix(toWorld);
    const bindWorld = (bone) => new THREE.Vector3().setFromMatrixPosition(skel.boneInverses[skel.bones.indexOf(bone)].clone().invert());
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const headI = bones.head ? skel.bones.indexOf(bones.head) : -1;
    const Nk = bindWorld(neck);
    const P = new THREE.Vector3();
    const N = new THREE.Vector3();
    const D = new THREE.Vector3();
    const topBack = new THREE.Vector3(0, 0.72, -0.69).normalize();
    const added = [];
    for (const s of ['l', 'r']) {
      const ua = bones[`upperarm_${s}`];
      const la = bones[`lowerarm_${s}`];
      if (!ua || !la) continue;
      const armIds = new Set([ua, bones[`upperarm_roll_${s}`]].filter(Boolean).map((b) => skel.bones.indexOf(b)));
      const J = bindWorld(ua);
      const L = J.distanceTo(bindWorld(la));
      if (!(L > 1e-4)) continue;
      const A = new THREE.Vector3(J.x * 0.88, J.y + 0.16 * L, J.z - 0.04 * L);
      const O = Nk.clone();
      const axis = A.clone().sub(O);
      const len = axis.length();
      if (!(len > 1e-4)) continue;
      axis.divideScalar(len);
      const amp = 0.032 * L; // ~9.5 mm subtle posterior-superior tone
      const disp = new Float32Array(n * 3);
      let any = false;
      for (let i = 0; i < n; i++) {
        let wArm = 0;
        let wHead = 0;
        for (let k = 0; k < 4; k++) {
          const b = ji.getComponent(i, k);
          const w = wi.getComponent(i, k);
          if (armIds.has(b)) wArm += w;
          if (b === headI) wHead += w;
        }
        if (wHead > 0.2) continue;
        P.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
        const rel = P.clone().sub(O);
        const u = rel.dot(axis) / len;
        if (u <= 0.20 || u >= 1.05) continue;
        const r = rel.addScaledVector(axis, -u * len).length();
        const radial = 1 - smooth01(0.16 * L, 0.42 * L, r);
        if (radial <= 0) continue;
        const armMask = 1 - smooth01(0.25, 0.65, wArm);
        if (armMask <= 0) continue;
        N.fromBufferAttribute(nrm, i).applyMatrix3(nrm3).normalize();
        const facing = smooth01(0.05, 0.65, N.dot(topBack));
        if (facing <= 0) continue;
        const uv = (u - 0.20) / 0.85;
        const h = amp * Math.pow(Math.sin(Math.PI * uv), 1.4) * radial * facing * armMask;
        if (h < 1e-6) continue;
        D.copy(N).multiplyScalar(h).applyMatrix3(toMesh3);
        disp[i * 3] = D.x;
        disp[i * 3 + 1] = D.y;
        disp[i * 3 + 2] = D.z;
        any = true;
      }
      if (any) added.push({ name: `trapezius_${s}`, disp });
    }
    for (const { name, disp } of added) this._pushMorphTarget(mesh, name, disp);
    return added.length > 0;
  }

  /**
   * Append a relative morph target (mesh-space position deltas) with matching normal deltas, extending
   * the existing name dictionary (glTF target names would be lost by mesh.updateMorphTargets()).
   */
  /**
   * Ankle (talocrural) pivot + calf/foot weights (v8.2, studio models).
   * The auto-rig put `foot_*` at the narrowest part of the lower leg (13-15 cm up), 5-6 cm above the
   * malleoli, and centred the calf->foot blend there (8-18 cm). Pointing or flexing the foot therefore
   * bent the shin above the ankle: the malleoli swung with the foot, the skin behind the ankle was crushed
   * into the heel and the ankle read as a thick, kinked sock. The pivot moves down the tibial axis to
   * 0.046 H (between the malleoli); `ball_*` keeps its world placement and the rest pose is unchanged.
   * Weights are rebuilt around it: the heel is all foot, the posterior blend (Achilles crease) is short
   * and sits just above the joint, the anterior blend is wider so the instep can stretch.
   */
  _fixAnklePivot(mesh, bones) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    const skel = mesh.skeleton;
    if (!pos || !ji || !wi) return false;
    mesh.updateMatrixWorld(true);
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const H = maxY - minY;
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const V = new THREE.Vector3();
    let changed = false;
    const meta = {};
    for (const s of ['l', 'r']) {
      const calf = bones[`calf_${s}`];
      const foot = bones[`foot_${s}`];
      const ball = bones[`ball_${s}`];
      if (!calf || !foot || foot.parent !== calf) continue;
      calf.updateWorldMatrix(true, true);
      const K = new THREE.Vector3().setFromMatrixPosition(calf.matrixWorld);
      const F0 = new THREE.Vector3().setFromMatrixPosition(foot.matrixWorld);
      const yJ = minY + 0.046 * H;
      if (!(F0.y > yJ + 0.01) || !(K.y > F0.y)) continue;
      // Point on the tibial axis at the joint height; medio-lateral centre between the malleoli
      const P = K.clone().lerp(F0, (yJ - K.y) / (F0.y - K.y));
      let x0 = Infinity, x1 = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        V.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
        if (Math.abs(V.y - yJ) > 0.004 || Math.abs(V.z - P.z) > 0.06 || Math.abs(V.x - P.x) > 0.08) continue;
        if (Math.sign(V.x) !== Math.sign(P.x)) continue;
        x0 = Math.min(x0, V.x);
        x1 = Math.max(x1, V.x);
      }
      if (Number.isFinite(x0) && x1 - x0 > 0.03) P.x = 0.5 * (x0 + x1);

      const moving = [foot, ball].filter(Boolean);
      const products = moving.map((b) => {
        const i = skel.bones.indexOf(b);
        return i < 0 ? null : [i, new THREE.Matrix4().multiplyMatrices(b.matrixWorld, skel.boneInverses[i])];
      });
      const childWorld = foot.children.map((c) => [c, c.matrixWorld.clone()]);
      foot.position.copy(calf.worldToLocal(P.clone()));
      foot.updateWorldMatrix(false, false);
      const footInv = foot.matrixWorld.clone().invert();
      for (const [c, w] of childWorld) {
        new THREE.Matrix4().multiplyMatrices(footInv, w).decompose(c.position, c.quaternion, c.scale);
      }
      foot.updateWorldMatrix(false, true);
      for (const entry of products) {
        if (!entry) continue;
        const [i, prod] = entry;
        skel.boneInverses[i].copy(skel.bones[i].matrixWorld).invert().multiply(prod);
      }

      // --- calf / foot weights around the new pivot ---
      const ci = skel.bones.indexOf(calf);
      const fi = skel.bones.indexOf(foot);
      const up = K.clone().sub(P).normalize();
      const B = ball ? new THREE.Vector3().setFromMatrixPosition(ball.matrixWorld) : P.clone().add(new THREE.Vector3(0, 0, 0.1));
      const fwd = B.clone().sub(P);
      fwd.addScaledVector(up, -fwd.dot(up));
      fwd.normalize();
      let n = 0;
      for (let i = 0; i < pos.count; i++) {
        let wc = 0, wf = 0;
        for (let k = 0; k < 4; k++) {
          const b = ji.getComponent(i, k);
          if (b === ci) wc += wi.getComponent(i, k);
          else if (b === fi) wf += wi.getComponent(i, k);
        }
        const tot = wc + wf;
        if (tot < 1e-4) continue;
        V.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix).sub(P);
        const h = V.dot(up);
        if (h < -0.06 || h > 0.16) continue;
        // 0 = behind the joint (heel / Achilles), 1 = in front (instep)
        const front = smooth01(-0.025, 0.03, V.dot(fwd));
        const c0 = 0.02 * (1 - front) + 0.006 * front;
        const half = 0.042 * (1 - front) + 0.045 * front;
        // Applied uniformly (it reaches 1 below the joint): a max(old, new) rule left 100 %-foot vertices
        // next to blended ones and tore the instep.
        const f = 1 - smooth01(c0 - half, c0 + half, h);
        const nwF = tot * f;
        const nwC = tot - nwF;
        let wroteF = false;
        let wroteC = false;
        for (let k = 0; k < 4; k++) {
          const b = ji.getComponent(i, k);
          if (b === fi) { wi.setComponent(i, k, wroteF ? 0 : nwF); wroteF = true; }
          else if (b === ci) { wi.setComponent(i, k, wroteC ? 0 : nwC); wroteC = true; }
        }
        // A bone that had no slot yet takes the weakest non-calf/foot slot only if that slot is empty
        for (const [need, bi, w] of [[!wroteF, fi, nwF], [!wroteC, ci, nwC]]) {
          if (!need || w < 1e-4) continue;
          let slot = -1;
          for (let k = 0; k < 4; k++) if (wi.getComponent(i, k) <= 0) { slot = k; break; }
          if (slot < 0) {
            // no free slot: give it to the other of the pair
            for (let k = 0; k < 4; k++) {
              const b = ji.getComponent(i, k);
              if (b === (bi === fi ? ci : fi)) wi.setComponent(i, k, wi.getComponent(i, k) + w);
            }
          } else {
            ji.setComponent(i, slot, bi);
            wi.setComponent(i, slot, w);
          }
        }
        n++;
      }
      meta[s] = { pivot: P.toArray(), oldPivot: F0.toArray(), reweighted: n };
      changed = true;
    }
    if (changed) {
      ji.needsUpdate = true;
      wi.needsUpdate = true;
      mesh.userData.ankleRig = meta;
    }
    return changed;
  }

  /**
   * Half-rotation shoulder helper joints (v8.1). The girdle (clavicle) rises at most ~38 deg while the arm
   * swings ~150 deg overhead; skin bound across the two (top of the shoulder, armpit floor, posterior
   * axillary fold) had to bridge a 110+ deg difference in a few cm, so it crushed into a groove + ball on
   * the back of the shoulder and ballooned into a dome under the arm. A helper bone at the glenohumeral
   * joint follows half of the arm's rotation; part of every girdle/arm mixed weight moves onto it, so no
   * blend spans more than about half the angle. Mean rotation per vertex is unchanged (helper = 1/2).
   */
  _addShoulderHelpers(mesh, bones, restQuats) {
    const g = mesh.geometry;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    const pos = g.attributes.position;
    const skel = mesh.skeleton;
    if (!ji || !wi || mesh.userData.shoulderHelpers) return;
    const helpers = {};
    const bonesArr = skel.bones.slice();
    const inverses = skel.boneInverses.map((m) => m.clone());
    for (const s of ['l', 'r']) {
      const ua = bones[`upperarm_${s}`];
      const clav = bones[`clavicle_${s}`];
      if (!ua || !clav || ua.parent !== clav) continue;
      const h = new THREE.Bone();
      h.name = `shoulder_helper_${s}`;
      h.position.copy(ua.position);
      h.quaternion.copy(restQuats[`upperarm_${s}`]);
      clav.add(h);
      bonesArr.push(h);
      inverses.push(skel.boneInverses[skel.bones.indexOf(ua)].clone());
      helpers[s] = h;
    }
    if (!Object.keys(helpers).length) return;
    const newSkel = new THREE.Skeleton(bonesArr, inverses);
    mesh.bind(newSkel, mesh.bindMatrix);
    skel.dispose();

    const idxOf = (n) => (bones[n] ? bonesArr.indexOf(bones[n]) : -1);
    const bindPos = (b) => new THREE.Vector3().setFromMatrixPosition(inverses[bonesArr.indexOf(b)].clone().invert());
    const P = new THREE.Vector3();
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    for (const [s, h] of Object.entries(helpers)) {
      const hIdx = bonesArr.indexOf(h);
      const arm = new Set([idxOf(`upperarm_${s}`), idxOf(`upperarm_roll_${s}`)].filter((i) => i >= 0));
      const girdle = new Set([idxOf(`clavicle_${s}`), idxOf('spine_03'), idxOf('spine_02'), idxOf('neck_01')].filter((i) => i >= 0));
      const uaIdx = idxOf(`upperarm_${s}`);
      const rollIdx = idxOf(`upperarm_roll_${s}`);
      const J = bindPos(bones[`upperarm_${s}`]);
      const L1 = J.distanceTo(bindPos(bones[`lowerarm_${s}`]));
      for (let i = 0; i < pos.count; i++) {
        P.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
        const reach = 1 - smooth01(0.75, 1.05, P.distanceTo(J) / L1);
        if (reach <= 0) continue;
        let a = 0;
        let c = 0;
        const inf = [];
        for (let k = 0; k < 4; k++) {
          const b = ji.getComponent(i, k);
          const w = wi.getComponent(i, k);
          inf.push([b, w]);
          if (w <= 0) continue;
          if (arm.has(b)) a += w;
          else if (girdle.has(b)) c += w;
        }
        // Smooth in a and c (no kink at a = c), so the helper weight has no steep gradient across the skin;
        // faded in from 0 (no threshold step where the helper first appears)
        const m0 = reach * a * c;
        const m = m0 * smooth01(0.002, 0.012, m0);
        if (m < 1e-4) continue;
        const fa = (a - m) / a;
        const fc = (c - m) / c;
        const map = new Map();
        for (const [b, w] of inf) {
          if (w <= 0) continue;
          const nw = arm.has(b) ? w * fa : girdle.has(b) ? w * fc : w;
          map.set(b, (map.get(b) || 0) + nw);
        }
        map.set(hIdx, (map.get(hIdx) || 0) + 2 * m);
        // More than 4 influences (v8.6). Every rule here must be continuous in the weights: the old "fold the
        // weakest into the strongest of its group" flipped between neighbours wherever two bones were about
        // equal (upperarm / roll: 0.98 -> 0.98 within 7 mm; spine_02 / spine_03: 0.6 -> 0.6 within 10 mm) and
        // tore up to 23x at the posterior axillary fold. First merge within a group in a fixed direction
        // (spine_02 -> spine_03, upperarm -> roll; both near-rigid pairs here), by an amount that grows with
        // the overflow (the 5th-largest weight), then cap the rest softly.
        const press = smooth01(0, 0.04, kthLargest(map, 5));
        if (press > 0) {
          for (const [from, to] of [[idxOf('spine_02'), idxOf('spine_03')], [uaIdx, rollIdx]]) {
            if (from < 0 || to < 0 || !map.has(from)) continue;
            const mv = map.get(from) * press;
            map.set(from, map.get(from) - mv);
            map.set(to, (map.get(to) || 0) + mv);
          }
        }
        const list = softCapInfluences(map, 4);
        for (let k = 0; k < 4; k++) {
          const e = list[k];
          ji.setComponent(i, k, e ? e[0] : 0);
          wi.setComponent(i, k, e ? e[1] : 0);
        }
      }
    }
    ji.needsUpdate = true;
    wi.needsUpdate = true;
    mesh.userData.shoulderHelpers = helpers;
  }

  _pushMorphTarget(mesh, name, disp) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const n = pos.count;
    const computeNormals = (arr) => {
      const tmp = new THREE.BufferGeometry();
      tmp.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      tmp.setIndex(g.index);
      tmp.computeVertexNormals();
      return tmp.attributes.normal.array;
    };
    const base = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      base[i * 3] = pos.getX(i);
      base[i * 3 + 1] = pos.getY(i);
      base[i * 3 + 2] = pos.getZ(i);
    }
    const moved = new Float32Array(base.length);
    for (let j = 0; j < base.length; j++) moved[j] = base[j] + disp[j];
    const baseN = computeNormals(base);
    const movedN = computeNormals(moved);
    const relative = g.morphTargetsRelative !== false;
    const pAttr = new THREE.Float32BufferAttribute(relative ? disp : moved, 3);
    pAttr.name = name;
    g.morphAttributes.position.push(pAttr);
    if (g.morphAttributes.normal) {
      const nArr = new Float32Array(base.length);
      for (let j = 0; j < base.length; j++) {
        const dN = movedN[j] - baseN[j];
        nArr[j] = relative ? dN : nrm.array[j] + dN;
      }
      const nAttr = new THREE.Float32BufferAttribute(nArr, 3);
      nAttr.name = name;
      g.morphAttributes.normal.push(nAttr);
    }
    mesh.morphTargetDictionary[name] = g.morphAttributes.position.length - 1;
    mesh.morphTargetInfluences.push(0);
  }

  /** Arm elevation (deg) relative to the thorax: angle between the upper arm and the chest's down axis. */
  _armElevationDeg(fig, s) {
    if (!fig.bones[`clavicle_${s}`] || !fig.bones[`upperarm_${s}`] || !fig.bones[`lowerarm_${s}`]) return 0;
    return THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(-this._armDirection(fig, s).y, -1, 1)));
  }

  /** Build welded 0.1 mm topological representation + triangle neighbor sets for a mesh. */
  _weldMeshTopology(g) {
    const pos = g.attributes.position;
    const idx = g.index;
    const n = pos.count;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, pos.getX(i));
      minY = Math.min(minY, pos.getY(i));
      minZ = Math.min(minZ, pos.getZ(i));
    }
    const v2t = new Int32Array(n);
    const tRep = [];
    const weld = new Map();
    for (let i = 0; i < n; i++) {
      const qx = Math.round((pos.getX(i) - minX) * 10000);
      const qy = Math.round((pos.getY(i) - minY) * 10000);
      const qz = Math.round((pos.getZ(i) - minZ) * 10000);
      const key = (qx * 131072 + qy) * 131072 + qz;
      let t = weld.get(key);
      if (t === undefined) {
        t = tRep.length;
        weld.set(key, t);
        tRep.push(i);
      }
      v2t[i] = t;
    }
    const nT = tRep.length;
    const triCount = Math.floor(idx.count / 3);
    const nbrSets = Array.from({ length: nT }, () => new Set());
    for (let f = 0; f < triCount; f++) {
      const a = v2t[idx.getX(f * 3)], b = v2t[idx.getX(f * 3 + 1)], c = v2t[idx.getX(f * 3 + 2)];
      if (a !== b) { nbrSets[a].add(b); nbrSets[b].add(a); }
      if (b !== c) { nbrSets[b].add(c); nbrSets[c].add(b); }
      if (c !== a) { nbrSets[c].add(a); nbrSets[a].add(c); }
    }
    const nbrs = nbrSets.map((st) => Int32Array.from(st));
    return { n, v2t, tRep, nT, nbrs };
  }

  /**
   * Rebuild pre-pivot `elbow_flex_l/r` morph targets in-place on relocated studio rigs.
   * Replaces the GLB's pre-pivot Laplacian-webbed elbow morphs with a Magic Poser (Untitled (1).obj)
   * calibrated anterior cubital fossa tuck, sharp olecranon preservation, and biceps/brachioradialis tone.
   */
  _rebuildElbowCorrectives(fig) {
    const mesh = fig.skinnedMesh;
    const g = mesh.geometry;
    const dict = mesh.morphTargetDictionary;
    const elbowMeta = mesh.userData && mesh.userData.elbowRigMeta;
    if (!dict || dict.elbow_flex_l === undefined || dict.elbow_flex_r === undefined || !elbowMeta) return false;
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    if (!pos || !nrm || !ji || !wi || !g.index || !g.morphAttributes.position) return false;
    const n = pos.count;

    const cached = this._elbowCache.get(fig.modelKey);
    const writeMorph = (side, disp, dNorm) => {
      const idx = dict[`elbow_flex_${side}`];
      const pAttr = g.morphAttributes.position[idx];
      if (!pAttr || pAttr.array.length !== n * 3) return;
      const relative = g.morphTargetsRelative !== false;
      if (relative) {
        pAttr.array.set(disp);
      } else {
        for (let k = 0; k < n * 3; k++) pAttr.array[k] = pos.array[k] + disp[k];
      }
      pAttr.needsUpdate = true;
      const nAttr = g.morphAttributes.normal && g.morphAttributes.normal[idx];
      if (nAttr && dNorm && nAttr.array.length === n * 3) {
        if (relative) {
          nAttr.array.set(dNorm);
        } else {
          for (let k = 0; k < n * 3; k++) nAttr.array[k] = nrm.array[k] + dNorm[k];
        }
        nAttr.needsUpdate = true;
      }
    };

    if (cached && cached.l.pos.length === n * 3 && cached.r.pos.length === n * 3) {
      writeMorph('l', cached.l.pos, cached.l.nrm);
      writeMorph('r', cached.r.pos, cached.r.nrm);
      return true;
    }

    const skel = mesh.skeleton;
    const B = fig.bones;
    const { v2t, tRep, nT, nbrs } = this._weldMeshTopology(g);
    const toWorld = mesh.bindMatrix;
    const toMesh3 = new THREE.Matrix3().setFromMatrix4(mesh.bindMatrixInverse);
    const nrm3 = new THREE.Matrix3().getNormalMatrix(toWorld);

    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };

    const P = new THREE.Vector3();
    const N = new THREE.Vector3();
    const D = new THREE.Vector3();
    const worldT = new Float32Array(nT * 3);
    const normT = new Float32Array(nT * 3);
    for (let t = 0; t < nT; t++) {
      const i = tRep[t];
      P.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
      worldT[t * 3] = P.x; worldT[t * 3 + 1] = P.y; worldT[t * 3 + 2] = P.z;
      N.fromBufferAttribute(nrm, i).applyMatrix3(nrm3).normalize();
      normT[t * 3] = N.x; normT[t * 3 + 1] = N.y; normT[t * 3 + 2] = N.z;
    }

    const computeNormals = (arr) => {
      const tmp = new THREE.BufferGeometry();
      tmp.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      tmp.setIndex(g.index);
      tmp.computeVertexNormals();
      return tmp.attributes.normal.array;
    };
    const baseArr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      baseArr[i * 3] = pos.getX(i);
      baseArr[i * 3 + 1] = pos.getY(i);
      baseArr[i * 3 + 2] = pos.getZ(i);
    }
    const baseN = computeNormals(baseArr);

    const savedQ = {};
    for (const [name, b] of Object.entries(B)) savedQ[name] = b.quaternion.clone();
    const savedInf = Array.from(mesh.morphTargetInfluences);
    for (const [name, b] of Object.entries(B)) b.quaternion.copy(fig.restQuats[name]);
    for (let k = 0; k < mesh.morphTargetInfluences.length; k++) mesh.morphTargetInfluences[k] = 0;

    const ampG = fig.gender === 'female' ? 0.65 : 1.0;
    const outCache = {};

    for (const s of ['l', 'r']) {
      const ks = s === 'l' ? 1 : -1;
      const em = elbowMeta[s];
      const la = B[`lowerarm_${s}`];
      if (!em || !la) continue;

      const NJ = new THREE.Vector3().fromArray(em.NJ);
      const NE = new THREE.Vector3().fromArray(em.NE);
      const W0 = new THREE.Vector3().fromArray(em.W0);
      const axU = new THREE.Vector3().fromArray(em.uAx).normalize();
      const axF = new THREE.Vector3().fromArray(em.fY).normalize();
      const zN = new THREE.Vector3().fromArray(em.zN).normalize();
      const xN = new THREE.Vector3().fromArray(em.xN).normalize();
      const Lua = NJ.distanceTo(NE);
      const Lfa = NE.distanceTo(W0);
      const bis = axU.clone().add(axF).normalize();
      const ant = zN.clone().addScaledVector(bis, -zN.dot(bis)).normalize();

      const armIds = new Set(
        [`upperarm_${s}`, `upperarm_roll_${s}`, `lowerarm_${s}`, `lowerarm_twist_${s}`]
          .filter((nm) => B[nm])
          .map((nm) => skel.bones.indexOf(B[nm]))
          .filter((id) => id >= 0)
      );

      const fossaMask = new Float32Array(nT);
      const reg = [];
      const sOff = Math.min(-0.004, (em.fossaShift || 0) * 0.7);
      for (let t = 0; t < nT; t++) {
        const i = tRep[t];
        let wArm = 0;
        for (let k = 0; k < 4; k++) if (armIds.has(ji.getComponent(i, k))) wArm += wi.getComponent(i, k);
        if (wArm <= 0.1) continue;
        const nAnt = normT[t * 3] * ant.x + normT[t * 3 + 1] * ant.y + normT[t * 3 + 2] * ant.z;
        const fFace = smooth01(0.22, 0.72, nAnt);
        if (fFace <= 0) continue;
        const ex = worldT[t * 3] - NE.x, ey = worldT[t * 3 + 1] - NE.y, ez = worldT[t * 3 + 2] - NE.z;
        const aElb = ex * ant.x + ey * ant.y + ez * ant.z;
        const fA = smooth01(0.005, 0.028, aElb);
        if (fA <= 0) continue;
        const sElb = ex * bis.x + ey * bis.y + ez * bis.z - sOff;
        const fS = Math.exp(-((sElb / (0.16 * Lfa)) ** 2));
        const m = smooth01(0.10, 0.50, wArm) * fFace * fA * fS;
        if (m > 1e-3) {
          fossaMask[t] = m;
          reg.push(t);
        }
      }

      const keyDeg = (fig.restPoseMeta && fig.restPoseMeta.elbowFlexKeyDeg && fig.restPoseMeta.elbowFlexKeyDeg[s]) || 110;
      const xTopo = new Float32Array(nT * 3);

      if (reg.length > 0) {
        la.quaternion.copy(fig.restQuats[`lowerarm_${s}`]).multiply(composeSwingTwistY(keyDeg, 0, 0)).normalize();
        fig.rootGroup.updateMatrixWorld(true);
        skel.update();

        const nb = skel.bones.length;
        const boneMats = new Array(nb);
        const boneDQs = new Array(nb);
        const tmpM = new THREE.Matrix4();
        const posV = new THREE.Vector3();
        const quatV = new THREE.Quaternion();
        const scV = new THREE.Vector3();
        for (let b = 0; b < nb; b++) {
          const bm = new THREE.Matrix4().fromArray(skel.boneMatrices, b * 16);
          tmpM.copy(mesh.bindMatrixInverse).multiply(bm).multiply(mesh.bindMatrix);
          const me = tmpM.elements.slice();
          boneMats[b] = me;
          tmpM.decompose(posV, quatV, scV);
          const sc = scV.x || 1;
          const tx = me[12] / sc, ty = me[13] / sc, tz = me[14] / sc;
          const qx = quatV.x, qy = quatV.y, qz = quatV.z, qw = quatV.w;
          boneDQs[b] = {
            rx: qx, ry: qy, rz: qz, rw: qw, sc,
            dx: 0.5 * (tx * qw + (ty * qz - tz * qy)),
            dy: 0.5 * (ty * qw + (tz * qx - tx * qz)),
            dz: 0.5 * (tz * qw + (tx * qy - ty * qx)),
            dw: -0.5 * (tx * qx + ty * qy + tz * qz),
          };
        }

        const evalSubset = (offsetX, offsetY, offsetZ, outBlend, outLbs = null) => {
          for (let ri = 0; ri < reg.length; ri++) {
            const t = reg[ri];
            const i = tRep[t];
            const px = baseArr[i * 3] + offsetX, py = baseArr[i * 3 + 1] + offsetY, pz = baseArr[i * 3 + 2] + offsetZ;
            const b0 = ji.getX(i), b1 = ji.getY(i), b2 = ji.getZ(i), b3 = ji.getW(i);
            const w0 = wi.getX(i), w1 = wi.getY(i), w2 = wi.getZ(i), w3 = wi.getW(i);
            const q0 = boneDQs[b0], q1 = boneDQs[b1], q2 = boneDQs[b2], q3 = boneDQs[b3];
            let rx = w0 * q0.rx, ry = w0 * q0.ry, rz = w0 * q0.rz, rw = w0 * q0.rw;
            let dx = w0 * q0.dx, dy = w0 * q0.dy, dz = w0 * q0.dz, dw = w0 * q0.dw;
            const s1 = (rx * q1.rx + ry * q1.ry + rz * q1.rz + rw * q1.rw) < 0 ? -w1 : w1;
            rx += s1 * q1.rx; ry += s1 * q1.ry; rz += s1 * q1.rz; rw += s1 * q1.rw;
            dx += s1 * q1.dx; dy += s1 * q1.dy; dz += s1 * q1.dz; dw += s1 * q1.dw;
            const s2 = (rx * q2.rx + ry * q2.ry + rz * q2.rz + rw * q2.rw) < 0 ? -w2 : w2;
            rx += s2 * q2.rx; ry += s2 * q2.ry; rz += s2 * q2.rz; rw += s2 * q2.rw;
            dx += s2 * q2.dx; dy += s2 * q2.dy; dz += s2 * q2.dz; dw += s2 * q2.dw;
            const s3 = (rx * q3.rx + ry * q3.ry + rz * q3.rz + rw * q3.rw) < 0 ? -w3 : w3;
            rx += s3 * q3.rx; ry += s3 * q3.ry; rz += s3 * q3.rz; rw += s3 * q3.rw;
            dx += s3 * q3.dx; dy += s3 * q3.dy; dz += s3 * q3.dz; dw += s3 * q3.dw;
            const dqSc = w0 * q0.sc + w1 * q1.sc + w2 * q2.sc + w3 * q3.sc;
            const dqLen = Math.hypot(rx, ry, rz, rw);
            const invLen = 1 / Math.max(dqLen, 1e-6);
            rx *= invLen; ry *= invLen; rz *= invLen; rw *= invLen;
            dx *= invLen; dy *= invLen; dz *= invLen; dw *= invLen;
            const cx = ry * pz - rz * py + rw * px;
            const cy = rz * px - rx * pz + rw * py;
            const cz = rx * py - ry * px + rw * pz;
            const dqX = (px + 2 * (ry * cz - rz * cy) + 2 * (rw * dx - dw * rx + (ry * dz - rz * dy))) * dqSc;
            const dqY = (py + 2 * (rz * cx - rx * cz) + 2 * (rw * dy - dw * ry + (rz * dx - rx * dz))) * dqSc;
            const dqZ = (pz + 2 * (rx * cy - ry * cx) + 2 * (rw * dz - dw * rz + (rx * dy - ry * dx))) * dqSc;
            const m0 = boneMats[b0], m1 = boneMats[b1], m2 = boneMats[b2], m3 = boneMats[b3];
            const lx = (m0[0] * px + m0[4] * py + m0[8] * pz + m0[12]) * w0 + (m1[0] * px + m1[4] * py + m1[8] * pz + m1[12]) * w1 + (m2[0] * px + m2[4] * py + m2[8] * pz + m2[12]) * w2 + (m3[0] * px + m3[4] * py + m3[8] * pz + m3[12]) * w3;
            const ly = (m0[1] * px + m0[5] * py + m0[9] * pz + m0[13]) * w0 + (m1[1] * px + m1[5] * py + m1[9] * pz + m1[13]) * w1 + (m2[1] * px + m2[5] * py + m2[9] * pz + m2[13]) * w2 + (m3[1] * px + m3[5] * py + m3[9] * pz + m3[13]) * w3;
            const lz = (m0[2] * px + m0[6] * py + m0[10] * pz + m0[14]) * w0 + (m1[2] * px + m1[6] * py + m1[10] * pz + m1[14]) * w1 + (m2[2] * px + m2[6] * py + m2[10] * pz + m2[14]) * w2 + (m3[2] * px + m3[6] * py + m3[10] * pz + m3[14]) * w3;
            const dqsSafe = smooth01(0.71, 0.85, dqLen);
            const dfX = dqX - lx, dfY = dqY - ly, dfZ = dqZ - lz;
            const maxBulge = 0.025 * Math.max(dqSc, 0.5);
            const bulgeScale = 1 / Math.sqrt(1 + (dfX * dfX + dfY * dfY + dfZ * dfZ) / (maxBulge * maxBulge));
            const effB = dqsSafe * bulgeScale;
            outBlend[ri * 3] = lx + dfX * effB;
            outBlend[ri * 3 + 1] = ly + dfY * effB;
            outBlend[ri * 3 + 2] = lz + dfZ * effB;
            if (outLbs) {
              outLbs[ri * 3] = lx; outLbs[ri * 3 + 1] = ly; outLbs[ri * 3 + 2] = lz;
            }
          }
        };

        const mLen = reg.length * 3;
        const pDqs = new Float32Array(mLen);
        const pLbs = new Float32Array(mLen);
        evalSubset(0, 0, 0, pDqs, pLbs);

        const EPS = 2e-3;
        const jac = [new Float32Array(mLen), new Float32Array(mLen), new Float32Array(mLen)];
        evalSubset(EPS, 0, 0, jac[0]);
        evalSubset(0, EPS, 0, jac[1]);
        evalSubset(0, 0, EPS, jac[2]);

        const M3 = new THREE.Matrix3();
        const e = new Array(9);
        for (let ri = 0; ri < reg.length; ri++) {
          const t = reg[ri];
          const m = 0.24 * fossaMask[t];
          D.set((pLbs[ri * 3] - pDqs[ri * 3]) * m, (pLbs[ri * 3 + 1] - pDqs[ri * 3 + 1]) * m, (pLbs[ri * 3 + 2] - pDqs[ri * 3 + 2]) * m);
          if (D.lengthSq() < 1e-12) continue;
          for (let c = 0; c < 3; c++) {
            e[c * 3] = (jac[c][ri * 3] - pDqs[ri * 3]) / EPS;
            e[c * 3 + 1] = (jac[c][ri * 3 + 1] - pDqs[ri * 3 + 1]) / EPS;
            e[c * 3 + 2] = (jac[c][ri * 3 + 2] - pDqs[ri * 3 + 2]) / EPS;
          }
          M3.fromArray(e);
          const At = M3.clone().transpose();
          const AtA = At.clone().multiply(M3);
          AtA.elements[0] += 0.08; AtA.elements[4] += 0.08; AtA.elements[8] += 0.08;
          if (Math.abs(AtA.determinant()) < 1e-10) continue;
          D.applyMatrix3(At).applyMatrix3(AtA.invert());
          const dLen = D.length();
          if (dLen > 0.014) D.multiplyScalar(0.014 / dLen);
          xTopo[t * 3] = D.x; xTopo[t * 3 + 1] = D.y; xTopo[t * 3 + 2] = D.z;
        }

        const xNext = Float32Array.from(xTopo);
        for (let pass = 0; pass < 6; pass++) {
          for (let ri = 0; ri < reg.length; ri++) {
            const t = reg[ri];
            const nb = nbrs[t];
            if (!nb.length) continue;
            let sx = 0, sy = 0, sz = 0;
            for (let k = 0; k < nb.length; k++) {
              const u = nb[k] * 3;
              sx += xTopo[u]; sy += xTopo[u + 1]; sz += xTopo[u + 2];
            }
            const inv = 0.5 / nb.length;
            xNext[t * 3] = 0.5 * xTopo[t * 3] + sx * inv;
            xNext[t * 3 + 1] = 0.5 * xTopo[t * 3 + 1] + sy * inv;
            xNext[t * 3 + 2] = 0.5 * xTopo[t * 3 + 2] + sz * inv;
          }
          for (let ri = 0; ri < reg.length; ri++) {
            const t = reg[ri];
            xTopo[t * 3] = xNext[t * 3]; xTopo[t * 3 + 1] = xNext[t * 3 + 1]; xTopo[t * 3 + 2] = xNext[t * 3 + 2];
          }
        }
        la.quaternion.copy(fig.restQuats[`lowerarm_${s}`]);
      }

      const disp = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const t = v2t[i];
        disp[i * 3] = xTopo[t * 3];
        disp[i * 3 + 1] = xTopo[t * 3 + 1];
        disp[i * 3 + 2] = xTopo[t * 3 + 2];
      }

      // Clean biceps brachii, brachioradialis, and subcutaneous posterior olecranon definition
      const biDir = zN.clone().multiplyScalar(0.88).addScaledVector(xN, -0.25 * ks).normalize();
      const brDir = zN.clone().multiplyScalar(0.82).addScaledVector(xN, 0.45 * ks).normalize();
      const postDir = ant.clone().negate();
      const olecShift = em.olecShift || 0;

      for (let i = 0; i < n; i++) {
        let wArm = 0;
        for (let k = 0; k < 4; k++) if (armIds.has(ji.getComponent(i, k))) wArm += wi.getComponent(i, k);
        const mV = smooth01(0.35, 0.80, wArm);
        if (mV <= 0) continue;
        P.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
        N.fromBufferAttribute(nrm, i).applyMatrix3(nrm3).normalize();

        const tUa = P.clone().sub(NJ).dot(axU) / Lua;
        const uBi = (tUa - 0.16) / 0.58;
        const hBi = uBi > 0 && uBi < 1
          ? 0.0065 * ampG * (Math.sin(Math.PI * uBi) ** 1.35) * smooth01(0.10, 0.78, N.dot(biDir)) * mV
          : 0;

        const relE = P.clone().sub(NE);
        const tFa = relE.dot(axF) / Lfa;
        const uBr = (tFa - 0.12) / 0.46;
        const hBr = uBr > 0 && uBr < 1
          ? 0.0042 * ampG * (Math.sin(Math.PI * uBr) ** 1.3) * smooth01(0.15, 0.80, N.dot(brDir)) * mV
          : 0;

        const sOl = relE.dot(bis) - olecShift;
        const hOl = 0.0028 * ampG * Math.exp(-((sOl / (0.09 * Lfa)) ** 2)) * smooth01(0.45, 0.88, N.dot(postDir)) * mV;

        const hTot = hBi + hBr + hOl;
        if (hTot > 1e-6) {
          D.copy(N).multiplyScalar(hTot).applyMatrix3(toMesh3);
          disp[i * 3] += D.x;
          disp[i * 3 + 1] += D.y;
          disp[i * 3 + 2] += D.z;
        }
      }

      const movedArr = new Float32Array(n * 3);
      for (let k = 0; k < n * 3; k++) movedArr[k] = baseArr[k] + disp[k];
      const movedN = computeNormals(movedArr);
      const dNorm = new Float32Array(n * 3);
      for (let k = 0; k < n * 3; k++) dNorm[k] = movedN[k] - baseN[k];

      writeMorph(s, disp, dNorm);
      outCache[s] = { pos: disp, nrm: dNorm };
    }

    for (const [name, b] of Object.entries(B)) b.quaternion.copy(savedQ[name]);
    for (let k = 0; k < savedInf.length; k++) mesh.morphTargetInfluences[k] = savedInf[k];
    fig.rootGroup.updateMatrixWorld(true);
    skel.update();

    if (outCache.l && outCache.r) this._elbowCache.set(fig.modelKey, outCache);
    return true;
  }

  /**
   * Overhead correctives `overhead_l` / `overhead_r` (studio models), baked at load with Delta Mush.
   *
   * With the hand over the head the armpit / latissimus skin is shared by bones ~170 deg apart. The
   * skinning falls back from DQS to LBS there (anti-balloon guard), and LBS pulls that skin toward the
   * joint: the posterior armpit crumples and the side of the chest kinks instead of the lat stretching
   * in one smooth line from the waist to the arm. Here both arms are posed overhead (the pose the wrist
   * IK reaches, clavicle elevated), skinned exactly like the shader (_bakeFigureMeshCPU), and the
   * shoulder / armpit / lat region is relaxed with Delta Mush (smooth, then re-attach the sculpted
   * detail with each vertex's skinning rotation). The difference, taken back to rest space through each vertex's skinning
   * Jacobian, becomes a morph target driven by thorax-relative arm elevation.
   */
  _addOverheadCorrectives(fig) {
    const mesh = fig.skinnedMesh;
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    if (!g.index || !g.morphAttributes.position || !mesh.morphTargetInfluences) return;
    const skel = mesh.skeleton;
    const n = pos.count;
    const B = fig.bones;
    const sides = ['l', 'r'].filter((s) => B[`clavicle_${s}`] && B[`upperarm_${s}`] && B[`lowerarm_${s}`]);
    if (!sides.length) return;
    // The bake depends only on the model (~0.8 s): reuse it for re-loads / extra figures
    const cached = this._overheadCache.get(fig.modelKey);
    if (cached && cached.targets.every((tg) => tg.disp.length === n * 3)) {
      for (const tg of cached.targets) this._pushMorphTarget(mesh, tg.name, tg.disp);
      fig.overheadMeta = JSON.parse(JSON.stringify(cached.meta));
      this.updateTwistBones(fig);
      return;
    }

    // --- welded topology (UV seams split vertices; smoothing must treat them as one) ---
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, pos.getX(i));
      minY = Math.min(minY, pos.getY(i));
      minZ = Math.min(minZ, pos.getZ(i));
    }
    const v2t = new Int32Array(n);
    const tRep = [];
    const weld = new Map();
    for (let i = 0; i < n; i++) {
      const key = `${Math.round((pos.getX(i) - minX) * 10000)},${Math.round((pos.getY(i) - minY) * 10000)},${Math.round((pos.getZ(i) - minZ) * 10000)}`;
      let t = weld.get(key);
      if (t === undefined) {
        t = tRep.length;
        weld.set(key, t);
        tRep.push(i);
      }
      v2t[i] = t;
    }
    const nT = tRep.length;
    const idx = g.index;
    const triCount = Math.floor(idx.count / 3);
    const nbrSets = Array.from({ length: nT }, () => new Set());
    for (let f = 0; f < triCount; f++) {
      const a = v2t[idx.getX(f * 3)], b = v2t[idx.getX(f * 3 + 1)], c = v2t[idx.getX(f * 3 + 2)];
      if (a !== b) { nbrSets[a].add(b); nbrSets[b].add(a); }
      if (b !== c) { nbrSets[b].add(c); nbrSets[c].add(b); }
      if (c !== a) { nbrSets[c].add(a); nbrSets[a].add(c); }
    }
    const nbrs = nbrSets.map((st) => Int32Array.from(st));

    // --- region: shoulder, armpit and the upper lat down the side of the chest ---
    const bindWorld = (bone) => new THREE.Vector3().setFromMatrixPosition(skel.boneInverses[skel.bones.indexOf(bone)].clone().invert());
    const headI = B.head ? skel.bones.indexOf(B.head) : -1;
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const joints = sides.map((s) => {
      const J = bindWorld(B[`upperarm_${s}`]);
      return { s, J, L: J.distanceTo(bindWorld(B[`lowerarm_${s}`])) };
    });
    const mask = new Float32Array(nT);
    const sideOf = new Int8Array(nT).fill(-1);
    const P = new THREE.Vector3();
    for (let t = 0; t < nT; t++) {
      const i = tRep[t];
      let headW = 0;
      for (let k = 0; k < 4; k++) if (ji.getComponent(i, k) === headI) headW += wi.getComponent(i, k);
      if (headW > 0.3) continue;
      P.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
      for (let j = 0; j < joints.length; j++) {
        const { J, L } = joints[j];
        const dx = P.x - J.x, dy = P.y - J.y, dz = P.z - J.z;
        // elongated downward so the lat is included; reaches ~1 upper-arm length
        const d = Math.hypot(dx, dy < 0 ? dy * 0.6 : dy, dz) / L;
        const m = 1 - smooth01(0.7, 1.05, d);
        if (m > mask[t]) {
          mask[t] = m;
          sideOf[t] = j;
        }
      }
    }
    const region = [];
    for (let t = 0; t < nT; t++) if (mask[t] > 0 && nbrs[t].length) region.push(t);
    if (!region.length) return;

    const laplace = (src, iters) => {
      const a = Float32Array.from(src);
      const b = Float32Array.from(src);
      for (let it = 0; it < iters; it++) {
        for (const t of region) {
          const nb = nbrs[t];
          let sx = 0, sy = 0, sz = 0;
          for (let k = 0; k < nb.length; k++) {
            const u = nb[k] * 3;
            sx += a[u]; sy += a[u + 1]; sz += a[u + 2];
          }
          const inv = 1 / nb.length;
          b[t * 3] = 0.5 * a[t * 3] + 0.5 * sx * inv;
          b[t * 3 + 1] = 0.5 * a[t * 3 + 1] + 0.5 * sy * inv;
          b[t * 3 + 2] = 0.5 * a[t * 3 + 2] + 0.5 * sz * inv;
        }
        for (const t of region) {
          a[t * 3] = b[t * 3]; a[t * 3 + 1] = b[t * 3 + 1]; a[t * 3 + 2] = b[t * 3 + 2];
        }
      }
      return a;
    };
    // --- bake one corrective per key pose, with the runtime skinning ---
    const clavRhythmQ = (s, uaLocalQ) => {
      const k = s === 'l' ? 1 : -1;
      const unit = B[`lowerarm_${s}`].position.clone().normalize();
      const clavRest = fig.restQuats[`clavicle_${s}`];
      const dir = unit.clone().applyQuaternion(uaLocalQ).applyQuaternion(clavRest);
      const dir0 = unit.clone().applyQuaternion(fig.restQuats[`upperarm_${s}`]).applyQuaternion(clavRest);
      const deg = (v) => THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(-v.y, -1, 1)));
      const elev = deg(dir);
      const e = Math.max(0, elev - Math.max(deg(dir0), 24));
      // Must stay identical to JointController._rhythmQuat (js/joints.js), so each key is baked with the
      // girdle the runtime will actually produce for that arm direction.
      const clavParent = B[`clavicle_${s}`].parent && B[`clavicle_${s}`].parent.name;
      const thoraxRestW = fig.restWorldQuats && fig.restWorldQuats[clavParent];
      const elevA = thoraxRestW ? deg(dir.clone().applyQuaternion(thoraxRestW)) : elev;
      const clavZ = k * Math.min(36, e * 0.27 + 0.05 * Math.max(0, elev - 95) + 0.25 * Math.max(0, elevA - 105));
      const fwdReach = Math.max(0, dir.z - dir0.z) * 22 + Math.max(0, -dir.x * k) * 16 * smooth01(-0.02, 0.35, dir.z);
      const backReach = Math.max(0, dir0.z - dir.z - 0.1) * 10;
      const ohFade = 1 - 0.95 * smooth01(95, 135, elevA);
      const ohRetract = 12 * smooth01(105, 155, elevA);
      const clavX = Math.min(26, fwdReach * ohFade) - Math.min(10, backReach) - ohRetract;
      return composeSwingTwistY(clavX, 0, clavZ);
    };

    const bakeKey = (key) => {
      for (const [name, b] of Object.entries(B)) b.quaternion.copy(fig.restQuats[name]);
      for (const s of sides) {
        const k = s === 'l' ? 1 : -1;
        const ka = (fig.gender === 'female' && key.uaF) || key.ua;
        const uaQ = fig.restQuats[`upperarm_${s}`].clone().multiply(composeSwingTwistY(ka[0], ka[1] * k, ka[2] * k)).normalize();
        const cq = clavRhythmQ(s, uaQ);
        B[`clavicle_${s}`].quaternion.copy(fig.restQuats[`clavicle_${s}`]).multiply(cq).normalize();
        B[`upperarm_${s}`].quaternion.copy(cq.clone().invert()).multiply(uaQ).normalize();
      }
      this.updateTwistBones(fig);
      const dirs = {};
      for (const s of sides) dirs[s] = this._armDirection(fig, s).toArray();
      const baked = this._bakeFigureMeshCPU(fig);
      const posed = baked.outPos;
      const restPlusMorph = baked.restPosArr;

      // Local linear map of the ACTUAL skinning per topological vertex, by finite differences.
      const EPS = 2e-3;
      const jac = [];
      const restCopy = pos.array.slice();
      for (let c = 0; c < 3; c++) {
        for (let j = c; j < pos.array.length; j += 3) pos.array[j] = restCopy[j] + EPS;
        const outC = this._bakeFigureMeshCPU(fig).outPos;
        pos.array.set(restCopy);
        const col = new Float32Array(nT * 3);
        for (let t = 0; t < nT; t++) {
          const i = tRep[t] * 3;
          col[t * 3] = (outC[i] - posed[i]) / EPS;
          col[t * 3 + 1] = (outC[i + 1] - posed[i + 1]) / EPS;
          col[t * 3 + 2] = (outC[i + 2] - posed[i + 2]) / EPS;
        }
        jac.push(col);
      }

      // --- Delta Mush on the region ---
      const toTopo = (arr) => {
        const o = new Float32Array(nT * 3);
        for (let t = 0; t < nT; t++) {
          const i = tRep[t] * 3;
          o[t * 3] = arr[i]; o[t * 3 + 1] = arr[i + 1]; o[t * 3 + 2] = arr[i + 2];
        }
        return o;
      };
      const R0 = toTopo(restPlusMorph);
      const P1 = toTopo(posed);
      const ITERS = 26;
      const S0 = laplace(R0, ITERS);
      const S1 = laplace(P1, ITERS);
      skel.update();
      const boneQ = skel.bones.map((_, b) => {
        const m4 = new THREE.Matrix4()
          .copy(mesh.bindMatrixInverse)
          .multiply(new THREE.Matrix4().fromArray(skel.boneMatrices, b * 16))
          .multiply(mesh.bindMatrix);
        const q = new THREE.Quaternion();
        m4.decompose(new THREE.Vector3(), q, new THREE.Vector3());
        return q;
      });
      const qv = new THREE.Quaternion();
      const det = new THREE.Vector3();
      let dPosed = new Float32Array(nT * 3);
      for (const t of region) {
        const i = tRep[t];
        qv.set(0, 0, 0, 0);
        for (let k = 0; k < 4; k++) {
          const w = wi.getComponent(i, k);
          if (w <= 0) continue;
          const q = boneQ[ji.getComponent(i, k)];
          const sgn = qv.x * q.x + qv.y * q.y + qv.z * q.z + qv.w * q.w < 0 ? -w : w;
          qv.set(qv.x + q.x * sgn, qv.y + q.y * sgn, qv.z + q.z * sgn, qv.w + q.w * sgn);
        }
        if (qv.lengthSq() < 1e-10) continue;
        qv.normalize();
        det.set(R0[t * 3] - S0[t * 3], R0[t * 3 + 1] - S0[t * 3 + 1], R0[t * 3 + 2] - S0[t * 3 + 2]).applyQuaternion(qv);
        dPosed[t * 3] = S1[t * 3] + det.x - P1[t * 3];
        dPosed[t * 3 + 1] = S1[t * 3 + 1] + det.y - P1[t * 3 + 1];
        dPosed[t * 3 + 2] = S1[t * 3 + 2] + det.z - P1[t * 3 + 2];
      }
      dPosed = laplace(dPosed, 8);
      for (const t of region) {
        dPosed[t * 3] *= mask[t];
        dPosed[t * 3 + 1] *= mask[t];
        dPosed[t * 3 + 2] *= mask[t];
      }

      // --- back to rest space through each topological vertex's skinning Jacobian, then rest-smooth ---
      const xTopo = sides.map(() => new Float32Array(nT * 3));
      const M3 = new THREE.Matrix3();
      const D = new THREE.Vector3();
      const e = new Array(9);
      for (const t of region) {
        if (sideOf[t] < 0) continue;
        D.set(dPosed[t * 3], dPosed[t * 3 + 1], dPosed[t * 3 + 2]);
        if (D.lengthSq() < 1e-12) continue;
        for (let c = 0; c < 3; c++) {
          e[c * 3] = jac[c][t * 3];
          e[c * 3 + 1] = jac[c][t * 3 + 1];
          e[c * 3 + 2] = jac[c][t * 3 + 2];
        }
        M3.fromArray(e);
        const At = M3.clone().transpose();
        const AtA = At.clone().multiply(M3);
        AtA.elements[0] += 0.08;
        AtA.elements[4] += 0.08;
        AtA.elements[8] += 0.08;
        if (Math.abs(AtA.determinant()) < 1e-10) continue;
        D.applyMatrix3(At).applyMatrix3(AtA.invert());
        const dLen = D.length();
        if (dLen > 0.035) D.multiplyScalar(0.035 / dLen);
        const xt = xTopo[sideOf[t]];
        xt[t * 3] = D.x; xt[t * 3 + 1] = D.y; xt[t * 3 + 2] = D.z;
      }

      const out = sides.map((_, j) => {
        const sm = laplace(xTopo[j], 8);
        for (const t of region) {
          sm[t * 3] *= mask[t];
          sm[t * 3 + 1] *= mask[t];
          sm[t * 3 + 2] *= mask[t];
        }
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          const t = v2t[i];
          arr[i * 3] = sm[t * 3];
          arr[i * 3 + 1] = sm[t * 3 + 1];
          arr[i * 3 + 2] = sm[t * 3 + 2];
        }
        return arr;
      });

      return { out, dirs };
    };

    // Key poses covering lateral T-raise through cross-head reach (left-side swing-twist deg)
    const KEYS = [
      { name: 'abduct90', ua: [0, -25, 68] },
      // overhead = wrist IK straight up under the v8.0 girdle rhythm (retracts instead of protracting overhead)
      { name: 'overhead', ua: [80.5, -90.1, 104.7], uaF: [33.4, -110.8, 148] },
      { name: 'overflex', ua: [118, -72, 68] },
      { name: 'overcross', ua: [128, -68, 26] },
      { name: 'overreach', ua: [134, -64, -14] },
    ];
    const savedQ = {};
    for (const [name, b] of Object.entries(B)) savedQ[name] = b.quaternion.clone();
    const savedInf = Array.from(mesh.morphTargetInfluences);
    const results = KEYS.map((key) => ({ key, ...bakeKey(key) }));

    // restore the pose and morph weights
    for (const [name, b] of Object.entries(B)) b.quaternion.copy(savedQ[name]);
    for (let k = 0; k < savedInf.length; k++) mesh.morphTargetInfluences[k] = savedInf[k];

    const targets = [];
    fig.overheadMeta = {};
    for (const s of sides) fig.overheadMeta[s] = { keys: [] };
    for (const { key, out, dirs } of results) {
      sides.forEach((s, j) => {
        targets.push({ name: `${key.name}_${s}`, disp: out[j] });
        fig.overheadMeta[s].keys.push({ name: `${key.name}_${s}`, dir: dirs[s] });
      });
    }
    for (const tg of targets) this._pushMorphTarget(mesh, tg.name, tg.disp);
    this._overheadCache.set(fig.modelKey, { targets, meta: JSON.parse(JSON.stringify(fig.overheadMeta)) });
    this.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }

  /** Inverse of a small dense matrix (Gauss-Jordan with partial pivoting), as an array of rows. */
  _invertSmall(A) {
    const n = A.length;
    const M = A.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      const pv = M[c][c] || 1e-9;
      for (let j = 0; j < 2 * n; j++) M[c][j] /= pv;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c];
        if (f) for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j];
      }
    }
    return M.map((row) => row.slice(n));
  }

  /** Upper-arm direction in the thorax frame (parent of the clavicle), for the corrective drivers. */
  _armDirection(fig, s) {
    const clav = fig.bones[`clavicle_${s}`];
    const ua = fig.bones[`upperarm_${s}`];
    const la = fig.bones[`lowerarm_${s}`];
    return la.position.clone().normalize().applyQuaternion(ua.quaternion).applyQuaternion(clav.quaternion);
  }

  /**
   * Rigid skull + correct head pivot, applied at load time to every model.
   *
   * Heat-diffusion weights let neck_01 reach far into the cranium (studio male: only 75-90 % head
   * weight 3-8 cm above the head joint), so tilting the head stretched / squashed the back of the
   * skull. Bone cannot bend: everything above the skull base (back: occipital base at the pivot,
   * front: underside of the jaw) becomes 100 % head; a band of half the neck length below blends
   * into the original neck weights, so only the neck's soft tissue deforms.
   *
   * With fixHeadPivot the head joint is also moved to the atlanto-occipital joint (36 % of
   * chin->crown height, 40 % of back->front depth); the inverse bind matrix is re-derived so the
   * rest pose is unchanged. Returns the head-local handle-offset correction (or null).
   */
  _refineHeadRig(mesh, bones, fixPivot) {
    const head = bones.head;
    const neck = bones.neck_01;
    if (!head || !neck) return null;
    const skel = mesh.skeleton;
    const hi = skel.bones.indexOf(head);
    const ni = skel.bones.indexOf(neck);
    if (hi < 0) return null;
    head.updateWorldMatrix(true, true);
    mesh.updateWorldMatrix(true, false);

    const g = mesh.geometry;
    const pos = g.attributes.position;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    const n = pos.count;
    const toWorld = mesh.bindMatrix;
    const P = new THREE.Vector3();
    const wp = new THREE.Vector3();
    const world = new Float32Array(n * 3);
    const headW = new Float32Array(n);
    const neckW = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      wp.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
      world[i * 3] = wp.x;
      world[i * 3 + 1] = wp.y;
      world[i * 3 + 2] = wp.z;
      for (let k = 0; k < 4; k++) {
        const b = ji.getComponent(i, k);
        const w = wi.getComponent(i, k);
        if (b === hi) headW[i] += w;
        else if (b === ni) neckW[i] += w;
      }
    }

    const H0 = head.getWorldPosition(new THREE.Vector3());
    const N0 = neck.getWorldPosition(new THREE.Vector3());
    // Head extents from clearly-head vertices
    let top = -Infinity;
    let zBack = Infinity;
    let zFront = -Infinity;
    for (let i = 0; i < n; i++) {
      if (headW[i] < 0.5) continue;
      const y = world[i * 3 + 1];
      const z = world[i * 3 + 2];
      if (y > top) top = y;
      if (z > zFront) zFront = z;
      if (y > H0.y && z < zBack) zBack = z;
    }
    // Front of the neck at the neck joint height, then the jaw underside in front of it
    let neckFront = -Infinity;
    for (let i = 0; i < n; i++) {
      if (Math.abs(world[i * 3]) > 0.015 || Math.abs(world[i * 3 + 1] - N0.y) > 0.012) continue;
      if (world[i * 3 + 2] > neckFront) neckFront = world[i * 3 + 2];
    }
    let chinY = Infinity;
    for (let i = 0; i < n; i++) {
      const y = world[i * 3 + 1];
      if (Math.abs(world[i * 3]) > 0.015 || y < N0.y || y > H0.y + 0.02) continue;
      if (world[i * 3 + 2] > neckFront + 0.025 && headW[i] + neckW[i] > 0.05 && y < chinY) chinY = y;
    }
    if (!Number.isFinite(top) || !Number.isFinite(chinY) || !Number.isFinite(zBack)) return null;

    P.copy(H0);
    let handleFix = null;
    if (fixPivot) {
      P.set(H0.x, chinY + 0.36 * (top - chinY), zBack + 0.4 * (zFront - zBack));
      // Keep (bone world * inverse bind) constant so the rest pose does not move
      const restProduct = new THREE.Matrix4().multiplyMatrices(head.matrixWorld, skel.boneInverses[hi]);
      const qHead = head.getWorldQuaternion(new THREE.Quaternion());
      head.position.copy(head.parent.worldToLocal(P.clone()));
      head.updateMatrixWorld(true);
      skel.boneInverses[hi].copy(head.matrixWorld).invert().multiply(restProduct);
      handleFix = H0.clone().sub(P).applyQuaternion(qHead.invert());
    }

    // Skull-base surface (height above the pivot) as a function of depth: occipital base at the back,
    // jaw underside at the front, linear in between.
    const backLevel = 0.005;
    const frontLevel = Math.max(chinY - P.y + 0.012, -0.09);
    const zA = P.z - 0.03;
    const zB = Math.max(neckFront + 0.03, P.z + 0.05);
    const smooth = (e0, e1, x) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    // Transition band below the skull base: half the neck length (3.5-7 cm) so a head tilt bends the
    // whole neck smoothly (like the cervical spine) instead of creasing right under the jaw line
    const band = Math.min(0.07, Math.max(0.035, 0.5 * (P.y - N0.y)));
    const infl = new Map();
    let changed = 0;
    for (let i = 0; i < n; i++) {
      if (headW[i] + neckW[i] < 0.05) continue; // only head / neck skin (never a raised hand)
      const h = world[i * 3 + 1] - P.y;
      const level = backLevel + (frontLevel - backLevel) * smooth(zA, zB, world[i * 3 + 2]);
      const a = smooth(level - band, level + 0.008, h);
      if (a <= 0) continue;
      infl.clear();
      for (let k = 0; k < 4; k++) {
        const w = wi.getComponent(i, k) * (1 - a);
        if (w > 0) {
          const b = ji.getComponent(i, k);
          infl.set(b, (infl.get(b) || 0) + w);
        }
      }
      infl.set(hi, (infl.get(hi) || 0) + a);
      const top4 = [...infl.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
      const sum = top4.reduce((acc, e) => acc + e[1], 0) || 1;
      for (let k = 0; k < 4; k++) {
        const e = top4[k];
        ji.setComponent(i, k, e ? e[0] : 0);
        wi.setComponent(i, k, e ? e[1] / sum : 0);
      }
      changed++;
    }
    ji.needsUpdate = true;
    wi.needsUpdate = true;
    mesh.userData.headRig = { pivot: P.toArray(), chinY, rigidified: changed };
    return handleFix;
  }

  /**
   * The GLB keeps Blender's UDIM UVs (tiles u 0..8, v 0..3). Move every vertex into the packed
   * atlas cell of its tile; eyeballs (100% head weight, torso mask 0) go to the neutral spare tile.
   */
  _remapUVsToAtlas(mesh, atlas) {
    const g = mesh.geometry;
    if (g.userData.atlasRemapped) return;
    const uv = g.attributes.uv;
    const col = g.attributes.color;
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    const headIdx = mesh.skeleton.bones.findIndex((b) => b.name === 'head');
    const index = new Map(atlas.tiles.map((t, k) => [`${t[0]},${t[1]}`, k]));
    const { cols, rows, spareTile } = atlas;
    for (let i = 0; i < uv.count; i++) {
      const isEye = col && col.getX(i) < 0.01 && ji.getX(i) === headIdx && wi.getX(i) > 0.999;
      let k = spareTile;
      let fu = 0.5;
      let fv = 0.5;
      if (!isEye) {
        const ub = uv.getX(i);
        const vb = 1 - uv.getY(i); // glTF v-down -> Blender v-up
        const tu = Math.floor(ub);
        const tv = Math.floor(vb);
        const hit = index.get(`${tu},${tv}`);
        if (hit !== undefined) {
          k = hit;
          fu = ub - tu;
          fv = vb - tv;
        }
      }
      const au = ((k % cols) + fu) / cols;
      const av = (Math.floor(k / cols) + fv) / rows;
      uv.setXY(i, au, 1 - av);
    }
    uv.needsUpdate = true;
    g.userData.atlasRemapped = true;
  }

  /**
   * Per-vertex sculpt-detail strength (vertex color B, 1 = full). The multires bake of the back carries
   * the rest-pose scapula borders (inferior-angle hooks, teres/infraspinatus rings) and erector grooves.
   * They are glued to the skin, so once the arm moves the scapula no longer sits under them, and under
   * the cool groove tint they read as nipple-like bumps and blue stains on the back. The reference
   * figures (Magic Poser exports) keep the back smooth: soften the detail over the posterior torso,
   * strongest over the scapulae, and feather it out toward the sides, neck and waist.
   */
  _maskBackDetail(mesh, restWorldPos) {
    const g = mesh.geometry;
    const col = g.attributes.color;
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    if (!col || col.itemSize < 3 || !pos || !nrm || g.userData.backDetailMasked) return;
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const H = Math.max(0.5, maxY - minY);
    const sh = restWorldPos.upperarm_l || restWorldPos.upperarm_r;
    const shX = sh ? Math.abs(sh.x) : 0.19 * (H / 1.78);
    const shY = sh ? (sh.y - minY) / H : 0.81;
    const ss = THREE.MathUtils.smoothstep;
    for (let i = 0; i < pos.count; i++) {
      const ry = (pos.getY(i) - minY) / H;
      const ax = Math.abs(pos.getX(i));
      const nz = nrm.getZ(i);
      // Back-facing (incl. the posterolateral lat / teres wall), trunk only (not the arm or neck)
      const back = ss(-nz, -0.05, 0.4);
      const band = ss(ry, 0.53, 0.60) * (1 - ss(ry, shY + 0.02, shY + 0.065));
      const trunk = 1 - ss(ax, shX * 1.02, shX * 1.25);
      // Scapular field: strongest between the spine of the scapula and its inferior angle
      const scap = ss(ry, shY - 0.17, shY - 0.11) * (1 - ss(ry, shY - 0.01, shY + 0.04)) * ss(ax, 0.03, 0.07);
      const region = back * band * trunk;
      const keep = 1 - region * (0.55 + 0.3 * scap);
      col.setZ(i, THREE.MathUtils.clamp(keep, 0, 1));
    }
    col.needsUpdate = true;
    g.userData.backDetailMasked = true;
  }

  /**
   * Fully processed naked figure of `baseKey` (shoulder / ankle / head pivots, refined weights, shoulder helpers,
   * correctives), kept at rest and never added to the scene: the rig donor for the clothed GLBs (v9.2).
   */
  _getRigReference(baseKey) {
    if (!this._rigRefCache) this._rigRefCache = new Map();
    let p = this._rigRefCache.get(baseKey);
    if (!p) {
      p = this._instantiateFigure(baseKey, `rigref_${baseKey}`).then((fig) => {
        fig.rootGroup.updateMatrixWorld(true);
        return fig;
      });
      p.catch(() => this._rigRefCache.delete(baseKey));
      this._rigRefCache.set(baseKey, p);
    }
    return p;
  }

  /**
   * v9.2: the clothed GLBs come with their own offline rig (raw Blender heat weights, shoulder joint in the armpit,
   * ankle pivot high, no correctives), so the same pose looked different and stiffer than on the naked model.
   * Give the clothed mesh the naked model's final rig instead:
   *  - every bone's rest transform (the pelvis keeps its own height: the clothed body stands on shoe soles);
   *  - the shoulder helper bones, and inverse binds that keep the clothed rest pose vertex-for-vertex;
   *  - skin weights and every corrective / muscle morph, interpolated from the nearest naked-skin vertices
   *    (inverse distance, normal-aligned: a sleeve's inner face takes the arm, not the chest wall it faces).
   * Exposed skin coincides with the naked skin and gets its weights exactly. The pleated skirt keeps its own
   * pelvis / thigh weights (attachSkirtHelpers turns them into skirt bones).
   */
  _transplantRig(rootGroup, mesh, bones, restQuats, restPos, ref, cacheKey) {
    const refMesh = ref.skinnedMesh;
    const refSkel = refMesh.skeleton;
    const skel = mesh.skeleton;
    rootGroup.updateMatrixWorld(true);

    // 1. Bone rest transforms (the pelvis keeps its own position: sole lift)
    for (const [name, b] of Object.entries(bones)) {
      const rb = ref.bones[name];
      if (!rb) continue;
      b.quaternion.copy(ref.restQuats[name]);
      if (name !== 'pelvis') b.position.copy(ref.restPos[name]);
      restQuats[name] = b.quaternion.clone();
      restPos[name] = b.position.clone();
    }
    // Helper bones that exist only in the donor skeleton (shoulder_helper_*), same parent / rest transform
    const bonesArr = skel.bones.slice();
    const byName = new Map(bonesArr.map((b) => [b.name, b]));
    const helpers = {};
    for (const rb of refSkel.bones) {
      if (byName.has(rb.name)) continue;
      const parent = rb.parent && byName.get(rb.parent.name);
      if (!parent) continue;
      const h = new THREE.Bone();
      h.name = rb.name;
      h.position.copy(rb.position);
      h.quaternion.copy(rb.quaternion);
      parent.add(h);
      bonesArr.push(h);
      byName.set(h.name, h);
      const m = /^shoulder_helper_([lr])$/.exec(rb.name);
      if (m) helpers[m[1]] = h;
    }
    rootGroup.updateMatrixWorld(true);

    // 2. Inverse binds: donor's rest product (bone world x inverse bind), carried along by the sole lift
    const lift = new THREE.Vector3().setFromMatrixPosition(bones.pelvis.matrixWorld)
      .sub(new THREE.Vector3().setFromMatrixPosition(ref.bones.pelvis.matrixWorld));
    const T = new THREE.Matrix4().makeTranslation(lift.x, lift.y, lift.z);
    const Tinv = new THREE.Matrix4().makeTranslation(-lift.x, -lift.y, -lift.z);
    const refIdx = new Map(refSkel.bones.map((b, i) => [b.name, i]));
    const inverses = bonesArr.map((b, i) => {
      const ri = refIdx.get(b.name);
      if (ri === undefined) return skel.boneInverses[i] ? skel.boneInverses[i].clone() : b.matrixWorld.clone().invert();
      const prod = refSkel.bones[ri].matrixWorld.clone().multiply(refSkel.boneInverses[ri]);
      return b.matrixWorld.clone().invert().multiply(T).multiply(prod).multiply(Tinv);
    });
    const newSkel = new THREE.Skeleton(bonesArr, inverses);
    mesh.bind(newSkel, mesh.bindMatrix);
    skel.dispose();
    if (Object.keys(helpers).length) mesh.userData.shoulderHelpers = helpers;
    const refUD = refMesh.userData || {};
    const shiftArr = (a) => (Array.isArray(a) && a.length === 3 ? [a[0] + lift.x, a[1] + lift.y, a[2] + lift.z] : a);
    if (refUD.headRig) mesh.userData.headRig = { ...refUD.headRig, pivot: shiftArr(refUD.headRig.pivot) };
    if (refUD.ankleRig) {
      mesh.userData.ankleRig = {};
      for (const [s, m] of Object.entries(refUD.ankleRig)) {
        mesh.userData.ankleRig[s] = { ...m, pivot: shiftArr(m.pivot), oldPivot: shiftArr(m.oldPivot) };
      }
    }
    if (refUD.elbowRigMeta) mesh.userData.elbowRigMeta = JSON.parse(JSON.stringify(refUD.elbowRigMeta));

    // 3. Weights + morphs (cached per clothed model: they only depend on the two GLBs)
    if (!this._transplantCache) this._transplantCache = new Map();
    const g = mesh.geometry;
    const n = g.attributes.position.count;
    let data = this._transplantCache.get(cacheKey);
    if (!data || data.n !== n) {
      data = this._computeTransplant(mesh, refMesh, lift, bonesArr);
      this._transplantCache.set(cacheKey, data);
    }
    const ji = g.attributes.skinIndex;
    const wi = g.attributes.skinWeight;
    for (let i = 0; i < n; i++) {
      if (!data.keep[i]) {
        for (let k = 0; k < 4; k++) {
          ji.setComponent(i, k, data.ji[i * 4 + k]);
          wi.setComponent(i, k, data.wi[i * 4 + k]);
        }
      }
    }
    ji.needsUpdate = true;
    wi.needsUpdate = true;
    if (data.morphs.length) {
      g.morphTargetsRelative = true;
      g.morphAttributes.position = [];
      g.morphAttributes.normal = [];
      for (const mt of data.morphs) {
        const pA = new THREE.Float32BufferAttribute(mt.pos.slice(), 3);
        pA.name = mt.name;
        g.morphAttributes.position.push(pA);
        const nA = new THREE.Float32BufferAttribute(mt.nrm.slice(), 3);
        nA.name = mt.name;
        g.morphAttributes.normal.push(nA);
      }
      mesh.updateMorphTargets();
    }
    return { lift, helpers };
  }

  /**
   * Naked-skin neighbourhood of every clothed vertex -> transferred skin weights and morph deltas (v9.2).
   * Cloth sits off the skin, so its single nearest skin vertex can jump between body parts across a few mm (a
   * sleeve near the armpit: arm <-> chest wall) and the cloth tore there. Instead each vertex blends every skin
   * vertex within rho = 1 cm + 1.2 x (its distance to the skin), with the compact kernel (1 - d^2/rho^2)^2 times
   * how squarely that skin faces the point: skin enters / leaves the ball at weight 0 and nothing depends on the
   * cloth's own (fold-flipping) normals, so the transfer is continuous in position,
   * cloth that bridges a hollow blends both sides, and cuffs / waistbands close to the skin stay sharp.
   * Exposed skin coincides with the donor and copies it exactly.
   */
  _computeTransplant(mesh, refMesh, lift, bonesArr) {
    const t0 = performance.now();
    const g = mesh.geometry;
    const rg = refMesh.geometry;
    const n = g.attributes.position.count;
    const rn = rg.attributes.position.count;
    const P = new THREE.Vector3();
    const Nv = new THREE.Vector3();
    const nmat = new THREE.Matrix3();
    // world-space rest positions of both meshes, donor normals (donor carried by the sole lift)
    const toWorld = (geom, bind, out, outN, shift) => {
      const pos = geom.attributes.position;
      const nrm = geom.attributes.normal;
      nmat.getNormalMatrix(bind);
      for (let i = 0; i < pos.count; i++) {
        P.fromBufferAttribute(pos, i).applyMatrix4(bind);
        if (shift) P.add(shift);
        out[i * 3] = P.x; out[i * 3 + 1] = P.y; out[i * 3 + 2] = P.z;
        if (nrm && outN) {
          Nv.fromBufferAttribute(nrm, i).applyMatrix3(nmat).normalize();
          outN[i * 3] = Nv.x; outN[i * 3 + 1] = Nv.y; outN[i * 3 + 2] = Nv.z;
        }
      }
    };
    const RP = new Float32Array(rn * 3), RN = new Float32Array(rn * 3);
    const CP = new Float32Array(n * 3);
    toWorld(rg, refMesh.bindMatrix, RP, RN, lift);
    toWorld(g, mesh.bindMatrix, CP, null, null);

    // uniform grid over the donor vertices (counting sort into flat arrays)
    const cell = 0.012;
    let gx0 = Infinity, gy0 = Infinity, gz0 = Infinity, gx1 = -Infinity, gy1 = -Infinity, gz1 = -Infinity;
    for (let i = 0; i < rn; i++) {
      gx0 = Math.min(gx0, RP[i * 3]); gx1 = Math.max(gx1, RP[i * 3]);
      gy0 = Math.min(gy0, RP[i * 3 + 1]); gy1 = Math.max(gy1, RP[i * 3 + 1]);
      gz0 = Math.min(gz0, RP[i * 3 + 2]); gz1 = Math.max(gz1, RP[i * 3 + 2]);
    }
    const GX = Math.floor((gx1 - gx0) / cell) + 1, GY = Math.floor((gy1 - gy0) / cell) + 1, GZ = Math.floor((gz1 - gz0) / cell) + 1;
    const cellOf = new Int32Array(rn);
    const cellStart = new Int32Array(GX * GY * GZ + 1);
    for (let i = 0; i < rn; i++) {
      const c = (Math.floor((RP[i * 3] - gx0) / cell) * GY + Math.floor((RP[i * 3 + 1] - gy0) / cell)) * GZ + Math.floor((RP[i * 3 + 2] - gz0) / cell);
      cellOf[i] = c;
      cellStart[c + 1]++;
    }
    for (let c = 0; c < GX * GY * GZ; c++) cellStart[c + 1] += cellStart[c];
    const cellItems = new Int32Array(rn);
    {
      const fillC = cellStart.slice(0, GX * GY * GZ);
      for (let i = 0; i < rn; i++) cellItems[fillC[cellOf[i]]++] = i;
    }

    // Read donor skin weights early so garment-layer isolation can exclude cross-part donor vertices
    // (e.g., sleeveless vests never grab arm weights, tops/jackets never grab thigh weights, pants never grab hands/opposite thigh).
    const rji = new Int32Array(rn * 4);
    const rwi = new Float32Array(rn * 4);
    for (let j = 0; j < rn; j++) {
      for (let c = 0; c < 4; c++) {
        rji[j * 4 + c] = rg.attributes.skinIndex.getComponent(j, c);
        rwi[j * 4 + c] = rg.attributes.skinWeight.getComponent(j, c);
      }
    }
    const refBoneNames = refMesh.skeleton.bones.map((rb) => rb.name || '');
    const isArmBone = refBoneNames.map((nm) => /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky|shoulder_helper)_/.test(nm) ? 1 : 0);
    const isLegBone = refBoneNames.map((nm) => /^(thigh|calf|foot|ball)_/.test(nm) ? 1 : 0);
    const isLeftLegBone = refBoneNames.map((nm) => /^(thigh|calf|foot|ball)_.*l$/.test(nm) ? 1 : 0);
    const isRightLegBone = refBoneNames.map((nm) => /^(thigh|calf|foot|ball)_.*r$/.test(nm) ? 1 : 0);
    const refIsArm = new Uint8Array(rn);
    const refIsLeg = new Uint8Array(rn);
    const refIsLeftLeg = new Uint8Array(rn);
    const refIsRightLeg = new Uint8Array(rn);
    for (let j = 0; j < rn; j++) {
      let wa = 0, wl = 0, wll = 0, wrl = 0;
      for (let c = 0; c < 4; c++) {
        const w = rwi[j * 4 + c];
        if (w <= 0) continue;
        const b = rji[j * 4 + c];
        if (isArmBone[b]) wa += w;
        if (isLegBone[b]) wl += w;
        if (isLeftLegBone[b]) wll += w;
        if (isRightLegBone[b]) wrl += w;
      }
      if (wa > 0.25) refIsArm[j] = 1;
      if (wl > 0.25) refIsLeg[j] = 1;
      if (wll > 0.25) refIsLeftLeg[j] = 1;
      if (wrl > 0.25) refIsRightLeg[j] = 1;
    }
    // Mid-hip height & shoulder half-width in clothed world space for torso-hem vs elbow/arm isolation
    const thighIdxL = bonesArr.findIndex((b) => b.name === 'thigh_l');
    const thighIdxR = bonesArr.findIndex((b) => b.name === 'thigh_r');
    const shIdxL = bonesArr.findIndex((b) => b.name === 'upperarm_l');
    const hipBindY = (thighIdxL >= 0 && thighIdxR >= 0 && mesh.skeleton.boneInverses[thighIdxL] && mesh.skeleton.boneInverses[thighIdxR])
      ? 0.5 * (
        new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[thighIdxL].clone().invert()).applyMatrix4(mesh.bindMatrix).y
        + new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[thighIdxR].clone().invert()).applyMatrix4(mesh.bindMatrix).y
      )
      : 0.90;
    const shHalfX = (shIdxL >= 0 && mesh.skeleton.boneInverses[shIdxL])
      ? Math.abs(new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[shIdxL].clone().invert()).applyMatrix4(mesh.bindMatrix).x)
      : 0.18;
    const torsoHemHalfX = shHalfX * 1.18 + 0.030;

    // pleated skirt (UV.x ~ 0.85) & sculpted shoes (UV.x ~ 0.50): keep their dedicated rigs
    const uv = g.attributes.uv;
    const keep = new Uint8Array(n);
    const layerMode = new Uint8Array(n); // 0=all, 1=torsoOnly(no arm/leg), 2=upperSleeved(no leg), 3=lowerBody(no arm, leg-side split)
    if (uv) {
      for (let i = 0; i < n; i++) {
        const ck = uv.getX(i);
        if (Math.abs(ck - 0.85) < 0.04 || (ck >= 0.36 && ck <= 0.53) || Math.abs(ck - 0.78) < 0.02) {
          keep[i] = 1;
        } else if (ck >= 0.58 && ck <= 0.76) {
          layerMode[i] = 1;
        } else if (ck >= 0.91 && ck <= 0.97) {
          layerMode[i] = 2;
        } else if (ck > 0.97) {
          layerMode[i] = 3;
        }
      }
    }

    // visit every donor in the cells within `rad` of (x, y, z)
    const visit = (x, y, z, rad, fn) => {
      const ix0 = Math.max(0, Math.floor((x - rad - gx0) / cell)), ix1 = Math.min(GX - 1, Math.floor((x + rad - gx0) / cell));
      const iy0 = Math.max(0, Math.floor((y - rad - gy0) / cell)), iy1 = Math.min(GY - 1, Math.floor((y + rad - gy0) / cell));
      const iz0 = Math.max(0, Math.floor((z - rad - gz0) / cell)), iz1 = Math.min(GZ - 1, Math.floor((z + rad - gz0) / cell));
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iy = iy0; iy <= iy1; iy++) {
          const c0 = (ix * GY + iy) * GZ;
          for (let q = cellStart[c0 + iz0], qe = cellStart[c0 + iz1 + 1]; q < qe; q++) fn(cellItems[q]);
        }
      }
    };
    let curMode = 0;
    const allowDonor = (j) => {
      if (curMode === 1) return !refIsArm[j] && !refIsLeg[j];
      if (curMode === 2) {
        if (refIsLeg[j]) return false;
        // Torso waist/hip hem of sleeved tops sits strictly below the elbows (hipBindY + 0.13) and inside torso width:
        // exclude arm donors there so hanging wrists/hands never yank the hem into a fin, while elbows stay 100% intact!
        if (Math.abs(bx) < torsoHemHalfX && by < hipBindY + 0.13 && refIsArm[j]) return false;
        return true;
      }
      if (curMode === 3) {
        if (refIsArm[j]) return false;
        if (by < hipBindY - 0.03) {
          if (bx > 0.010 && refIsRightLeg[j]) return false;
          if (bx < -0.010 && refIsLeftLeg[j]) return false;
        }
      }
      return true;
    };
    // 1. distance to the nearest allowed donor (growing search box)
    const nnD0 = new Float32Array(n).fill(Infinity);
    const free = new Uint8Array(n);
    let best = Infinity, bx = 0, by = 0, bz = 0;
    const nearestFn = (j) => {
      if (!allowDonor(j)) return;
      const ex = RP[j * 3] - bx, ey = RP[j * 3 + 1] - by, ez = RP[j * 3 + 2] - bz;
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 < best) best = d2;
    };
    for (let i = 0; i < n; i++) {
      if (keep[i]) continue;
      bx = CP[i * 3]; by = CP[i * 3 + 1]; bz = CP[i * 3 + 2];
      curMode = layerMode[i];
      best = Infinity;
      for (let rad = cell; rad < 0.5; rad *= 2) {
        visit(bx, by, bz, rad, nearestFn);
        if (best <= rad * rad) break;
      }
      if (!Number.isFinite(best)) {
        curMode = 0;
        for (let rad = cell; rad < 0.5; rad *= 2) {
          visit(bx, by, bz, rad, nearestFn);
          if (best <= rad * rad) break;
        }
      }
      nnD0[i] = Math.sqrt(best);
      if (nnD0[i] > 2e-4) free[i] = 1;
    }

    // 2. kernel neighbourhoods (CSR)
    const RHO0 = 0.010, RHOK = 1.2;
    const nbStart = new Int32Array(n + 1);
    let nbIdx = new Int32Array(n * 24);
    let nbW = new Float32Array(n * 24);
    let cnt = 0;
    const push = (j, w) => {
      if (cnt >= nbIdx.length) {
        const ni = new Int32Array(nbIdx.length * 2); ni.set(nbIdx); nbIdx = ni;
        const nw = new Float32Array(nbW.length * 2); nw.set(nbW); nbW = nw;
      }
      nbIdx[cnt] = j;
      nbW[cnt] = w;
      cnt++;
    };
    let rho2 = 0, exact = false;
    const gatherFn = (j) => {
      if (!exact && !allowDonor(j)) return;
      const ex = RP[j * 3] - bx, ey = RP[j * 3 + 1] - by, ez = RP[j * 3 + 2] - bz;
      const d2 = ex * ex + ey * ey + ez * ez;
      if (exact) {
        if (d2 < 4e-8) push(j, 1);
        return;
      }
      if (d2 >= rho2) return;
      // how squarely this skin vertex faces the cloth point (position only: continuous across cloth folds, where
      // the cloth's own normal flips between neighbours)
      const d = Math.sqrt(d2) || 1;
      const facing = Math.max(0, -(RN[j * 3] * ex + RN[j * 3 + 1] * ey + RN[j * 3 + 2] * ez) / d);
      const k = 1 - d2 / rho2;
      push(j, (0.1 + 0.9 * facing) * k * k);
    };
    for (let i = 0; i < n; i++) {
      nbStart[i] = cnt;
      if (keep[i]) continue;
      bx = CP[i * 3]; by = CP[i * 3 + 1]; bz = CP[i * 3 + 2];
      exact = !free[i];
      curMode = exact ? 0 : layerMode[i];
      const rho = RHO0 + RHOK * nnD0[i];
      rho2 = rho * rho;
      visit(bx, by, bz, exact ? 3e-4 : rho, gatherFn);
      if (cnt === nbStart[i] && curMode !== 0) {
        curMode = 0;
        visit(bx, by, bz, rho, gatherFn);
      }
      let sum = 0;
      for (let q = nbStart[i]; q < cnt; q++) sum += nbW[q];
      if (sum > 0) for (let q = nbStart[i]; q < cnt; q++) nbW[q] /= sum;
    }
    nbStart[n] = cnt;
    const tKnn = performance.now() - t0;

    // 3. skin weights: blend, merge near-rigid pairs on overflow, soft cap to 4.
    // Blending both sides of a seam (armpit: roll, upperarm, helper, clavicle, spine_02/03) can give a vertex 6-8
    // similar weights, and capping that straight to 4 is steep where the ranks swap. As in _addShoulderHelpers:
    // first merge near-rigid pairs in a fixed direction, by an amount that grows with the overflow (5th-largest
    // weight), then cap the rest softly.
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const byNm = (nm) => bonesArr.findIndex((b) => b.name === nm);
    const mergePairs = [['spine_02', 'spine_03'], ['spine_01', 'spine_02'], ['neck_01', 'spine_03']];
    for (const s of ['l', 'r']) {
      mergePairs.push([`upperarm_${s}`, `upperarm_roll_${s}`], [`lowerarm_${s}`, `lowerarm_twist_${s}`],
        [`thigh_${s}`, `thigh_roll_${s}`], [`clavicle_${s}`, `shoulder_helper_${s}`], [`ball_${s}`, `foot_${s}`]);
    }
    const pairIdx = mergePairs.map(([a, b]) => [byNm(a), byNm(b)]).filter(([a, b]) => a >= 0 && b >= 0);
    // Position-based merges (smooth in space, unlike the overflow merges below): around each shoulder (one upper
    // arm length) the arm takes upperarm -> roll and the trunk spine_02 -> spine_03; around each hip (0.8 thigh
    // length) thigh -> thigh_roll. Both pairs are near-rigid, and the armpit / groin then needs at most 4 bones.
    const bindPosOf = (bi) => {
      const m = mesh.skeleton.boneInverses[bi];
      return m ? new THREE.Vector3().setFromMatrixPosition(m.clone().invert()).applyMatrix4(mesh.bindMatrix) : null;
    };
    const zones = [];
    for (const s of ['l', 'r']) {
      const ua = byNm(`upperarm_${s}`), la = byNm(`lowerarm_${s}`), th = byNm(`thigh_${s}`), ca = byNm(`calf_${s}`);
      if (ua >= 0 && la >= 0) {
        const J = bindPosOf(ua);
        const Lz = J.distanceTo(bindPosOf(la));
        zones.push({ J, r0: 0.85 * Lz, r1: 1.15 * Lz, pairs: [[ua, byNm(`upperarm_roll_${s}`)], [byNm('spine_02'), byNm('spine_03')]] });
      }
      if (th >= 0 && ca >= 0) {
        const J = bindPosOf(th);
        const Lz = J.distanceTo(bindPosOf(ca));
        zones.push({ J, r0: 0.6 * Lz, r1: 0.9 * Lz, pairs: [[th, byNm(`thigh_roll_${s}`)]] });
      }
    }
    for (const z of zones) z.pairs = z.pairs.filter(([a, b]) => a >= 0 && b >= 0);
    const refBoneToMine = refMesh.skeleton.bones.map((rb) => bonesArr.findIndex((b) => b.name === rb.name));
    // 3a. dense blend + position-based merges (both linear, so still smooth in space)
    const B = bonesArr.length;
    const W = new Float32Array(n * B);
    for (let i = 0; i < n; i++) {
      if (keep[i]) continue;
      const o = i * B;
      for (let q = nbStart[i]; q < nbStart[i + 1]; q++) {
        const j = nbIdx[q];
        const a = nbW[q];
        for (let c = 0; c < 4; c++) {
          const w = rwi[j * 4 + c];
          if (w <= 0) continue;
          const b = refBoneToMine[rji[j * 4 + c]];
          if (b >= 0) W[o + b] += a * w;
        }
      }
      if (!free[i]) continue; // exposed skin: exactly the donor's weights
      for (const z of zones) {
        const d = Math.hypot(CP[i * 3] - z.J.x, CP[i * 3 + 1] - z.J.y, CP[i * 3 + 2] - z.J.z);
        const f = 1 - smooth01(z.r0, z.r1, d);
        if (f <= 0) continue;
        for (const [from, to] of z.pairs) {
          const w = W[o + from];
          if (!w) continue;
          W[o + from] = w * (1 - f);
          W[o + to] += w * f;
        }
      }
    }

    // 3b. Where two garment sheets meet at a fold (the sleeve / body seam under the arm), mesh neighbours sit on
    // different sheets and face different skin, so the blend still jumps across one edge. Spread those jumps along
    // the cloth surface: welded-topology smoothing, only around edges whose weights change by > 0.05 per mm (L1),
    // dilated by 8 rings; everything else (and all exposed skin) is a fixed boundary.
    const rep = new Int32Array(n);
    {
      const weldMap = new Map();
      for (let i = 0; i < n; i++) {
        const kk = `${Math.round(CP[i * 3] * 1e4)},${Math.round(CP[i * 3 + 1] * 1e4)},${Math.round(CP[i * 3 + 2] * 1e4)}`;
        let r = weldMap.get(kk);
        if (r === undefined) weldMap.set(kk, (r = i));
        rep[i] = r;
      }
    }
    const idxArr = g.index ? g.index.array : [];
    const deg = new Int32Array(n);
    const edges = [];
    {
      const seen = new Set();
      for (let t = 0; t < idxArr.length; t += 3) {
        const tri = [rep[idxArr[t]], rep[idxArr[t + 1]], rep[idxArr[t + 2]]];
        for (let e = 0; e < 3; e++) {
          const a = tri[e], b = tri[(e + 1) % 3];
          if (a === b) continue;
          const k = a < b ? a * n + b : b * n + a;
          if (seen.has(k)) continue;
          seen.add(k);
          edges.push(a, b);
          deg[a]++;
          deg[b]++;
        }
      }
    }
    const off = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
    const adj = new Int32Array(off[n]);
    {
      const fillA = off.slice(0, n);
      for (let e = 0; e < edges.length; e += 2) {
        adj[fillA[edges[e]]++] = edges[e + 1];
        adj[fillA[edges[e + 1]]++] = edges[e];
      }
    }
    const region = new Uint8Array(n);
    let front = [];
    for (let e = 0; e < edges.length; e += 2) {
      const a = edges[e], b = edges[e + 1];
      if (!free[a] || !free[b]) continue;
      // L1 change per mm (a joint's own transition is ~0.02/mm; catch any seam > 0.032/mm so folds stay silky smooth)
      const lim = 0.032 * Math.max(1, 1000 * Math.hypot(CP[a * 3] - CP[b * 3], CP[a * 3 + 1] - CP[b * 3 + 1], CP[a * 3 + 2] - CP[b * 3 + 2]));
      let d = 0;
      for (let c = 0; c < B && d <= lim; c++) d += Math.abs(W[a * B + c] - W[b * B + c]);
      if (d > lim) {
        if (!region[a]) { region[a] = 1; front.push(a); }
        if (!region[b]) { region[b] = 1; front.push(b); }
      }
    }
    const nSeeds = front.length;
    for (let r = 0; r < 10 && front.length; r++) {
      const next = [];
      for (const i of front) {
        for (let k = off[i]; k < off[i + 1]; k++) {
          const j = adj[k];
          if (!region[j] && free[j]) {
            region[j] = 1;
            next.push(j);
          }
        }
      }
      front = next;
    }
    const reps = [];
    for (let i = 0; i < n; i++) if (region[i] && rep[i] === i && off[i + 1] > off[i]) reps.push(i);
    const SMOOTH_ITERS = 30;
    // Jacobi smoothing of a C-channel field on the representatives R (neighbours outside R stay fixed);
    // duplicates of a smoothed representative copy it afterwards
    const smoothField = (F, C, R) => {
      const tmpF = new Float32Array(R.length * C);
      for (let it = 0; it < SMOOTH_ITERS; it++) {
        for (let q = 0; q < R.length; q++) {
          const i = R[q];
          const o = q * C;
          for (let c = 0; c < C; c++) tmpF[o + c] = 0;
          const k0 = off[i], k1 = off[i + 1];
          for (let k = k0; k < k1; k++) {
            const jo = adj[k] * C;
            for (let c = 0; c < C; c++) tmpF[o + c] += F[jo + c];
          }
          const inv = 0.5 / (k1 - k0);
          const io = i * C;
          for (let c = 0; c < C; c++) tmpF[o + c] = 0.5 * F[io + c] + inv * tmpF[o + c];
        }
        for (let q = 0; q < R.length; q++) {
          const io = R[q] * C;
          const o = q * C;
          for (let c = 0; c < C; c++) F[io + c] = tmpF[o + c];
        }
      }
      for (let i = 0; i < n; i++) {
        const r = rep[i];
        if (r !== i && region[r]) for (let c = 0; c < C; c++) F[i * C + c] = F[r * C + c];
      }
    };
    if (reps.length) {
      // only the bones present around the region take part
      const mark = new Uint8Array(B);
      for (const i of reps) {
        for (let k = off[i] - 1; k < off[i + 1]; k++) {
          const v = k < off[i] ? i : adj[k];
          for (let c = 0; c < B; c++) if (W[v * B + c] > 0) mark[c] = 1;
        }
      }
      const used = [];
      for (let c = 0; c < B; c++) if (mark[c]) used.push(c);
      const U = used.length;
      const Wu = new Float32Array(n * U);
      for (let i = 0; i < n; i++) for (let u = 0; u < U; u++) Wu[i * U + u] = W[i * B + used[u]];
      smoothField(Wu, U, reps);
      for (let i = 0; i < n; i++) {
        if (!region[rep[i]]) continue;
        for (let u = 0; u < U; u++) W[i * B + used[u]] = Wu[i * U + u];
      }
    }

    // 3c. overflow merges + soft cap to 4
    const outJ = new Uint16Array(n * 4);
    const outW = new Float32Array(n * 4);
    const map = new Map();
    for (let i = 0; i < n; i++) {
      if (keep[i]) continue;
      map.clear();
      for (let b = 0; b < B; b++) if (W[i * B + b] > 1e-7) map.set(b, W[i * B + b]);
      for (let pass = 0; pass < pairIdx.length && map.size > 4; pass++) {
        const press = smooth01(0, 0.04, kthLargest(map, 5));
        if (press <= 0) break;
        const [from, to] = pairIdx[pass];
        if (!map.has(from)) continue;
        const mv = map.get(from) * press;
        map.set(from, map.get(from) - mv);
        map.set(to, (map.get(to) || 0) + mv);
        if (map.get(from) < 1e-7) map.delete(from);
      }
      const list = softCapInfluences(map, 4);
      for (let c = 0; c < 4; c++) {
        outJ[i * 4 + c] = list[c] ? list[c][0] : 0;
        outW[i * 4 + c] = list[c] ? list[c][1] : 0;
      }
    }
    const tW = performance.now() - t0;

    // 4. morph targets (donor deltas, rest space), blended with the same kernel
    const morphs = [];
    const rpm = rg.morphAttributes.position || [];
    const rnm = rg.morphAttributes.normal || [];
    const relative = rg.morphTargetsRelative !== false;
    const rpos = rg.attributes.position.array;
    const rnrm = rg.attributes.normal ? rg.attributes.normal.array : null;
    const bindLin = new THREE.Matrix3().setFromMatrix4(refMesh.bindMatrix);
    const myInvLin = new THREE.Matrix3().setFromMatrix4(mesh.bindMatrix).invert();
    const L = myInvLin.clone().multiply(bindLin); // donor rest frame -> clothed rest frame (identity in practice)
    const Le = L.elements;
    const dict = refMesh.morphTargetDictionary || {};
    const names = [];
    for (const [nm, idx] of Object.entries(dict)) names[idx] = nm;
    const nz8 = new Uint8Array(rn);
    for (let m = 0; m < rpm.length; m++) {
      const src = rpm[m].array;
      const srcN = rnm[m] ? rnm[m].array : null;
      // donor deltas (relative) and their support
      const dP = new Float32Array(rn * 3);
      const dN = new Float32Array(rn * 3);
      for (let j = 0; j < rn * 3; j++) {
        dP[j] = relative ? src[j] : src[j] - rpos[j];
        if (srcN) dN[j] = relative || !rnrm ? srcN[j] : srcN[j] - rnrm[j];
      }
      for (let j = 0; j < rn; j++) {
        nz8[j] = Math.abs(dP[j * 3]) + Math.abs(dP[j * 3 + 1]) + Math.abs(dP[j * 3 + 2]) + Math.abs(dN[j * 3]) + Math.abs(dN[j * 3 + 1]) + Math.abs(dN[j * 3 + 2]) > 0 ? 1 : 0;
      }
      const pos = new Float32Array(n * 3);
      const nrm = new Float32Array(n * 3);
      let maxD = 0;
      for (let i = 0; i < n; i++) {
        const q0 = nbStart[i], q1 = nbStart[i + 1];
        let any = false;
        for (let q = q0; q < q1; q++) if (nz8[nbIdx[q]]) { any = true; break; }
        if (!any) continue;
        let ax = 0, ay = 0, az = 0, bx2 = 0, by2 = 0, bz2 = 0;
        for (let q = q0; q < q1; q++) {
          const j = nbIdx[q];
          if (!nz8[j]) continue;
          const a = nbW[q];
          ax += a * dP[j * 3]; ay += a * dP[j * 3 + 1]; az += a * dP[j * 3 + 2];
          bx2 += a * dN[j * 3]; by2 += a * dN[j * 3 + 1]; bz2 += a * dN[j * 3 + 2];
        }
        const px = Le[0] * ax + Le[3] * ay + Le[6] * az, py = Le[1] * ax + Le[4] * ay + Le[7] * az, pz = Le[2] * ax + Le[5] * ay + Le[8] * az;
        pos[i * 3] = px; pos[i * 3 + 1] = py; pos[i * 3 + 2] = pz;
        maxD = Math.max(maxD, Math.abs(px), Math.abs(py), Math.abs(pz));
        nrm[i * 3] = Le[0] * bx2 + Le[3] * by2 + Le[6] * bz2;
        nrm[i * 3 + 1] = Le[1] * bx2 + Le[4] * by2 + Le[7] * bz2;
        nrm[i * 3 + 2] = Le[2] * bx2 + Le[5] * by2 + Le[8] * bz2;
      }
      // same seam smoothing, on the part of the region this (local) morph reaches
      if (maxD > 0 && reps.length) {
        const R = reps.filter((i) => {
          for (let k = off[i] - 1; k < off[i + 1]; k++) {
            const v = k < off[i] ? i : adj[k];
            if (pos[v * 3] || pos[v * 3 + 1] || pos[v * 3 + 2]) return true;
          }
          return false;
        });
        if (R.length) {
          const PN = new Float32Array(n * 6);
          for (let i = 0; i < n; i++) {
            PN[i * 6] = pos[i * 3]; PN[i * 6 + 1] = pos[i * 3 + 1]; PN[i * 6 + 2] = pos[i * 3 + 2];
            PN[i * 6 + 3] = nrm[i * 3]; PN[i * 6 + 4] = nrm[i * 3 + 1]; PN[i * 6 + 5] = nrm[i * 3 + 2];
          }
          smoothField(PN, 6, R);
          for (let i = 0; i < n; i++) {
            if (!region[rep[i]]) continue;
            pos[i * 3] = PN[i * 6]; pos[i * 3 + 1] = PN[i * 6 + 1]; pos[i * 3 + 2] = PN[i * 6 + 2];
            nrm[i * 3] = PN[i * 6 + 3]; nrm[i * 3 + 1] = PN[i * 6 + 4]; nrm[i * 3 + 2] = PN[i * 6 + 5];
          }
        }
      }
      morphs.push({ name: names[m] || rpm[m].name || `morph_${m}`, pos, nrm, maxD });
    }
    const ms = performance.now() - t0;
    let nFree = 0;
    for (let i = 0; i < n; i++) nFree += free[i];
    console.info(`[rig transplant] ${n} verts, ${nFree} cloth, ${nSeeds} seam seeds -> ${reps.length} smoothed, ${morphs.length} morphs: ${ms.toFixed(0)} ms (neighbourhoods ${tKnn.toFixed(0)}, weights ${(tW - tKnn).toFixed(0)})`);
    return { n, keep, ji: outJ, wi: outW, morphs, d0: nnD0, free, ms, nSeeds, nSmoothed: reps.length };
  }

  async _fetchBuffer(modelKey) {
    const entry = MODEL_CATALOG[modelKey] || MODEL_CATALOG[DEFAULT_MODEL];
    if (this.bufferCache.has(entry.key)) {
      return this.bufferCache.get(entry.key);
    }
    const url = `./assets/models/${entry.file}`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${url}: ${resp.status}`);
    }
    const buf = await resp.arrayBuffer();
    this.bufferCache.set(entry.key, buf);
    return buf;
  }

  /**
   * v10.16 child models. The GLB holds the reference age; `_age_baby / _age_child / _age_young` are the
   * MakeHuman age basis shapes (normalized int16 x ageRig.deltaScale, metres, before the height scale) and
   * extras.ageRig.ages[n] the basis weights, WHO-median height scale, ground offset and the 59 bones' local
   * TRS for every integer age. Rewrites positions / normals / bone rest transforms / bone inverses so the
   * skin is identity at the new rest pose; everything after (weights, head rig, proportions) runs on it.
   */
  _applyChildAge(rootGroup, mesh, bones, restQuats, restPos, age) {
    const rig = mesh.userData && mesh.userData.ageRig;
    const g = mesh.geometry;
    const A = clampChildAge(age ?? CHILD_DEFAULT_AGE);
    const basis = rig ? rig.basis.map((k) => g.attributes[`_age_${k}`]) : [];
    const smp = rig && rig.ages[String(A)];
    if (!rig || !smp || basis.some((b) => !b)) return rig ? rig.refAge : null;
    if (A !== rig.refAge) {
      const P = g.attributes.position;
      const pos = P.array;
      const n = P.count;
      const dw = smp.w.map((w, k) => (w - rig.refW[k]) * rig.deltaScale);
      const s0 = rig.refScale;
      const o0 = rig.refOffY;
      const s1 = smp.scale;
      const o1 = smp.offY;
      const D = basis.map((b) => b.array);
      const norm = basis.map((b) => (b.normalized ? 1 / 32767 : 1));
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        for (let c = 0; c < 3; c++) {
          let raw = (pos[o + c] - (c === 1 ? o0 : 0)) / s0;
          for (let k = 0; k < D.length; k++) raw += dw[k] * D[k][o + c] * norm[k];
          pos[o + c] = raw * s1 + (c === 1 ? o1 : 0);
        }
      }
      P.needsUpdate = true;
      // smooth normals over welded positions (UV seams split vertices)
      const N = g.attributes.normal;
      if (N) {
        const key = new Map();
        const wid = new Int32Array(n);
        for (let i = 0; i < n; i++) {
          const o = i * 3;
          const k = `${Math.round(pos[o] * 1e5)},${Math.round(pos[o + 1] * 1e5)},${Math.round(pos[o + 2] * 1e5)}`;
          let id = key.get(k);
          if (id === undefined) { id = key.size; key.set(k, id); }
          wid[i] = id;
        }
        const acc = new Float64Array(key.size * 3);
        const idx = g.index ? g.index.array : null;
        const tri = idx ? idx.length / 3 : n / 3;
        for (let t = 0; t < tri; t++) {
          const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
          const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
          const e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
          const e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
          const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
          for (const v of [a, b, c]) {
            const w = wid[v] * 3;
            acc[w] += nx; acc[w + 1] += ny; acc[w + 2] += nz;
          }
        }
        const nrm = N.array;
        for (let i = 0; i < n; i++) {
          const w = wid[i] * 3;
          const l = Math.hypot(acc[w], acc[w + 1], acc[w + 2]) || 1;
          nrm[i * 3] = acc[w] / l; nrm[i * 3 + 1] = acc[w + 1] / l; nrm[i * 3 + 2] = acc[w + 2] / l;
        }
        N.needsUpdate = true;
      }
      g.boundingBox = null;
      g.boundingSphere = null;

      for (const [name, trs] of Object.entries(smp.bones)) {
        const b = bones[name];
        if (!b) continue;
        b.position.set(trs[0], trs[1], trs[2]);
        b.quaternion.set(trs[3], trs[4], trs[5], trs[6]).normalize();
        restQuats[name] = b.quaternion.clone();
        restPos[name] = b.position.clone();
      }
      rootGroup.updateMatrixWorld(true);
      const skel = mesh.skeleton;
      for (let i = 0; i < skel.bones.length; i++) {
        skel.boneInverses[i].copy(skel.bones[i].matrixWorld).invert();
      }
    }
    for (const k of rig.basis) g.deleteAttribute(`_age_${k}`);
    return A;
  }

  async _instantiateFigure(modelKey, id, { age = null } = {}) {
    const entry = MODEL_CATALOG[modelKey] || MODEL_CATALOG[DEFAULT_MODEL];
    const gender = entry.gender;
    const buffer = await this._fetchBuffer(entry.key);
    const gltf = await new Promise((resolve, reject) => {
      this.loader.parse(buffer.slice(0), './assets/models/', resolve, reject);
    });

    const rootGroup = new THREE.Group();
    rootGroup.name = `Figure_${id}_${entry.key}`;
    rootGroup.add(gltf.scene);

    let skinnedMesh = null;
    const bones = {};
    const restQuats = {};
    const restPos = {};

    gltf.scene.traverse((obj) => {
      if (obj.isSkinnedMesh) {
        skinnedMesh = obj;
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
      }
      if (obj.isBone) {
        bones[obj.name] = obj;
        restQuats[obj.name] = obj.quaternion.clone();
        restPos[obj.name] = obj.position.clone();
      }
    });

    if (!skinnedMesh) {
      throw new Error(`No SkinnedMesh found in ${entry.file}`);
    }
    // v10.16: bake the child's age into the rest pose before any rig processing (it all reads rest data)
    const childAge = entry.child ? this._applyChildAge(rootGroup, skinnedMesh, bones, restQuats, restPos, age) : null;

    const isClothed = !!entry.clothed;
    // v9.2: clothed GLBs take over the processed naked model's rig (bones, weights, helpers, correctives).
    // ?transplant=0 keeps the GLB's own offline rig (A/B comparison).
    let rigDonor = null;
    const noTransplant = typeof location !== 'undefined' && new URLSearchParams(location.search).get('transplant') === '0';
    if (isClothed && !noTransplant) {
      rigDonor = await this._getRigReference(gender === 'female' ? 'studio_female' : 'studio_male');
      this._transplantRig(rootGroup, skinnedMesh, bones, restQuats, restPos, rigDonor, entry.key);
    }
    const shoulderFixed = rigDonor ? !!rigDonor.shoulderFixed : !isClothed && entry.fixShoulderPivot ? this._fixShoulderPivot(skinnedMesh, bones) : false;
    const ankleFixed = !isClothed && entry.fixAnklePivot ? this._fixAnklePivot(skinnedMesh, bones) : false;
    if (shoulderFixed || ankleFixed) {
      for (const n of Object.keys(bones)) {
        restQuats[n] = bones[n].quaternion.clone();
        restPos[n] = bones[n].position.clone();
      }
    }
    if (!isClothed) {
      this._refineBodyWeights(skinnedMesh, bones, childAge ? `${entry.key}@${childAge}` : entry.key, shoulderFixed);
      if (shoulderFixed) this._addDeltoidTargets(skinnedMesh, bones);
      if (shoulderFixed) this._addTrapeziusTargets(skinnedMesh, bones);
    }
    const headHandleFix = rigDonor
      ? (rigDonor.handleOffsetFix && rigDonor.handleOffsetFix.head) || null
      : this._refineHeadRig(skinnedMesh, bones, !!entry.fixHeadPivot);
    if (bones.head) restPos.head = bones.head.position.clone();
    if (!rigDonor && (shoulderFixed || isClothed)) this._addShoulderHelpers(skinnedMesh, bones, restQuats);

    // Rest height from the base positions only. (geometry.computeBoundingBox() also adds every morph
    // target's extents, which inflated the height of morph-carrying models and shifted the shorts.)
    let restHeight = gender === 'female' ? 1.66 : 1.78;
    let crotchY = null;
    {
      const pos = skinnedMesh.geometry.attributes.position;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (Number.isFinite(minY) && maxY > minY) restHeight = maxY - minY;
      // Crotch = lowest point on the body midline between 30% and 60% of the height
      let cy = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (Math.abs(pos.getX(i)) < 0.012 && y > minY + 0.3 * restHeight && y < minY + 0.6 * restHeight && y < cy) cy = y;
      }
      if (Number.isFinite(cy)) crotchY = (cy - minY) / restHeight;
    }

    rootGroup.updateMatrixWorld(true);
    const restWorldQuats = {};
    const restWorldPos = {};
    for (const [name, bone] of Object.entries(bones)) {
      const wq = new THREE.Quaternion();
      const wp = new THREE.Vector3();
      bone.getWorldQuaternion(wq);
      bone.getWorldPosition(wp);
      restWorldQuats[name] = wq;
      restWorldPos[name] = wp;
    }

    // Measure rest arm/elbow angles (either from GLB mesh extras or computed from rest bones)
    const userMeta = skinnedMesh.userData || {};
    const elbowDeg = { l: 38, r: 38 };
    const armDownDeg = { l: 44, r: 44 };
    for (const s of ['l', 'r']) {
      if (!shoulderFixed && userMeta.restElbowDeg && typeof userMeta.restElbowDeg[s] === 'number') {
        elbowDeg[s] = userMeta.restElbowDeg[s];
      } else if (restWorldPos[`upperarm_${s}`] && restWorldPos[`lowerarm_${s}`] && restWorldPos[`hand_${s}`]) {
        const u = restWorldPos[`lowerarm_${s}`].clone().sub(restWorldPos[`upperarm_${s}`]).normalize();
        const v = restWorldPos[`hand_${s}`].clone().sub(restWorldPos[`lowerarm_${s}`]).normalize();
        elbowDeg[s] = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(u.dot(v), -1, 1)));
      }
      if (!shoulderFixed && userMeta.restArmDownDeg && typeof userMeta.restArmDownDeg[s] === 'number') {
        armDownDeg[s] = userMeta.restArmDownDeg[s];
      } else if (restWorldPos[`upperarm_${s}`] && restWorldPos[`lowerarm_${s}`]) {
        const u = restWorldPos[`lowerarm_${s}`].clone().sub(restWorldPos[`upperarm_${s}`]).normalize();
        armDownDeg[s] = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(-u.y, -1, 1)));
      }
    }
    const restPoseMeta = {
      elbowDeg,
      armDownDeg,
      elbowFlexKeyDeg: {
        l: Math.max(45, 135 - elbowDeg.l),
        r: Math.max(45, 135 - elbowDeg.r),
      },
    };

    // Bone-anchored garment proportions so athletic shorts & sports top fit every model anatomy
    const ryBone = (bname, fallback) =>
      restWorldPos[bname] ? restWorldPos[bname].y / Math.max(restHeight, 0.5) : fallback;
    const pelvisRy = ryBone('pelvis', 0.51);
    const thighRy = ryBone('thigh_l', 0.49);
    const kneeRy = ryBone('calf_l', 0.28);
    const neckRy = ryBone('neck_01', 0.83);
    const torsoSpan = Math.max(0.24, neckRy - pelvisRy);

    // Studio models: the rig's pelvis joint sits low (0.466H on the male), so a pelvis-relative waistband
    // ended ~7 cm above the crotch and exposed the glutes. Anchor the rise to the measured crotch instead
    // (trunk rise ~0.13H male / ~0.115H female, i.e. the band sits a hand-width under the navel).
    const waistY = entry.garmentAnchor === 'crotch' && crotchY
      ? THREE.MathUtils.clamp(crotchY + (entry.child ? 0.10 : gender === 'female' ? 0.115 : 0.13), entry.child ? 0.44 : 0.50, 0.60)
      : THREE.MathUtils.clamp(pelvisRy + 0.032, 0.485, 0.548);
    const legY = THREE.MathUtils.clamp(kneeRy + (thighRy - kneeRy) * 0.60, entry.child ? 0.30 : 0.370, 0.440);
    // Anchor sports top to pelvis->neck torso span so internal spine placement differences (e.g. MHR vs Studio) stay aligned to the bust
    // children: bigger head, shorter legs -> the neck sits lower (0.76-0.80 H) than the adult clamps allow
    const topBot = entry.child
      ? THREE.MathUtils.clamp(pelvisRy + torsoSpan * 0.525, 0.58, 0.70)
      : THREE.MathUtils.clamp(pelvisRy + torsoSpan * 0.525, 0.640, 0.715);
    const topTop = entry.child
      ? THREE.MathUtils.clamp(pelvisRy + torsoSpan * 0.835, 0.68, 0.79)
      : THREE.MathUtils.clamp(pelvisRy + torsoSpan * 0.835, 0.742, 0.805);

    let detailTex = null;
    if (entry.detailMap) {
      try {
        const [atlas, tex] = await Promise.all([this._loadDetailAtlas(), this._loadDetailTexture(entry.detailMap)]);
        this._remapUVsToAtlas(skinnedMesh, atlas);
        this._maskBackDetail(skinnedMesh, restWorldPos);
        detailTex = tex;
      } catch (err) {
        console.warn('Sculpt detail map unavailable, rendering without it:', err);
      }
    }

    // 1 where the skin lies inside a worn cloth garment (js/garments.js fills it per outfit): not drawn, so creases
    // that fold the skin outward (groin, hip flexors when seated) cannot show through the cloth
    skinnedMesh.geometry.setAttribute('garmentCover', new THREE.BufferAttribute(new Float32Array(skinnedMesh.geometry.attributes.position.count), 1));
    // v10.8: the painted shorts / top are laid out on the loaded proportions; bone-length changes rebake
    // `position`, so the garment pattern reads this untouched copy and stays on the same skin
    if (!isClothed) skinnedMesh.geometry.setAttribute('restPos0', skinnedMesh.geometry.attributes.position.clone());

    const spec = MATERIAL_MODES[this.materialMode];
    const clothColorMix = spec.vertexColors ? 1.0 : 0.25;
    const uniforms = {
      uShowGarment: { value: !isClothed && spec.vertexColors ? 1.0 : 0.0 },
      uClothColorMix: { value: clothColorMix },
      uIsFemale: { value: gender === 'female' ? 1.0 : 0.0 },
      uHeight: { value: restHeight },
      uWaistY: { value: waistY },
      uLegY: { value: legY },
      uTopBot: { value: topBot },
      uTopTop: { value: topTop },
      uGarmentColor: { value: new THREE.Color(0x434854) },
      uTrimColor: { value: new THREE.Color(0x252932) },
    };
    const mat = new THREE.MeshStandardMaterial({
      color: spec.color,
      vertexColors: true,
      roughness: spec.roughness,
      metalness: spec.metalness,
      wireframe: this.wireframe,
      envMapIntensity: this.studioScene.envIntensity ?? this.envIntensity,
    });
    if (detailTex) {
      mat.normalMap = detailTex;
      // Y is negated: Blender bakes +V-up tangent space, glTF UVs run V-down (verified on the
      // pec underline / navel under top light: positive Y renders grooves as ridges).
      mat.normalScale = new THREE.Vector2(this.detailStrength, -this.detailStrength);
    }
    mat.userData.studioUniforms = uniforms;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.uniforms.uCavityStrength = DETAIL_UNIFORMS.uCavityStrength;
      shader.uniforms.uToneSteps = STUDY_UNIFORMS.uToneSteps;
      shader.uniforms.uToneThreshold = STUDY_UNIFORMS.uToneThreshold;
      patchShaderForDQS(shader);
      if (isClothed) {
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nvarying float vClothKind;\nvarying float vCavityAO;\nvarying vec3 vClothRGB;'
          )
          .replace(
            '#include <color_vertex>',
            `#include <color_vertex>
            vClothKind = 0.0;
            vCavityAO = 1.0;
            vClothRGB = vec3(1.0);
            #ifdef USE_UV
              vClothKind = uv.x;
              vCavityAO = uv.y;
            #else
              vClothKind = uv.x;
              vCavityAO = uv.y;
            #endif
            #ifdef USE_COLOR
              vClothRGB = vColor.rgb;
              vColor = vec3(1.0);
            #endif`
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            varying float vClothKind;
            varying float vCavityAO;
            varying vec3 vClothRGB;
            uniform float uClothColorMix;
            uniform float uToneSteps;
            uniform float uToneThreshold;`
          )
          .replace('#include <opaque_fragment>', `${STUDY_FRAGMENT}\n#include <opaque_fragment>`)
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            diffuseColor.rgb *= mix(vec3(1.0), vec3(0.66, 0.74, 0.88), (1.0 - clamp(vCavityAO, 0.55, 1.0)) * 0.85);
            if (vClothKind >= 0.25) {
              float _clum = dot(vClothRGB, vec3(0.2126, 0.7152, 0.0722));
              vec3 _monoCloth = diffuseColor.rgb * (0.45 + 0.55 * clamp(_clum, 0.0, 1.0));
              diffuseColor.rgb = mix(_monoCloth, vClothRGB, uClothColorMix);
            }`
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
            if (vClothKind >= 0.25) {
              roughnessFactor = vClothKind < 0.44 ? 0.28 : (vClothKind < 0.70 ? 0.50 : 0.90);
            }`
          );
        return;
      }
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vRestPos;\nvarying float vTorsoMask;\nvarying float vCavityAO;\nvarying float vDetailKeep;\nattribute float garmentCover;\nvarying float vGarmentCover;\nattribute vec3 restPos0;'
        )
        .replace(
          '#include <color_vertex>',
          '#include <color_vertex>\nvGarmentCover = garmentCover;\nvRestPos = restPos0;\nvTorsoMask = 1.0;\nvCavityAO = 1.0;\nvDetailKeep = 1.0;\n#ifdef USE_COLOR\n  vTorsoMask = vColor.r;\n  vCavityAO = vColor.g;\n  vDetailKeep = vColor.b;\n  vColor = vec3(1.0);\n#endif'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRestPos;
          varying float vTorsoMask;
          varying float vCavityAO;
          varying float vDetailKeep;
          varying float vGarmentCover;
          uniform float uShowGarment;
          uniform float uIsFemale;
          uniform float uHeight;
          uniform float uWaistY;
          uniform float uLegY;
          uniform float uTopBot;
          uniform float uTopTop;
          uniform vec3 uGarmentColor;
          uniform vec3 uTrimColor;
          uniform float uCavityStrength;
          uniform float uToneSteps;
          uniform float uToneThreshold;`
        )
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n  if (vGarmentCover > 0.5) discard;')
        .replace('#include <opaque_fragment>', `${STUDY_FRAGMENT}\n#include <opaque_fragment>`)
        // Detail map packs only normal X/Y (B holds the cavity mask): rebuild Z here
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
            mapN.z = sqrt( max( 1.0 - dot( mapN.xy, mapN.xy ), 0.0 ) );
            mapN.xy *= normalScale * vDetailKeep;
            mapN.z = sqrt( max( 1.0 - dot( mapN.xy, mapN.xy ), 0.0 ) );
            normal = normalize( tbn * mapN );
          #endif`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.66, 0.74, 0.88), (1.0 - clamp(vCavityAO, 0.6, 1.0)) * 0.85);
          #ifdef USE_NORMALMAP
          {
            // Sculpted grooves (pushed in relative to the exported surface) read as cool, darker
            // cavity lines - the "pencil crease" between muscle groups that lighting alone misses.
            float _cav = texture2D( normalMap, vNormalMapUv ).b;
            float _groove = smoothstep( 0.12, 0.9, clamp( ( 0.5 - _cav ) * 2.0, 0.0, 1.0 ) );
            float _ridge = smoothstep( 0.3, 1.0, clamp( ( _cav - 0.5 ) * 2.0, 0.0, 1.0 ) );
            diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.58, 0.65, 0.80 ), _groove * 0.6 * uCavityStrength * vDetailKeep * vDetailKeep );
            diffuseColor.rgb *= 1.0 + _ridge * 0.05 * uCavityStrength * vDetailKeep;
          }
          #endif
          float _garmentMask = 0.0;
          if (uShowGarment > 0.5 && vTorsoMask > 0.15) {
            float torsoFeather = smoothstep(0.25, 0.75, vTorsoMask);
            float ry = vRestPos.y / max(uHeight, 0.5);
            float ax = abs(vRestPos.x);
            float waistY = uWaistY - 0.012 * cos(clamp(ax / 0.16, 0.0, 1.0) * 1.5708) * step(0.0, vRestPos.z);
            float legY = uLegY + 0.014 * smoothstep(0.0, 0.14, ax);
            float inShorts = smoothstep(legY - 0.004, legY + 0.004, ry) * (1.0 - smoothstep(waistY - 0.004, waistY + 0.004, ry)) * (1.0 - smoothstep(0.21, 0.23, ax));
            float inShortsTrim = max(
              smoothstep(waistY - 0.014, waistY - 0.010, ry) * (1.0 - smoothstep(waistY - 0.002, waistY + 0.002, ry)),
              smoothstep(legY - 0.002, legY + 0.002, ry) * (1.0 - smoothstep(legY + 0.007, legY + 0.011, ry))
            ) * inShorts;

            float inTop = 0.0;
            float inTopTrim = 0.0;
            if (uIsFemale > 0.5) {
              float topBot = uTopBot;
              float topTop = uTopTop - 0.024 * (1.0 - smoothstep(0.02, 0.11, ax)) * smoothstep(-0.02, 0.08, vRestPos.z);
              inTop = smoothstep(topBot - 0.004, topBot + 0.004, ry) * (1.0 - smoothstep(topTop - 0.004, topTop + 0.004, ry)) * (1.0 - smoothstep(0.160, 0.180, ax));
              inTopTrim = smoothstep(topBot - 0.002, topBot + 0.002, ry) * (1.0 - smoothstep(topBot + 0.008, topBot + 0.012, ry)) * inTop;
            }

            _garmentMask = clamp(max(inShorts, inTop) * torsoFeather, 0.0, 1.0);
            float trimMask = clamp(max(inShortsTrim, inTopTrim), 0.0, 1.0);
            vec3 gCol = mix(uGarmentColor, uTrimColor, trimMask);
            diffuseColor.rgb = mix(diffuseColor.rgb, gCol, _garmentMask);
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.90, _garmentMask);`
        );
    };
    skinnedMesh.material = mat;
    // Shadow pass must deform with the same DQS skinning, or the cast shadow would not match the body
    const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depthMat.onBeforeCompile = (shader) => patchShaderForDQS(shader);
    skinnedMesh.customDepthMaterial = depthMat;

    // Contour outline: back-face hull pushed out along the (DQS-skinned) normal. It shares geometry,
    // skeleton and the morph-influence array, so poses and correctives deform it identically.
    const outlineMat = new THREE.MeshBasicMaterial({ color: 0x141a26, side: THREE.BackSide });
    outlineMat.onBeforeCompile = (shader) => {
      shader.uniforms.uOutlineWidth = OUTLINE_UNIFORMS.uOutlineWidth;
      patchShaderForDQS(shader);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uOutlineWidth;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          {
            vec3 nView = normalize( transformedNormal );
            #ifdef FLIP_SIDED
              nView = -nView; // BackSide flips transformedNormal; we need the true outward normal
            #endif
            float camDist = isPerspectiveMatrix( projectionMatrix ) ? max( -mvPosition.z, 0.1 ) : 3.0;
            mvPosition.xyz += nView * uOutlineWidth * camDist;
            // push the hull back along the view ray: it then only shows past the silhouette and no
            // longer pokes through concave creases (lips, nostrils, ears)
            vec3 viewDir = isPerspectiveMatrix( projectionMatrix ) ? normalize( mvPosition.xyz ) : vec3( 0.0, 0.0, -1.0 );
            mvPosition.xyz += viewDir * uOutlineWidth * camDist * 2.0;
            gl_Position = projectionMatrix * mvPosition;
          }`
        );
    };
    const outline = new THREE.SkinnedMesh(skinnedMesh.geometry, outlineMat);
    outline.name = 'ContourOutline';
    outline.bind(skinnedMesh.skeleton, skinnedMesh.bindMatrix);
    outline.morphTargetInfluences = skinnedMesh.morphTargetInfluences;
    outline.morphTargetDictionary = skinnedMesh.morphTargetDictionary;
    outline.frustumCulled = false;
    outline.castShadow = false;
    outline.receiveShadow = false;
    outline.visible = this.outlineVisible;
    outline.raycast = () => {};
    skinnedMesh.add(outline);

    const figure = {
      id,
      modelKey: entry.key,
      baseModelKey: entry.hidden ? (gender === 'female' ? 'studio_female' : 'studio_male') : entry.key,
      outfitKey: isClothed ? inferOutfitFromModelKey(entry.key) : 'none',
      clothed: isClothed,
      visible: true,
      gender,
      shoulderFixed,
      rootGroup,
      skinnedMesh,
      outline,
      handleOffsetFix: headHandleFix ? { head: headHandleFix } : {},
      material: mat,
      bones,
      restQuats,
      restPos,
      restWorldQuats,
      restPoseMeta,
      headScale: 1.0,
      scale: 1.0,
      muscleTension: 1.0,
      isChild: !!entry.child,
      age: childAge,
    };
    if (rigDonor) {
      // correctives came with the transplanted rig; only their driving metadata is per figure
      if (rigDonor.overheadMeta) figure.overheadMeta = JSON.parse(JSON.stringify(rigDonor.overheadMeta));
      this.updateTwistBones(figure);
    } else if (shoulderFixed && !isClothed) {
      this._rebuildElbowCorrectives(figure);
      this._addOverheadCorrectives(figure);
    }
    if (entry.hasSkirt) {
      attachSkirtHelpers(figure);
    }
    this._syncPaintedGarment(figure);
    return figure;
  }

  async spawnPrimary(modelKey = DEFAULT_MODEL, { age = null } = {}) {
    const id = `fig-${this._nextId++}`;
    const fig = await this._instantiateFigure(modelKey, id, { age });
    if (this.outfitKey !== 'none' && !MODEL_CATALOG[fig.modelKey]?.clothed) {
      const target = resolveClothedModelKey(fig, this.outfitKey);
      if (target !== fig.modelKey) {
        const clothedFig = await this._instantiateFigure(target, id);
        clothedFig.baseModelKey = fig.baseModelKey;
        clothedFig.outfitKey = resolveOutfit(clothedFig, this.outfitKey);
        disposeFigureOutfits(fig);
        fig.material.dispose();
        if (fig.outline && fig.outline.material) fig.outline.material.dispose();
        if (fig.morphProxy) fig.morphProxy.dispose();
        this.figures.push(clothedFig);
        this.scene.add(clothedFig.rootGroup);
        this.activeFigureId = id;
        return clothedFig;
      }
    }
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.activeFigureId = id;
    return fig;
  }

  /** v10.17: run prewarmNextFigure once the app is idle (debounced; off until main.js enables it). */
  schedulePrewarm(delayMs = 1200) {
    if (!this.prewarmEnabled) return;
    clearTimeout(this._prewarmTimer);
    this._prewarmTimer = setTimeout(() => {
      const go = () => this.prewarmNextFigure();
      if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 4000 });
      else go();
    }, delayMs);
  }

  /** Model / age the "添加人偶" button would add next (alternates gender within the primary's family). */
  _nextAddSpec() {
    const primary = this.figures[0];
    const primaryBase = primary ? (primary.baseModelKey || primary.modelKey) : DEFAULT_MODEL;
    const fam = MODEL_CATALOG[primaryBase] ? MODEL_CATALOG[primaryBase].family : 'studio';
    const oppGender = primary && primary.gender === 'female' ? 'male' : 'female';
    const modelKey = this.figures.length % 2 === 1 ? modelKeyFor(oppGender, fam) : primaryBase;
    return { modelKey, age: primary && primary.isChild ? primary.age : null };
  }

  /**
   * v10.17: the first "添加人偶" used to stall for 1–3 s: it downloaded the other gender's GLB and ran its
   * one-off rig processing (weight refinement, elbow / overhead corrective bakes) on the click. Those
   * results are cached per model, so build the figure the next add would create once, off screen,
   * and throw it away: the real add then only clones cached data. Called in idle time.
   */
  prewarmNextFigure() {
    if (this._prewarmP || !this.figures.length) return this._prewarmP || Promise.resolve(false);
    const { modelKey, age } = this._nextAddSpec();
    const entry = MODEL_CATALOG[modelKey];
    const key = entry ? entry.key : modelKey;
    const tag = `${key}@${age ?? ''}@${this.outfitKey}`;
    this._prewarmed = this._prewarmed || new Set();
    if (this._prewarmed.has(tag)) return Promise.resolve(false);
    const drop = (fig) => {
      if (!fig) return;
      disposeFigureOutfits(fig);
      fig.material.dispose();
      if (fig.outline && fig.outline.material) fig.outline.material.dispose();
      if (fig.morphProxy) fig.morphProxy.dispose();
    };
    const run = async () => {
      const t0 = performance.now();
      const fig = await this._instantiateFigure(key, '__prewarm', { age });
      if (this.outfitKey !== 'none' && !MODEL_CATALOG[fig.modelKey]?.clothed) {
        const target = resolveClothedModelKey(fig, this.outfitKey);
        if (target !== fig.modelKey) drop(await this._instantiateFigure(target, '__prewarm'));
      }
      drop(fig);
      this._prewarmed.add(tag);
      console.info(`[prewarm] ${tag} ready in ${(performance.now() - t0).toFixed(0)} ms`);
      return true;
    };
    this._prewarmP = run()
      .catch((err) => { console.warn('[prewarm] failed', err); return false; })
      .finally(() => { this._prewarmP = null; });
    return this._prewarmP;
  }

  async addFigure(modelKey = null, { id: forcedId = null, age = null } = {}) {
    // v10.14: no figure cap (was 4); memory / frame cost grow with each figure, see PLAN.md 55
    const primary = this.figures[0];
    if (!modelKey) {
      const next = this._nextAddSpec();
      modelKey = next.modelKey;
      if (age == null) age = next.age;
    }
    // v10.17: a prewarm still running fills the same caches this add needs; let it finish first
    if (this._prewarmP) await this._prewarmP;
    if (this.figures.length === 1 && primary && Math.abs(primary.rootGroup.position.x) < 0.05) {
      primary.rootGroup.position.x = -0.45;
    }
    const slots = [
      [0, 0, 0],
      [0.45, 0, 0],
      [-0.85, 0, -0.35],
      [0.85, 0, -0.35],
    ];
    const slot = slots[this.figures.length] || this._freeSlot();
    // undo / redo recreates figures under their saved id, so props held in their hands find them again
    const forcedNum = forcedId && !this.getFigure(forcedId) ? /^fig-(\d+)$/.exec(forcedId) : null;
    const id = forcedNum ? forcedId : `fig-${this._nextId++}`;
    if (forcedNum) this._nextId = Math.max(this._nextId, Number(forcedNum[1]) + 1);
    let fig = await this._instantiateFigure(modelKey, id, { age });
    if (this.outfitKey !== 'none' && !MODEL_CATALOG[fig.modelKey]?.clothed) {
      const target = resolveClothedModelKey(fig, this.outfitKey);
      if (target !== fig.modelKey) {
        const clothedFig = await this._instantiateFigure(target, id);
        clothedFig.baseModelKey = fig.baseModelKey;
        clothedFig.outfitKey = resolveOutfit(clothedFig, this.outfitKey);
        disposeFigureOutfits(fig);
        fig.material.dispose();
        if (fig.outline && fig.outline.material) fig.outline.material.dispose();
        if (fig.morphProxy) fig.morphProxy.dispose();
        fig = clothedFig;
      }
    }
    fig.rootGroup.position.set(slot[0], slot[1], slot[2]);
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.activeFigureId = id;
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
    this.schedulePrewarm();
    return fig;
  }

  /**
   * Duplicate a figure with everything that belongs to it: model / outfit, pose (all bone rotations and
   * the pelvis offset), facing, height scale, head scale, muscle tension. The copy is placed beside the
   * source (to its right, else left / further out / behind) where no other figure stands.
   */
  async duplicateFigure(id = null) {
    const src = this.getFigure(id || this.activeFigureId);
    if (!src) return null;
    const pose = this.exportFigurePose(src);
    pose.visible = true;
    const newId = `fig-${this._nextId++}`;
    const fig = await this._instantiateFigure(src.modelKey, newId, { age: src.age });
    fig.baseModelKey = src.baseModelKey;
    fig.outfitKey = src.outfitKey;
    this._syncPaintedGarment(fig);
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.applyFigurePose(fig, pose);

    // where does each figure actually stand (pelvis, not root: the pelvis may have been dragged)
    const standXZ = (f) => {
      const p = new THREE.Vector3();
      (f.bones.pelvis || f.rootGroup).getWorldPosition(p);
      return p;
    };
    const srcPos = standXZ(src);
    const others = this.figures.filter((f) => f !== fig).map(standXZ);
    const yaw = src.rootGroup.rotation.y;
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const back = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const gap = 0.6 * Math.max(0.6, src.scale || 1);
    const candidates = [
      right.clone().multiplyScalar(gap),
      right.clone().multiplyScalar(-gap),
      right.clone().multiplyScalar(2 * gap),
      right.clone().multiplyScalar(-2 * gap),
      back.clone().multiplyScalar(gap),
      right.clone().multiplyScalar(gap).addScaledVector(back, gap),
    ];
    const clearance = 0.45 * Math.max(0.6, src.scale || 1);
    let shift = candidates[0];
    for (const c of candidates) {
      const at = srcPos.clone().add(c);
      if (others.every((o) => Math.hypot(o.x - at.x, o.z - at.z) > clearance)) {
        shift = c;
        break;
      }
    }
    fig.rootGroup.position.add(shift);
    fig.rootGroup.updateMatrixWorld(true);
    this.updateDynamicMuscles(fig);
    this.activeFigureId = newId;
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
    if (this.onFigureDuplicated) this.onFigureDuplicated(src, fig); // v10.15: the painter copies the strokes
    return fig;
  }

  /**
   * Floor spot for the 5th and later figure: rows behind the first four (0.85 m apart, centre first, then
   * alternating sides), the first spot with no figure's pelvis within 0.5 m.
   */
  _freeSlot() {
    const taken = this.figures.map((f) => {
      const p = new THREE.Vector3();
      (f.bones.pelvis || f.rootGroup).getWorldPosition(p);
      return p;
    });
    const xs = [0, 0.85, -0.85, 1.7, -1.7, 2.55, -2.55];
    for (let row = 1; row < 50; row++) {
      const z = -0.35 - row * 0.85;
      for (const x of xs) {
        if (taken.every((p) => Math.hypot(p.x - x, p.z - z) > 0.5)) return [x, 0, z];
      }
    }
    return [0, 0, -0.35 - 50 * 0.85];
  }

  async addSecondFigure(modelKey = null) {
    if (this.figures.length >= 2) {
      return this.figures[1];
    }
    return this.addFigure(modelKey);
  }

  removeFigure(id = null) {
    if (this.figures.length <= 1) return false;
    const targetId = id || this.activeFigureId;
    const idx = this.figures.findIndex((f) => f.id === targetId);
    if (idx < 0) return false;
    const [fig] = this.figures.splice(idx, 1);
    this.scene.remove(fig.rootGroup);
    disposeFigureOutfits(fig);
    fig.material.dispose();
    if (fig.outline && fig.outline.material) fig.outline.material.dispose();
    if (fig.morphProxy) fig.morphProxy.dispose();
    if (this.activeFigureId === targetId) {
      this.activeFigureId = this.figures[0].id;
    }
    if (this.figures.length === 1 && Math.abs(Math.abs(this.figures[0].rootGroup.position.x) - 0.45) < 0.02) {
      this.figures[0].rootGroup.position.x = 0;
    }
    this.updateSelectionHighlight(null);
    this.schedulePrewarm();
    return true;
  }

  removeExtraFigures() {
    if (this.figures.length <= 1) return false;
    while (this.figures.length > 1) {
      const fig = this.figures.pop();
      this.scene.remove(fig.rootGroup);
      disposeFigureOutfits(fig);
      fig.material.dispose();
      if (fig.outline && fig.outline.material) fig.outline.material.dispose();
      if (fig.morphProxy) fig.morphProxy.dispose();
    }
    this.figures[0].rootGroup.position.x = 0;
    this.activeFigureId = this.figures[0].id;
    this.updateSelectionHighlight(null);
    return true;
  }

  getActiveFigure() {
    return this.figures.find((f) => f.id === this.activeFigureId) || this.figures[0] || null;
  }

  setActiveFigure(id) {
    if (this.figures.some((f) => f.id === id)) {
      this.activeFigureId = id;
    }
  }

  getFigure(id) {
    return this.figures.find((f) => f.id === id) || null;
  }

  setFigureVisible(figOrId, visible) {
    const fig = typeof figOrId === 'string' ? this.getFigure(figOrId) : figOrId;
    if (!fig) return false;
    fig.visible = !!visible;
    fig.rootGroup.visible = fig.visible;
    return fig.visible;
  }

  toggleFigureVisible(figOrId) {
    const fig = typeof figOrId === 'string' ? this.getFigure(figOrId) : figOrId;
    if (!fig) return false;
    return this.setFigureVisible(fig, fig.visible === false);
  }

  _safeBaseModelKey(fig, fallbackKey = null) {
    const cand = fallbackKey || fig.baseModelKey || fig.modelKey;
    const entry = MODEL_CATALOG[cand];
    if (entry && !entry.clothed && entry.gender === fig.gender) return cand;
    return fig.gender === 'female' ? 'studio_female' : 'studio_male';
  }

  async _swapFigureModel(cur, targetModelKey, { baseModelKey = null, outfitKey = null, age = null } = {}) {
    const idx = this.figures.indexOf(cur);
    if (idx < 0) return cur;
    // a child keeps its age across boy <-> girl and undo / redo; `age` asks for another one
    const nextAge = MODEL_CATALOG[targetModelKey]?.child ? clampChildAge(age ?? cur.age ?? CHILD_DEFAULT_AGE) : null;
    if (cur.modelKey === targetModelKey && (nextAge === null || nextAge === cur.age)) {
      if (baseModelKey) cur.baseModelKey = baseModelKey;
      if (outfitKey !== null) cur.outfitKey = outfitKey;
      return cur;
    }

    const savedPose = this.exportFigurePose(cur);
    const wasVisible = cur.visible !== false;
    const nextFig = await this._instantiateFigure(targetModelKey, cur.id, { age: nextAge });
    if (baseModelKey) nextFig.baseModelKey = baseModelKey;
    if (outfitKey !== null) nextFig.outfitKey = outfitKey;
    nextFig.visible = wasVisible;
    nextFig.rootGroup.visible = wasVisible;
    nextFig.rootGroup.position.copy(cur.rootGroup.position);
    nextFig.rootGroup.rotation.copy(cur.rootGroup.rotation);

    // Compensate for rest-pose arm/elbow differences across model families so world pose is preserved
    if (savedPose && savedPose.deltas && cur.restPoseMeta && nextFig.restPoseMeta) {
      for (const s of ['l', 'r']) {
        const sign = s === 'l' ? 1 : -1;
        const elbName = `lowerarm_${s}`;
        if (savedPose.deltas[elbName]) {
          const d = savedPose.deltas[elbName];
          const st = decomposeSwingTwistY(new THREE.Quaternion(d[0], d[1], d[2], d[3]).normalize());
          const adjTx = st.tx + ((cur.restPoseMeta.elbowDeg[s] || 0) - (nextFig.restPoseMeta.elbowDeg[s] || 0));
          const nq = composeSwingTwistY(adjTx, st.ty, st.tz);
          savedPose.deltas[elbName] = [nq.x, nq.y, nq.z, nq.w];
        }
        const shName = `upperarm_${s}`;
        if (savedPose.deltas[shName]) {
          const d = savedPose.deltas[shName];
          const st = decomposeSwingTwistY(new THREE.Quaternion(d[0], d[1], d[2], d[3]).normalize());
          const adjTz = st.tz + sign * ((nextFig.restPoseMeta.armDownDeg[s] || 44) - (cur.restPoseMeta.armDownDeg[s] || 44));
          const nq = composeSwingTwistY(st.tx, st.ty, adjTz);
          savedPose.deltas[shName] = [nq.x, nq.y, nq.z, nq.w];
        }
      }
    }

    this.scene.remove(cur.rootGroup);
    disposeFigureOutfits(cur);
    cur.material.dispose();
    if (cur.outline && cur.outline.material) cur.outline.material.dispose();
    if (cur.morphProxy) cur.morphProxy.dispose();

    this.figures[idx] = nextFig;
    this.scene.add(nextFig.rootGroup);
    this.applyFigurePose(nextFig, savedPose, { ignoreRoot: true, contacts: true });
    this.snapFeetToGround(nextFig);
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
    return nextFig;
  }

  async switchActiveModel(newModelKey, { keepOutfit = false, age = null } = {}) {
    const cur = this.getActiveFigure();
    const baseKey = MODEL_CATALOG[newModelKey] ? newModelKey : DEFAULT_MODEL;
    if (!cur) return cur;
    const baseEntry = MODEL_CATALOG[baseKey];
    const tmpFig = { gender: baseEntry.gender, baseModelKey: baseKey };
    const wantClothed = !baseEntry.clothed && keepOutfit && this.outfitKey !== 'none';
    const targetKey = wantClothed
      ? resolveClothedModelKey(tmpFig, this.outfitKey)
      : baseKey;
    const nextBaseKey = baseEntry.clothed
      ? this._safeBaseModelKey({ gender: baseEntry.gender, baseModelKey: cur.baseModelKey, modelKey: baseKey })
      : baseKey;
    const nextOutfitKey = baseEntry.clothed
      ? inferOutfitFromModelKey(baseKey)
      : wantClothed
        ? resolveOutfit(tmpFig, this.outfitKey)
        : 'none';
    const swapped = await this._swapFigureModel(cur, targetKey, {
      baseModelKey: nextBaseKey,
      outfitKey: baseEntry.child ? 'none' : nextOutfitKey,
      age,
    });
    if (baseEntry.child) this._syncPaintedGarment(swapped);
    if (!keepOutfit && !baseEntry.clothed) {
      if (this.figures.every((f) => !f.clothed)) {
        this.outfitKey = 'none';
      }
    }
    this.schedulePrewarm();
    return swapped;
  }

  /** v10.16: a child's age is baked into its rest pose, so changing it rebuilds the figure (pose kept). */
  async setFigureAge(fig, age) {
    if (!fig || !fig.isChild) return fig;
    const a = clampChildAge(age);
    if (a === fig.age) return fig;
    const next = await this._swapFigureModel(fig, fig.modelKey, { age: a });
    this._syncPaintedGarment(next);
    this.schedulePrewarm();
    return next;
  }

  async switchActiveGender(newGender) {
    const cur = this.getActiveFigure();
    const curBase = cur ? this._safeBaseModelKey(cur) : DEFAULT_MODEL;
    const family = MODEL_CATALOG[curBase] ? MODEL_CATALOG[curBase].family : 'studio';
    const targetKey = modelKeyFor(newGender, family);
    return this.switchActiveModel(targetKey, { keepOutfit: true });
  }

  setMaterialMode(modeKey) {
    const spec = MATERIAL_MODES[modeKey];
    if (!spec) return;
    this.materialMode = modeKey;
    for (const fig of this.figures) {
      fig.material.color.setHex(spec.color);
      fig.material.roughness = spec.roughness;
      fig.material.metalness = spec.metalness;
      this._syncPaintedGarment(fig);
      fig.material.needsUpdate = true;
    }
  }

  /** Dress every figure in an outfit by swapping to dedicated clothed GLBs ('none' = undressed). */
  async setOutfit(outfitKey) {
    const reqId = (this._outfitReqId = (this._outfitReqId || 0) + 1);
    this.outfitKey = OUTFITS[outfitKey] || ['dress', 'tank_shorts'].includes(outfitKey) ? outfitKey : 'none';
    const canonical = resolveOutfit({ gender: 'male' }, this.outfitKey) === 'none' ? 'none' : this.outfitKey;
    this.outfitKey = canonical === 'none' ? 'none' : (OUTFITS[outfitKey] ? outfitKey : resolveOutfit({ gender: 'female' }, outfitKey));
    for (let i = 0; i < this.figures.length; i++) {
      if (this._outfitReqId !== reqId) return;
      const fig = this.figures[i];
      if (fig.isChild) {
        // no outfits are modelled for children: they keep the painted shorts / top
        fig.outfitKey = 'none';
        this._syncPaintedGarment(fig);
        continue;
      }
      const safeBase = this._safeBaseModelKey(fig);
      fig.baseModelKey = safeBase;
      const targetKey = resolveClothedModelKey(fig, this.outfitKey);
      const nextKey = resolveOutfit(fig, this.outfitKey);
      if (fig.modelKey !== targetKey) {
        await this._swapFigureModel(fig, targetKey, {
          baseModelKey: safeBase,
          outfitKey: nextKey,
        });
      } else {
        fig.outfitKey = nextKey;
        this._syncPaintedGarment(fig);
      }
    }
    this.schedulePrewarm();
  }

  /** Painted shorts/top apply to naked figures; clothed figures modulate cloth color mix per material mode. */
  _syncPaintedGarment(fig) {
    const u = fig.material && fig.material.userData.studioUniforms;
    if (!u) return;
    const painted = MATERIAL_MODES[this.materialMode].vertexColors;
    if (u.uClothColorMix) u.uClothColorMix.value = painted ? 1.0 : 0.25;
    u.uShowGarment.value = !fig.clothed && painted && (fig.outfitKey || 'none') === 'none' ? 1.0 : 0.0;
  }

  /** Sculpt detail: 0 = level-1 mesh only, 1 = full baked multires detail, up to 2 = exaggerated. */
  setDetailStrength(v) {
    this.detailStrength = Math.max(0, Math.min(2, v));
    DETAIL_UNIFORMS.uCavityStrength.value = Math.min(1.5, this.detailStrength);
    for (const fig of this.figures) {
      if (fig.material.normalMap) fig.material.normalScale.set(this.detailStrength, -this.detailStrength);
    }
  }

  /** Drawing study shading: 0 normal, 2 two-value, 3 three-value, -1 silhouette. */
  setStudyMode(steps) {
    STUDY_UNIFORMS.uToneSteps.value = steps;
  }

  setStudyThreshold(v) {
    STUDY_UNIFORMS.uToneThreshold.value = v;
  }

  setOutlineVisible(visible) {
    this.outlineVisible = !!visible;
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
  }

  setOutlineWidth(w) {
    this.userOutlineWidth = w;
    if (this.outlineVisible) {
      OUTLINE_UNIFORMS.uOutlineWidth.value = w;
    }
  }

  setSelectionHighlightSuppressed(suppressed) {
    this._suppressSelectionOutline = !!suppressed;
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
  }

  updateSelectionHighlight(wholeFigureSelectedId = null) {
    this.wholeSelectedFigureId = wholeFigureSelectedId;
    if (this.outlineVisible) {
      OUTLINE_UNIFORMS.uOutlineWidth.value = this.userOutlineWidth;
      for (const fig of this.figures) {
        if (!fig.outline) continue;
        fig.outline.material.color.setHex(0x141a26);
        fig.outline.visible = true;
      }
      return;
    }
    // v10.18: an id, or a Set / array of ids (multi-selection)
    const selSet = wholeFigureSelectedId instanceof Set ? wholeFigureSelectedId : Array.isArray(wholeFigureSelectedId) ? new Set(wholeFigureSelectedId) : null;
    const isSel = (id) => (selSet ? selSet.has(id) : id === wholeFigureSelectedId);
    const showSel = !this._suppressSelectionOutline && (selSet ? selSet.size > 0 : !!wholeFigureSelectedId);
    if (showSel) {
      OUTLINE_UNIFORMS.uOutlineWidth.value = 0.0018;
    }
    for (const fig of this.figures) {
      if (!fig.outline) continue;
      if (showSel && isSel(fig.id)) {
        fig.outline.material.color.setHex(0xf59b23);
        fig.outline.visible = true;
      } else {
        fig.outline.visible = false;
      }
    }
  }

  /** Image-based fill light strength on every figure (driven by the lighting panel). */
  setEnvIntensity(v) {
    this.envIntensity = v;
    for (const fig of this.figures) fig.material.envMapIntensity = v;
  }

  /** 0 = classic linear blend skinning, 1 = volume-preserving dual quaternion skinning. */
  setSkinningBlend(v) {
    SKINNING_UNIFORMS.uDQSBlend.value = Math.max(0, Math.min(1, v));
  }

  setWireframe(enabled) {
    this.wireframe = enabled;
    for (const fig of this.figures) {
      fig.material.wireframe = enabled;
    }
  }

  setFigureScale(fig, scale) {
    if (!fig) return;
    fig.scale = scale;
    fig.rootGroup.scale.setScalar(scale);
    fig.rootGroup.updateMatrixWorld(true);
  }

  setFigureRotationY(fig, deg) {
    if (!fig) return;
    fig.rootGroup.rotation.y = THREE.MathUtils.degToRad(deg);
    fig.rootGroup.updateMatrixWorld(true);
  }

  setHeadScale(fig, headScale) {
    if (!fig || !fig.bones.head) return;
    fig.headScale = headScale;
    fig.bones.head.scale.setScalar(headScale);
    fig.rootGroup.updateMatrixWorld(true);
  }

  /**
   * v10.8 bone lengths. Rebakes the rest (bind) pose instead of scaling bones, so skinning stays exactly
   * what it was: every segment is stretched along its own rest axis (vertices of that segment by their
   * position along it, everything below it rigidly), bone rest positions move by the same field and the
   * bone inverses are rebuilt so the skin matrices are identity at rest again. Weights, correctives,
   * joint limits and the DQS path are untouched. Always recomputed from the pristine copy (no drift).
   */
  setFigureProportions(fig, props) {
    if (!fig || !fig.skinnedMesh) return false;
    const next = normalizeProportions(props);
    const cur = fig.proportions || defaultProportions();
    if (fig._prop0 && Object.keys(next).every((k) => Math.abs(next[k] - cur[k]) < 1e-6)) return false;
    const isDefault = Object.values(next).every((v) => Math.abs(v - 1) < 1e-6);
    if (!fig._prop0 && isDefault) {
      fig.proportions = next;
      return false;
    }
    const mesh = fig.skinnedMesh;
    const g = mesh.geometry;
    const skel = mesh.skeleton;
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const BM = mesh.bindMatrix.clone();
    const BMinv = BM.clone().invert();

    // ---- pristine snapshot (taken once, while the figure still has its loaded proportions)
    if (!fig._prop0) {
      const M = new Map();
      const local = new Map();
      for (let i = 0; i < skel.bones.length; i++) {
        const b = skel.bones[i];
        if (/^garment_/.test(b.name)) continue; // skirt bones rebuild their inverses from the pelvis every frame
        M.set(b, BMinv.clone().multiply(skel.boneInverses[i].clone().invert()));
      }
      for (const b of M.keys()) {
        local.set(b, (fig.restPos[b.name] || b.position).clone());
      }
      fig._prop0 = {
        pos: Float32Array.from(P.array),
        nrm: N ? Float32Array.from(N.array) : null,
        M,
        local,
      };
    }
    const P0 = fig._prop0;
    const M = P0.M;
    const pos0 = (b) => new THREE.Vector3().setFromMatrixPosition(M.get(b));
    const kBust = next.bust ?? 1;
    if (Math.abs(kBust - 1) > 1e-6 && !P0.bust) P0.bust = this._buildBustField(fig, g, P0, pos0);
    const bust = Math.abs(kBust - 1) > 1e-6 ? P0.bust : null;

    // ---- segment stretch vectors (mesh space)
    const seg = new Map(); // base bone -> { p0, axis(unit), len, delta, u = delta/len }
    for (const [baseName, endName, key] of PROPORTION_SEGMENTS) {
      const base = fig.bones[baseName];
      const end = fig.bones[endName];
      if (!base || !end || !M.has(base) || !M.has(end)) continue;
      const k = next[key];
      const p0 = pos0(base);
      const v = pos0(end).sub(p0);
      const len = v.length();
      if (len < 1e-5) continue;
      const delta = v.clone().multiplyScalar(k - 1);
      seg.set(base, { p0, axis: v.clone().divideScalar(len), len, delta, u: delta.clone().divideScalar(len), k });
    }
    const ownerOf = (b) => {
      if (seg.has(b)) return b;
      const on = PROPORTION_OWNER[b.name];
      const ob = on && fig.bones[on];
      return ob && seg.has(ob) ? ob : null;
    };
    const tOf = (s, p) => THREE.MathUtils.clamp(_pv.copy(p).sub(s.p0).dot(s.axis) / s.len, 0, 1);
    const _pv = new THREE.Vector3();

    // global lift keeps the soles where they were at rest
    let liftY = 0;
    {
      let n = 0;
      for (const sd of ['l', 'r']) {
        const a = seg.get(fig.bones[`thigh_${sd}`]);
        const c = seg.get(fig.bones[`calf_${sd}`]);
        if (!a && !c) continue;
        liftY -= (a ? a.delta.y : 0) + (c ? c.delta.y : 0);
        n++;
      }
      if (n) liftY /= n;
    }

    // ---- per-bone translation T (mesh space), parents before children
    const T = new Map();
    const pelvis = fig.bones.pelvis;
    const transOf = (b) => {
      if (T.has(b)) return T.get(b);
      let t;
      const par = b.parent && b.parent.isBone && M.has(b.parent) ? b.parent : null;
      if (b === pelvis) {
        t = new THREE.Vector3(0, liftY, 0);
      } else if (!par) {
        t = new THREE.Vector3();
      } else {
        const ob = ownerOf(par);
        if (ob) {
          const s = seg.get(ob);
          t = transOf(ob).clone().addScaledVector(s.delta, tOf(s, pos0(b)));
        } else {
          t = transOf(par).clone();
        }
      }
      T.set(b, t);
      return t;
    };
    for (const b of M.keys()) transOf(b);

    // ---- vertices (+ normals by the inverse-transpose of the stretch, Sherman-Morrison)
    const si = g.attributes.skinIndex;
    const sw = g.attributes.skinWeight;
    const boneInfo = skel.bones.map((b) => {
      if (!M.has(b)) {
        // skirt bones: rigid with the pelvis
        return { t: pelvis && T.get(pelvis) ? T.get(pelvis) : new THREE.Vector3(), s: null };
      }
      const ob = ownerOf(b);
      return ob ? { t: T.get(ob), s: seg.get(ob) } : { t: T.get(b), s: null };
    });
    const pos = P.array;
    const nrm = N ? N.array : null;
    const v = new THREE.Vector3();
    const n0 = new THREE.Vector3();
    const nAcc = new THREE.Vector3();
    for (let i = 0; i < P.count; i++) {
      const o = i * 3;
      v.set(P0.pos[o], P0.pos[o + 1], P0.pos[o + 2]);
      if (nrm) n0.set(P0.nrm[o], P0.nrm[o + 1], P0.nrm[o + 2]);
      if (bust && bust.f[i] > 0) {
        const kb = kBust - 1;
        v.x += kb * bust.d[o]; v.y += kb * bust.d[o + 1]; v.z += kb * bust.d[o + 2];
        if (nrm) n0.set(n0.x + kb * bust.dn[o], n0.y + kb * bust.dn[o + 1], n0.z + kb * bust.dn[o + 2]).normalize();
      }
      let dx = 0, dy = 0, dz = 0;
      nAcc.set(0, 0, 0);
      let wSum = 0;
      for (let c = 0; c < 4; c++) {
        const w = sw.getComponent(i, c);
        if (w <= 0) continue;
        const info = boneInfo[si.getComponent(i, c)];
        if (!info) continue;
        wSum += w;
        let fx = info.t.x, fy = info.t.y, fz = info.t.z;
        const s = info.s;
        if (s) {
          const tr = _pv.copy(v).sub(s.p0).dot(s.axis) / s.len;
          const t = THREE.MathUtils.clamp(tr, 0, 1);
          fx += s.delta.x * t; fy += s.delta.y * t; fz += s.delta.z * t;
          if (nrm && tr > 0 && tr < 1) {
            const f = n0.dot(s.u) / (1 + s.axis.dot(s.u));
            nAcc.x += w * (n0.x - s.axis.x * f);
            nAcc.y += w * (n0.y - s.axis.y * f);
            nAcc.z += w * (n0.z - s.axis.z * f);
          } else if (nrm) nAcc.addScaledVector(n0, w);
        } else if (nrm) nAcc.addScaledVector(n0, w);
        dx += w * fx; dy += w * fy; dz += w * fz;
      }
      if (wSum > 0 && Math.abs(wSum - 1) > 1e-4) { dx /= wSum; dy /= wSum; dz /= wSum; }
      pos[o] = v.x + dx;
      pos[o + 1] = v.y + dy;
      pos[o + 2] = v.z + dz;
      if (nrm) {
        if (nAcc.lengthSq() < 1e-12) nAcc.copy(n0);
        nAcc.normalize();
        nrm[o] = nAcc.x; nrm[o + 1] = nAcc.y; nrm[o + 2] = nAcc.z;
      }
    }
    P.needsUpdate = true;
    if (N) N.needsUpdate = true;
    g.boundingBox = null;
    g.boundingSphere = null;
    mesh.boundingBox = null;
    mesh.boundingSphere = null;

    // ---- bones: rest positions and inverse bind matrices
    const linInv = new THREE.Matrix3();
    const tr = new THREE.Matrix4();
    for (const [b, Mb] of M) {
      const par = b.parent && b.parent.isBone ? b.parent : null;
      const tb = T.get(b);
      let parM = par && M.get(par);
      if (par && !parM) {
        const rq = fig.restQuats[b.name] || b.quaternion;
        parM = Mb.clone().multiply(new THREE.Matrix4().compose(P0.local.get(b), rq.clone(), new THREE.Vector3(1, 1, 1)).invert());
      }
      const dWorld = tb.clone().sub(par && T.has(par) ? T.get(par) : new THREE.Vector3());
      const dLocal = parM ? dWorld.applyMatrix3(linInv.setFromMatrix4(parM).invert()) : dWorld;
      const newLocal = P0.local.get(b).clone().add(dLocal);
      if (fig.restPos[b.name]) {
        const offset = b.position.clone().sub(fig.restPos[b.name]);
        fig.restPos[b.name] = newLocal.clone();
        b.position.copy(newLocal).add(b === pelvis ? offset : _pv.set(0, 0, 0));
      } else {
        b.position.copy(newLocal);
      }
      const idx = skel.bones.indexOf(b);
      tr.makeTranslation(tb.x, tb.y, tb.z);
      skel.boneInverses[idx].copy(BM).multiply(tr).multiply(Mb).invert();
    }

    fig.proportions = next;
    fig._propVersion = (fig._propVersion || 0) + 1;
    this.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    return true;
  }

  /**
   * v10.16 bust field (unit strength, mesh space, at the pristine rest pose). For each side: the apex is the
   * most forward front-facing point near the nipple line (half the shoulder-joint width out, 0.1 H under it);
   * its protrusion p is measured against the sternum at that height. Vertices within R = 0.042 H of the apex
   * are scaled about a point (p + 1 cm) behind it (slightly raised, so the swell also drops a little), with a
   * gaussian radial falloff, front-facing skin only and arm-weighted vertices masked out. So slider k moves the apex by 1.6 (k - 1)(p + 1 cm):
   * a flat chest is never pushed through itself. Normal deltas come from welded face normals at k = 1 and 2.
   */
  _buildBustField(fig, g, P0, pos0) {
    const pos = P0.pos;
    const n = pos.length / 3;
    const nrm = P0.nrm;
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) { const y = pos[i * 3 + 1]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    const H = maxY - minY;
    const d = new Float32Array(n * 3);
    const f = new Float32Array(n);
    const dn = new Float32Array(n * 3);
    const skel = fig.skinnedMesh.skeleton;
    const isArm = skel.bones.map((b) => /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky|shoulder_helper)/.test(b.name));
    const si = g.attributes.skinIndex;
    const sw = g.attributes.skinWeight;
    const R = 0.042 * H;
    const ss = (a, b, x) => { const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    for (const side of ['l', 'r']) {
      const ua = fig.bones[`upperarm_${side}`];
      if (!ua || !P0.M.has(ua)) continue;
      const sh = pos0(ua);
      const cx = 0.5 * sh.x;
      const cy = sh.y - 0.1 * H;
      let apex = null;
      let az = -Infinity;
      let sz = -Infinity;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        const x = pos[o], y = pos[o + 1], z = pos[o + 2];
        if (nrm && nrm[o + 2] < 0.3) continue;
        if (Math.abs(x - cx) < 0.02 * H && Math.abs(y - cy) < 0.03 * H && z > az) { az = z; apex = [x, y, z]; }
      }
      if (!apex) continue;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        if (nrm && nrm[o + 2] < 0.3) continue;
        if (Math.abs(pos[o]) < 0.006 * H && Math.abs(pos[o + 1] - apex[1]) < 0.012 * H && pos[o + 2] > sz) sz = pos[o + 2];
      }
      const p = Number.isFinite(sz) ? THREE.MathUtils.clamp(apex[2] - sz, 0.004, 0.08) : 0.01;
      const depth = p + 0.01;
      const c = [apex[0], apex[1] + 0.3 * depth, apex[2] - depth];
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        const x = pos[o], y = pos[o + 1], z = pos[o + 2];
        const r = Math.hypot(x - apex[0], (y - apex[1]) * 0.9);
        if (r >= R || z < c[2] - 0.04) continue;
        // gaussian mound (no flat top, no rim), faded to 0 at R; front-facing skin only
        let w = Math.exp(-((r / (0.5 * R)) ** 2)) * (1 - ss(0.75 * R, R, r));
        w *= ss(c[2] - 0.04, c[2], z);
        if (nrm) w *= ss(-0.2, 0.35, nrm[o + 2]);
        let arm = 0;
        for (let k = 0; k < 4; k++) if (isArm[si.getComponent(i, k)]) arm += sw.getComponent(i, k);
        w *= 1 - ss(0.1, 0.5, arm);
        if (w <= 0) continue;
        f[i] += w;
        const gw = 1.6 * w; // k = 1.5 moves the apex 0.8 (p + 1 cm) forward, k = 0.7 about half of it back
        d[o] += gw * (x - c[0]); d[o + 1] += gw * (y - c[1]); d[o + 2] += gw * (z - c[2]);
      }
    }
    // normal deltas: welded smooth normals of the rest mesh vs. the mesh at unit strength
    const idx = g.index ? g.index.array : null;
    const tri = idx ? idx.length / 3 : n / 3;
    const key = new Map();
    const wid = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const k = `${Math.round(pos[o] * 1e5)},${Math.round(pos[o + 1] * 1e5)},${Math.round(pos[o + 2] * 1e5)}`;
      let id = key.get(k);
      if (id === undefined) { id = key.size; key.set(k, id); }
      wid[i] = id;
    }
    const touched = new Uint8Array(key.size);
    for (let i = 0; i < n; i++) if (f[i] > 0) touched[wid[i]] = 1;
    const smoothN = (P) => {
      const acc = new Float64Array(key.size * 3);
      for (let t = 0; t < tri; t++) {
        const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, cc = idx ? idx[t * 3 + 2] : t * 3 + 2;
        if (!touched[wid[a]] && !touched[wid[b]] && !touched[wid[cc]]) continue;
        const ax = P[a * 3], ay = P[a * 3 + 1], az2 = P[a * 3 + 2];
        const e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az2;
        const e2x = P[cc * 3] - ax, e2y = P[cc * 3 + 1] - ay, e2z = P[cc * 3 + 2] - az2;
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        for (const v of [a, b, cc]) { const w = wid[v] * 3; acc[w] += nx; acc[w + 1] += ny; acc[w + 2] += nz; }
      }
      return acc;
    };
    const P1 = Float32Array.from(pos);
    for (let i = 0; i < n * 3; i++) P1[i] += d[i];
    const a0 = smoothN(pos);
    const a1 = smoothN(P1);
    for (let i = 0; i < n; i++) {
      const w = wid[i] * 3;
      if (!touched[wid[i]]) continue;
      const l0 = Math.hypot(a0[w], a0[w + 1], a0[w + 2]) || 1;
      const l1 = Math.hypot(a1[w], a1[w + 1], a1[w + 2]) || 1;
      for (let c = 0; c < 3; c++) dn[i * 3 + c] = a1[w + c] / l1 - a0[w + c] / l0;
      if (f[i] === 0) f[i] = 1e-6; // 1-ring outside the field: normals still change
    }
    return { d, f, dn };
  }

  setMuscleTension(fig, tension) {
    if (!fig) return;
    fig.muscleTension = Math.max(0, Math.min(1.6, tension));
    this.updateDynamicMuscles(fig);
  }

  resetFigurePose(fig) {
    if (!fig) return;
    for (const [name, bone] of Object.entries(fig.bones)) {
      bone.quaternion.copy(fig.restQuats[name]);
      bone.position.copy(fig.restPos[name]);
    }
    fig.rootGroup.position.y = 0;
    fig.rootGroup.position.z = 0;
    fig._clavRhythm = undefined;
    this.updateDynamicMuscles(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }

  snapFeetToGround(fig) {
    if (!fig) return;
    fig.rootGroup.updateMatrixWorld(true);
    const mesh = fig.skinnedMesh;
    const count = mesh.geometry.attributes.position.count;
    const tmp = new THREE.Vector3();
    let minY = Infinity;
    const step = count > 30000 ? 12 : 4;
    for (let i = 0; i < count; i += step) {
      mesh.getVertexPosition(i, tmp);
      tmp.applyMatrix4(mesh.matrixWorld);
      if (tmp.y < minY) minY = tmp.y;
    }
    if (Number.isFinite(minY)) {
      fig.rootGroup.position.y -= minY;
      fig.rootGroup.updateMatrixWorld(true);
    }
  }

  exportFigurePose(fig) {
    const deltas = {};
    for (const [name, bone] of Object.entries(fig.bones)) {
      if (name === 'Root') continue;
      const restInv = fig.restQuats[name].clone().invert();
      const delta = restInv.multiply(bone.quaternion);
      deltas[name] = [
        Number(delta.x.toFixed(5)),
        Number(delta.y.toFixed(5)),
        Number(delta.z.toFixed(5)),
        Number(delta.w.toFixed(5)),
      ];
    }
    const pelvisOffset = fig.bones.pelvis
      ? fig.bones.pelvis.position.clone().sub(fig.restPos.pelvis).toArray()
      : [0, 0, 0];
    return {
      modelKey: fig.modelKey,
      baseModelKey: this._safeBaseModelKey(fig),
      outfitKey: fig.outfitKey || 'none',
      visible: fig.visible !== false,
      gender: fig.gender,
      rootPos: fig.rootGroup.position.toArray(),
      rootRotY: Number(fig.rootGroup.rotation.y.toFixed(5)),
      scale: fig.scale,
      headScale: fig.headScale,
      muscleTension: fig.muscleTension,
      ...(fig.isChild ? { age: fig.age } : {}),
      proportions: { ...(fig.proportions || defaultProportions()) },
      pelvisOffset,
      deltas,
      ...(fig.groupId ? { groupId: fig.groupId } : {}), // v10.18 成组
      // v10.9 接触锁定（js/contact.js）；以 _ 开头的是运行时缓存，不保存
      contacts: JSON.parse(JSON.stringify(fig.contacts || [], (k, v) => (k.startsWith('_') ? undefined : v))),
    };
  }

  /**
   * opts.contacts：同时恢复接触锁定（撤销 / 工程快照、换模型时为 true；套用姿势文件、预设混合、复制人偶时不带过来，
   * 因为里面引用的是别的场景 / 别的人偶）。
   */
  applyFigurePose(fig, poseData, { ignoreRoot = false, contacts = false } = {}) {
    if (!fig || !poseData) return;
    if (contacts) {
      fig.contacts = Array.isArray(poseData.contacts) ? JSON.parse(JSON.stringify(poseData.contacts)) : [];
      // snapshots (undo / projects) carry the group; pose files, presets and duplicates do not
      fig.groupId = poseData.groupId || null;
    }
    if (typeof poseData.visible === 'boolean') {
      this.setFigureVisible(fig, poseData.visible);
    }
    if (poseData.baseModelKey && MODEL_CATALOG[poseData.baseModelKey] && !MODEL_CATALOG[poseData.baseModelKey].clothed && MODEL_CATALOG[poseData.baseModelKey].gender === fig.gender) {
      fig.baseModelKey = poseData.baseModelKey;
    }
    if (poseData.rootPos && !ignoreRoot) {
      fig.rootGroup.position.fromArray(poseData.rootPos);
    }
    if (typeof poseData.rootRotY === 'number' && !ignoreRoot) {
      fig.rootGroup.rotation.y = poseData.rootRotY;
    }
    if (typeof poseData.scale === 'number') {
      this.setFigureScale(fig, poseData.scale);
    }
    if (typeof poseData.headScale === 'number') {
      this.setHeadScale(fig, poseData.headScale);
    }
    if (typeof poseData.muscleTension === 'number') {
      fig.muscleTension = poseData.muscleTension;
    }
    if (poseData.proportions && typeof poseData.proportions === 'object') {
      this.setFigureProportions(fig, poseData.proportions);
    }

    for (const [name, bone] of Object.entries(fig.bones)) {
      if (name === 'Root') continue;
      bone.quaternion.copy(fig.restQuats[name]);
      const d = poseData.deltas && poseData.deltas[name];
      if (d) {
        const dq = new THREE.Quaternion(d[0], d[1], d[2], d[3]).normalize();
        bone.quaternion.multiply(dq);
      }
    }
    fig._clavRhythm = undefined;

    if (fig.bones.pelvis && poseData.pelvisOffset) {
      fig.bones.pelvis.position.copy(fig.restPos.pelvis).add(
        new THREE.Vector3().fromArray(poseData.pelvisOffset)
      );
    }
    this.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }

  /**
   * Anti-candy-wrapper twist distribution + real-time Pose-Space Muscle Deformation.
   */
  updateTwistBones(fig) {
    if (!fig || !fig.bones) return;
    const extractTwistY = (boneName) => {
      const b = fig.bones[boneName];
      const rq = fig.restQuats[boneName];
      if (!b || !rq) return 0;
      const dq = rq.clone().invert().multiply(b.quaternion).normalize();
      if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
      const tLen = Math.hypot(dq.y, dq.w);
      if (tLen < 1e-6) return 0;
      return 2 * Math.atan2(dq.y / tLen, dq.w / tLen);
    };

    const yAxis = new THREE.Vector3(0, 1, 0);
    const smooth01 = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    for (const s of ['l', 'r']) {
      const uRoll = fig.bones[`upperarm_roll_${s}`];
      const uRollRest = fig.restQuats[`upperarm_roll_${s}`];
      const ua = fig.bones[`upperarm_${s}`];
      const uaRest = fig.restQuats[`upperarm_${s}`];
      if (uRoll && uRollRest && ua && uaRest) {
        if (fig.shoulderFixed) {
          const dqUa = uaRest.clone().invert().multiply(ua.quaternion).normalize();
          const st = decomposeSwingTwistY(dqUa);
          // Fade counter-roll overhead: Codman's external rotation (~-55..-115 deg ty) keeps biceps
          // untwisted beside the head, so fighting it at -0.68x would wring the humerus.
          const elevW = smooth01(45, 110, Math.hypot(st.tx, st.tz));
          const gain = 0.65 * (1 - 0.68 * elevW);
          const rollDeg = 28 * Math.tanh((-gain * st.ty) / 28);
          uRoll.quaternion
            .copy(uRollRest)
            .multiply(new THREE.Quaternion().setFromAxisAngle(yAxis, THREE.MathUtils.degToRad(rollDeg)))
            .normalize();
        } else {
          const phi = extractTwistY(`upperarm_${s}`);
          uRoll.quaternion
            .copy(uRollRest)
            .multiply(new THREE.Quaternion().setFromAxisAngle(yAxis, -0.68 * phi))
            .normalize();
        }
      }

      const helper = fig.skinnedMesh && fig.skinnedMesh.userData.shoulderHelpers && fig.skinnedMesh.userData.shoulderHelpers[s];
      if (helper && ua && uaRest) {
        // Half of the arm's rotation relative to the girdle (see _addShoulderHelpers)
        const dq = uaRest.clone().invert().multiply(ua.quaternion).normalize();
        helper.quaternion.copy(uaRest).multiply(new THREE.Quaternion().slerp(dq, 0.5)).normalize();
      }

      const tRoll = fig.bones[`thigh_roll_${s}`];
      const tRollRest = fig.restQuats[`thigh_roll_${s}`];
      if (tRoll && tRollRest && fig.bones[`thigh_${s}`] && fig.restQuats[`thigh_${s}`]) {
        // v8.6: counter-roll the femur's anatomical rotation (joint coordinates, as the hip limits use), not the
        // swing-twist "twist": that one drifts by 30-40 deg once the thigh is flexed and abducted (Codman), so a
        // cross-legged sit (ER ~80, ty ~120) wrung the upper thigh by an extra ~25 deg that no rotation asked for.
        const dqT = fig.restQuats[`thigh_${s}`].clone().invert().multiply(fig.bones[`thigh_${s}`].quaternion).normalize();
        const phi = THREE.MathUtils.degToRad(hipJCSFromST(decomposeSwingTwistY(dqT)).rot);
        tRoll.quaternion
          .copy(tRollRest)
          .multiply(new THREE.Quaternion().setFromAxisAngle(yAxis, -0.62 * phi))
          .normalize();
      }

      const lTwist = fig.bones[`lowerarm_twist_${s}`];
      const lTwistRest = fig.restQuats[`lowerarm_twist_${s}`];
      if (lTwist && lTwistRest) {
        let phi = extractTwistY(`lowerarm_twist_${s}`);
        const minR = THREE.MathUtils.degToRad(-80);
        const maxR = THREE.MathUtils.degToRad(85);
        phi = Math.max(minR, Math.min(maxR, phi));
        lTwist.quaternion
          .copy(lTwistRest)
          .multiply(new THREE.Quaternion().setFromAxisAngle(yAxis, phi))
          .normalize();
      }
    }

    this.updateDynamicMuscles(fig);
  }

  updateDynamicMuscles(fig) {
    const mesh = fig && fig.skinnedMesh;
    if (!mesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    const dict = mesh.morphTargetDictionary;
    const inf = mesh.morphTargetInfluences;
    const k = typeof fig.muscleTension === 'number' ? fig.muscleTension : 1.0;

    const getST = (boneName) => {
      const b = fig.bones[boneName];
      const rq = fig.restQuats[boneName];
      if (!b || !rq) return { tx: 0, ty: 0, tz: 0 };
      const dq = rq.clone().invert().multiply(b.quaternion).normalize();
      return decomposeSwingTwistY(dq);
    };

    const setM = (name, val) => {
      const idx = dict[name];
      if (idx !== undefined) {
        inf[idx] = Math.max(0, Math.min(1.35, val));
      }
    };

    if (dict.elbow_flex_l !== undefined) {
      this._driveAnatomyCorrectives(fig, getST, setM, k);
      return;
    }

    for (const s of ['l', 'r']) {
      const elb = getST(`lowerarm_${s}`).tx;
      const sup = getST(`lowerarm_twist_${s}`).ty;
      const sh = getST(`upperarm_${s}`);
      const armAbductUp = s === 'l' ? sh.tz : -sh.tz;
      const armAdductIn = s === 'l' ? -sh.tz : sh.tz;
      const knee = getST(`calf_${s}`).tx;
      const hip = getST(`thigh_${s}`);
      const foot = getST(`foot_${s}`).tx;

      setM(`bicep_${s}`, Math.max(0, elb / 90) * (1 + 0.18 * Math.min(1, Math.abs(sup) / 70)) * k);
      setM(`tricep_${s}`, (Math.max(0, (-elb - 8) / 30) + Math.max(0, (-sh.tx - 5) / 60)) * k);
      setM(`deltoid_${s}`, (Math.max(0, (armAbductUp - 6) / 85) + Math.max(0, (sh.tx - 25) / 110)) * k);
      setM(`pec_${s}`, (Math.max(0, (sh.tx - 15) / 75) + Math.max(0, armAdductIn / 45)) * k);
      setM(`quad_knee_${s}`, (Math.max(0, knee / 100) + Math.max(0, (-hip.tx - 20) / 120)) * k);
      setM(`glute_hip_${s}`, Math.max(0, (-hip.tx - 8) / 85) * k);
      setM(`calf_${s}`, Math.max(0, (foot - 4) / 38) * k);
    }

    const spineX = getST('spine_01').tx + getST('spine_02').tx + getST('spine_03').tx;
    setM('abs_crunch', Math.max(0, (spineX - 4) / 45) * k);
    setM('back_arch', Math.max(0, (-spineX - 4) / 38) * k);
  }

  /**
   * Anatomy models: each pose-space corrective (Delta-Mush baked at a key pose, with the matching
   * muscle contraction merged in) is driven by how far its joint is toward that key pose.
   * Muscle tension scales the contraction part; correctives always stay mostly on.
   */
  _driveAnatomyCorrectives(fig, getST, setM, k) {
    const ramp = (v, key) => Math.max(0, Math.min(1.15, v / key));
    const merged = 0.6 + 0.4 * k;
    for (const s of ['l', 'r']) {
      const side = s === 'l' ? 1 : -1;
      const elb = getST(`lowerarm_${s}`).tx;
      const sh = getST(`upperarm_${s}`);
      const hip = getST(`thigh_${s}`);
      const knee = getST(`calf_${s}`).tx;
      const foot = getST(`foot_${s}`).tx;
      const elbowKeyDeg = (fig.restPoseMeta && fig.restPoseMeta.elbowFlexKeyDeg && fig.restPoseMeta.elbowFlexKeyDeg[s]) || 100;
      setM(`elbow_flex_${s}`, ramp(elb, elbowKeyDeg) * merged);
      if (!fig.shoulderFixed) {
        setM(`shoulder_abd_${s}`, ramp(side * sh.tz, 110) * merged);
        setM(`shoulder_flex_${s}`, ramp(sh.tx, 110) * merged);
      }
      // Deltoid (studio models): contracts with any humeral elevation; extension uses the rear head
      const abdUp = side * sh.tz;
      const deltAct = Math.hypot(Math.max(0, abdUp - 5), Math.max(0, sh.tx - 5), 0.6 * Math.max(0, -sh.tx - 10));
      setM(`deltoid_${s}`, ramp(deltAct, 85) * k);
      // Upper trapezius tones posteriorly as the girdle elevates (rhythm overhead, or a manual shrug)
      const clavUp = side * getST(`clavicle_${s}`).tz;
      const tr = Math.max(0, Math.min(1, (clavUp - 3) / 26));
      setM(`trapezius_${s}`, tr * tr * (3 - 2 * tr) * (0.7 + 0.3 * k));
      // Overhead (studio models): Delta-Mush correctives keyed by arm direction. The nearest key sets
      // how much correction applies (full at a key, gone ~62 deg away); Gaussian RBF interpolation
      // (normalized) splits it between keys, each exactly 1 at its own pose.
      const oh = fig.overheadMeta && fig.overheadMeta[s];
      if (oh && oh.keys) {
        const d = this._armDirection(fig, s);
        const angOf = (u, v) => THREE.MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))));
        const phi = (a) => Math.exp(-((a / 32) ** 2));
        if (!oh.rbf) oh.rbf = this._invertSmall(oh.keys.map((ki) => oh.keys.map((kj) => phi(angOf(ki.dir, kj.dir)))));
        const da = [d.x, d.y, d.z];
        const angs = oh.keys.map((kk) => angOf(da, kk.dir));
        const t = Math.max(0, Math.min(1, 1 - Math.min(...angs) / 56));
        const gate = t * t * (3 - 2 * t);
        const f = angs.map(phi);
        const w = oh.rbf.map((row) => Math.max(0, row.reduce((acc, c, j) => acc + c * f[j], 0)));
        // partition of unity: the gate alone decides the total amount, the RBF only how it is shared
        const ws = w.reduce((x, y) => x + y, 0);
        if (ws < 1e-6) {
          const j0 = angs.indexOf(Math.min(...angs));
          w.fill(0);
          w[j0] = 1;
        }
        const norm = ws < 1e-6 ? 1 : 1 / ws;
        oh.keys.forEach((kk, j) => setM(kk.name, gate * w[j] * norm));
      }
      setM(`hip_flex_${s}`, ramp(-hip.tx, 100) * merged);
      setM(`hip_abd_${s}`, ramp(side * hip.tz, 45));
      setM(`knee_flex_${s}`, ramp(knee, 130) * merged);
      setM(`tricep_${s}`, (Math.max(0, (-elb - 8) / 30) + Math.max(0, (-sh.tx - 5) / 60)) * k);
      setM(`calf_${s}`, Math.max(0, (foot - 4) / 38) * k);
    }
    const spineX = getST('spine_01').tx + getST('spine_02').tx + getST('spine_03').tx;
    setM('spine_flex', ramp(spineX, 60) * merged);
    setM('spine_ext', ramp(-spineX, 54) * merged);
  }

  exportAllSnapshot() {
    return {
      activeId: this.activeFigureId,
      materialMode: this.materialMode,
      outfitKey: this.outfitKey || 'none',
      wireframe: this.wireframe,
      figures: this.figures.map((f) => ({
        id: f.id,
        visible: f.visible !== false,
        pose: this.exportFigurePose(f),
      })),
    };
  }

  applyAllSnapshot(snap) {
    if (!snap || !Array.isArray(snap.figures)) return;
    if (typeof snap.outfitKey === 'string') {
      this.outfitKey = snap.outfitKey;
    }
    for (let i = 0; i < this.figures.length && i < snap.figures.length; i++) {
      this.applyFigurePose(this.figures[i], snap.figures[i].pose, { contacts: true });
      if (typeof snap.figures[i].visible === 'boolean') {
        this.setFigureVisible(this.figures[i], snap.figures[i].visible);
      }
    }
    if (snap.activeId) {
      this.setActiveFigure(snap.activeId);
    }
  }

  /**
   * Evaluate CPU morph-target + bulge-clamped DQS/LBS vertex positions and normals in mesh space
   * (DQS_SKINBASE / DQS_SKINNING / DQS_SKINNORMAL). `exact: true` (default, SKIN_OPTIONS.exactCPU) builds the
   * bone quaternions with the same convention as writeBoneDQs / the shader, so the result matches what is
   * drawn. `exact: false` is the pre-v10.20 convention: it yields the conjugate rotation, which the bulge clamp
   * turns into an offset of up to 2.5 cm once the torso rotates (sitting, lying).
   */
  _bakeFigureMeshCPU(fig, { exact = SKIN_OPTIONS.exactCPU } = {}) {
    fig.rootGroup.updateMatrixWorld(true);
    const mesh = fig.skinnedMesh;
    const g = mesh.geometry;
    const posAttr = g.attributes.position;
    const normAttr = g.attributes.normal;
    const siAttr = g.attributes.skinIndex;
    const swAttr = g.attributes.skinWeight;
    const count = posAttr.count;
    const dqsBlend = SKINNING_UNIFORMS.uDQSBlend.value;

    const restPosArr = new Float32Array(count * 3);
    const normArr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      restPosArr[i * 3] = posAttr.getX(i);
      restPosArr[i * 3 + 1] = posAttr.getY(i);
      restPosArr[i * 3 + 2] = posAttr.getZ(i);
      normArr[i * 3] = normAttr.getX(i);
      normArr[i * 3 + 1] = normAttr.getY(i);
      normArr[i * 3 + 2] = normAttr.getZ(i);
    }

    // 1. Morph targets
    const inf = mesh.morphTargetInfluences;
    const mPos = g.morphAttributes.position;
    const mNorm = g.morphAttributes.normal;
    if (inf && mPos) {
      const rel = g.morphTargetsRelative !== false;
      for (let m = 0; m < mPos.length; m++) {
        const w = inf[m] || 0;
        if (Math.abs(w) < 1e-5) continue;
        const mp = mPos[m];
        const mn = mNorm && mNorm[m];
        for (let i = 0; i < count; i++) {
          const j = i * 3;
          if (rel) {
            restPosArr[j] += mp.getX(i) * w;
            restPosArr[j + 1] += mp.getY(i) * w;
            restPosArr[j + 2] += mp.getZ(i) * w;
            if (mn) {
              normArr[j] += mn.getX(i) * w;
              normArr[j + 1] += mn.getY(i) * w;
              normArr[j + 2] += mn.getZ(i) * w;
            }
          }
        }
      }
    }

    // 2. Precompute per-bone skinning matrices and dual quaternions
    const matToQuat = (m) => {
      const m00 = m[0], m10 = m[1], m20 = m[2];
      const m01 = m[4], m11 = m[5], m21 = m[6];
      const m02 = m[8], m12 = m[9], m22 = m[10];
      const sc = Math.hypot(m00, m10, m20) || 1;
      const r00 = m00 / sc, r10 = m10 / sc, r20 = m20 / sc;
      const r01 = m01 / sc, r11 = m11 / sc, r21 = m21 / sc;
      const r02 = m02 / sc, r12 = m12 / sc, r22 = m22 / sc;
      const tr = r00 + r11 + r22;
      let qx, qy, qz, qw;
      if (exact) {
        // rAB = row A, column B: the same convention as writeBoneDQs / the shader
        if (tr > 0) {
          const s = Math.sqrt(tr + 1) * 2;
          qx = (r21 - r12) / s; qy = (r02 - r20) / s; qz = (r10 - r01) / s; qw = 0.25 * s;
        } else if (r00 > r11 && r00 > r22) {
          const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
          qx = 0.25 * s; qy = (r10 + r01) / s; qz = (r20 + r02) / s; qw = (r21 - r12) / s;
        } else if (r11 > r22) {
          const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
          qx = (r10 + r01) / s; qy = 0.25 * s; qz = (r21 + r12) / s; qw = (r02 - r20) / s;
        } else {
          const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
          qx = (r20 + r02) / s; qy = (r21 + r12) / s; qz = 0.25 * s; qw = (r10 - r01) / s;
        }
      } else if (tr > 0) {
        const s = Math.sqrt(tr + 1) * 2;
        qx = (r12 - r21) / s; qy = (r20 - r02) / s; qz = (r01 - r10) / s; qw = 0.25 * s;
      } else if (r00 > r11 && r00 > r22) {
        const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
        qx = 0.25 * s; qy = (r10 + r01) / s; qz = (r20 + r02) / s; qw = (r12 - r21) / s;
      } else if (r11 > r22) {
        const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
        qx = (r10 + r01) / s; qy = 0.25 * s; qz = (r21 + r12) / s; qw = (r20 - r02) / s;
      } else {
        const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
        qx = (r20 + r02) / s; qy = (r21 + r12) / s; qz = 0.25 * s; qw = (r01 - r10) / s;
      }
      const qLen = Math.hypot(qx, qy, qz, qw) || 1;
      qx /= qLen; qy /= qLen; qz /= qLen; qw /= qLen;
      const tx = m[12] / sc, ty = m[13] / sc, tz = m[14] / sc;
      const dx = 0.5 * (tx * qw + (ty * qz - tz * qy));
      const dy = 0.5 * (ty * qw + (tz * qx - tx * qz));
      const dz = 0.5 * (tz * qw + (tx * qy - ty * qx));
      const dw = -0.5 * (tx * qx + ty * qy + tz * qz);
      return { rx: qx, ry: qy, rz: qz, rw: qw, dx, dy, dz, dw, sc };
    };

    const tmpM = new THREE.Matrix4();
    const skel = mesh.skeleton;
    skel.update();
    const nb = skel.bones.length;
    const boneMats = new Array(nb);
    const boneDQs = new Array(nb);
    for (let b = 0; b < nb; b++) {
      const bm = new THREE.Matrix4().fromArray(skel.boneMatrices, b * 16);
      tmpM.copy(mesh.bindMatrixInverse).multiply(bm).multiply(mesh.bindMatrix);
      boneMats[b] = tmpM.elements.slice();
      boneDQs[b] = matToQuat(boneMats[b]);
    }

    const outPos = new Float32Array(count * 3);
    const outNorm = new Float32Array(count * 3);
    const smoothstep = (e0, e1, x) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    for (let i = 0; i < count; i++) {
      const px = restPosArr[i * 3], py = restPosArr[i * 3 + 1], pz = restPosArr[i * 3 + 2];
      const nx0 = normArr[i * 3], ny0 = normArr[i * 3 + 1], nz0 = normArr[i * 3 + 2];
      const b0 = siAttr.getX(i), b1 = siAttr.getY(i), b2 = siAttr.getZ(i), b3 = siAttr.getW(i);
      const w0 = swAttr.getX(i), w1 = swAttr.getY(i), w2 = swAttr.getZ(i), w3 = swAttr.getW(i);

      // Sequential hemisphere alignment against running weighted sum
      const q0 = boneDQs[b0], q1 = boneDQs[b1], q2 = boneDQs[b2], q3 = boneDQs[b3];
      let rx = w0 * q0.rx, ry = w0 * q0.ry, rz = w0 * q0.rz, rw = w0 * q0.rw;
      let dx = w0 * q0.dx, dy = w0 * q0.dy, dz = w0 * q0.dz, dw = w0 * q0.dw;
      const s1 = (rx * q1.rx + ry * q1.ry + rz * q1.rz + rw * q1.rw) < 0 ? -w1 : w1;
      rx += s1 * q1.rx; ry += s1 * q1.ry; rz += s1 * q1.rz; rw += s1 * q1.rw;
      dx += s1 * q1.dx; dy += s1 * q1.dy; dz += s1 * q1.dz; dw += s1 * q1.dw;
      const s2 = (rx * q2.rx + ry * q2.ry + rz * q2.rz + rw * q2.rw) < 0 ? -w2 : w2;
      rx += s2 * q2.rx; ry += s2 * q2.ry; rz += s2 * q2.rz; rw += s2 * q2.rw;
      dx += s2 * q2.dx; dy += s2 * q2.dy; dz += s2 * q2.dz; dw += s2 * q2.dw;
      const s3 = (rx * q3.rx + ry * q3.ry + rz * q3.rz + rw * q3.rw) < 0 ? -w3 : w3;
      rx += s3 * q3.rx; ry += s3 * q3.ry; rz += s3 * q3.rz; rw += s3 * q3.rw;
      dx += s3 * q3.dx; dy += s3 * q3.dy; dz += s3 * q3.dz; dw += s3 * q3.dw;

      const dqSc = w0 * q0.sc + w1 * q1.sc + w2 * q2.sc + w3 * q3.sc;
      const dqLen = Math.hypot(rx, ry, rz, rw);
      const invLen = 1 / Math.max(dqLen, 1e-6);
      rx *= invLen; ry *= invLen; rz *= invLen; rw *= invLen;
      dx *= invLen; dy *= invLen; dz *= invLen; dw *= invLen;

      // DQS rotated position & normal
      const cx = ry * pz - rz * py + rw * px;
      const cy = rz * px - rx * pz + rw * py;
      const cz = rx * py - ry * px + rw * pz;
      const rpx = px + 2 * (ry * cz - rz * cy);
      const rpy = py + 2 * (rz * cx - rx * cz);
      const rpz = pz + 2 * (rx * cy - ry * cx);
      const tx = 2 * (rw * dx - dw * rx + (ry * dz - rz * dy));
      const ty = 2 * (rw * dy - dw * ry + (rz * dx - rx * dz));
      const tz = 2 * (rw * dz - dw * rz + (rx * dy - ry * dx));
      const dqX = (rpx + tx) * dqSc;
      const dqY = (rpy + ty) * dqSc;
      const dqZ = (rpz + tz) * dqSc;

      const ncx = ry * nz0 - rz * ny0 + rw * nx0;
      const ncy = rz * nx0 - rx * nz0 + rw * ny0;
      const ncz = rx * ny0 - ry * nx0 + rw * nz0;
      const dqNx = nx0 + 2 * (ry * ncz - rz * ncy);
      const dqNy = ny0 + 2 * (rz * ncx - rx * ncz);
      const dqNz = nz0 + 2 * (rx * ncy - ry * ncx);

      // LBS position & normal
      const m0 = boneMats[b0], m1 = boneMats[b1], m2 = boneMats[b2], m3 = boneMats[b3];
      const lx =
        (m0[0] * px + m0[4] * py + m0[8] * pz + m0[12]) * w0 +
        (m1[0] * px + m1[4] * py + m1[8] * pz + m1[12]) * w1 +
        (m2[0] * px + m2[4] * py + m2[8] * pz + m2[12]) * w2 +
        (m3[0] * px + m3[4] * py + m3[8] * pz + m3[12]) * w3;
      const ly =
        (m0[1] * px + m0[5] * py + m0[9] * pz + m0[13]) * w0 +
        (m1[1] * px + m1[5] * py + m1[9] * pz + m1[13]) * w1 +
        (m2[1] * px + m2[5] * py + m2[9] * pz + m2[13]) * w2 +
        (m3[1] * px + m3[5] * py + m3[9] * pz + m3[13]) * w3;
      const lz =
        (m0[2] * px + m0[6] * py + m0[10] * pz + m0[14]) * w0 +
        (m1[2] * px + m1[6] * py + m1[10] * pz + m1[14]) * w1 +
        (m2[2] * px + m2[6] * py + m2[10] * pz + m2[14]) * w2 +
        (m3[2] * px + m3[6] * py + m3[10] * pz + m3[14]) * w3;

      const lnx =
        (m0[0] * nx0 + m0[4] * ny0 + m0[8] * nz0) * w0 +
        (m1[0] * nx0 + m1[4] * ny0 + m1[8] * nz0) * w1 +
        (m2[0] * nx0 + m2[4] * ny0 + m2[8] * nz0) * w2 +
        (m3[0] * nx0 + m3[4] * ny0 + m3[8] * nz0) * w3;
      const lny =
        (m0[1] * nx0 + m0[5] * ny0 + m0[9] * nz0) * w0 +
        (m1[1] * nx0 + m1[5] * ny0 + m1[9] * nz0) * w1 +
        (m2[1] * nx0 + m2[5] * ny0 + m2[9] * nz0) * w2 +
        (m3[1] * nx0 + m3[5] * ny0 + m3[9] * nz0) * w3;
      const lnz =
        (m0[2] * nx0 + m0[6] * ny0 + m0[10] * nz0) * w0 +
        (m1[2] * nx0 + m1[6] * ny0 + m1[10] * nz0) * w1 +
        (m2[2] * nx0 + m2[6] * ny0 + m2[10] * nz0) * w2 +
        (m3[2] * nx0 + m3[6] * ny0 + m3[10] * nz0) * w3;

      const dqsSafe = dqsBlend * smoothstep(0.71, 0.85, dqLen);
      const diffX = dqX - lx, diffY = dqY - ly, diffZ = dqZ - lz;
      const maxBulge = 0.025 * Math.max(dqSc, 0.5);
      const bulgeScale = 1 / Math.sqrt(1 + (diffX * diffX + diffY * diffY + diffZ * diffZ) / (maxBulge * maxBulge));
      const effBlend = dqsSafe * bulgeScale;

      outPos[i * 3] = lx + diffX * effBlend;
      outPos[i * 3 + 1] = ly + diffY * effBlend;
      outPos[i * 3 + 2] = lz + diffZ * effBlend;

      const snx = lnx + (dqNx - lnx) * dqsSafe;
      const sny = lny + (dqNy - lny) * dqsSafe;
      const snz = lnz + (dqNz - lnz) * dqsSafe;
      const snLen = Math.hypot(snx, sny, snz) || 1;
      outNorm[i * 3] = snx / snLen;
      outNorm[i * 3 + 1] = sny / snLen;
      outNorm[i * 3 + 2] = snz / snLen;
    }

    return { mesh, g, count, posAttr, restPosArr, outPos, outNorm };
  }

  /**
   * Measure worst triangle edge stretch across the entire deformed figure mesh (in meters and ratio).
   */
  measureMaxEdgeStretch(fig) {
    const baked = this._bakeFigureMeshCPU(fig);
    const { g, posAttr, outPos } = baked;
    const idx = g.index;
    if (!idx) return { maxStretchMeters: 0, maxRatio: 1, hasNaN: false };
    let maxStretchMeters = 0;
    let maxRatio = 1;
    let hasNaN = false;
    const checkEdge = (a, b) => {
      const dx0 = posAttr.getX(a) - posAttr.getX(b);
      const dy0 = posAttr.getY(a) - posAttr.getY(b);
      const dz0 = posAttr.getZ(a) - posAttr.getZ(b);
      const len0 = Math.hypot(dx0, dy0, dz0);
      const dx1 = outPos[a * 3] - outPos[b * 3];
      const dy1 = outPos[a * 3 + 1] - outPos[b * 3 + 1];
      const dz1 = outPos[a * 3 + 2] - outPos[b * 3 + 2];
      const len1 = Math.hypot(dx1, dy1, dz1);
      if (!Number.isFinite(len1)) {
        hasNaN = true;
        return;
      }
      const stretch = len1 - len0;
      if (stretch > maxStretchMeters) maxStretchMeters = stretch;
      if (len0 > 1e-4) {
        const r = len1 / len0;
        if (r > maxRatio) maxRatio = r;
      }
    };
    const triCount = Math.floor(idx.count / 3);
    for (let t = 0; t < triCount; t++) {
      const a = idx.getX(t * 3), b = idx.getX(t * 3 + 1), c = idx.getX(t * 3 + 2);
      checkEdge(a, b);
      checkEdge(b, c);
      checkEdge(c, a);
    }
    return { maxStretchMeters, maxRatio, hasNaN };
  }

  /**
   * Bake all figures (with morph targets + DQS/LBS skinning) and visible props into a single
   * Wavefront .OBJ text string for Blender / Clip Studio Paint / Nomad Sculpt import.
   */
  exportSceneToOBJ(propMgr = null) {
    const chunks = ['# PoseStudio Web v7.1 Export (Baked Bulge-Free DQS + Morph Targets)'];
    let vOffset = 1;
    let vnOffset = 1;
    const normalMat = new THREE.Matrix3();

    for (let fIdx = 0; fIdx < this.figures.length; fIdx++) {
      const fig = this.figures[fIdx];
      if (fig.visible === false) continue;
      const { mesh, g, count, outPos, outNorm } = this._bakeFigureMeshCPU(fig);

      const wm = mesh.matrixWorld.elements;
      normalMat.getNormalMatrix(mesh.matrixWorld);
      const nm = normalMat.elements;

      chunks.push(`o Figure_${fIdx + 1}_${fig.modelKey}`);

      const linesV = new Array(count);
      const linesVN = new Array(count);
      for (let i = 0; i < count; i++) {
        const sx = outPos[i * 3], sy = outPos[i * 3 + 1], sz = outPos[i * 3 + 2];
        const snx = outNorm[i * 3], sny = outNorm[i * 3 + 1], snz = outNorm[i * 3 + 2];

        const wx = wm[0] * sx + wm[4] * sy + wm[8] * sz + wm[12];
        const wy = wm[1] * sx + wm[5] * sy + wm[9] * sz + wm[13];
        const wz = wm[2] * sx + wm[6] * sy + wm[10] * sz + wm[14];
        let wnx = nm[0] * snx + nm[3] * sny + nm[6] * snz;
        let wny = nm[1] * snx + nm[4] * sny + nm[7] * snz;
        let wnz = nm[2] * snx + nm[5] * sny + nm[8] * snz;
        const nLen = Math.hypot(wnx, wny, wnz) || 1;
        wnx /= nLen; wny /= nLen; wnz /= nLen;

        linesV[i] = `v ${wx.toFixed(5)} ${wy.toFixed(5)} ${wz.toFixed(5)}`;
        linesVN[i] = `vn ${wnx.toFixed(5)} ${wny.toFixed(5)} ${wnz.toFixed(5)}`;
      }
      chunks.push(linesV.join('\n'));
      chunks.push(linesVN.join('\n'));

      const idx = g.index;
      if (idx) {
        const triCount = Math.floor(idx.count / 3);
        const linesF = new Array(triCount);
        for (let t = 0; t < triCount; t++) {
          const a = idx.getX(t * 3), b = idx.getX(t * 3 + 1), c = idx.getX(t * 3 + 2);
          linesF[t] = `f ${a + vOffset}//${a + vnOffset} ${b + vOffset}//${b + vnOffset} ${c + vOffset}//${c + vnOffset}`;
        }
        chunks.push(linesF.join('\n'));
      }
      vOffset += count;
      vnOffset += count;
    }

    // 3. Visible 3D Props
    if (propMgr && Array.isArray(propMgr.props)) {
      const vp = new THREE.Vector3();
      const vn = new THREE.Vector3();
      for (const prop of propMgr.props) {
        if (!prop.visible || !prop.mesh) continue;
        prop.mesh.updateMatrixWorld(true);
        const g = prop.mesh.geometry;
        const pos = g.attributes.position;
        const norm = g.attributes.normal;
        const cnt = pos.count;
        normalMat.getNormalMatrix(prop.mesh.matrixWorld);
        chunks.push(`o ${prop.mesh.name}`);
        const lv = new Array(cnt);
        const lvn = new Array(cnt);
        for (let i = 0; i < cnt; i++) {
          vp.fromBufferAttribute(pos, i).applyMatrix4(prop.mesh.matrixWorld);
          lv[i] = `v ${vp.x.toFixed(5)} ${vp.y.toFixed(5)} ${vp.z.toFixed(5)}`;
          if (norm) {
            vn.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
          } else {
            vn.set(0, 1, 0);
          }
          lvn[i] = `vn ${vn.x.toFixed(5)} ${vn.y.toFixed(5)} ${vn.z.toFixed(5)}`;
        }
        chunks.push(lv.join('\n'));
        chunks.push(lvn.join('\n'));
        const triCount = g.index ? Math.floor(g.index.count / 3) : Math.floor(cnt / 3);
        const lf = new Array(triCount);
        for (let t = 0; t < triCount; t++) {
          const a = g.index ? g.index.getX(t * 3) : t * 3;
          const b = g.index ? g.index.getX(t * 3 + 1) : t * 3 + 1;
          const c = g.index ? g.index.getX(t * 3 + 2) : t * 3 + 2;
          lf[t] = `f ${a + vOffset}//${a + vnOffset} ${b + vOffset}//${b + vnOffset} ${c + vOffset}//${c + vnOffset}`;
        }
        chunks.push(lf.join('\n'));
        vOffset += cnt;
        vnOffset += cnt;
      }
    }

    return chunks.join('\n') + '\n';
  }
}
