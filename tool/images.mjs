// Localized store graphics for any app of the developer account, through the Play Developer API.
// ART_DIR holds one folder per art language (es, pt, ...) with the phone screenshots (sorted by name:
// 01_*.jpg, 02_*.jpg, ...) and feature.jpg. MAP says which Play locales each art language fills:
//   "es=es-419,es-ES,es-US pt=pt-BR,pt-PT de=de-DE"
// For each locale: replace phoneScreenshots (upload order = store order) and featureGraphic, then commit.
// Env: PLAY_TOKEN (one-hour token from the workflow), PACKAGE, ART_DIR, MAP, ACTION (check | push).
import { readdirSync, readFileSync } from 'node:fs';

const { PLAY_TOKEN, PACKAGE, ART_DIR, MAP = '', ACTION = 'check' } = process.env;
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
  if (shots.length < 2 || shots.length > 8 || !feature) throw new Error(`${art}: need 2-8 shots + feature, have ${files.join(' ')}`);
  return { art, locs: locs.split(','), shots, feature: `${dir}/${feature}` };
});

const edit = (await api('POST', '/edits', {})).id;
const have = new Set(((await api('GET', `/edits/${edit}/listings`)).listings ?? []).map((l) => l.language));
for (const p of plan) for (const l of p.locs) if (!have.has(l)) throw new Error(`no listing for ${l}: push its texts first`);
console.log(`${PACKAGE}: ${plan.map((p) => `${p.art}->${p.locs.join(',')} (${p.shots.length} shots)`).join(' · ')}`);

if (ACTION !== 'push') {
  await api('DELETE', `/edits/${edit}`);
  console.log('check only: edit deleted, nothing changed');
  process.exit(0);
}

for (const p of plan) {
  for (const loc of p.locs) {
    await api('DELETE', `/edits/${edit}/listings/${loc}/phoneScreenshots`);
    for (const f of p.shots) await upload(`/edits/${edit}/listings/${loc}/phoneScreenshots`, f);
    await api('DELETE', `/edits/${edit}/listings/${loc}/featureGraphic`);
    await upload(`/edits/${edit}/listings/${loc}/featureGraphic`, p.feature);
    const got = (await api('GET', `/edits/${edit}/listings/${loc}/phoneScreenshots`)).images ?? [];
    console.log(`  ${loc}: ${got.length} phone shots + feature graphic`);
  }
}
await api('POST', `/edits/${edit}:validate`);
await api('POST', `/edits/${edit}:commit`);
console.log('committed');
