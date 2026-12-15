# MediaPipe（照片识别姿势，离线）

- `vision_bundle.mjs`、`wasm/vision_wasm_internal.js`、`wasm/vision_wasm_internal.wasm`：npm 包 `@mediapipe/tasks-vision` 1.4.0，原样复制（只删了末尾的 sourceMappingURL 注释），许可证 Apache-2.0，见同目录 `LICENSE` 与 `NOTICE`。
- `pose_landmarker_full.task`：Google 官方发布的 Pose Landmarker（BlazePose GHUM 3D，full，float16）模型，下载自 `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task`，随 MediaPipe 以 Apache-2.0 发布。
- 只在用户打开「从照片识别姿势」时加载；识别全部在本机浏览器里完成，照片不上传。
- 升级时三个运行文件要来自同一个版本；`.wasm` 需要服务器返回 `application/wasm`（`server.ps1` 已配置）。
