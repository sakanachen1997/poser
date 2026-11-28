import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class StudioScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xdbeeff, 14, 34);

    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    this.perspCamera = new THREE.PerspectiveCamera(38, aspect, 0.05, 120);
    const initDist = aspect < 0.72 ? 4.15 : 3.35;
    this.perspCamera.position.set(0, 1.05, initDist);

    this.orthoHalfHeight = 1.25;
    this.orthoCamera = new THREE.OrthographicCamera(
      -this.orthoHalfHeight * aspect,
      this.orthoHalfHeight * aspect,
      this.orthoHalfHeight,
      -this.orthoHalfHeight,
      0.05,
      120
    );
    this.orthoCamera.position.copy(this.perspCamera.position);

    this.isOrtho = false;
    this.camera = this.perspCamera;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.92, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.085;
    this.controls.minDistance = 0.65;
    this.controls.maxDistance = 12.0;
    this.controls.maxPolarAngle = Math.PI * 0.496;
    this.controls.update();

    this._buildSkyDome();
    this._buildStudioFloor();
    this.tweenState = null;

    window.addEventListener('resize', () => this.resize());
  }

  _buildSkyDome() {
    const geo = new THREE.SphereGeometry(50, 32, 24);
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
    this.scene.add(this.skyMesh);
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

    const gridGeo = new THREE.PlaneGeometry(70, 70);
    const gridMat = new THREE.ShaderMaterial({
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

  setGridVisible(visible) {
    this.gridMesh.visible = visible;
  }

  setFov(fovDeg) {
    const clamped = Math.max(15, Math.min(90, fovDeg));
    this.perspCamera.fov = clamped;
    this.perspCamera.updateProjectionMatrix();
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
    if (this.tweenState) {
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
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    const aspect = w / h;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    this.orthoCamera.left = -this.orthoHalfHeight * aspect;
    this.orthoCamera.right = this.orthoHalfHeight * aspect;
    this.orthoCamera.top = this.orthoHalfHeight;
    this.orthoCamera.bottom = -this.orthoHalfHeight;
    this.orthoCamera.updateProjectionMatrix();
  }

  capturePNG({ transparent = false, hideHelpers, restoreHelpers }) {
    const prevSky = this.skyMesh.visible;
    const prevFloor = this.floorGroup.visible;
    const prevFog = this.scene.fog;
    const prevClearAlpha = this.renderer.getClearAlpha();

    if (hideHelpers) hideHelpers();

    if (transparent) {
      this.skyMesh.visible = false;
      this.floorGroup.visible = false;
      this.scene.fog = null;
      this.renderer.setClearColor(0x000000, 0);
    }

    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.canvas.toDataURL('image/png');

    if (transparent) {
      this.skyMesh.visible = prevSky;
      this.floorGroup.visible = prevFloor;
      this.scene.fog = prevFog;
      this.renderer.setClearAlpha(prevClearAlpha);
    }

    if (restoreHelpers) restoreHelpers();
    this.renderer.render(this.scene, this.camera);
    return dataUrl;
  }
}
