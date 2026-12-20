// Localized store graphics for any app of the developer account, through the Play Developer API.
// ART_DIR holds one folder per art language (es, pt, ...) with the phone screenshots (sorted by name:
// 01_*.jpg, 02_*.jpg, ...) and an optional feature.jpg (left out = the live feature graphic stays). MAP says which Play locales each art language fills:
//   "es=es-419,es-ES,es-US pt=pt-BR,pt-PT de=de-DE"
// For each locale: replace phoneScreenshots (upload order = store order) and featureGraphic, then commit.
// Optional SLOTS = Play locales (e.g. "en-US") that also get ART_DIR/slots/tablet7 -> sevenInchScreenshots and
// slots/tablet10 -> tenInchScreenshots (other locales show the default language's tablet shots).
// Chromebook and Android XR slots are not in the API: Play Console only.
// Env: PLAY_TOKEN (one-hour token from the workflow), PACKAGE, ART_DIR, MAP, ACTION (check | push), SLOTS.
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const { PLAY_TOKEN, PACKAGE, ART_DIR, MAP = '', ACTION = 'check', SLOTS = '' } = process.env;
const host = 'https://androidpublisher.googleapis.com';
const path = `/androidpublisher/v3/applications/${PACKAGE}`;
async function call(method, url, body, type = 'application/json') {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${PLAY_TOKEN}`, 'Content-Type': type },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.replace(host, '')}: ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}
const api = (method, p, body) => call(method, host + path + p, body ? JSON.stringify(body) : undefined);
const upload = (p, file) =>
  call('POST', `${host}/upload${path}${p}?uploadType=media`, readFileSync(file), file.endsWith('.png') ? 'image/png' : 'image/jpeg');

const plan = MAP.split(/\s+/).filter(Boolean).map((pair) => {
  const [art, locs] = pair.split('=');
  const dir = `${ART_DIR}/${art}`;
  const files = readdirSync(dir).sort();
  const shots = files.filter((f) => /^\d+.*\.(jpg|png)$/.test(f)).map((f) => `${dir}/${f}`);
  const feature = files.find((f) => /^feature\.(jpg|png)$/.test(f));
  // feature.jpg/png is optional: without it the live feature graphic stays.
  if (shots.length < 2 || shots.length > 8) throw new Error(`${art}: need 2-8 shots, have ${files.join(' ')}`);
  return { art, locs: locs.split(','), shots, feature: feature ? `${dir}/${feature}` : '' };
});

const slotKinds = [['tablet7', 'sevenInchScreenshots'], ['tablet10', 'tenInchScreenshots']]
  .map(([dir, type]) => [`${ART_DIR}/slots/${dir}`, type])
  .filter(([dir]) => existsSync(dir))
  .map(([dir, type]) => [type, readdirSync(dir).sort().filter((f) => /^\d+.*\.(jpg|png)$/.test(f)).map((f) => `${dir}/${f}`)]);
const slotLocs = SLOTS.split(/[\s,]+/).filter(Boolean);
if (slotLocs.length && !slotKinds.length) throw new Error('SLOTS given but no slots/tablet7 or slots/tablet10 in the art');
for (const [type, files] of slotKinds) if (slotLocs.length && (files.length < 2 || files.length > 8)) throw new Error(`${type}: need 2-8 shots`);

const edit = (await api('POST', '/edits', {})).id;
const have = new Set(((await api('GET', `/edits/${edit}/listings`)).listings ?? []).map((l) => l.language));
for (const p of plan) for (const l of p.locs) if (!have.has(l)) throw new Error(`no listing for ${l}: push its texts first`);
for (const l of slotLocs) if (!have.has(l)) throw new Error(`no listing for ${l} (SLOTS)`);
console.log(`${PACKAGE}: ${plan.map((p) => `${p.art}->${p.locs.join(',')} (${p.shots.length} shots)`).join(' · ')}`);
if (slotLocs.length) console.log(`  tablets for ${slotLocs.join(',')}: ${slotKinds.map(([t, f]) => `${t} ${f.length}`).join(', ')}`);

if (ACTION !== 'push') {
  await api('DELETE', `/edits/${edit}`);
  console.log('check only: edit deleted, nothing changed');
  process.exit(0);
}

for (const p of plan) {
  for (const loc of p.locs) {
    await api('DELETE', `/edits/${edit}/listings/${loc}/phoneScreenshots`);
    for (const f of p.shots) await upload(`/edits/${edit}/listings/${loc}/phoneScreenshots`, f);
    if (p.feature) {
      await api('DELETE', `/edits/${edit}/listings/${loc}/featureGraphic`);
      await upload(`/edits/${edit}/listings/${loc}/featureGraphic`, p.feature);
    }
    const got = (await api('GET', `/edits/${edit}/listings/${loc}/phoneScreenshots`)).images ?? [];
    console.log(`  ${loc}: ${got.length} phone shots${p.feature ? ' + feature graphic' : ' (feature graphic kept)'}`);
  }
}
for (const loc of slotLocs) {
  for (const [type, files] of slotKinds) {
    await api('DELETE', `/edits/${edit}/listings/${loc}/${type}`);
    for (const f of files) await upload(`/edits/${edit}/listings/${loc}/${type}`, f);
    const got = (await api('GET', `/edits/${edit}/listings/${loc}/${type}`)).images ?? [];
    console.log(`  ${loc}: ${got.length} ${type}`);
  }
}
// Console changes waiting (or managed publishing on): Play refuses to send an API edit for review by itself and
// asks for changesNotSentForReview=true (only :commit takes it). Then the graphics wait in Publishing overview.
let hold = '';
try {
  await api('POST', `/edits/${edit}:validate`);
} catch (e) {
  if (!String(e.message).includes('changesNotSentForReview')) throw e;
  hold = '?changesNotSentForReview=true';
}
await api('POST', `/edits/${edit}:commit${hold}`);
console.log(hold ? 'committed, NOT sent for review: send it from Publishing overview in the Console' : 'committed');
