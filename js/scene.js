import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export class StudioScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    // Rendering cost is fill-rate bound (measured on an Intel UHD iGPU: 5.3 MP at DPR 2 = 137 ms per
    // AO frame, 45 ms at DPR 1.25). The live view is capped at 1.5x; exports still render at the
    // native device ratio (or 2x/3x), so saved references stay sharp. See setQuality().
    this.maxPixelRatio = 1.5;
    // v10.12: interactive frames (dragging, orbiting) may render at a lower ratio than the settled frame,
    // which always uses maxPixelRatio: the automatic slowdown drop and the touch-device default only blur
    // the image while it moves. Touch tablets (iPad) start at 1x while moving.
    this.touchDevice = StudioScene.isTouchDevice();
    this.liveRatioCap = this.touchDevice ? 1.0 : Infinity;
    this._ratioLock = null; // export resolution, held while capturePNG renders
    this.renderer.setPixelRatio(this._livePixelRatio());
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The shadow map only depends on pose + light, not on the camera: re-render it on demand
    // (main.js marks it dirty when bones / light change) instead of every frame.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    // Ambient occlusion at half resolution (denoised; ~35% cheaper frame). 'high' quality uses full.
    this.aoResolutionScale = 0.5;
    this.quality = 'balanced';
    // Linear output (no filmic curve). Measured against the reference render, its three value bands
    // (lit plane ~215, front plane ~173, core shadow ~65 sRGB) follow a straight linear->sRGB
    // response; ACES/AgX compress mids+highlights together and flatten the sculpt.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xdbeeff, 14, 34);

    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    this.perspCamera = new THREE.PerspectiveCamera(38, aspect, 0.025, 160);
    const initDist = aspect < 0.72 ? 4.15 : 3.35;
    this.perspCamera.position.set(0, 1.05, initDist);

    this.orthoHalfHeight = 1.25;
    this.orthoCamera = new THREE.OrthographicCamera(
      -this.orthoHalfHeight * aspect,
      this.orthoHalfHeight * aspect,
      this.orthoHalfHeight,
      -this.orthoHalfHeight,
      0.025,
      160
    );
    this.orthoCamera.position.copy(this.perspCamera.position);

    this.isOrtho = false;
    this.camera = this.perspCamera;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.92, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.085;
    this.controls.minDistance = 0.25;
    this.controls.maxDistance = 40.0; // long lenses (85-135 mm) and wide establishing shots
    // Allow full vertical orbit from top-down (~2 deg) to deep low-angle / worm's-eye view (~178 deg).
    // floorMesh is FrontSide so looking upward from below y=0 sees cleanly through the studio floor.
    this.controls.minPolarAngle = 0.03;
    this.controls.maxPolarAngle = Math.PI - 0.03;
    // Panning: right-drag, Shift/Ctrl+left-drag, two-finger drag on touch, arrow keys (main.js ->
    // panBy) and the HUD pan-mode toggle (one-finger / left-drag pans, see setPanMode)
    this.controls.enablePan = true;
    this.controls.screenSpacePanning = true;
    this.panMode = false;
    this._applyPointerMapping();
    this.controls.update();
    this.homeView = {
      position: this.perspCamera.position.clone(),
      target: this.controls.target.clone(),
    };

    this._buildSkyDome();
    this._buildStudioFloor();
    this._buildEnvironment();
    this._buildComposer();
    this.tweenState = null;

    window.addEventListener('resize', () => this.resize());
  }

  _buildSkyDome() {
    const geo = new THREE.SphereGeometry(80, 32, 24);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x2f78d4) },
        uMid: { value: new THREE.Color(0x7fbcf7) },
        uHorizon: { value: new THREE.Color(0xdceeff) },
        uGround: { value: new THREE.Color(0xeef3fa) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col;
          if (h >= 0.0) {
            float t1 = smoothstep(0.0, 0.24, h);
            float t2 = smoothstep(0.18, 0.68, h);
            col = mix(uHorizon, uMid, t1);
            col = mix(col, uTop, t2);
          } else {
            col = mix(uHorizon, uGround, smoothstep(0.0, -0.15, h));
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(geo, mat);
    this.skyMesh.renderOrder = -10;
    // Drawn directly to the canvas before the post-processed scene is composited over it, so the
    // designed sky gradient is not tone mapped / AO'd (the figure pipeline is).
    this.bgScene = new THREE.Scene();
    this.bgScene.add(this.skyMesh);
  }

  _buildStudioFloor() {
    this.floorGroup = new THREE.Group();

    const receiverGeo = new THREE.PlaneGeometry(70, 70);
    const receiverMat = new THREE.MeshStandardMaterial({
      color: 0xeff4fb,
      roughness: 0.94,
      metalness: 0.0,
    });
    this.floorMesh = new THREE.Mesh(receiverGeo, receiverMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.receiveShadow = true;
    this.floorGroup.add(this.floorMesh);
    this.floorBaseMat = receiverMat;
    this.shadowCatcherMat = new THREE.ShadowMaterial({ color: 0x1a2744, opacity: 0.36 });

    const gridGeo = new THREE.PlaneGeometry(70, 70);
    const gridMat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uMinorColor: { value: new THREE.Color(0xb8c7dc) },
        uMajorColor: { value: new THREE.Color(0x889fbb) },
      },
      vertexShader: `
        varying vec3 vPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uMinorColor;
        uniform vec3 uMajorColor;
        varying vec3 vPos;

        float gridFactor(vec2 coord, float scale, float widthPx) {
          vec2 p = coord / scale;
          vec2 grid = abs(fract(p - 0.5) - 0.5) / fwidth(p);
          float line = min(grid.x, grid.y);
          return 1.0 - min(line / widthPx, 1.0);
        }

        void main() {
          float minor = gridFactor(vPos.xz, 0.25, 1.15);
          float major = gridFactor(vPos.xz, 1.0, 1.35);
          float dist = length(vPos.xz);
          float fade = 1.0 - smoothstep(10.0, 28.0, dist);
          float alpha = max(minor * 0.48, major * 0.78) * fade;
          if (!gl_FrontFacing) alpha *= 0.35;
          vec3 col = mix(uMinorColor, uMajorColor, major);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.gridMesh = new THREE.Mesh(gridGeo, gridMat);
    this.gridMesh.rotation.x = -Math.PI / 2;
    this.gridMesh.position.y = 0.0015;
    this.floorGroup.add(this.gridMesh);

    this.scene.add(this.floorGroup);
  }

  /** Image-based fill light: soft directional variation on the shadow side (a flat hemisphere
   *  light paints every unlit plane the same value, which is what erased the form before). */
  _buildEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment(this.renderer);
    this.envTexture = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    this.scene.environment = this.envTexture;
  }

  _buildComposer() {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    // MSAA render target: the canvas' own antialias flag does not apply to off-screen passes
    const pr = this.renderer.getPixelRatio();
    const rt = new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    // Ground-truth ambient occlusion: darkens creases, armpits, between fingers/legs and the
    // contact shadow under the feet — the depth cue that made the figure look flat.
    this.gtaoPass = new GTAOPass(this.scene, this.camera, w, h);
    {
      const gtaoSetSize = this.gtaoPass.setSize.bind(this.gtaoPass);
      this.gtaoPass.setSize = (pw, ph) => {
        const k = this.aoResolutionScale;
        gtaoSetSize(Math.max(1, Math.round(pw * k)), Math.max(1, Math.round(ph * k)));
      };
    }
    this.gtaoPass.updateGtaoMaterial({ radius: 0.14, distanceExponent: 1.4, thickness: 0.5, scale: 1.0, samples: 16 });
    this.gtaoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    this.gtaoPass.blendIntensity = 0.9;
    this.composer.addPass(this.gtaoPass);
    this.outputPass = new OutputPass();
    // The scene renders over a transparent clear (alpha 0 outside geometry). Tone-map the
    // un-premultiplied colour, then composite premultiplied over the sky already on the canvas.
    const om = this.outputPass.material;
    om.fragmentShader = om.fragmentShader
      .replace(
        'gl_FragColor = texture2D( tDiffuse, vUv );',
        'gl_FragColor = texture2D( tDiffuse, vUv );\n\t\t\tfloat srcA = clamp( gl_FragColor.a, 0.0, 1.0 );\n\t\t\tgl_FragColor.rgb /= max( srcA, 1e-4 );'
      )
      .replace(/}\s*$/, '\tgl_FragColor = vec4( gl_FragColor.rgb * srcA, srcA );\n\t\t}');
    om.transparent = true;
    om.blending = THREE.CustomBlending;
    om.blendSrc = THREE.OneFactor;
    om.blendDst = THREE.OneMinusSrcAlphaFactor;
    om.blendSrcAlpha = THREE.OneFactor;
    om.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    this.composer.addPass(this.outputPass);
    this.renderer.autoClear = false;
    this.aoEnabled = true;
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
  }

  /**
   * Tablet / phone: iPad / iPhone (iPadOS Safari reports itself as a Mac with touch points; a paired
   * trackpad or Pencil may add a fine pointer), or a coarse primary pointer with no fine one. A touchscreen
   * laptop keeps the desktop defaults.
   */
  static isTouchDevice() {
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    const ua = nav.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints || 0) > 1)) return true;
    const mm = (q) => typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
    return mm('(pointer: coarse)') && !mm('(any-pointer: fine)');
  }

  /** Pixel ratio of settled (full-quality) frames. */
  _livePixelRatio() {
    return Math.max(0.75, Math.min(window.devicePixelRatio || 1, this.maxPixelRatio));
  }

  /** Pixel ratio of interactive frames: the settled ratio, capped while moving (never below 1x by the cap). */
  interactivePixelRatio() {
    return Math.min(this._livePixelRatio(), Math.max(1.0, this.liveRatioCap));
  }

  /** Resize only the canvas' drawing buffer (the composer's targets stay at the settled ratio). */
  _useCanvasRatio(pr) {
    if (this._ratioLock != null) return;
    const r = this.renderer;
    if (Math.abs(r.getPixelRatio() - pr) < 1e-6) return;
    r.setPixelRatio(pr);
    r.setSize(window.innerWidth, Math.max(window.innerHeight, 1), false);
  }

  /** Quality presets: 'smooth' (1x, half-res AO), 'balanced' (1.5x, half-res AO), 'high' (2x, full AO). */
  setQuality(level) {
    const presets = {
      smooth: { pr: 1.0, ao: 0.5 },
      balanced: { pr: 1.5, ao: 0.5 },
      high: { pr: 2.0, ao: 1.0 },
    };
    const q = presets[level] || presets.balanced;
    this.quality = presets[level] ? level : 'balanced';
    this.maxPixelRatio = q.pr;
    this.liveRatioCap = this.touchDevice ? 1.0 : Infinity;
    this.aoResolutionScale = q.ao;
    this.resize();
  }

  /**
   * Automatic one-step resolution drop when interaction is too slow (never below 1x). Since v10.12 it only
   * lowers the interactive ratio: the frame drawn once the view settles keeps the chosen quality.
   */
  degradeResolution() {
    if (this.quality === 'high') return false;
    const cur = this.interactivePixelRatio();
    if (cur <= 1.0) return false;
    this.liveRatioCap = Math.max(1.0, cur - 0.25);
    return true;
  }

  setAOEnabled(enabled) {
    this.aoEnabled = !!enabled;
    this.gtaoPass.enabled = this.aoEnabled;
  }

  setAOIntensity(v) {
    this.gtaoPass.blendIntensity = Math.max(0, Math.min(1.5, v));
  }

  _syncPassCameras() {
    this.renderPass.camera = this.camera;
    this.gtaoPass.camera = this.camera;
    const persp = this.camera.isPerspectiveCamera ? 1 : 0;
    for (const m of [this.gtaoPass.gtaoMaterial, this.gtaoPass.pdMaterial, this.gtaoPass.depthRenderMaterial]) {
      if (m && m.defines && m.defines.PERSPECTIVE_CAMERA !== persp) {
        m.defines.PERSPECTIVE_CAMERA = persp;
        m.needsUpdate = true;
      }
    }
  }

  _applyPointerMapping() {
    const pan = this.panMode;
    this.controls.mouseButtons = {
      LEFT: pan ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: pan ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
    };
    this.controls.touches = {
      ONE: pan ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
  }

  /** Pan mode: one-finger / left-drag pans the view instead of orbiting. */
  setPanMode(enabled) {
    this.panMode = !!enabled;
    this._applyPointerMapping();
  }

  /** Move the orbit pivot (camera follows, same angle and distance) so `point` is the view center. */
  focusOn(point, durationMs = 280) {
    this.tweenState = {
      kind: 'pan',
      startTime: performance.now(),
      duration: durationMs,
      startTarget: this.controls.target.clone(),
      endTarget: point.clone(),
      offset: this.camera.position.clone().sub(this.controls.target),
    };
  }

  /** Frame a bounding box: recentre on it and back off so it fills ~80% of the view height. */
  frameBox(box, durationMs = 320) {
    if (!box || box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    const radius = Math.max(size.y * 0.5, (size.x * 0.5) / Math.max(aspect, 0.3), 0.15);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    let dist = this.camera.position.distanceTo(this.controls.target);
    if (this.camera.isPerspectiveCamera) {
      dist = radius / 0.8 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    } else {
      this.camera.zoom = this.orthoHalfHeight / (radius / 0.8);
      this.camera.updateProjectionMatrix();
    }
    dist = THREE.MathUtils.clamp(dist, this.controls.minDistance, this.controls.maxDistance);
    this.tweenState = {
      kind: 'frame',
      startTime: performance.now(),
      duration: durationMs,
      startTarget: this.controls.target.clone(),
      endTarget: center,
      startPos: this.camera.position.clone(),
      endPos: center.clone().addScaledVector(dir, dist),
    };
  }

  resetView() {
    if (this.camera.isOrthographicCamera) {
      this.camera.zoom = 1;
      this.camera.updateProjectionMatrix();
    }
    this.tweenState = {
      kind: 'frame',
      startTime: performance.now(),
      duration: 320,
      startTarget: this.controls.target.clone(),
      endTarget: this.homeView.target.clone(),
      startPos: this.camera.position.clone(),
      endPos: this.homeView.position.clone(),
    };
  }

  setGridVisible(visible) {
    this.gridMesh.visible = visible;
  }

  /**
   * Change the lens. With keepFraming the camera dollies so the subject keeps its on-screen size
   * (a "dolly zoom"): only the perspective changes - wide = strong foreshortening, long = flat.
   */
  setFov(fovDeg, { keepFraming = true } = {}) {
    const cam = this.perspCamera;
    const next = Math.max(6, Math.min(90, fovDeg));
    if (keepFraming && this.camera === cam) {
      const t = this.controls.target;
      const offset = cam.position.clone().sub(t);
      const scale = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(next) / 2);
      const dist = THREE.MathUtils.clamp(offset.length() * scale, this.controls.minDistance, this.controls.maxDistance);
      cam.position.copy(t).addScaledVector(offset.normalize(), dist);
    }
    cam.fov = next;
    cam.updateProjectionMatrix();
    this.controls.update();
  }

  /** Full-frame (36x24 mm) equivalent focal length for the current vertical FOV. */
  static fovToMm(fovDeg) {
    return 12 / Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
  }

  static mmToFov(mm) {
    return THREE.MathUtils.radToDeg(2 * Math.atan(12 / mm));
  }

  /** Screen-space pan by a fraction of the visible height (arrow keys / buttons). */
  panBy(fx, fy) {
    const cam = this.camera;
    const dist = cam.position.distanceTo(this.controls.target);
    const visibleH = cam.isPerspectiveCamera
      ? 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)
      : (cam.top - cam.bottom) / cam.zoom;
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const delta = right.multiplyScalar(fx * visibleH).addScaledVector(up, fy * visibleH);
    cam.position.add(delta);
    this.controls.target.add(delta);
    this.controls.update();
  }

  toggleProjection() {
    const prevCam = this.camera;
    const target = this.controls.target.clone();
    const offset = prevCam.position.clone().sub(target);
    const dist = offset.length();

    this.isOrtho = !this.isOrtho;
    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);

    if (this.isOrtho) {
      this.orthoHalfHeight = Math.max(
        0.35,
        dist * Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov * 0.5))
      );
      this.orthoCamera.left = -this.orthoHalfHeight * aspect;
      this.orthoCamera.right = this.orthoHalfHeight * aspect;
      this.orthoCamera.top = this.orthoHalfHeight;
      this.orthoCamera.bottom = -this.orthoHalfHeight;
      this.orthoCamera.position.copy(prevCam.position);
      this.orthoCamera.quaternion.copy(prevCam.quaternion);
      this.orthoCamera.zoom = 1;
      this.orthoCamera.updateProjectionMatrix();
      this.camera = this.orthoCamera;
    } else {
      this.perspCamera.position.copy(prevCam.position);
      this.perspCamera.quaternion.copy(prevCam.quaternion);
      this.perspCamera.updateProjectionMatrix();
      this.camera = this.perspCamera;
    }

    this.controls.object = this.camera;
    this.controls.target.copy(target);
    this.controls.update();
    this._syncPassCameras();
    return this.isOrtho;
  }

  animateCameraToDirection(dirVec, durationMs = 320) {
    const target = this.controls.target.clone();
    const dist = this.camera.position.distanceTo(target);
    const endPos = target.clone().add(dirVec.clone().normalize().multiplyScalar(dist));
    this.tweenState = {
      startTime: performance.now(),
      duration: durationMs,
      startPos: this.camera.position.clone(),
      endPos,
      target,
    };
  }

  update() {
    if (this.tweenState && this.tweenState.kind) {
      const ts = this.tweenState;
      const t = Math.min(1, (performance.now() - ts.startTime) / ts.duration);
      const ease = 1 - Math.pow(1 - t, 3);
      this.controls.target.lerpVectors(ts.startTarget, ts.endTarget, ease);
      if (ts.kind === 'pan') {
        this.camera.position.copy(this.controls.target).add(ts.offset);
      } else {
        this.camera.position.lerpVectors(ts.startPos, ts.endPos, ease);
      }
      if (t >= 1) this.tweenState = null;
    } else if (this.tweenState) {
      const now = performance.now();
      const t = Math.min(1, (now - this.tweenState.startTime) / this.tweenState.duration);
      const ease = 1 - Math.pow(1 - t, 3);
      const pos = this.tweenState.startPos.clone().lerp(this.tweenState.endPos, ease);
      // Keep spherical distance constant during orbit tween
      const dir = pos.sub(this.tweenState.target).normalize();
      const dist = this.tweenState.startPos.distanceTo(this.tweenState.target);
      this.camera.position.copy(this.tweenState.target).addScaledVector(dir, dist);
      this.camera.lookAt(this.tweenState.target);
      if (t >= 1) {
        this.tweenState = null;
      }
    }
    this.controls.update();
    const camDist = this.camera.position.distanceTo(this.controls.target);
    this.scene.fog.near = camDist + 10;
    this.scene.fog.far = camDist + 30;
  }

  /** Full quality frame (ambient occlusion through the composer). Used when the view settles and for export. */
  render() {
    // v10.11 拖动中阴影限频（main.js）：高质量帧（停下来、导出）一定用最新的阴影
    if (this.shadowDirty) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowDirty = false;
    }
    this._useCanvasRatio(this._livePixelRatio());
    if (!this.aoEnabled) {
      this._drawDirect();
      return;
    }
    if (this.renderPass.camera !== this.camera) this._syncPassCameras();
    const r = this.renderer;
    r.setRenderTarget(null);
    r.clear(true, true, true);
    if (this.skyMesh.visible) r.render(this.bgScene, this.camera);
    this.composer.render();
  }

  /**
   * Interactive frame: one direct pass to the canvas (native MSAA, no off-screen buffers, no AO
   * pre-pass). Output is identical to render() apart from the ambient occlusion, because the
   * pipeline uses linear output (no tone mapping) either way.
   */
  renderFast() {
    this._useCanvasRatio(this.interactivePixelRatio());
    this._drawDirect();
  }

  _drawDirect() {
    const r = this.renderer;
    r.setRenderTarget(null);
    r.clear(true, true, true);
    if (this.skyMesh.visible) r.render(this.bgScene, this.camera);
    r.render(this.scene, this.camera);
  }

  resize() {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    const aspect = w / h;
    this.renderer.setPixelRatio(this._livePixelRatio());
    this.renderer.setSize(w, h, false);

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    this.orthoCamera.left = -this.orthoHalfHeight * aspect;
    this.orthoCamera.right = this.orthoHalfHeight * aspect;
    this.orthoCamera.top = this.orthoHalfHeight;
    this.orthoCamera.bottom = -this.orthoHalfHeight;
    this.orthoCamera.updateProjectionMatrix();
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
  }

  capturePNG({
    transparent = false,
    includeSky = true,
    includeGround = true,
    shadowCatcher = false,
    scale = 1,
    hideHelpers,
    restoreHelpers,
  }) {
    const r = this.renderer;
    const basePR = r.getPixelRatio();
    // Exports render at the native device ratio (not the capped live-view ratio) times the scale
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    const maxSide = Math.min(r.capabilities.maxTextureSize, 8192);
    const pr = Math.min(Math.min(window.devicePixelRatio || 1, 2) * scale, maxSide / Math.max(w, h));
    if (pr !== basePR) {
      r.setPixelRatio(pr);
      r.setSize(w, h, false);
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
    this._ratioLock = pr;
    try {
      return this._capturePNG({ transparent, includeSky, includeGround, shadowCatcher, hideHelpers, restoreHelpers });
    } finally {
      this._ratioLock = null;
      if (pr !== basePR) {
        r.setPixelRatio(basePR);
        this.resize();
        this.render(); // resizing clears the canvas; with on-demand rendering nothing else would redraw it
      }
    }
  }

  _capturePNG({
    transparent = false,
    includeSky = true,
    includeGround = true,
    shadowCatcher = false,
    hideHelpers,
    restoreHelpers,
  }) {
    const prevSky = this.skyMesh.visible;
    const prevFloor = this.floorGroup.visible;
    const prevGrid = this.gridMesh.visible;
    const prevFloorMat = this.floorMesh.material;
    const prevFog = this.scene.fog;
    const prevClearColor = this.renderer.getClearColor(new THREE.Color());
    const prevClearAlpha = this.renderer.getClearAlpha();

    if (hideHelpers) hideHelpers();

    if (transparent) {
      this.skyMesh.visible = false;
      this.scene.fog = null;
      this.renderer.setClearColor(0x000000, 0);
      if (shadowCatcher) {
        this.floorGroup.visible = true;
        this.gridMesh.visible = false;
        this.floorMesh.material = this.shadowCatcherMat;
        this.renderFast();
      } else {
        this.floorGroup.visible = false;
        this.render();
      }
    } else {
      this.skyMesh.visible = includeSky;
      this.floorGroup.visible = includeGround;
      this.gridMesh.visible = includeGround && prevGrid;
      if (!includeSky) {
        this.scene.fog = null;
        this.renderer.setClearColor(0xe9eff7, 1);
      }
      this.render();
    }

    const dataUrl = this.canvas.toDataURL('image/png');

    this.skyMesh.visible = prevSky;
    this.floorGroup.visible = prevFloor;
    this.gridMesh.visible = prevGrid;
    this.floorMesh.material = prevFloorMat;
    this.scene.fog = prevFog;
    this.renderer.setClearColor(prevClearColor, prevClearAlpha);

    if (restoreHelpers) restoreHelpers();
    this.render();
    return dataUrl;
  }
}
