import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { composeSwingTwistY, decomposeSwingTwistY } from './joints.js';

export const MODEL_CATALOG = {
  // detailMap: multires level 1<-3 sculpt bake (tools/bake_studio_detail_maps.py): RG = normal, B = cavity
  // fixHeadPivot: the automatic rig placed the head joint ~6 cm too far forward (inside the cheek) and
  // ~3 cm too low; it is moved to the atlanto-occipital joint at load time (see _refineHeadRig).
  studio_male: { key: 'studio_male', gender: 'male', label: 'Blender 精雕男性', file: 'studio_male.glb', pro: true, family: 'studio', detailMap: 'studio_male_detail.webp', garmentAnchor: 'crotch', fixHeadPivot: true },
  studio_female: { key: 'studio_female', gender: 'female', label: 'Blender 精雕女性', file: 'studio_female.glb', pro: true, family: 'studio', detailMap: 'studio_female_detail.webp', garmentAnchor: 'crotch', fixHeadPivot: true },
  male_anat: { key: 'male_anat', gender: 'male', label: '写实男性 解剖版', file: 'male_anat.glb', pro: true, family: 'anat' },
  female_anat: { key: 'female_anat', gender: 'female', label: '写实女性 解剖版', file: 'female_anat.glb', pro: true, family: 'anat' },
  male_pro: { key: 'male_pro', gender: 'male', label: '写实男性 Pro', file: 'male_pro.glb', pro: true, family: 'pro' },
  female_pro: { key: 'female_pro', gender: 'female', label: '写实女性 Pro', file: 'female_pro.glb', pro: true, family: 'pro' },
  male: { key: 'male', gender: 'male', label: '经典男性', file: 'male.glb', pro: false, family: 'classic' },
  female: { key: 'female', gender: 'female', label: '经典女性', file: 'female.glb', pro: false, family: 'classic' },
};

export const DEFAULT_MODEL = 'studio_male';

/** Same model family (studio / anat / pro / classic) in the other gender. */
export function modelKeyFor(gender, family) {
  const hit = Object.values(MODEL_CATALOG).find((m) => m.gender === gender && m.family === family);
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
    dqsFromMatrix( bindMatrixInverse * boneMatX * bindMatrix, r0, d0, s0 );
    dqsFromMatrix( bindMatrixInverse * boneMatY * bindMatrix, r1, d1, s1 );
    dqsFromMatrix( bindMatrixInverse * boneMatZ * bindMatrix, r2, d2, s2 );
    dqsFromMatrix( bindMatrixInverse * boneMatW * bindMatrix, r3, d3, s3 );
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
    .replace('#include <skinning_vertex>', DQS_SKINNING);
}

export class MannequinManager {
  constructor(studioScene) {
    this.studioScene = studioScene;
    this.scene = studioScene.scene;
    this.loader = new GLTFLoader();
    this.bufferCache = new Map();
    this.figures = [];
    this.activeFigureId = null;
    this.materialMode = 'plaster_shorts';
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
    this._atlasPromise = null;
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
  _refineBodyWeights(mesh, bones, cacheKey) {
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
    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
    }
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

    // 3. Gather bone metadata (head, fingers, and roll-twin pairs)
    const headIdx = skel.bones.findIndex((b) => b.name === 'head');
    const fingerSet = new Uint8Array(nB);
    const FINGER_RE = /^(thumb|index|middle|ring|pinky)_0[123]_[lr]$/;
    for (let b = 0; b < nB; b++) {
      if (FINGER_RE.test(skel.bones[b].name)) fingerSet[b] = 1;
    }
    const rollPairs = [
      ['upperarm_l', 'upperarm_roll_l'],
      ['upperarm_r', 'upperarm_roll_r'],
      ['thigh_l', 'thigh_roll_l'],
      ['thigh_r', 'thigh_roll_r'],
    ]
      .map(([a, b]) => [
        skel.bones.findIndex((bn) => bn.name === a),
        skel.bones.findIndex((bn) => bn.name === b),
      ])
      .filter(([a, b]) => a >= 0 && b >= 0);

    // 4. Populate dense weights per topological vertex and select transition vertices to smooth
    const W = new Float32Array(nTopo * nB);
    const smoothIdx = [];
    const smoothDeg = [];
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
      const headW = headIdx >= 0 ? W[off + headIdx] / (sum || 1) : 0;
      if (sum > 1e-6) {
        for (let b = 0; b < nB; b++) {
          const nw = W[off + b] / sum;
          W[off + b] = nw;
          if (nw > maxW) maxW = nw;
          if (fingerSet[b]) fingerW += nw;
        }
      }
      const isEye = col && col.getX(i) < 0.01 && headW > 0.99;
      if (!isEye && headW <= 0.5 && fingerW <= 0.02 && maxW < 0.96) {
        let deg = 0;
        for (let e = headEdge[t]; e >= 0; e = edgeNext[e]) deg++;
        if (deg > 0) {
          smoothIdx.push(t);
          smoothDeg.push(deg);
        }
      }
    }

    // 5. 5 passes of weld-aware Laplacian weight smoothing on joint transitions
    const Wnext = new Float32Array(W);
    const acc = new Float32Array(nB);
    const sCount = smoothIdx.length;
    for (let pass = 0; pass < 5; pass++) {
      for (let si = 0; si < sCount; si++) {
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
      for (let si = 0; si < sCount; si++) {
        const off = smoothIdx[si] * nB;
        for (let b = 0; b < nB; b++) W[off + b] = Wnext[off + b];
      }
    }

    // 6. Fold 5th-slot limb/roll twin in trunk junctions and write normalized Top-4 to all UV splits
    const topB = new Int32Array(nTopo * 4);
    const topW = new Float32Array(nTopo * 4);
    for (let t = 0; t < nTopo; t++) {
      const off = t * nB;
      let active = 0;
      for (let b = 0; b < nB; b++) {
        if (W[off + b] > 1e-3) active++;
      }
      if (active > 4) {
        for (let p = 0; p < rollPairs.length; p++) {
          const baseB = rollPairs[p][0];
          const rollB = rollPairs[p][1];
          const wb = W[off + baseB];
          const wr = W[off + rollB];
          if (wb > 0 && wr > 0 && wb + wr < 0.65) {
            W[off + rollB] = wr + wb;
            W[off + baseB] = 0;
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

  async _instantiateFigure(modelKey, id) {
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

    this._refineBodyWeights(skinnedMesh, bones, entry.key);
    const headHandleFix = this._refineHeadRig(skinnedMesh, bones, !!entry.fixHeadPivot);
    if (bones.head) restPos.head = bones.head.position.clone();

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
      if (userMeta.restElbowDeg && typeof userMeta.restElbowDeg[s] === 'number') {
        elbowDeg[s] = userMeta.restElbowDeg[s];
      } else if (restWorldPos[`upperarm_${s}`] && restWorldPos[`lowerarm_${s}`] && restWorldPos[`hand_${s}`]) {
        const u = restWorldPos[`lowerarm_${s}`].clone().sub(restWorldPos[`upperarm_${s}`]).normalize();
        const v = restWorldPos[`hand_${s}`].clone().sub(restWorldPos[`lowerarm_${s}`]).normalize();
        elbowDeg[s] = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(u.dot(v), -1, 1)));
      }
      if (userMeta.restArmDownDeg && typeof userMeta.restArmDownDeg[s] === 'number') {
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
      ? THREE.MathUtils.clamp(crotchY + (gender === 'female' ? 0.115 : 0.13), 0.50, 0.60)
      : THREE.MathUtils.clamp(pelvisRy + 0.032, 0.485, 0.548);
    const legY = THREE.MathUtils.clamp(kneeRy + (thighRy - kneeRy) * 0.60, 0.370, 0.440);
    // Anchor sports top to pelvis->neck torso span so internal spine placement differences (e.g. MHR vs Studio) stay aligned to the bust
    const topBot = THREE.MathUtils.clamp(pelvisRy + torsoSpan * 0.525, 0.640, 0.715);
    const topTop = THREE.MathUtils.clamp(pelvisRy + torsoSpan * 0.835, 0.742, 0.805);

    let detailTex = null;
    if (entry.detailMap) {
      try {
        const [atlas, tex] = await Promise.all([this._loadDetailAtlas(), this._loadDetailTexture(entry.detailMap)]);
        this._remapUVsToAtlas(skinnedMesh, atlas);
        detailTex = tex;
      } catch (err) {
        console.warn('Sculpt detail map unavailable, rendering without it:', err);
      }
    }

    const spec = MATERIAL_MODES[this.materialMode];
    const uniforms = {
      uShowGarment: { value: spec.vertexColors ? 1.0 : 0.0 },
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
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vRestPos;\nvarying float vTorsoMask;\nvarying float vCavityAO;'
        )
        .replace(
          '#include <color_vertex>',
          '#include <color_vertex>\nvRestPos = position;\nvTorsoMask = 1.0;\nvCavityAO = 1.0;\n#ifdef USE_COLOR\n  vTorsoMask = vColor.r;\n  vCavityAO = vColor.g;\n  vColor = vec3(1.0);\n#endif'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRestPos;
          varying float vTorsoMask;
          varying float vCavityAO;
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
        .replace('#include <opaque_fragment>', `${STUDY_FRAGMENT}\n#include <opaque_fragment>`)
        // Detail map packs only normal X/Y (B holds the cavity mask): rebuild Z here
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
            mapN.z = sqrt( max( 1.0 - dot( mapN.xy, mapN.xy ), 0.0 ) );
            mapN.xy *= normalScale;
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
            diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.58, 0.65, 0.80 ), _groove * 0.6 * uCavityStrength );
            diffuseColor.rgb *= 1.0 + _ridge * 0.05 * uCavityStrength;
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

    return {
      id,
      modelKey: entry.key,
      gender,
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
    };
  }

  async spawnPrimary(modelKey = DEFAULT_MODEL) {
    const id = `fig-${this._nextId++}`;
    const fig = await this._instantiateFigure(modelKey, id);
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.activeFigureId = id;
    return fig;
  }

  async addFigure(modelKey = null) {
    if (this.figures.length >= 4) {
      return this.figures[this.figures.length - 1];
    }
    const primary = this.figures[0];
    if (!modelKey) {
      const fam = primary && MODEL_CATALOG[primary.modelKey] ? MODEL_CATALOG[primary.modelKey].family : 'studio';
      const oppGender = primary && primary.gender === 'female' ? 'male' : 'female';
      modelKey = this.figures.length % 2 === 1 ? modelKeyFor(oppGender, fam) : (primary ? primary.modelKey : DEFAULT_MODEL);
    }
    if (this.figures.length === 1 && primary && Math.abs(primary.rootGroup.position.x) < 0.05) {
      primary.rootGroup.position.x = -0.45;
    }
    const slots = [
      [0, 0, 0],
      [0.45, 0, 0],
      [-0.85, 0, -0.35],
      [0.85, 0, -0.35],
    ];
    const slot = slots[this.figures.length] || [0.45 * this.figures.length, 0, -0.3];
    const id = `fig-${this._nextId++}`;
    const fig = await this._instantiateFigure(modelKey, id);
    fig.rootGroup.position.set(slot[0], slot[1], slot[2]);
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.activeFigureId = id;
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
    return fig;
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
    fig.material.dispose();
    if (fig.outline && fig.outline.material) fig.outline.material.dispose();
    if (this.activeFigureId === targetId) {
      this.activeFigureId = this.figures[0].id;
    }
    if (this.figures.length === 1 && Math.abs(Math.abs(this.figures[0].rootGroup.position.x) - 0.45) < 0.02) {
      this.figures[0].rootGroup.position.x = 0;
    }
    this.updateSelectionHighlight(null);
    return true;
  }

  removeExtraFigures() {
    if (this.figures.length <= 1) return false;
    while (this.figures.length > 1) {
      const fig = this.figures.pop();
      this.scene.remove(fig.rootGroup);
      fig.material.dispose();
      if (fig.outline && fig.outline.material) fig.outline.material.dispose();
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

  async switchActiveModel(newModelKey) {
    const cur = this.getActiveFigure();
    const targetKey = MODEL_CATALOG[newModelKey] ? newModelKey : DEFAULT_MODEL;
    if (!cur || cur.modelKey === targetKey) return cur;

    const savedPose = this.exportFigurePose(cur);
    const idx = this.figures.indexOf(cur);
    const nextFig = await this._instantiateFigure(targetKey, cur.id);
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
    cur.material.dispose();
    if (cur.outline && cur.outline.material) cur.outline.material.dispose();

    this.figures[idx] = nextFig;
    this.scene.add(nextFig.rootGroup);
    this.applyFigurePose(nextFig, savedPose, { ignoreRoot: true });
    this.snapFeetToGround(nextFig);
    this.updateSelectionHighlight(this.wholeSelectedFigureId);
    return nextFig;
  }

  async switchActiveGender(newGender) {
    const cur = this.getActiveFigure();
    const family = cur && MODEL_CATALOG[cur.modelKey] ? MODEL_CATALOG[cur.modelKey].family : 'studio';
    const targetKey = modelKeyFor(newGender, family);
    return this.switchActiveModel(targetKey);
  }

  setMaterialMode(modeKey) {
    const spec = MATERIAL_MODES[modeKey];
    if (!spec) return;
    this.materialMode = modeKey;
    for (const fig of this.figures) {
      fig.material.color.setHex(spec.color);
      fig.material.roughness = spec.roughness;
      fig.material.metalness = spec.metalness;
      if (fig.material.userData.studioUniforms) {
        fig.material.userData.studioUniforms.uShowGarment.value = spec.vertexColors ? 1.0 : 0.0;
      }
      fig.material.needsUpdate = true;
    }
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
    const showSel = !this._suppressSelectionOutline && !!wholeFigureSelectedId;
    if (showSel) {
      OUTLINE_UNIFORMS.uOutlineWidth.value = 0.0018;
    }
    for (const fig of this.figures) {
      if (!fig.outline) continue;
      if (showSel && fig.id === wholeFigureSelectedId) {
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
      gender: fig.gender,
      rootPos: fig.rootGroup.position.toArray(),
      rootRotY: Number(fig.rootGroup.rotation.y.toFixed(5)),
      scale: fig.scale,
      headScale: fig.headScale,
      muscleTension: fig.muscleTension,
      pelvisOffset,
      deltas,
    };
  }

  applyFigurePose(fig, poseData, { ignoreRoot = false } = {}) {
    if (!fig || !poseData) return;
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
    for (const s of ['l', 'r']) {
      const uRoll = fig.bones[`upperarm_roll_${s}`];
      const uRollRest = fig.restQuats[`upperarm_roll_${s}`];
      if (uRoll && uRollRest) {
        const phi = extractTwistY(`upperarm_${s}`);
        uRoll.quaternion
          .copy(uRollRest)
          .multiply(new THREE.Quaternion().setFromAxisAngle(yAxis, -0.68 * phi))
          .normalize();
      }

      const tRoll = fig.bones[`thigh_roll_${s}`];
      const tRollRest = fig.restQuats[`thigh_roll_${s}`];
      if (tRoll && tRollRest) {
        const phi = extractTwistY(`thigh_${s}`);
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
      setM(`shoulder_abd_${s}`, ramp(side * sh.tz, 110) * merged);
      setM(`shoulder_flex_${s}`, ramp(sh.tx, 110) * merged);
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
      wireframe: this.wireframe,
      figures: this.figures.map((f) => ({
        id: f.id,
        pose: this.exportFigurePose(f),
      })),
    };
  }

  applyAllSnapshot(snap) {
    if (!snap || !Array.isArray(snap.figures)) return;
    for (let i = 0; i < this.figures.length && i < snap.figures.length; i++) {
      this.applyFigurePose(this.figures[i], snap.figures[i].pose);
    }
    if (snap.activeId) {
      this.setActiveFigure(snap.activeId);
    }
  }

  /**
   * Evaluate exact CPU morph-target + bulge-clamped DQS/LBS vertex positions and normals in
   * mesh space, matching DQS_SKINBASE / DQS_SKINNING / DQS_SKINNORMAL bit-for-bit.
   */
  _bakeFigureMeshCPU(fig) {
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
      if (tr > 0) {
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
