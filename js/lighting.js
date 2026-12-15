import * as THREE from 'three';

const GIZMO_POS_KEY = 'posestudio.lightGizmoPos';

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

export const MAX_EXTRA_LIGHTS = 4;
export const EXTRA_LIGHT_TYPES = {
  point: { name: '点光源', defaults: { color: '#ffd9a8', intensity: 12, range: 0, shadows: false } },
  spot: { name: '聚光灯', defaults: { color: '#ffffff', intensity: 24, range: 0, angle: 26, penumbra: 0.35, shadows: true } },
};

export class StudioLighting {
  constructor(studioScene, onChange) {
    this.studioScene = studioScene;
    this.scene = studioScene.scene;
    this.onChange = onChange;

    this.state = {
      keyEnabled: true, // main (directional) light on / off (v10.4)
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
      // extra point / spot lights placed in the scene (v10.4): {id, type, enabled, pos, target, color,
      // intensity (cd), range (m, 0 = unlimited), angle (deg, spot), penumbra (spot), shadows}
      lights: [],
    };
    this._extra = new Map(); // id -> { type, light, gizmo, bulbHit, targetHit, ... }
    this._nextLightId = 1;
    this.selectedLightId = null;
    this.onExtraSelect = null;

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
    this._bindExtraLightInteraction();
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

    // v10.11 箭头尾部的白色小球 = 移动把手：拖它把箭头挪开（不改光的方向），免得挡住人偶的关节
    const knobMat = new THREE.MeshStandardMaterial({ color: 0xf6f1df, emissive: 0x3a3320, roughness: 0.4, metalness: 0.1 });
    this.moveKnob = new THREE.Mesh(new THREE.SphereGeometry(0.032, 16, 12), knobMat);
    this.moveKnob.position.set(0, 0, -0.29);
    this.gizmoGroup.add(this.moveKnob);
    this.arrowMeshes.push(this.moveKnob);
    this.moveHit = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
    this.moveHit.position.copy(this.moveKnob.position);
    this.gizmoGroup.add(this.moveHit);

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
    let moveDrag = null; // v10.11 移动箭头：{ plane, offset }

    const setRay = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.studioScene.camera);
    };
    const getHit = (clientX, clientY) => {
      if (!this.gizmoGroup.visible) return false;
      setRay(clientX, clientY);
      return raycaster.intersectObjects([this.moveHit, this.hitSphere], false).length > 0;
    };
    const onMoveKnob = (clientX, clientY) => {
      setRay(clientX, clientY);
      return raycaster.intersectObject(this.moveHit, false).length > 0;
    };

    this.hitTest = (clientX, clientY) => getHit(clientX, clientY) || !!this._pickExtraHandle(clientX, clientY);

    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return;
        if (getHit(e.clientX, e.clientY)) {
          this.draggingGizmo = true;
          lastX = e.clientX;
          lastY = e.clientY;
          moveDrag = null;
          // 尾部小球，或按住 Shift 拖箭头：在正对镜头的平面里移动箭头
          if (e.shiftKey || onMoveKnob(e.clientX, e.clientY)) {
            const P = this.gizmoGroup.position.clone();
            const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.studioScene.camera.getWorldDirection(new THREE.Vector3()), P);
            setRay(e.clientX, e.clientY);
            const hit = new THREE.Vector3();
            if (raycaster.ray.intersectPlane(plane, hit)) moveDrag = { plane, offset: P.sub(hit), moved: false };
          }
          this.studioScene.controls.enabled = false;
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch (_) {
            /* synthetic events have no capturable pointer */
          }
          e.stopPropagation();
        }
      },
      true
    );

    canvas.addEventListener('pointermove', (e) => {
      if (!this.draggingGizmo) return;
      if (moveDrag) {
        setRay(e.clientX, e.clientY);
        const hit = new THREE.Vector3();
        if (!raycaster.ray.intersectPlane(moveDrag.plane, hit)) return;
        const p = hit.add(moveDrag.offset);
        p.y = Math.max(0.05, p.y);
        moveDrag.moved = true;
        this.setGizmoPosition(p, false);
        return;
      }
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
      if (moveDrag) {
        const moved = moveDrag.moved;
        moveDrag = null;
        if (moved) this.setGizmoPosition(this.gizmoGroup.position, true);
        return; // 只挪了箭头，灯光没变，不进撤销历史
      }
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
    const keyOn = this.state.keyEnabled !== false;
    this.keyLight.visible = keyOn;
    this.keyLight.intensity = keyOn ? this.state.intensity : 0;
    this.keyLight.color.set(this.state.color);
    this.keyLight.castShadow = keyOn && this.state.shadows;
    // dim the golden arrows while the main light is off (they still drag its direction)
    for (const m of this.arrowMeshes || []) {
      if (m.material.transparent !== !keyOn) m.material.needsUpdate = true;
      m.material.transparent = !keyOn;
      m.material.opacity = keyOn ? 1 : 0.3;
    }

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
    if (this.gizmoPos === undefined) this.gizmoPos = this._loadGizmoPos();
    // 用户挪过箭头：留在那里，只转方向（平行光的方向和箭头放在哪儿无关）
    const gizmoPos = this.gizmoPos ? this.gizmoPos.clone() : anchor.clone().addScaledVector(dir, 0.52);
    this.gizmoGroup.position.copy(gizmoPos);
    this.gizmoGroup.lookAt(gizmoPos.clone().sub(dir));
    this.gizmoGroup.visible = this.state.gizmoVisible;
    this._syncExtraLights();
  }

  // ---------------------------------------------------------------- extra point / spot lights

  /** Add a point or spot light around `center` (the figure being lit); returns its id. */
  addExtraLight(type = 'point', center = [0, 0.95, 0], commit = true) {
    if (!EXTRA_LIGHT_TYPES[type] || this.state.lights.length >= MAX_EXTRA_LIGHTS) return null;
    const used = new Set(this.state.lights.map((l) => l.id));
    let id;
    do id = `light-${this._nextLightId++}`; while (used.has(id));
    // spread new lights around the subject: front-left, front-right, back-left, back-right
    const slot = [-55, 55, -140, 140][this.state.lights.length % 4];
    const a = THREE.MathUtils.degToRad(slot);
    const r = type === 'spot' ? 1.6 : 1.2; // close enough to stay in the default framing
    const light = {
      id,
      type,
      enabled: true,
      pos: [center[0] + r * Math.sin(a), center[1] + (type === 'spot' ? 0.9 : 0.4), center[2] + r * Math.cos(a)].map((v) => +v.toFixed(3)),
      target: [center[0], center[1], center[2]].map((v) => +v.toFixed(3)),
      ...EXTRA_LIGHT_TYPES[type].defaults,
    };
    this.selectedLightId = id;
    this.setState({ lights: [...this.state.lights, light] }, commit);
    return id;
  }

  removeExtraLight(id, commit = true) {
    if (!this.state.lights.some((l) => l.id === id)) return false;
    if (this.selectedLightId === id) this.selectedLightId = null;
    this.setState({ lights: this.state.lights.filter((l) => l.id !== id) }, commit);
    return true;
  }

  updateExtraLight(id, partial, commit = false) {
    const lights = this.state.lights.map((l) => (l.id === id ? { ...l, ...partial } : l));
    this.setState({ lights }, commit);
  }

  getExtraLight(id) {
    return this.state.lights.find((l) => l.id === id) || null;
  }

  selectExtraLight(id) {
    this.selectedLightId = id && this.getExtraLight(id) ? id : null;
    this._syncExtraLights();
    if (this.onExtraSelect) this.onExtraSelect(this.selectedLightId);
  }

  _makeExtraEntry(cfg) {
    const e = { type: cfg.type };
    if (cfg.type === 'spot') {
      e.light = new THREE.SpotLight(0xffffff, 1, 0, Math.PI / 6, 0.3, 2);
      e.light.shadow.mapSize.set(1024, 1024);
      this.scene.add(e.light.target);
    } else {
      e.light = new THREE.PointLight(0xffffff, 1, 0, 2);
      e.light.shadow.mapSize.set(512, 512);
    }
    e.light.name = `ExtraLight_${cfg.id}`;
    e.light.shadow.camera.near = 0.05;
    e.light.shadow.camera.far = 14;
    e.light.shadow.bias = -0.0004;
    e.light.shadow.normalBias = 0.02;
    this.scene.add(e.light);

    // viewport handle: a bulb in the light colour (+ cone outline, aim line and aim dot for spots)
    const noPick = (o) => {
      o.raycast = () => {};
      return o;
    };
    e.gizmo = new THREE.Group();
    e.gizmo.name = `ExtraLightGizmo_${cfg.id}`;
    e.bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    e.bulb = noPick(new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), e.bulbMat));
    e.halo = noPick(
      new THREE.Mesh(
        new THREE.SphereGeometry(0.075, 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xf4cf3e, wireframe: true, transparent: true, opacity: 0.85 })
      )
    );
    e.bulbHit = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
    e.bulbHit.userData.extraLight = { id: cfg.id, part: 'pos' };
    e.head = new THREE.Group();
    e.head.add(e.bulb, e.halo, e.bulbHit);
    e.gizmo.add(e.head);
    if (cfg.type === 'spot') {
      e.coneMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.35 });
      const cone = new THREE.ConeGeometry(1, 1, 20, 1, true);
      cone.translate(0, -0.5, 0); // apex at origin, opening along -Y
      cone.rotateX(-Math.PI / 2); // opening along +Z (towards the target after lookAt)
      e.cone = noPick(new THREE.Mesh(cone, e.coneMat));
      e.head.add(e.cone);
      e.lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      e.line = noPick(
        new THREE.LineSegments(e.lineGeo, new THREE.LineDashedMaterial({ color: 0xf4cf3e, dashSize: 0.05, gapSize: 0.035 }))
      );
      e.gizmo.add(e.line);
      e.aim = new THREE.Group();
      e.aim.add(
        noPick(new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 10), new THREE.MeshBasicMaterial({ color: 0xf4cf3e })))
      );
      e.targetHit = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
      e.targetHit.userData.extraLight = { id: cfg.id, part: 'target' };
      e.aim.add(e.targetHit);
      e.gizmo.add(e.aim);
    }
    this.scene.add(e.gizmo);
    return e;
  }

  _disposeExtraEntry(e) {
    this.scene.remove(e.light);
    if (e.light.target && e.light.isSpotLight) this.scene.remove(e.light.target);
    e.light.dispose?.();
    this.scene.remove(e.gizmo);
    e.gizmo.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }

  _syncExtraLights() {
    if (!this._extra) return;
    const lights = Array.isArray(this.state.lights) ? this.state.lights : [];
    const keep = new Set(lights.map((l) => l.id));
    for (const [id, e] of this._extra) {
      const cfg = lights.find((l) => l.id === id);
      if (!keep.has(id) || !cfg || cfg.type !== e.type) {
        this._disposeExtraEntry(e);
        this._extra.delete(id);
      }
    }
    if (this.selectedLightId && !keep.has(this.selectedLightId)) this.selectedLightId = null;
    for (const cfg of lights) {
      const m = /^light-(\d+)$/.exec(cfg.id || '');
      if (m) this._nextLightId = Math.max(this._nextLightId, Number(m[1]) + 1);
      let e = this._extra.get(cfg.id);
      if (!e) {
        e = this._makeExtraEntry(cfg);
        this._extra.set(cfg.id, e);
      }
      const L = e.light;
      const on = cfg.enabled !== false;
      L.visible = on;
      L.color.set(cfg.color || '#ffffff');
      L.intensity = Math.max(0, Number(cfg.intensity) || 0);
      L.distance = Math.max(0, Number(cfg.range) || 0);
      L.decay = 2;
      L.castShadow = on && !!cfg.shadows;
      L.position.fromArray(cfg.pos);
      const tgt = new THREE.Vector3().fromArray(cfg.target || [0, 1, 0]);
      if (L.isSpotLight) {
        L.angle = THREE.MathUtils.degToRad(Math.max(2, Math.min(85, Number(cfg.angle) || 26)));
        L.penumbra = Math.max(0, Math.min(1, Number(cfg.penumbra) || 0));
        L.target.position.copy(tgt);
        L.target.updateMatrixWorld(true);
      }

      // handle
      const sel = this.selectedLightId === cfg.id;
      e.gizmo.visible = this.state.gizmoVisible;
      e.head.position.copy(L.position);
      e.bulbMat.color.set(on ? cfg.color || '#ffffff' : '#555a66');
      e.halo.visible = sel;
      if (L.isSpotLight) {
        e.head.lookAt(tgt);
        const dist = L.position.distanceTo(tgt);
        const len = Math.min(0.55, Math.max(0.15, dist * 0.35));
        e.cone.scale.set(len * Math.tan(L.angle), len * Math.tan(L.angle), len);
        e.coneMat.color.set(on ? cfg.color || '#ffffff' : '#555a66');
        e.coneMat.opacity = sel ? 0.6 : 0.3;
        e.aim.position.copy(tgt);
        e.aim.visible = sel;
        e.line.visible = sel;
        const pa = e.lineGeo.attributes.position;
        pa.setXYZ(0, L.position.x, L.position.y, L.position.z);
        pa.setXYZ(1, tgt.x, tgt.y, tgt.z);
        pa.needsUpdate = true;
        e.lineGeo.computeBoundingSphere();
        e.line.computeLineDistances();
      }
    }
  }

  /** {id, part: 'pos'|'target'} of the extra-light handle under the pointer, or null. */
  _pickExtraHandle(clientX, clientY) {
    if (!this._extra || !this._extra.size || !this.state.gizmoVisible) return null;
    const canvas = this.studioScene.canvas;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.studioScene.camera);
    const targets = [];
    for (const e of this._extra.values()) {
      if (!e.gizmo.visible) continue;
      targets.push(e.bulbHit);
      if (e.targetHit && e.aim.visible) targets.push(e.targetHit);
    }
    const hits = rc.intersectObjects(targets, false);
    if (!hits.length) return null;
    // the aim dot wins when it overlaps the bulb of the selected spot
    const tHit = hits.find((h) => h.object.userData.extraLight.part === 'target');
    return { ...(tHit || hits[0]).object.userData.extraLight };
  }

  _bindExtraLightInteraction() {
    const canvas = this.studioScene.canvas;
    const rc = new THREE.Raycaster();
    const plane = new THREE.Plane();
    const hit = new THREE.Vector3();
    let drag = null;

    const rayAt = (e) => {
      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      rc.setFromCamera(ndc, this.studioScene.camera);
      return rc.ray;
    };

    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || this.draggingGizmo) return;
        const h = this._pickExtraHandle(e.clientX, e.clientY);
        if (!h) return;
        const cfg = this.getExtraLight(h.id);
        if (!cfg) return;
        const start = new THREE.Vector3().fromArray(h.part === 'target' ? cfg.target : cfg.pos);
        // drag in the plane through the handle facing the camera
        const camDir = this.studioScene.camera.getWorldDirection(new THREE.Vector3());
        plane.setFromNormalAndCoplanarPoint(camDir, start);
        const ray = rayAt(e);
        if (!ray.intersectPlane(plane, hit)) return;
        drag = { id: h.id, part: h.part, offset: start.clone().sub(hit), moved: false };
        this.studioScene.controls.enabled = false;
        canvas.setPointerCapture(e.pointerId);
        e.stopPropagation();
        e.preventDefault();
        if (this.selectedLightId !== h.id) this.selectExtraLight(h.id);
      },
      true
    );

    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const ray = rayAt(e);
      if (!ray.intersectPlane(plane, hit)) return;
      const p = hit.clone().add(drag.offset);
      p.y = Math.max(drag.part === 'target' ? 0 : 0.05, p.y);
      drag.moved = true;
      this.updateExtraLight(drag.id, { [drag.part]: p.toArray().map((v) => +v.toFixed(3)) }, false);
    });

    const end = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      this.studioScene.controls.enabled = true;
      if (moved && this.onChange) this.onChange(this.getState(), true);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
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
        keyEnabled: true, // a preset is built around its main light
      },
      true
    );
  }

  getState() {
    return {
      keyEnabled: this.state.keyEnabled !== false,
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
      lights: (this.state.lights || []).map((l) => ({
        ...l,
        pos: [...l.pos],
        target: [...(l.target || [0, 1, 0])],
      })),
    };
  }

  _loadGizmoPos() {
    try {
      const a = JSON.parse(localStorage.getItem(GIZMO_POS_KEY) || 'null');
      return Array.isArray(a) && a.length === 3 && a.every(Number.isFinite) ? new THREE.Vector3().fromArray(a) : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * v10.11 把金色箭头放到 p（世界坐标；null = 回到默认的「人偶胸前、沿光线方向」位置）。
   * 箭头位置是视图偏好（存在本机，像面板位置一样），不是灯光参数：不进工程，也不进撤销历史。
   */
  setGizmoPosition(p, persist = true) {
    this.gizmoPos = p ? new THREE.Vector3().copy(p) : null;
    this._applyState();
    this.studioScene.requestRender?.();
    if (!persist) return;
    try {
      if (this.gizmoPos) localStorage.setItem(GIZMO_POS_KEY, JSON.stringify(this.gizmoPos.toArray().map((v) => +v.toFixed(3))));
      else localStorage.removeItem(GIZMO_POS_KEY);
    } catch (_) {}
  }

  setGizmoVisible(visible) {
    this.state.gizmoVisible = visible;
    this.gizmoGroup.visible = visible;
    for (const e of this._extra.values()) e.gizmo.visible = visible;
  }
}
