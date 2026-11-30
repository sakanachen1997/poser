import * as THREE from 'three';

export const LIGHTING_PRESETS = [
  {
    id: 'studio_blue',
    name: '经典蓝调影棚',
    sub: '默认 · 雕塑侧逆立体光',
    azimuth: 78,
    elevation: 34,
    intensity: 3.0,
    ambient: 0.52,
    rim: 0.28,
    color: '#fbfcff',
    shadows: true,
  },
  {
    id: 'rembrandt',
    name: '伦勃朗三角光',
    sub: '强明暗立体雕塑',
    azimuth: -42,
    elevation: 36,
    intensity: 3.1,
    ambient: 0.45,
    rim: 0.45,
    color: '#ffe8cc',
    shadows: true,
  },
  {
    id: 'top_noon',
    name: '正午高顶光',
    sub: '强调眉弓胸腹投影',
    azimuth: 18,
    elevation: 74,
    intensity: 2.8,
    ambient: 0.72,
    rim: 0.15,
    color: '#ffffff',
    shadows: true,
  },
  {
    id: 'dramatic_rim',
    name: '戏剧轮廓逆光',
    sub: '边缘高光剪影',
    azimuth: 148,
    elevation: 28,
    intensity: 3.2,
    ambient: 0.35,
    rim: 1.45,
    color: '#ffd9b3',
    shadows: true,
  },
  {
    id: 'cool_warm',
    name: '冷暖双色光',
    sub: '暖主光 + 冷轮廓',
    azimuth: 64,
    elevation: 32,
    intensity: 2.7,
    ambient: 0.68,
    rim: 1.25,
    color: '#ffcf96',
    rimColor: '#88c4ff',
    rimFollow: true,
    shadows: true,
  },
  {
    id: 'stage_dual',
    name: '戏剧舞台双光',
    sub: '强对比暖橙主光 + 冰蓝辅光',
    azimuth: 58,
    elevation: 24,
    intensity: 3.1,
    ambient: 0.34,
    rim: 1.9,
    color: '#ffae66',
    rimColor: '#4da6ff',
    rimFollow: false,
    rimAzimuth: -115,
    rimElevation: 26,
    rimPointMode: true,
    shadows: true,
  },
  {
    id: 'under_mystery',
    name: '低角悬疑仰光',
    sub: '恐怖/张力仰视打光',
    azimuth: -28,
    elevation: 6,
    intensity: 2.9,
    ambient: 0.3,
    rim: 0.95,
    color: '#e8efff',
    rimColor: '#7ca8ff',
    rimFollow: true,
    shadows: true,
  },
];

export class StudioLighting {
  constructor(studioScene, onChange) {
    this.studioScene = studioScene;
    this.scene = studioScene.scene;
    this.onChange = onChange;

    this.state = {
      azimuth: 78,
      elevation: 34,
      intensity: 3.0,
      ambient: 0.52,
      rim: 0.28,
      color: '#fbfcff',
      rimColor: '#aad2ff',
      rimFollow: true,
      rimAzimuth: -102,
      rimElevation: 24,
      rimPointMode: false,
      shadows: true,
      gizmoVisible: true,
    };

    // Cool sky fill + blue bounce ground gives classic Magic Poser blue core shadows
    // Calibrated against the reference: shadow side ~ sRGB(55,70,100), lit side ~ (210,217,239).
    // Saturated blue sky fill, dark blue bounce; only a small neutral IBL for gentle form variation.
    this.hemiLight = new THREE.HemisphereLight(0xa9c8ff, 0x3c5080, this.state.ambient);
    this.scene.add(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight(0x7ea4de, 0.22);
    this.scene.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight(this.state.color, this.state.intensity);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 0.4;
    this.keyLight.shadow.camera.far = 14;
    const d = 2.4;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d + 0.3;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.00025;
    this.keyLight.shadow.normalBias = 0.015;
    this.keyLight.target.position.set(0, 0.9, 0);
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimDirLight = new THREE.DirectionalLight(this.state.rimColor, this.state.rim);
    this.rimDirLight.target.position.set(0, 1.0, 0);
    this.scene.add(this.rimDirLight);
    this.scene.add(this.rimDirLight.target);

    this.rimPointLight = new THREE.PointLight(this.state.rimColor, 0, 10, 1.4);
    this.scene.add(this.rimPointLight);
    this.rimLight = this.rimDirLight;

    this._buildGoldenTripleArrowGizmo();
    this._applyState();
    this._bindGizmoInteraction();
  }

  _buildGoldenTripleArrowGizmo() {
    this.gizmoGroup = new THREE.Group();
    this.gizmoGroup.name = 'LightDirectionGizmo';

    const shaftMat = new THREE.MeshStandardMaterial({
      color: 0xe9c230,
      emissive: 0x6e5200,
      roughness: 0.32,
      metalness: 0.42,
    });
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0xf4cf3e,
      emissive: 0x7d5e00,
      roughness: 0.25,
      metalness: 0.45,
    });

    // 3 parallel arrows staggered diagonally just like reference screenshot
    const offsets = [
      [0.0, 0.055, 0.0],
      [0.055, 0.0, 0.04],
      [-0.055, -0.045, -0.035],
    ];

    this.arrowMeshes = [];
    for (const [ox, oy, oz] of offsets) {
      const arrow = new THREE.Group();
      const shaftGeo = new THREE.CylinderGeometry(0.0075, 0.0075, 0.24, 10);
      shaftGeo.rotateX(Math.PI / 2);
      const shaft = new THREE.Mesh(shaftGeo, shaftMat);
      shaft.position.z = -0.12;

      const coneGeo = new THREE.ConeGeometry(0.022, 0.068, 14);
      coneGeo.rotateX(Math.PI / 2);
      const cone = new THREE.Mesh(coneGeo, tipMat);
      cone.position.z = 0.022;

      arrow.add(shaft, cone);
      arrow.position.set(ox, oy, oz);
      this.gizmoGroup.add(arrow);
      this.arrowMeshes.push(shaft, cone);
    }

    // Invisible generous sphere for easy pointer hit testing
    const hitGeo = new THREE.SphereGeometry(0.24, 12, 10);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.hitSphere = new THREE.Mesh(hitGeo, hitMat);
    this.hitSphere.position.set(0, 0, -0.07);
    this.gizmoGroup.add(this.hitSphere);

    this.scene.add(this.gizmoGroup);
  }

  _bindGizmoInteraction() {
    const canvas = this.studioScene.canvas;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    this.draggingGizmo = false;
    let lastX = 0;
    let lastY = 0;

    const getHit = (clientX, clientY) => {
      if (!this.gizmoGroup.visible) return false;
      const rect = canvas.getBoundingClientRect();
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.studioScene.camera);
      const hits = raycaster.intersectObject(this.hitSphere, false);
      return hits.length > 0;
    };

    this.hitTest = (clientX, clientY) => getHit(clientX, clientY);

    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return;
        if (getHit(e.clientX, e.clientY)) {
          this.draggingGizmo = true;
          lastX = e.clientX;
          lastY = e.clientY;
          this.studioScene.controls.enabled = false;
          canvas.setPointerCapture(e.pointerId);
          e.stopPropagation();
        }
      },
      true
    );

    canvas.addEventListener('pointermove', (e) => {
      if (!this.draggingGizmo) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      let az = this.state.azimuth - dx * 0.55;
      if (az > 180) az -= 360;
      if (az < -180) az += 360;
      const el = Math.max(5, Math.min(88, this.state.elevation - dy * 0.45));
      this.setState({ azimuth: Math.round(az), elevation: Math.round(el) }, false);
    });

    const endDrag = () => {
      if (!this.draggingGizmo) return;
      this.draggingGizmo = false;
      this.studioScene.controls.enabled = true;
      if (this.onChange) this.onChange(this.getState(), true);
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }

  _applyState() {
    const azRad = THREE.MathUtils.degToRad(this.state.azimuth);
    const elRad = THREE.MathUtils.degToRad(this.state.elevation);

    const dir = new THREE.Vector3(
      Math.cos(elRad) * Math.sin(azRad),
      Math.sin(elRad),
      Math.cos(elRad) * Math.cos(azRad)
    ).normalize();

    const targetCenter = new THREE.Vector3(0, 0.92, 0);
    this.keyLight.position.copy(targetCenter).addScaledVector(dir, 5.5);
    this.keyLight.intensity = this.state.intensity;
    this.keyLight.color.set(this.state.color);
    this.keyLight.castShadow = this.state.shadows;

    // Fill = image-based light (directional variation keeps the form readable inside the shadow)
    // + a weaker cool hemisphere for the blue shadow tint. A strong flat hemisphere/ambient
    // fill (the old setup) lit every shadow plane to the same value and flattened the sculpt.
    this.hemiLight.intensity = this.state.ambient * 1.25;
    this.ambientLight.intensity = 0.0;
    const envI = this.state.ambient * 0.18;
    this.studioScene.envIntensity = envI;
    this.scene.traverse((o) => {
      if (o.isMesh && o.material && o.material.isMeshStandardMaterial && o.material.envMapIntensity !== envI) {
        o.material.envMapIntensity = envI;
      }
    });

    const rimDir = this.state.rimFollow
      ? new THREE.Vector3(-dir.x, Math.max(0.25, dir.y * 0.65), -dir.z).normalize()
      : (() => {
          const raz = THREE.MathUtils.degToRad(this.state.rimAzimuth ?? -102);
          const rel = THREE.MathUtils.degToRad(this.state.rimElevation ?? 24);
          return new THREE.Vector3(
            Math.cos(rel) * Math.sin(raz),
            Math.sin(rel),
            Math.cos(rel) * Math.cos(raz)
          ).normalize();
        })();

    const rimClr = this.state.rimColor || '#aad2ff';
    this.rimDirLight.color.set(rimClr);
    this.rimPointLight.color.set(rimClr);

    if (this.state.rimPointMode) {
      this.rimDirLight.intensity = 0;
      this.rimPointLight.position.copy(targetCenter).addScaledVector(rimDir, 2.35);
      this.rimPointLight.intensity = this.state.rim * 3.2;
      this.rimLight = this.rimPointLight;
    } else {
      this.rimPointLight.intensity = 0;
      this.rimDirLight.position.copy(targetCenter).addScaledVector(rimDir, 4.0);
      this.rimDirLight.intensity = this.state.rim;
      this.rimLight = this.rimDirLight;
    }

    // Position 3-arrow gizmo along the light vector inside both portrait and landscape viewports
    const anchor = new THREE.Vector3(0.02, 1.24, 0);
    const gizmoPos = anchor.clone().addScaledVector(dir, 0.52);
    this.gizmoGroup.position.copy(gizmoPos);
    this.gizmoGroup.lookAt(anchor);
    this.gizmoGroup.visible = this.state.gizmoVisible;
  }

  setState(partial, commit = true) {
    Object.assign(this.state, partial);
    this._applyState();
    if (this.onChange) this.onChange(this.getState(), commit);
  }

  applyPreset(presetId) {
    const p = LIGHTING_PRESETS.find((item) => item.id === presetId);
    if (!p) return;
    this.setState(
      {
        azimuth: p.azimuth,
        elevation: p.elevation,
        intensity: p.intensity,
        ambient: p.ambient,
        rim: p.rim,
        color: p.color,
        rimColor: p.rimColor || '#aad2ff',
        rimFollow: p.rimFollow !== undefined ? p.rimFollow : true,
        rimAzimuth: p.rimAzimuth !== undefined ? p.rimAzimuth : -102,
        rimElevation: p.rimElevation !== undefined ? p.rimElevation : 24,
        rimPointMode: !!p.rimPointMode,
        shadows: p.shadows,
      },
      true
    );
  }

  getState() {
    return {
      azimuth: this.state.azimuth,
      elevation: this.state.elevation,
      intensity: this.state.intensity,
      ambient: this.state.ambient,
      rim: this.state.rim,
      color: this.state.color,
      rimColor: this.state.rimColor,
      rimFollow: this.state.rimFollow,
      rimAzimuth: this.state.rimAzimuth,
      rimElevation: this.state.rimElevation,
      rimPointMode: this.state.rimPointMode,
      shadows: this.state.shadows,
    };
  }

  setGizmoVisible(visible) {
    this.state.gizmoVisible = visible;
    this.gizmoGroup.visible = visible;
  }
}
