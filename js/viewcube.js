import * as THREE from 'three';

const FACE_SPECS = [
  { label: 'X', normal: new THREE.Vector3(1, 0, 0) },
  { label: '-X', normal: new THREE.Vector3(-1, 0, 0) },
  { label: 'Y', normal: new THREE.Vector3(0, 1, 0) },
  { label: '-Y', normal: new THREE.Vector3(0, -1, 0) },
  { label: 'Z', normal: new THREE.Vector3(0, 0, 1) },
  { label: '-Z', normal: new THREE.Vector3(0, 0, -1) },
];

export class ViewCube {
  constructor(canvas, studioScene) {
    this.canvas = canvas;
    this.studioScene = studioScene;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(82, 82, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 20);

    const hemi = new THREE.HemisphereLight(0xffffff, 0xbec7d4, 1.35);
    const dir = new THREE.DirectionalLight(0xffffff, 0.65);
    dir.position.set(2, 4, 3);
    this.scene.add(hemi, dir);

    const materials = FACE_SPECS.map((spec) => this._createFaceMaterial(spec.label));
    const geo = new THREE.BoxGeometry(1.42, 1.42, 1.42);
    this.cube = new THREE.Mesh(geo, materials);

    const edges = new THREE.EdgesGeometry(geo);
    const line = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x9aa4b2, transparent: true, opacity: 0.75 })
    );
    this.cube.add(line);
    this.scene.add(this.cube);

    this._bindEvents();
  }

  _createFaceMaterial(label) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');

    ctx.fillStyle = '#d3d6dc';
    ctx.fillRect(0, 0, 256, 256);

    ctx.strokeStyle = '#aeb5c0';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, 248, 248);

    ctx.fillStyle = '#1b2028';
    ctx.font = 'bold 92px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 128, 134);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.78,
      metalness: 0.04,
    });
  }

  _bindEvents() {
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let dragging = false;

    this.canvas.addEventListener('pointerdown', (e) => {
      downX = e.clientX;
      downY = e.clientY;
      dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - downX;
      const dy = e.clientY - downY;
      if (Math.hypot(dx, dy) < 2) return;
      downX = e.clientX;
      downY = e.clientY;

      // Rotate main camera around target when dragging ViewCube
      const cam = this.studioScene.camera;
      const target = this.studioScene.controls.target;
      const offset = cam.position.clone().sub(target);
      const sph = new THREE.Spherical().setFromVector3(offset);
      sph.theta -= dx * 0.012;
      sph.phi = Math.max(0.08, Math.min(Math.PI * 0.495, sph.phi - dy * 0.012));
      offset.setFromSpherical(sph);
      cam.position.copy(target).add(offset);
      cam.lookAt(target);
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      const distMoved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (distMoved > 5) return;

      const rect = this.canvas.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.camera);
      const hits = raycaster.intersectObject(this.cube, false);
      if (hits.length > 0 && hits[0].face) {
        const matIndex = hits[0].face.materialIndex;
        const spec = FACE_SPECS[matIndex];
        if (spec) {
          const dir = spec.normal.clone();
          // Avoid gimbal singularity on top/bottom poles
          if (Math.abs(dir.y) > 0.99) {
            dir.z = dir.y > 0 ? 0.02 : -0.02;
          }
          this.studioScene.animateCameraToDirection(dir, 320);
        }
      }
    });
  }

  render() {
    const mainCam = this.studioScene.camera;
    const dir = new THREE.Vector3(0, 0, 1).applyQuaternion(mainCam.quaternion);
    this.camera.position.copy(dir.multiplyScalar(5.0));
    this.camera.up.set(0, 1, 0).applyQuaternion(mainCam.quaternion);
    this.camera.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.camera);
  }
}
