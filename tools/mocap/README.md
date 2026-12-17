# 动作捕捉 → 姿势预设（v10.19）

数据：CMU Graphics Lab Motion Capture Database（mocap.cs.cmu.edu，NSF EIA-0196217 资助；可自由使用），
用 cgspeed 的 BVH 转换版（GitHub 镜像 `una-dinosauria/cmu-mocap`）。只取需要的片段：

```bash
git clone --filter=blob:none --no-checkout --depth 1 https://github.com/una-dinosauria/cmu-mocap.git tools/.cache/mocap/repo
cd tools/.cache/mocap/repo && git checkout HEAD -- data/137/137_28.bvh data/114/114_05.bvh   # …需要的片段
```

1. `find_still_frames.py`（在 `tools/.cache/mocap` 下运行）：每段 BVH 按 30 fps 取帧，换算成
   「从照片识别姿势」用的 33 个关键点（`bvh_landmarks.py`；头、手、脚以第 1 帧的标准 T-Pose 为中立校准），
   找动作最慢的帧（真人停住的姿势），按骨盆高度 / 躯干方向分成 站 / 椅子 / 席地 / 躺，写 `cands.json`。
2. `contact_sheet.js`：每个候选都用同一套求解器（`applyDetectionToFigure`）套到人偶上，拼成总览图挑选。
3. `retarget_to_presets.js`：把挑中的（`picks.json`）转成预设的局部角度（swing-twist 度数，0.1°），
   上臂 / 前臂按模型的静止姿势元数据换算（同 `_adjustedPresetBoneQuat` 的反算），并回放核对（误差约 2 mm）。
4. `ground_floor_poses.js`：席地坐、躺的姿势让躯干真的落地——演员和人偶的比例不同，伸直撑地的手、
   伸出的脚会低于地面，把整个人顶起来。先把躯干最低点放到地面，再用 `contact.placeLimbOn` 把撑地的
   手 / 脚贴平到地面，其余低于地面的手脚用两骨 IK 抬上来（朝向不变），只写回真正变了的骨骼。

需要先在仓库根目录起一个静态服务器（`python3 -m http.server 8765`），脚本用 Playwright 驱动页面。
