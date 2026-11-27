// Runs one named probe inside FREED's WebView over its DevTools socket (adb-forwarded to 127.0.0.1:9333)
// and prints the result as one JSON line. Test builds only: the device test turns on WebView debugging in the
// APK's capacitor.config.json; store builds never have it.
//   node ci/cdp.mjs <probe> [timeout ms]
const PROBES = {
  ready: 'window.__ready === true',

  state: `(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom) 0';
    document.body.append(probe);
    const cs = getComputedStyle(probe);
    const root = getComputedStyle(document.documentElement);
    const out = {
      webview: (navigator.userAgent.match(/Chrome\\/([\\d.]+)/) || [])[1],
      dpr: devicePixelRatio, w: innerWidth, h: innerHeight, screenH: screen.height,
      envTop: cs.paddingTop, envBottom: cs.paddingBottom,
      capTop: root.getPropertyValue('--safe-area-inset-top').trim(), capBottom: root.getPropertyValue('--safe-area-inset-bottom').trim(),
      story: !!document.querySelector('.story'), splash: !!document.querySelector('.splash'),
      mode: window.__game && window.__game.mode, frames: window.__frames, fps: window.__fps,
    };
    probe.remove();
    return out;
  })()`,

  // Every native plugin the game uses, straight through the bridge (fails if R8 dropped or renamed one).
  plugins: `(async () => {
    const cap = window.Capacitor, out = {};
    const t = async (k, plugin, method, opts) => {
      try {
        const r = await Promise.race([cap.nativePromise(plugin, method, opts || {}), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 15000))]);
        out[k] = 'ok ' + JSON.stringify(r === undefined ? null : r).slice(0, 80);
      } catch (e) { out[k] = 'ERR ' + String((e && e.message) || e).slice(0, 80); }
    };
    await t('Preferences.set', 'Preferences', 'set', { key: 'ci-probe', value: '42' });
    await t('Preferences.get', 'Preferences', 'get', { key: 'ci-probe' });
    await t('Preferences.remove', 'Preferences', 'remove', { key: 'ci-probe' });
    await t('App.getInfo', 'App', 'getInfo');
    await t('App.getState', 'App', 'getState');
    await t('Haptics.impact', 'Haptics', 'impact', { style: 'LIGHT' });
    await t('Haptics.vibrate', 'Haptics', 'vibrate', { duration: 20 });
    await t('DailyNotify.status', 'DailyNotify', 'status');
    await t('PlayGames.status', 'PlayGames', 'status');
    await t('SystemBars.setStyle', 'SystemBars', 'setStyle', { style: 'DARK' });
    await t('InAppReview.requestReview', 'InAppReview', 'requestReview');
    return out;
  })()`,

  // Centre of the title's main button, in device pixels.
  startButton: `(() => {
    const b = document.querySelector('.title-bottom .btn-primary');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round((r.left + r.width / 2) * devicePixelRatio), y: Math.round((r.top + r.height / 2) * devicePixelRatio) };
  })()`,
};

const name = process.argv[2];
const expr = PROBES[name];
if (!expr) {
  console.log(JSON.stringify({ error: `unknown probe ${name}` }));
  process.exit(2);
}
const timer = setTimeout(() => {
  console.log('null');
  process.exit(3);
}, Number(process.argv[3] ?? 30000));
try {
  const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
  const page = list.find((t) => t.type === 'page') ?? list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id !== 1) return;
    const r = d.result ?? {};
    console.log(JSON.stringify(r.exceptionDetails ? { exception: r.exceptionDetails.text } : (r.result?.value ?? null)));
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  };
  ws.onerror = () => {
    console.log('null');
    process.exit(4);
  };
} catch {
  console.log('null');
  process.exit(5);
}
