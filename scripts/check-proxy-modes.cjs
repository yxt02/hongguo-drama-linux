// Verify switching modes and testing an unsaved proxy configuration without using a network.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');

async function main() {
  const mainSource = readFileSync(resolve(__dirname, '../main.js'), 'utf8');
  const inheritedProxy = 'http://proxy.example:7893';
  const httpProxy = 'http://http-only.example:8080';
  const env = { https_proxy: inheritedProxy, HTTP_PROXY: httpProxy, ALL_PROXY: 'http://fallback.example:9090',
    NO_PROXY: 'localhost,127.0.0.1' };
  const chromium = [];
  const requests = [];
  const handlers = new Map();
  const context = vm.createContext({
    process: { env }, URL, console, getCurrentSettings: () => ({}),
    session: { defaultSession: { setProxy: async options => chromium.push(options) } },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    axios: { get: async (url, options) => { requests.push({ url, proxy: options.proxy }); return { status: 200 }; } },
  });
  vm.runInContext(mainSource.slice(mainSource.indexOf('const proxyEnvKeys'), mainSource.indexOf('/** 统一入口')), context);
  vm.runInContext(mainSource.slice(mainSource.indexOf("ipcMain.handle('test-proxy'"), mainSource.indexOf('// ===== IPC：下载管理')), context);

  const direct = context.resolveProxyConfig({});
  context.applyProxyToEnv(direct);
  await context.applyProxyToSession(direct);
  assert.equal(env.https_proxy, undefined);
  assert.equal(env.ALL_PROXY, undefined);
  assert.equal(chromium.at(-1).mode, 'direct');

  const draft = { proxy_enabled: true, proxy_mode: 'system' };
  assert.equal((await handlers.get('test-proxy')(null, draft)).success, true);
  assert.equal(requests.at(-1).proxy.host, 'proxy.example');
  assert.equal(env.https_proxy, undefined, 'testing a draft must not change active proxy settings');

  const custom = context.resolveProxyConfig({ proxy_enabled: true, proxy_mode: 'custom',
    proxy_host: 'http://other.example:8080', proxy_port: '8888' });
  context.applyProxyToEnv(custom);
  assert.equal(env.https_proxy, 'http://other.example:8888');
  assert.equal(context.resolveProxyConfig({ proxy_enabled: true, proxy_mode: 'custom',
    proxy_host: 'other.example', proxy_port: '99999' }).url, null);

  const system = context.resolveProxyConfig(draft);
  context.applyProxyToEnv(system);
  await context.applyProxyToSession(system);
  assert.equal(env.https_proxy, inheritedProxy);
  assert.equal(env.ALL_PROXY, 'http://fallback.example:9090');
  assert.equal(env.HTTPS_PROXY, undefined);
  assert.equal(chromium.at(-1).proxyRules, `http=${httpProxy};https=${inheritedProxy}`);
  assert.equal(chromium.at(-1).proxyBypassRules, env.NO_PROXY);
  console.log('PASS direct, custom and system proxy switching');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
