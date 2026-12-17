import * as THREE from 'three';
import { POSE_PRESETS, HAND_PRESETS, applyPosePreset, applyHandState } from './presets.js';
import { PROP_CATALOG } from './props.js';
import { composeSwingTwistY } from './joints.js';

const CELL_PX = 160;
const RENDER_PX = 320;

export function _drawCellBackdrop(ctx, col, row) {
  const x = col * CELL_PX;
  const y = row * CELL_PX;
  const grad = ctx.createRadialGradient(
    x + CELL_PX * 0.5,
    y + CELL_PX * 0.36,
    CELL_PX * 0.08,
    x + CELL_PX * 0.5,
    y + CELL_PX * 0.5,
    CELL_PX * 0.76
  );
  grad.addColorStop(0, '#445570');
  grad.addColorStop(1, '#202836');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, CELL_PX, CELL_PX);
}

export function _framePointsTight(cam, pointsWorld, viewDir, fill = 0.78, nearMargin = 2.0) {
  const vd = viewDir.clone().normalize();
  const upRef = Math.abs(vd.y) > 0.92 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(upRef, vd).normalize();
  const camUp = new THREE.Vector3().crossVectors(vd, right).normalize();

  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let minW = Infinity, maxW = -Infinity;
  const n = Math.floor(pointsWorld.length / 3);
  for (let i = 0; i < n; i++) {
    const px = pointsWorld[i * 3];
    const py = pointsWorld[i * 3 + 1];
    const pz = pointsWorld[i * 3 + 2];
    const u = px * right.x + py * right.y + pz * right.z;
    const v = px * camUp.x + py * camUp.y + pz * camUp.z;
    const w = px * vd.x + py * vd.y + pz * vd.z;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  }

  const cU = (minU + maxU) * 0.5;
  const cV = (minV + maxV) * 0.5;
  const cW = (minW + maxW) * 0.5;
  const center = new THREE.Vector3()
    .addScaledVector(right, cU)
    .addScaledVector(camUp, cV)
    .addScaledVector(vd, cW);

  const halfSpan = Math.max((maxU - minU) * 0.5, (maxV - minV) * 0.5, 0.04);
  const fovRad = THREE.MathUtils.degToRad(cam.fov);
  const depthHalf = (maxW - minW) * 0.5;
  const dist = halfSpan / fill / Math.tan(fovRad * 0.5) + depthHalf * 0.95;

  cam.position.copy(center).addScaledVector(vd, dist);
  cam.up.copy(camUp);
  cam.lookAt(center);
  cam.near = Math.max(0.02, dist - depthHalf - nearMargin);
  cam.far = dist + depthHalf + 15.0;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

export function _transformMeshPoints(outPos, meshMatrixWorld, subsetIndices = null) {
  const me = meshMatrixWorld.elements;
  const count = subsetIndices ? subsetIndices.length : Math.floor(outPos.length / 3);
  const world = new Float32Array(count * 3);
  for (let k = 0; k < count; k++) {
    const i = subsetIndices ? subsetIndices[k] : k;
    const x = outPos[i * 3];
    const y = outPos[i * 3 + 1];
    const z = outPos[i * 3 + 2];
    world[k * 3] = me[0] * x + me[4] * y + me[8] * z + me[12];
    world[k * 3 + 1] = me[1] * x + me[5] * y + me[9] * z + me[13];
    world[k * 3 + 2] = me[2] * x + me[6] * y + me[10] * z + me[14];
  }
  return world;
}

export function _renderTransparent(studioScene, cam, { withShadowFloor = true } = {}) {
  const r = studioScene.renderer;
  const prevSky = studioScene.skyMesh.visible;
  const prevFloor = studioScene.floorGroup.visible;
  const prevGrid = studioScene.gridMesh.visible;
  const prevFloorMat = studioScene.floorMesh.material;
  const prevFog = studioScene.scene.fog;

  studioScene.skyMesh.visible = false;
  studioScene.scene.fog = null;
  studioScene.gridMesh.visible = false;
  if (withShadowFloor) {
    studioScene.floorGroup.visible = true;
    studioScene.floorMesh.material = studioScene.shadowCatcherMat;
  } else {
    studioScene.floorGroup.visible = false;
  }
  r.shadowMap.needsUpdate = true;
  r.setClearColor(0x000000, 0);
  r.setRenderTarget(null);
  r.clear(true, true, true);
  r.render(studioScene.scene, cam);

  studioScene.skyMesh.visible = prevSky;
  studioScene.floorGroup.visible = prevFloor;
  studioScene.gridMesh.visible = prevGrid;
  studioScene.floorMesh.material = prevFloorMat;
  studioScene.scene.fog = prevFog;
}

export async function bakeAllThumbnailAtlases({ studioScene, lighting, mannequinMgr, propMgr, joints }) {
  const fig = mannequinMgr.getActiveFigure();
  if (!fig) throw new Error('No active figure for thumbnail baking');

  propMgr.clearAll();
  lighting.setState({ azimuth: 42, elevation: 46, intensity: 2.35, ambient: 0.92, rim: 0.52, shadows: true }, false);
  lighting.setGizmoVisible(false);
  joints.setHandlesVisible(false);
  joints.setGizmoVisible(false);
  mannequinMgr.setSelectionHighlightSuppressed(true);

  const r = studioScene.renderer;
  r.setPixelRatio(1);
  r.setSize(RENDER_PX, RENDER_PX, false);
  const cam = new THREE.PerspectiveCamera(28, 1, 0.02, 50);

  // 1. Poses Atlas (8 cols x 6 rows = 48)
  const poseCols = 8;
  const poseRows = Math.ceil(POSE_PRESETS.length / poseCols);
  const poseCanvas = document.createElement('canvas');
  poseCanvas.width = poseCols * CELL_PX;
  poseCanvas.height = poseRows * CELL_PX;
  const poseCtx = poseCanvas.getContext('2d');
  poseCtx.imageSmoothingQuality = 'high';

  for (let i = 0; i < POSE_PRESETS.length; i++) {
    const p = POSE_PRESETS[i];
    applyPosePreset(mannequinMgr, fig, p.id, joints);
    const hp = HAND_PRESETS.find((h) => h.id === (p.thumbHand || 'relaxed')) || HAND_PRESETS[0];
    applyHandState(fig, 'both', hp.fingers, hp.spread);
    fig.rootGroup.updateMatrixWorld(true);

    const baked = mannequinMgr._bakeFigureMeshCPU(fig);
    const pts = _transformMeshPoints(baked.outPos, fig.skinnedMesh.matrixWorld);
    let viewVec;
    if (p.category === 'lying') {
      viewVec = new THREE.Vector3(0.46, 0.72, 0.78);
    } else if (p.id === 'twist_lookback' || p.id === 'ballet_arabesque' || p.id === 'dive_catch') {
      viewVec = new THREE.Vector3(0.64, 0.24, 0.76);
    } else {
      viewVec = new THREE.Vector3(0.36, 0.18, 0.91);
    }
    _framePointsTight(cam, pts, viewVec, 0.77);
    _renderTransparent(studioScene, cam, { withShadowFloor: true });

    const col = i % poseCols;
    const row = Math.floor(i / poseCols);
    _drawCellBackdrop(poseCtx, col, row);
    poseCtx.drawImage(r.domElement, 0, 0, RENDER_PX, RENDER_PX, col * CELL_PX, row * CELL_PX, CELL_PX, CELL_PX);
  }

  // 2. Hands Atlas (5 cols x 4 rows = 20)
  const handCols = 5;
  const handRows = Math.ceil(HAND_PRESETS.length / handCols);
  const handCanvas = document.createElement('canvas');
  handCanvas.width = handCols * CELL_PX;
  handCanvas.height = handRows * CELL_PX;
  const handCtx = handCanvas.getContext('2d');
  handCtx.imageSmoothingQuality = 'high';

  mannequinMgr.resetFigurePose(fig);
  fig.bones.upperarm_r.quaternion.copy(fig.restQuats.upperarm_r).multiply(composeSwingTwistY(58, -12, -26)).normalize();
  fig.bones.lowerarm_r.quaternion.copy(fig.restQuats.lowerarm_r).multiply(composeSwingTwistY(34, 0, 0)).normalize();
  fig.bones.lowerarm_twist_r.quaternion.copy(fig.restQuats.lowerarm_twist_r).multiply(composeSwingTwistY(0, -18, 0)).normalize();
  mannequinMgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);

  const skel = fig.skinnedMesh.skeleton;
  const handBoneSet = new Set();
  skel.bones.forEach((b, bi) => {
    if (b.name === 'hand_r' || /^(thumb|index|middle|ring|pinky)_0[123]_r$/.test(b.name)) {
      handBoneSet.add(bi);
    }
  });
  const siAttr = fig.skinnedMesh.geometry.attributes.skinIndex;
  const swAttr = fig.skinnedMesh.geometry.attributes.skinWeight;
  const handVertIdx = [];
  for (let vi = 0; vi < siAttr.count; vi++) {
    let hw = 0;
    for (let k = 0; k < 4; k++) {
      if (handBoneSet.has(siAttr.getComponent(vi, k))) hw += swAttr.getComponent(vi, k);
    }
    if (hw > 0.55) handVertIdx.push(vi);
  }
  const handSubset = new Int32Array(handVertIdx);

  const handWorldQ = new THREE.Quaternion();
  fig.bones.hand_r.getWorldQuaternion(handWorldQ);
  const handViewDir = new THREE.Vector3(0.42, 0.18, 0.89).applyQuaternion(handWorldQ).normalize();

  for (let i = 0; i < HAND_PRESETS.length; i++) {
    const hp = HAND_PRESETS[i];
    applyHandState(fig, 'right', hp.fingers, hp.spread);
    fig.rootGroup.updateMatrixWorld(true);
    const baked = mannequinMgr._bakeFigureMeshCPU(fig);
    const pts = _transformMeshPoints(baked.outPos, fig.skinnedMesh.matrixWorld, handSubset);
    _framePointsTight(cam, pts, handViewDir, 0.74, 0.035);
    _renderTransparent(studioScene, cam, { withShadowFloor: false });

    const col = i % handCols;
    const row = Math.floor(i / handCols);
    _drawCellBackdrop(handCtx, col, row);
    handCtx.drawImage(r.domElement, 0, 0, RENDER_PX, RENDER_PX, col * CELL_PX, row * CELL_PX, CELL_PX, CELL_PX);
  }

  // 3. Props Atlas (6 cols x 4 rows = 24)
  fig.rootGroup.visible = false;
  const propKeys = Object.keys(PROP_CATALOG);
  const propCols = 6;
  const propRows = Math.ceil(propKeys.length / propCols);
  const propCanvas = document.createElement('canvas');
  propCanvas.width = propCols * CELL_PX;
  propCanvas.height = propRows * CELL_PX;
  const propCtx = propCanvas.getContext('2d');
  propCtx.imageSmoothingQuality = 'high';

  // Hand props modelled standing up (shown upright, turned slightly towards the camera)
  const UPRIGHT_PROPS = new Set(['coffee_mug', 'teacup', 'teapot', 'wine_bottle', 'lantern', 'magnifier', 'camera', 'binoculars']);
  const boxTmp = new THREE.Box3();
  const corners = new Float32Array(8 * 3);
  for (let i = 0; i < propKeys.length; i++) {
    const spec = PROP_CATALOG[propKeys[i]];
    const prop = propMgr.addProp(spec.key, { position: [0, 0, 0] });
    if (spec.category === 'scene') {
      // the desk is stored with its drawers facing the figure (-Z); show that side in the thumbnail
      if (spec.key === 'wooden_table') prop.mesh.rotation.set(0, Math.PI, 0);
      propMgr.snapPropToGround(prop.id);
    } else if (spec.key === 'knight_shield') {
      prop.mesh.rotation.set(0, -0.35, 0);
    } else if (spec.key === 'recurve_bow') {
      prop.mesh.rotation.set(0, -0.50, 0);
    } else if (UPRIGHT_PROPS.has(spec.key)) {
      prop.mesh.rotation.set(0.08, -0.45, 0);
    } else if (spec.key === 'smartphone' || spec.key === 'sketchbook' || spec.key === 'book') {
      prop.mesh.rotation.set(0.55, -0.45, 0.25);
    } else if (spec.key === 'pistol_handgun' || spec.key === 'rifle' || spec.key === 'ukulele') {
      prop.mesh.rotation.set(0.05, -0.45, 0.12);
    } else {
      prop.mesh.rotation.set(0.15, -0.35, 0.55);
    }
    prop.mesh.updateMatrixWorld(true);
    boxTmp.setFromObject(prop.mesh);
    const mn = boxTmp.min;
    const mx = boxTmp.max;
    const pts8 = [
      [mn.x, mn.y, mn.z], [mx.x, mn.y, mn.z], [mn.x, mx.y, mn.z], [mx.x, mx.y, mn.z],
      [mn.x, mn.y, mx.z], [mx.x, mn.y, mx.z], [mn.x, mx.y, mx.z], [mx.x, mx.y, mx.z],
    ];
    for (let c = 0; c < 8; c++) {
      corners[c * 3] = pts8[c][0];
      corners[c * 3 + 1] = pts8[c][1];
      corners[c * 3 + 2] = pts8[c][2];
    }
    const pView = spec.category === 'scene'
      ? new THREE.Vector3(0.58, 0.36, 0.78)
      : new THREE.Vector3(0.32, 0.24, 0.92);
    _framePointsTight(cam, corners, pView, 0.74);
    _renderTransparent(studioScene, cam, { withShadowFloor: spec.category === 'scene' });

    const col = i % propCols;
    const row = Math.floor(i / propCols);
    _drawCellBackdrop(propCtx, col, row);
    propCtx.drawImage(r.domElement, 0, 0, RENDER_PX, RENDER_PX, col * CELL_PX, row * CELL_PX, CELL_PX, CELL_PX);
    propMgr.removeProp(prop.id);
  }

  fig.rootGroup.visible = true;
  mannequinMgr.resetFigurePose(fig);

  const meta = {
    cellSize: CELL_PX,
    poses: { cols: poseCols, rows: poseRows, keys: POSE_PRESETS.map((p) => p.id) },
    hands: { cols: handCols, rows: handRows, keys: HAND_PRESETS.map((h) => h.id) },
    props: { cols: propCols, rows: propRows, keys: propKeys },
  };
  return {
    meta,
    posesDataUrl: poseCanvas.toDataURL('image/webp', 0.90),
    handsDataUrl: handCanvas.toDataURL('image/webp', 0.90),
    propsDataUrl: propCanvas.toDataURL('image/webp', 0.90),
  };
}
