/*
 * PoseStudio Service Worker（v10.18，离线 / 添加到主屏幕）
 *
 * 只在 GitHub Pages 等 HTTPS 网站上注册（本机 start.bat 不注册，免得开发时拿到旧文件）。
 * tools/publish_pages.py 发布时：
 *   - 把下面的 a33a28c10d2f 换成提交号（sw.js 内容一变，浏览器才会安装新版本）；
 *   - 生成 sw-manifest.json：{ build, files: { "js/ui.js": ["<git blob sha1>", 字节数], ... } }。
 * 缓存键 = 文件地址 + "?v=<sha1>"，所以每个文件单独有版本：发布新版只重新下载改过的文件。
 * 存进缓存前按 git 的算法（sha1("blob <size>\0" + 内容)）核对内容，CDN 给了旧文件就不缓存。
 */
const BUILD = 'a33a28c10d2f';
const CACHE = 'posestudio-files';
const META = 'posestudio-meta';
const SCOPE = self.registration.scope; // 以 / 结尾，例如 https://xxx.github.io/poser/
const MANIFEST_URL = `${SCOPE}sw-manifest.json`;
const MANIFEST_KEY = `${MANIFEST_URL}?build=${BUILD}`;

// 安装时先下载的文件：程序本身（index / css / js / three.js）和缩略图；
// 模型、道具、照片识别（MediaPipe，27 MB）在用到时或点「下载全部」时再缓存
const isShell = (path) =>
  path === 'index.html' ||
  path === 'manifest.webmanifest' ||
  path.startsWith('css/') ||
  path.startsWith('js/') ||
  path.startsWith('vendor/three/') ||
  path.startsWith('assets/thumbs/') ||
  path.startsWith('assets/icons/') ||
  path.endsWith('.json');

let manifestPromise = null;

async function loadManifest() {
  const meta = await caches.open(META);
  const hit = await meta.match(MANIFEST_KEY);
  if (hit) return hit.json();
  const res = await fetch(MANIFEST_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`sw-manifest.json: HTTP ${res.status}`);
  const text = await res.text();
  const data = JSON.parse(text);
  await meta.put(MANIFEST_KEY, new Response(text, { headers: { 'Content-Type': 'application/json' } }));
  return data;
}

function manifest() {
  if (!manifestPromise) manifestPromise = loadManifest().catch((err) => {
    manifestPromise = null;
    throw err;
  });
  return manifestPromise;
}

async function gitBlobSha1(buf) {
  const head = new TextEncoder().encode(`blob ${buf.byteLength}\0`);
  const all = new Uint8Array(head.length + buf.byteLength);
  all.set(head, 0);
  all.set(new Uint8Array(buf), head.length);
  const d = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const keyFor = (path, sha) => `${SCOPE}${path}?v=${sha}`;

/** Fetch one file from the network, verify it against the manifest and cache it. */
async function fetchAndCache(path, sha, cache) {
  const res = await fetch(`${SCOPE}${path}`, { cache: 'reload' });
  if (!res.ok || res.status !== 200) return res;
  const buf = await res.clone().arrayBuffer();
  if ((await gitBlobSha1(buf)) === sha) {
    await cache.put(keyFor(path, sha), res.clone());
  }
  return res;
}

function pathOf(url) {
  if (!url.startsWith(SCOPE)) return null;
  let p = decodeURIComponent(url.slice(SCOPE.length).split(/[?#]/)[0]);
  if (p === '' || p.endsWith('/')) p += 'index.html';
  return p;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const m = await manifest();
      const cache = await caches.open(CACHE);
      const todo = Object.entries(m.files).filter(([p]) => isShell(p));
      for (const [p, [sha]] of todo) {
        if (await cache.match(keyFor(p, sha))) continue;
        const res = await fetchAndCache(p, sha, cache);
        if (!res.ok) throw new Error(`precache ${p}: HTTP ${res.status}`);
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const m = await manifest();
      // drop files whose version is no longer published, and older manifests
      const cache = await caches.open(CACHE);
      for (const req of await cache.keys()) {
        const u = new URL(req.url);
        const p = pathOf(u.origin + u.pathname);
        const want = p && m.files[p] ? m.files[p][0] : null;
        if (u.searchParams.get('v') !== want) await cache.delete(req);
      }
      const meta = await caches.open(META);
      for (const req of await meta.keys()) if (req.url !== MANIFEST_KEY) await meta.delete(req);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const path = pathOf(req.mode === 'navigate' ? SCOPE : req.url);
  if (!path) return;
  event.respondWith(
    (async () => {
      let m;
      try {
        m = await manifest();
      } catch {
        return fetch(req);
      }
      const entry = m.files[path];
      if (!entry) return fetch(req); // e.g. /api/ping, which only start.bat has
      const cache = await caches.open(CACHE);
      const hit = await cache.match(keyFor(path, entry[0]));
      if (hit) return hit;
      try {
        return await fetchAndCache(path, entry[0], cache);
      } catch (err) {
        // offline and not cached: an older cached copy of the same file is better than nothing
        const any = (await cache.keys()).find((r) => pathOf(r.url) === path);
        if (any) return cache.match(any);
        throw err;
      }
    })(),
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  const reply = (data) => event.ports[0] && event.ports[0].postMessage(data);
  if (msg.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (msg.type === 'STATUS') {
    event.waitUntil(
      (async () => {
        try {
          const m = await manifest();
          const cache = await caches.open(CACHE);
          const have = new Set((await cache.keys()).map((r) => r.url));
          let total = 0;
          let cachedBytes = 0;
          const missing = [];
          for (const [p, [sha, size]] of Object.entries(m.files)) {
            total += size;
            if (have.has(keyFor(p, sha))) cachedBytes += size;
            else missing.push([p, size]);
          }
          reply({ ok: true, build: m.build, files: Object.keys(m.files).length, totalBytes: total, cachedBytes, missing });
        } catch (err) {
          reply({ ok: false, error: String(err && err.message ? err.message : err) });
        }
      })(),
    );
  }
});
