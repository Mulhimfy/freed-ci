// Release an .aab to a track for any app of the developer account, through the Play Developer API.
//   check:  print the track's current releases (opens an edit, deletes it, changes nothing)
//   upload: upload the bundle, make it the track's release (full rollout, en-US notes), validate, commit
//           (Play then reviews it like a Console release)
// Env: PLAY_TOKEN (one-hour token from the workflow), PACKAGE, ACTION, TRACK, AAB (path), NOTES (en-US).
import { readFileSync } from 'node:fs';

const { PLAY_TOKEN, PACKAGE, ACTION = 'check', TRACK = 'internal', AAB = '', NOTES = '' } = process.env;
const host = 'https://androidpublisher.googleapis.com';
const base = `${host}/androidpublisher/v3/applications/${PACKAGE}`;
async function api(method, url, body, type = 'application/json') {
  const res = await fetch(url.startsWith('http') ? url : base + url, {
    method,
    headers: { Authorization: `Bearer ${PLAY_TOKEN}`, 'Content-Type': type },
    body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.replace(host, '')}: ${res.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : {};
}
const show = (t) =>
  (t.releases ?? []).map((r) => `  ${r.name ?? '-'} codes=${(r.versionCodes ?? []).join(',')} ${r.status}${r.userFraction ? ` ${r.userFraction}` : ''}`).join('\n') || '  (no releases)';

const edit = (await api('POST', '/edits', {})).id;
const track = await api('GET', `/edits/${edit}/tracks/${TRACK}`);
console.log(`${PACKAGE} ${TRACK} now:\n${show(track)}`);

if (ACTION !== 'upload') {
  await api('DELETE', `/edits/${edit}`);
  console.log('check only: edit deleted, nothing changed');
  process.exit(0);
}

const notes = NOTES.trim();
if (!notes || [...notes].length > 500) throw new Error('en-US release notes are required (at most 500 characters)');
const bundle = await api('POST', `${host}/upload/androidpublisher/v3/applications/${PACKAGE}/edits/${edit}/bundles?uploadType=media`, readFileSync(AAB), 'application/octet-stream');
const code = Number(bundle.versionCode);
console.log(`uploaded versionCode ${code} (sha256 ${bundle.sha256})`);
const prev = Math.max(0, ...(track.releases ?? []).flatMap((r) => (r.versionCodes ?? []).map(Number)));
if (!(code > prev)) throw new Error(`versionCode ${code} is not above the track's ${prev}`);

await api('PUT', `/edits/${edit}/tracks/${TRACK}`, {
  track: TRACK,
  releases: [{ versionCodes: [String(code)], status: 'completed', releaseNotes: [{ language: 'en-US', text: notes }] }],
});
// When the app has Console changes waiting (or managed publishing is on), Play refuses to send an API edit for
// review by itself and asks for changesNotSentForReview=true: then commit without sending, and the release waits
// in Publishing overview to be sent together with those changes.
let hold = '';
try {
  await api('POST', `/edits/${edit}:validate`);
} catch (e) {
  if (!String(e.message).includes('changesNotSentForReview')) throw e;
  hold = '?changesNotSentForReview=true'; // only :commit takes it; its own checks run there
}
console.log(hold ? 'validate asks to hold the review; committing with changesNotSentForReview' : 'validated');
await api('POST', `/edits/${edit}:commit${hold}`);
console.log(hold ? 'committed, NOT sent for review: send it from Publishing overview in the Console' : 'committed');

// The release is committed above; the read-back below only reports it. A Google hiccup here (e.g. a 503
// on the read-only edit) must not turn a good upload red, so it is a warning, not a failure.
try {
  const after = await api('POST', '/edits', {});
  console.log(`${PACKAGE} ${TRACK} after:\n${show(await api('GET', `/edits/${after.id}/tracks/${TRACK}`))}`);
  await api('DELETE', `/edits/${after.id}`).catch((e) => console.log(`warning: read-only edit not deleted (${e.message.slice(0, 120)}); it expires by itself`));
} catch (e) {
  console.log(`warning: committed, but the read-back failed (${e.message.slice(0, 120)}); check the track with action=check`);
}
