import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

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
    this._nextId = 1;
  }

  async _fetchBuffer(gender) {
    const key = gender === 'female' ? 'female' : 'male';
    if (this.bufferCache.has(key)) {
      return this.bufferCache.get(key);
    }
    const url = `./assets/models/${key}.glb`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${url}: ${resp.status}`);
    }
    const buf = await resp.arrayBuffer();
    this.bufferCache.set(key, buf);
    return buf;
  }

  async _instantiateFigure(gender, id) {
    const buffer = await this._fetchBuffer(gender);
    const gltf = await new Promise((resolve, reject) => {
      this.loader.parse(buffer.slice(0), './assets/models/', resolve, reject);
    });

    const rootGroup = new THREE.Group();
    rootGroup.name = `Figure_${id}_${gender}`;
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
      throw new Error(`No SkinnedMesh found in ${gender}.glb`);
    }

    // Create dedicated material with smooth procedural studio garment shader
    const spec = MATERIAL_MODES[this.materialMode];
    const uniforms = {
      uShowGarment: { value: spec.vertexColors ? 1.0 : 0.0 },
      uIsFemale: { value: gender === 'female' ? 1.0 : 0.0 },
      uHeight: { value: gender === 'female' ? 1.645 : 1.764 },
      uGarmentColor: { value: new THREE.Color(0x282b31) },
      uTrimColor: { value: new THREE.Color(0x16181c) },
    };
    const mat = new THREE.MeshStandardMaterial({
      color: spec.color,
      vertexColors: true,
      roughness: spec.roughness,
      metalness: spec.metalness,
      wireframe: this.wireframe,
    });
    mat.userData.studioUniforms = uniforms;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vRestPos;\nvarying float vTorsoMask;'
        )
        .replace(
          '#include <color_vertex>',
          '#include <color_vertex>\nvRestPos = position;\nvTorsoMask = 1.0;\n#ifdef USE_COLOR\n  vTorsoMask = vColor.r;\n  vColor = vec3(1.0);\n#endif'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRestPos;
          varying float vTorsoMask;
          uniform float uShowGarment;
          uniform float uIsFemale;
          uniform float uHeight;
          uniform vec3 uGarmentColor;
          uniform vec3 uTrimColor;`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (uShowGarment > 0.5 && vTorsoMask > 0.45) {
            float ry = vRestPos.y / max(uHeight, 0.5);
            float ax = abs(vRestPos.x);
            // Boxer-briefs / athletic shorts (hip crest to mid-upper thigh)
            float waistY = 0.532 - 0.012 * cos(clamp(ax / 0.16, 0.0, 1.0) * 1.5708) * step(0.0, vRestPos.z);
            float legY = 0.415 + 0.014 * smoothstep(0.0, 0.14, ax);
            float inShorts = smoothstep(legY - 0.004, legY + 0.004, ry) * (1.0 - smoothstep(waistY - 0.004, waistY + 0.004, ry)) * (1.0 - smoothstep(0.21, 0.23, ax));
            float inShortsTrim = max(
              smoothstep(waistY - 0.014, waistY - 0.010, ry) * (1.0 - smoothstep(waistY - 0.002, waistY + 0.002, ry)),
              smoothstep(legY - 0.002, legY + 0.002, ry) * (1.0 - smoothstep(legY + 0.007, legY + 0.011, ry))
            ) * inShorts;

            float inTop = 0.0;
            float inTopTrim = 0.0;
            if (uIsFemale > 0.5) {
              float topBot = 0.678;
              float topTop = 0.772 - 0.024 * (1.0 - smoothstep(0.02, 0.11, ax)) * smoothstep(-0.02, 0.08, vRestPos.z);
              inTop = smoothstep(topBot - 0.004, topBot + 0.004, ry) * (1.0 - smoothstep(topTop - 0.004, topTop + 0.004, ry)) * (1.0 - smoothstep(0.165, 0.185, ax));
              inTopTrim = smoothstep(topBot - 0.002, topBot + 0.002, ry) * (1.0 - smoothstep(topBot + 0.008, topBot + 0.012, ry)) * inTop;
            }

            float fabricMask = clamp(max(inShorts, inTop), 0.0, 1.0);
            float trimMask = clamp(max(inShortsTrim, inTopTrim), 0.0, 1.0);
            vec3 gCol = mix(uGarmentColor, uTrimColor, trimMask);
            diffuseColor.rgb = mix(diffuseColor.rgb, gCol, fabricMask);
          }`
        );
    };
    skinnedMesh.material = mat;

    // Ensure world matrices & rest world quaternions are computed
    rootGroup.updateMatrixWorld(true);
    const restWorldQuats = {};
    for (const [name, bone] of Object.entries(bones)) {
      const wq = new THREE.Quaternion();
      bone.getWorldQuaternion(wq);
      restWorldQuats[name] = wq;
    }

    return {
      id,
      gender,
      rootGroup,
      skinnedMesh,
      material: mat,
      bones,
      restQuats,
      restPos,
      restWorldQuats,
      headScale: 1.0,
      scale: 1.0,
    };
  }

  async spawnPrimary(gender = 'male') {
    const id = `fig-${this._nextId++}`;
    const fig = await this._instantiateFigure(gender, id);
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.activeFigureId = id;
    return fig;
  }

  async addSecondFigure(gender = 'female') {
    if (this.figures.length >= 2) {
      return this.figures[1];
    }
    const primary = this.figures[0];
    if (primary && Math.abs(primary.rootGroup.position.x) < 0.05) {
      primary.rootGroup.position.x = -0.45;
    }
    const id = `fig-${this._nextId++}`;
    const fig = await this._instantiateFigure(gender, id);
    fig.rootGroup.position.x = 0.45;
    this.figures.push(fig);
    this.scene.add(fig.rootGroup);
    this.activeFigureId = id;
    return fig;
  }

  removeExtraFigures() {
    if (this.figures.length <= 1) return false;
    while (this.figures.length > 1) {
      const fig = this.figures.pop();
      this.scene.remove(fig.rootGroup);
      fig.material.dispose();
    }
    this.figures[0].rootGroup.position.x = 0;
    this.activeFigureId = this.figures[0].id;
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

  async switchActiveGender(newGender) {
    const cur = this.getActiveFigure();
    if (!cur || cur.gender === newGender) return cur;

    const savedPose = this.exportFigurePose(cur);
    const idx = this.figures.indexOf(cur);
    const nextFig = await this._instantiateFigure(newGender, cur.id);
    nextFig.rootGroup.position.copy(cur.rootGroup.position);

    this.scene.remove(cur.rootGroup);
    cur.material.dispose();

    this.figures[idx] = nextFig;
    this.scene.add(nextFig.rootGroup);
    this.applyFigurePose(nextFig, savedPose, { ignoreGender: true });
    this.snapFeetToGround(nextFig);
    return nextFig;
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

  setHeadScale(fig, headScale) {
    if (!fig || !fig.bones.head) return;
    fig.headScale = headScale;
    fig.bones.head.scale.setScalar(headScale);
    fig.rootGroup.updateMatrixWorld(true);
  }

  resetFigurePose(fig) {
    if (!fig) return;
    for (const [name, bone] of Object.entries(fig.bones)) {
      bone.quaternion.copy(fig.restQuats[name]);
      bone.position.copy(fig.restPos[name]);
    }
    fig.rootGroup.position.y = 0;
    fig.rootGroup.position.z = 0;
    fig.rootGroup.updateMatrixWorld(true);
  }

  snapFeetToGround(fig) {
    if (!fig) return;
    fig.rootGroup.updateMatrixWorld(true);
    const mesh = fig.skinnedMesh;
    const count = mesh.geometry.attributes.position.count;
    const tmp = new THREE.Vector3();
    let minY = Infinity;
    for (let i = 0; i < count; i += 4) {
      mesh.getVertexPosition(i, tmp);
      tmp.applyMatrix4(mesh.matrixWorld);
      if (tmp.y < minY) minY = tmp.y;
    }
    if (Number.isFinite(minY)) {
      fig.rootGroup.position.y -= minY;
      fig.rootGroup.updateMatrixWorld(true);
    }
  }

  /**
   * Export relative bone rotation deltas from rest pose so poses transfer seamlessly across Male/Female.
   */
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
      gender: fig.gender,
      rootPos: fig.rootGroup.position.toArray(),
      scale: fig.scale,
      headScale: fig.headScale,
      pelvisOffset,
      deltas,
    };
  }

  applyFigurePose(fig, poseData, { ignoreGender = false } = {}) {
    if (!fig || !poseData) return;
    if (poseData.rootPos && !ignoreGender) {
      fig.rootGroup.position.fromArray(poseData.rootPos);
    }
    if (typeof poseData.scale === 'number') {
      this.setFigureScale(fig, poseData.scale);
    }
    if (typeof poseData.headScale === 'number') {
      this.setHeadScale(fig, poseData.headScale);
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

    if (fig.bones.pelvis && poseData.pelvisOffset) {
      fig.bones.pelvis.position.copy(fig.restPos.pelvis).add(
        new THREE.Vector3().fromArray(poseData.pelvisOffset)
      );
    }
    fig.rootGroup.updateMatrixWorld(true);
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
}
