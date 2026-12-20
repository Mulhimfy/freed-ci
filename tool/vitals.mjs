// Play vitals for any app of the account (Play Developer Reporting API): 28-day crash and ANR rates,
// the open error issues (crashes, ANRs) and one sample report (stack trace) for each of the top issues.
// Stdout (public log) gets counts only; the full text goes to $OUT/<package>.txt, sealed by the workflow.
// Env: PLAY_TOKEN, PACKAGES (comma-separated), OUT. Optional, for a deeper look: SAMPLES (reports per issue,
// default 1), LINES (lines per report, default 45, 0 = all), TOP (issues with samples, default 15),
// ONLY (CRASH or APPLICATION_NOT_RESPONDING: samples for that type only), BYVERSION=1 (28-day ANR / crash
// rates and each issue's reports per app versionCode).
import { mkdirSync, writeFileSync } from 'node:fs';

const { PLAY_TOKEN, PACKAGES, OUT = 'out', ONLY = '' } = process.env;
const SAMPLES = Number(process.env.SAMPLES || 1), LINES = Number(process.env.LINES || 45), TOP = Number(process.env.TOP || 15);
const R = 'https://playdeveloperreporting.googleapis.com/v1beta1';
mkdirSync(OUT, { recursive: true });
async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${PLAY_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
const day = (d) => ({ year: d.year, month: d.month, day: d.day });

async function rate(pkg, set, metrics) {
  const meta = await call('GET', `${R}/apps/${pkg}/${set}`);
  const end = meta.freshnessInfo.freshnesses.find((f) => f.aggregationPeriod === 'DAILY').latestEndTime;
  const endDate = new Date(Date.UTC(end.year, end.month - 1, end.day));
  const startDate = new Date(endDate.getTime() - 86400000);
  const s = { year: startDate.getUTCFullYear(), month: startDate.getUTCMonth() + 1, day: startDate.getUTCDate() };
  const q = await call('POST', `${R}/apps/${pkg}/${set}:query`, {
    timelineSpec: { aggregationPeriod: 'DAILY', startTime: { ...s, timeZone: end.timeZone }, endTime: { ...day(end), timeZone: end.timeZone } },
    metrics,
  });
  const row = (q.rows ?? []).at(-1);
  if (!row) return 'no data';
  return row.metrics.map((m) => `${m.metric}=${m.decimalValue?.value ?? m.decimalValueConfidenceInterval?.lowerBound?.value ?? '?'}`).join(' ');
}

// 28 daily rows per versionCode: user-weighted rates, and report counts per (issue, versionCode).
async function byVersion(pkg) {
  const out = ['', '### by versionCode, 28 days'];
  const span = async (set) => {
    const meta = await call('GET', `${R}/apps/${pkg}/${set}`);
    const end = meta.freshnessInfo.freshnesses.find((f) => f.aggregationPeriod === 'DAILY').latestEndTime;
    const e = new Date(Date.UTC(end.year, end.month - 1, end.day)), s = new Date(e.getTime() - 28 * 86400000);
    const d = (x) => ({ year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate(), timeZone: end.timeZone });
    return { aggregationPeriod: 'DAILY', startTime: d(s), endTime: d(e) };
  };
  const v = (m) => Number(m?.decimalValue?.value ?? 0);
  for (const [set, a, b] of [['anrRateMetricSet', 'anrRate', 'userPerceivedAnrRate'], ['crashRateMetricSet', 'crashRate', 'userPerceivedCrashRate']]) {
    const q = await call('POST', `${R}/apps/${pkg}/${set}:query`, { timelineSpec: await span(set), dimensions: ['versionCode'], metrics: [a, b, 'distinctUsers'], pageSize: 5000 });
    const agg = {};
    for (const r of q.rows ?? []) {
      const vc = r.dimensions.find((x) => x.dimension === 'versionCode')?.stringValue ?? '?';
      const m = Object.fromEntries(r.metrics.map((x) => [x.metric, x]));
      const u = v(m.distinctUsers), g = (agg[vc] ??= { u: 0, a: 0, b: 0 });
      g.u += u; g.a += v(m[a]) * u; g.b += v(m[b]) * u;
    }
    for (const [vc, g] of Object.entries(agg).sort((x, y) => Number(y[0]) - Number(x[0])))
      out.push(`${set} vc ${vc}: userDays=${g.u} ${a}=${(g.a / (g.u || 1)).toFixed(5)} ${b}=${(g.b / (g.u || 1)).toFixed(5)}`);
  }
  const q = await call('POST', `${R}/apps/${pkg}/errorCountMetricSet:query`, { timelineSpec: await span('errorCountMetricSet'), dimensions: ['versionCode', 'issueId', 'reportType'], metrics: ['errorReportCount', 'distinctUsers'], pageSize: 5000 });
  const agg = {};
  for (const r of q.rows ?? []) {
    const dim = Object.fromEntries(r.dimensions.map((x) => [x.dimension, x.stringValue ?? x.int64Value]));
    const k = `${dim.reportType} ${dim.issueId} vc ${dim.versionCode}`;
    const m = Object.fromEntries(r.metrics.map((x) => [x.metric, x]));
    agg[k] = (agg[k] ?? 0) + v(m.errorReportCount);
  }
  for (const [k, n] of Object.entries(agg).sort()) out.push(`reports ${k}: ${n}`);
  out.push('');
  return out;
}

for (const pkg of PACKAGES.split(',').map((p) => p.trim()).filter(Boolean)) {
  const lines = [`# ${pkg}`];
  try {
    lines.push('crash 28d: ' + await rate(pkg, 'crashRateMetricSet', ['crashRate28dUserWeighted', 'userPerceivedCrashRate28dUserWeighted', 'distinctUsers']));
    lines.push('anr 28d:   ' + await rate(pkg, 'anrRateMetricSet', ['anrRate28dUserWeighted', 'userPerceivedAnrRate28dUserWeighted', 'distinctUsers']));
  } catch (e) { lines.push('rates: ' + e.message); }
  if (process.env.BYVERSION === '1') {
    try { lines.push(...await byVersion(pkg)); } catch (e) { lines.push('by version: ' + e.message); }
  }
  let issues = [];
  const end = new Date(); end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end.getTime() - 28 * 86400000);
  const iv = (k, d) => `interval.${k}.year=${d.getUTCFullYear()}&interval.${k}.month=${d.getUTCMonth() + 1}&interval.${k}.day=${d.getUTCDate()}&interval.${k}.timeZone.id=UTC`;
  const window28 = `${iv('startTime', start)}&${iv('endTime', end)}`;
  try {
    const r = await call('GET', `${R}/apps/${pkg}/errorIssues:search?pageSize=50&${window28}`);
    issues = (r.errorIssues ?? []).sort((a, b) => Number(b.distinctUsers ?? 0) - Number(a.distinctUsers ?? 0));
  } catch (e) { lines.push('issues: ' + e.message); }
  const crashes = issues.filter((i) => i.type === 'CRASH'), anrs = issues.filter((i) => i.type === 'APPLICATION_NOT_RESPONDING');
  console.log(`${pkg}: ${crashes.length} crash issues, ${anrs.length} ANR issues; ${lines.slice(1, 3).join(' | ')}`);
  lines.push(`issues: ${issues.length} (crash ${crashes.length}, anr ${anrs.length})`, '');
  for (const [n, i] of issues.entries()) {
    lines.push(`## ${n + 1}. ${i.type} users=${i.distinctUsers} reports=${i.errorReportCount} versions ${i.firstAppVersion?.versionCode}..${i.lastAppVersion?.versionCode} last=${i.lastErrorReportTime}`);
    lines.push(`issueId: ${i.name.split('/').pop()}`, `cause: ${i.cause}`, `location: ${i.location}`);
    if (n < TOP && (!ONLY || i.type === ONLY)) {
      try {
        const id = i.name.split('/').pop();
        const rep = await call('GET', `${R}/apps/${pkg}/errorReports:search?pageSize=${SAMPLES}&${window28}&filter=${encodeURIComponent(`errorIssueId = ${id}`)}`);
        for (const e of rep.errorReports ?? []) {
          const text = (e.reportText ?? '').split('\n');
          lines.push(`sample: versionCode ${e.appVersion?.versionCode} ${e.deviceModel?.marketingName ?? ''} Android ${e.osVersion?.apiLevel ?? ''} ${e.eventTime ?? ''}`, '```', (LINES ? text.slice(0, LINES) : text).join('\n'), '```');
        }
      } catch (e) { lines.push('sample: ' + e.message); }
    }
    lines.push('');
  }
  writeFileSync(`${OUT}/${pkg}.txt`, lines.join('\n'));
}
