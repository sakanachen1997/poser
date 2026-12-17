/**
 * v10.18 添加到主屏幕 / 离线使用（PWA）。
 *
 * 只在 HTTPS 网站（GitHub Pages）上注册 sw.js；本机 start.bat（http://localhost）不注册，
 * 开发时改了文件刷新就能看到，也不会和 server.ps1 的 /api 冲突。
 * 存档菜单里的「离线使用」一节：显示已存到本机的大小、一键下载全部资源、添加到主屏幕的做法。
 * 发布了新版本时顶部出现提示条，点「刷新使用新版」才切换（不在用户摆姿势时突然换代码）。
 */

const fmtMB = (b) => `${(b / 1048576).toFixed(b >= 10 * 1048576 ? 0 : 1)} MB`;

export function isLocalHost(loc = window.location) {
  return loc.protocol !== 'https:' || /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(loc.hostname);
}

export function isStandalone() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
}

export class PwaManager {
  constructor(ui) {
    this.ui = ui;
    this.reg = null;
    this.downloading = false;
    this.el = {
      section: document.getElementById('offline-section'),
      text: document.getElementById('offline-status-text'),
      fill: document.getElementById('offline-bar-fill'),
      btnDownload: document.getElementById('btn-offline-download'),
      btnHowto: document.getElementById('btn-offline-howto'),
      hint: document.getElementById('offline-hint'),
      banner: document.getElementById('update-banner'),
      btnReload: document.getElementById('btn-update-reload'),
      btnLater: document.getElementById('btn-update-later'),
    };
  }

  async init() {
    // localStorage posestudio.pwaForce = '1' turns it on for http://localhost too (testing the published site)
    let force = false;
    try {
      force = window.localStorage.getItem('posestudio.pwaForce') === '1';
    } catch {}
    if (!('serviceWorker' in navigator) || (isLocalHost() && !force)) return false;
    if (this.el.section) this.el.section.style.display = '';
    // the update bar must also show over the home screen (the first thing a home-screen app opens on)
    if (this.el.banner) document.body.appendChild(this.el.banner);
    this.el.btnDownload?.addEventListener('click', () => this.downloadAll());
    this.el.btnHowto?.addEventListener('click', () => this.showHowto());
    this.el.btnLater?.addEventListener('click', () => (this.el.banner.style.display = 'none'));
    this.el.btnReload?.addEventListener('click', () => this.applyUpdate());
    document.getElementById('btn-files')?.addEventListener('click', () => setTimeout(() => this.refreshStatus(), 0));
    try {
      this.reg = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
    } catch (err) {
      console.warn('[pwa] register failed', err);
      this._setText(`离线缓存不可用：${err.message}`);
      return false;
    }
    const watch = (w) => {
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) this._showUpdate();
        if (w.state === 'activated') this.refreshStatus();
      });
    };
    if (this.reg.waiting && navigator.serviceWorker.controller) this._showUpdate();
    watch(this.reg.installing);
    this.reg.addEventListener('updatefound', () => watch(this.reg.installing));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (this._wantReload && !reloading) {
        reloading = true;
        window.location.reload();
      }
    });
    // look for a new version when the app comes back to the foreground (iPad home-screen apps stay alive)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.reg.update().catch(() => {});
    });
    // keep what was cached: Safari may otherwise evict a site's storage after weeks without use
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    return true;
  }

  _showUpdate() {
    if (this.el.banner) this.el.banner.style.display = 'flex';
  }

  applyUpdate() {
    const w = this.reg && this.reg.waiting;
    if (!w) {
      window.location.reload();
      return;
    }
    this._wantReload = true;
    w.postMessage({ type: 'SKIP_WAITING' });
  }

  async _ask(type) {
    const reg = await navigator.serviceWorker.ready;
    const target = navigator.serviceWorker.controller || reg.active;
    if (!target) throw new Error('Service Worker 未启动');
    return new Promise((resolve, reject) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => reject(new Error('Service Worker 没有响应')), 15000);
      ch.port1.onmessage = (e) => {
        clearTimeout(timer);
        resolve(e.data);
      };
      target.postMessage({ type }, [ch.port2]);
    });
  }

  _setText(t) {
    if (this.el.text) this.el.text.textContent = t;
  }

  _setBar(frac) {
    if (this.el.fill) this.el.fill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
  }

  async refreshStatus() {
    if (!this.reg || this.downloading) return null;
    try {
      const st = await this._ask('STATUS');
      if (!st.ok) throw new Error(st.error);
      this.status = st;
      const done = st.missing.length === 0;
      this._setBar(st.cachedBytes / st.totalBytes);
      this._setText(done ? `全部 ${fmtMB(st.totalBytes)} 已存到本机，可离线使用` : `已存到本机 ${fmtMB(st.cachedBytes)} / ${fmtMB(st.totalBytes)}`);
      if (this.el.btnDownload) {
        this.el.btnDownload.disabled = done;
        this.el.btnDownload.textContent = done ? '已全部下载 ✓' : `下载全部资源（还差 ${fmtMB(st.totalBytes - st.cachedBytes)}）`;
      }
      return st;
    } catch (err) {
      this._setText(`离线缓存还在准备：${err.message}`);
      return null;
    }
  }

  async downloadAll() {
    if (this.downloading) return;
    const st = this.status || (await this.refreshStatus());
    if (!st) return;
    this.downloading = true;
    const btn = this.el.btnDownload;
    if (btn) btn.disabled = true;
    const total = st.totalBytes;
    let got = st.cachedBytes;
    const queue = [...st.missing];
    let failed = 0;
    const worker = async () => {
      while (queue.length) {
        const [path, size] = queue.shift();
        try {
          const res = await fetch(`./${path}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          await res.arrayBuffer(); // the service worker caches it on the way through
          got += size;
        } catch (err) {
          failed++;
          console.warn('[pwa] download failed', path, err);
        }
        this._setBar(got / total);
        this._setText(`正在下载 ${fmtMB(got)} / ${fmtMB(total)}…`);
        if (btn) btn.textContent = `下载中 ${Math.round((got / total) * 100)}%`;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    this.downloading = false;
    this.status = null;
    await this.refreshStatus();
    if (failed) this.ui.showToast(`有 ${failed} 个文件没下载成功，网络恢复后再点一次「下载全部资源」`, 5000);
    else this.ui.showToast('全部资源已存到本机：没有网络也能打开 PoseStudio', 4000);
  }

  showHowto() {
    const ua = navigator.userAgent;
    const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    let msg;
    if (isStandalone()) msg = '现在已经是从主屏幕打开的 PoseStudio';
    else if (ios) msg = '用 Safari 打开本页 → 点地址栏旁的「分享」按钮 → 「添加到主屏幕」。注意：主屏幕上的 PoseStudio 和 Safari 里的工程是分开存的，Safari 里已有的工程请先「导出工程文件」，再到主屏幕版里导入';
    else msg = '在浏览器地址栏右侧点「安装」图标（或菜单 → 安装应用 / 添加到主屏幕）';
    this.ui.showToast(msg, ios && !isStandalone() ? 12000 : 7000);
  }
}
