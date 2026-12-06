// Store listing texts for any app of the developer account, through the Play Developer API.
//   check: list the app's listing languages (opens an edit, deletes it, changes nothing)
//   push:  write every listings/<package>/<locale>/{title,short_description,full_description}.txt,
//          validate, commit (Play then reviews the change like a Console edit)
// Env: PLAY_TOKEN (one-hour token from the workflow), PACKAGE, ACTION. Texts here are public store copy.
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const { PLAY_TOKEN, PACKAGE, ACTION = 'check' } = process.env;
const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${PLAY_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

const edit = (await api('POST', '/edits', {})).id;
const before = (await api('GET', `/edits/${edit}/listings`)).listings ?? [];
console.log(`${PACKAGE}: ${before.length} listing languages: ${before.map((l) => l.language).join(' ')}`);

if (ACTION !== 'push') {
  await api('DELETE', `/edits/${edit}`);
  console.log('check only: edit deleted, nothing changed');
  process.exit(0);
}

const dir = `listings/${PACKAGE}`;
if (!existsSync(dir)) throw new Error(`no ${dir}`);
const read = (loc, f) => readFileSync(`${dir}/${loc}/${f}.txt`, 'utf8').trim();
for (const loc of readdirSync(dir).sort()) {
  const body = {
    language: loc,
    title: read(loc, 'title'),
    shortDescription: read(loc, 'short_description'),
    fullDescription: read(loc, 'full_description'),
  };
  if ([...body.title].length > 30 || [...body.shortDescription].length > 80 || [...body.fullDescription].length > 4000) {
    throw new Error(`${loc}: text over the limit`);
  }
  await api('PATCH', `/edits/${edit}/listings/${loc}`, body).catch(async (e) => {
    if (!String(e.message).includes(' 404 ')) throw e;
    await api('PUT', `/edits/${edit}/listings/${loc}`, body);
  });
  console.log(`  ${loc}: ${body.title} | ${[...body.shortDescription].length}/80 | ${[...body.fullDescription].length}/4000`);
}
await api('POST', `/edits/${edit}:validate`);
const after = (await api('GET', `/edits/${edit}/listings`)).listings ?? [];
await api('POST', `/edits/${edit}:commit`);
console.log(`committed: ${after.length} listing languages: ${after.map((l) => l.language).join(' ')}`);
