// Run after npm run build:react with electron scripts/check-cover-electron.cjs.
// Isolated renderer and a deterministic image service. No user data or network.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const root = path.join(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-posters-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();

async function run() {
  const requests = [];
  let restored = false, refreshed = false;
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  session.defaultSession.protocol.handle('https', async request => {
    const { hostname, pathname } = new URL(request.url);
    const id = pathname.split('/').pop().split('~')[0];
    requests.push({ id, hostname, pathname });
    if (id === 'stuck' && hostname.startsWith('p3-')) await wait(10000);
    const ok = id === 'thumb' && pathname.endsWith(':320:0.image')
      || id === 'stuck' && hostname.startsWith('p6-') || id === 'backup.jpg'
      || id === 'offline' && restored || id === 'refresh' && refreshed;
    return new Response(ok ? image : 'not an image', { status: 200, headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
  });
  const results = ['thumb', 'stuck', 'offline', 'refresh', 'alternate'].map((id, i) => ({
    series_id: String(100 + i), series_title: id,
    cover: `https://p3-reading-sign.fqnovelpic.com/novel-pic/${id}~original.heic?expired=1`,
    alternateCover: id === 'alternate' ? 'https://fixture.invalid/backup.jpg' : '',
  }));
  const responses = {
    'get-app-info': { platform: 'linux', preview: true }, 'get-always-on-top': false,
    'check-app-update': { enabled: false }, 'get-window-layout': 'landscape', 'get-settings': {}, 'get-series-list': [],
    'get-media-sources': { success: true, sources: [{ id: 'hongguo', label: '红果' }] },
    'get-watch-history': { success: true, results: [] }, 'browse-categories': [],
    'browse-list': { success: true, results },
  };
  for (const [key, result] of Object.entries(responses)) ipcMain.handle(key, () => result);
  const win = new BrowserWindow({ show: false, width: 1320, height: 820,
    webPreferences: { preload: path.join(root, 'preload.js'), backgroundThrottling: false } });
  await win.loadFile(path.join(root, 'dist-react/index.html'));
  const js = code => win.webContents.executeJavaScript(code);
  const until = async (condition, message) => {
    for (let i = 0; i < 100; i++) {
      if (await js(condition)) return;
      await wait(100);
    }
    assert.fail(message);
  };
  await until('document.querySelectorAll(".browse-cover .cover-placeholder").length === 2', 'two offline covers should reach a fallback');
  await until('document.querySelectorAll(".browse-cover img").length === 3 && [...document.querySelectorAll(".browse-cover img")].every(i=>i.naturalWidth)', 'thumbnail, timeout and alternate URL recovery');
  assert.ok(requests.some(r => r.id === 'stuck' && r.hostname.startsWith('p6-')));
  assert.equal(requests.filter(r => r.id === 'thumb').length, 3);
  assert.equal(requests.filter(r => r.id === 'offline').length, 3);
  restored = true;
  await js('window.dispatchEvent(new Event("online"))');
  await until('document.querySelectorAll(".browse-cover .cover-placeholder").length === 1 && document.querySelectorAll(".browse-cover img")[2]?.naturalWidth', 'network restoration should retry failed covers');
  assert.equal(requests.filter(r => r.id === 'thumb').length, 3, 'no retry for loaded covers');
  refreshed = true;
  await js('document.querySelector(".browse-header-right button.btn-outline").click()');
  await until('document.querySelectorAll(".browse-cover img").length === 5 && [...document.querySelectorAll(".browse-cover img")].every(i=>i.naturalWidth)', 'refresh of unchanged URLs should recover');
  assert.equal(requests.filter(r => r.id === 'thumb').length, 3, 'refresh should preserve healthy posters');
  console.log('PASS Electron poster decoding, timeout, smaller image, alternate, reconnect and refresh');
  win.destroy();
}

app.whenReady().then(run).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  fs.rmSync(profile, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
