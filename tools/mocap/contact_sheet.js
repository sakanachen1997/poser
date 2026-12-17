const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  let cands = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const only = process.argv[4] ? process.argv[4].split(',') : null;
  cands = cands.map((c, i) => ({ ...c, i0: i }));
  if (only) cands = cands.filter((c) => only.includes(c.cls) || only.includes(String(c.i0)));
  const outPrefix = process.argv[3] || 'sheet';
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 1 });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto((process.env.APP_URL || 'http://localhost:8765/') + '?view=three_quarter');
  await page.waitForFunction(() => window.__poseStudio && window.__poseStudio.mannequinMgr.figures.length > 0, null, { timeout: 60000 });
  await page.evaluate(() => document.getElementById('home-screen')?.classList.add('hidden'));
  const groups = {};
  cands.forEach((c) => { (groups[c.cls] = groups[c.cls] || []).push({ ...c, i: c.i0 }); });
  for (const [cls, list] of Object.entries(groups)) {
    for (let s = 0; s < list.length; s += 30) {
      const chunk = list.slice(s, s + 30);
      const url = await page.evaluate(async (chunk) => {
        const S = window.__poseStudio; const THREE = S.THREE;
        const { applyDetectionToFigure } = await import('./js/photo_pose.js');
        const { makePoseThumbnail } = await import('./js/pose_library.js');
        const fig = S.mannequinMgr.figures[0];
        const px = 180, cols = 6, rows = Math.ceil(chunk.length / cols);
        const cv = document.createElement('canvas'); cv.width = cols * px; cv.height = rows * (px + 16);
        const g = cv.getContext('2d'); g.fillStyle = '#222'; g.fillRect(0, 0, cv.width, cv.height);
        for (let k = 0; k < chunk.length; k++) {
          const c = chunk[k];
          fig.rootGroup.rotation.y = 0; fig.rootGroup.position.set(0, 0, 0);
          const det = { world: c.world.map((p) => new THREE.Vector3(p[0], p[1], p[2])), vis: new Array(33).fill(1), lifted: true };
          applyDetectionToFigure(fig, det, { mannequinMgr: S.mannequinMgr, joints: S.joints, faceCamera: false, lift: false });
          const vl = c.cls === 'lie' ? new THREE.Vector3(0.46, 0.72, 0.78) : (c.view ? new THREE.Vector3(...c.view) : null);
          const u = makePoseThumbnail({ studioScene: S.studioScene, mannequinMgr: S.mannequinMgr, propMgr: S.propMgr, joints: S.joints, lighting: S.lighting, contact: S.contact }, fig, px, { viewLocal: vl });
          const img = new Image(); img.src = u; await img.decode();
          const x = (k % cols) * px, y = Math.floor(k / cols) * (px + 16);
          g.drawImage(img, x, y, px, px);
          g.fillStyle = '#fff'; g.font = '12px sans-serif'; g.fillText(`#${c.i} ${c.clip}@${c.frame}`, x + 4, y + px + 12);
        }
        return cv.toDataURL('image/png');
      }, chunk);
      fs.writeFileSync(`${outPrefix}_${cls}_${s / 30}.png`, Buffer.from(url.split(',')[1], 'base64'));
      console.log('wrote', cls, s / 30, chunk.length);
    }
  }
  console.log('errs', errs);
  await browser.close();
})();
