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

  // Title → Settings → Send feedback: the sheet, its autofocus, Send off until 2 characters, the note field's centre.
  feedbackOpen: `(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    const gear = document.querySelector('button[aria-label="Settings"]');
    if (!gear) return { error: 'no Settings button' };
    gear.click(); await wait(700);
    const entry = document.querySelector('.fb-btn');
    out.entry = !!entry;
    if (!entry) return out;
    entry.click(); await wait(700);
    const ta = document.querySelector('.sheet.fb textarea'), send = document.querySelector('.sheet.fb .fb-cta .btn-primary');
    out.sheet = !!(ta && send && document.querySelector('.sheet.fb input[type=email]'));
    if (!out.sheet) return out;
    out.title = document.querySelector('.sheet.fb .t-title')?.textContent;
    out.focused = document.activeElement === ta;
    out.offWhenEmpty = send.disabled;
    ta.value = ' a '; ta.dispatchEvent(new Event('input'));
    out.offAtOne = send.disabled;
    ta.value = 'ok'; ta.dispatchEvent(new Event('input'));
    out.onAtTwo = !send.disabled;
    const r = ta.getBoundingClientRect(), s = document.querySelector('.sheet.fb').getBoundingClientRect();
    Object.assign(out, { x: Math.round((r.left + r.width / 2) * devicePixelRatio), y: Math.round((r.top + r.height / 2) * devicePixelRatio), h: innerHeight, bottom: Math.round(s.bottom) });
    return out;
  })()`,

  // With the keyboard up: the WebView shrinks, the sheet stays above it and typed keys land in the note.
  feedbackKb: `(() => {
    const ta = document.querySelector('.sheet.fb textarea'), s = document.querySelector('.sheet.fb');
    if (!ta || !s) return { sheet: false };
    const r = s.getBoundingClientRect();
    return { sheet: true, h: innerHeight, bottom: Math.round(r.bottom), top: Math.round(r.top), value: ta.value, focused: document.activeElement === ta };
  })()`,

  sheetOpen: '!!document.querySelector(".sheet")',

  // The Worker answers from the WebView (CORS); an empty note is refused (400) so nothing reaches the inbox.
  feedbackReach: `(async () => {
    const out = {};
    for (const u of ['https://app-feedback.mulhimfy.workers.dev/v1/feedback', 'https://feedback.ayahreel.com/v1/feedback']) {
      const k = u.split('/')[2].split('.')[0];
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: 'freed', v: 'ci', os: 'ci', lang: 'en', msg: '', contact: '' }) });
        out[k] = r.status + ' ' + (await r.text()).slice(0, 60);
      } catch (e) { out[k] = 'ERR ' + String((e && e.message) || e).slice(0, 60); }
    }
    return out;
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
