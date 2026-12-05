// Checks every clip in data/reels.mjs against YouTube and lists the ones that
// will not play in the app: deleted, private, or with embedding switched off.
//
//   node check-clips.mjs            report only
//   node check-clips.mjs --fix      also delete dead clips that come AFTER today
//                                   (earlier ones stay, so today's reel doesn't move)
//   node check-clips.mjs --markdown report as Markdown (used by the weekly GitHub job)
//
// Exit code 1 when an upcoming clip is dead, so a scheduled job can flag it.
import { readFile, writeFile } from 'node:fs/promises';
import reels from './data/reels.mjs';
import { dayNumber } from './netlify/functions/today.mjs';

const args = new Set(process.argv.slice(2));
const tz = process.env.REEL_TZ || 'Australia/Sydney';
const start = process.env.REEL_START || '2026-11-10';
const listFile = new URL('./data/reels.mjs', import.meta.url);

const startDay = Math.floor(Date.parse(`${start}T00:00:00Z`) / 86_400_000);
const todayIndex = ((dayNumber(new Date(), tz) - startDay) % reels.length + reels.length) % reels.length;

async function status(id) {
  // oEmbed answers 401/403 for embedding disabled or private, 404 for deleted.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/shorts/${id}`);
      if (r.ok) return { ok: true, title: (await r.json()).title };
      if (r.status === 404) return { ok: false, why: 'deleted or private' };
      if (r.status === 401 || r.status === 403) return { ok: false, why: 'embedding switched off' };
      if (r.status === 429 || r.status >= 500) throw new Error('retry');
      return { ok: false, why: `HTTP ${r.status}` };
    } catch {
      await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
    }
  }
  return { ok: true, unknown: true }; // network trouble: don't call it dead
}

const results = [];
for (let i = 0; i < reels.length; i += 10) {
  const batch = reels.slice(i, i + 10);
  const got = await Promise.all(batch.map(status));
  got.forEach((s, k) => results.push({ index: i + k, id: batch[k], ...s }));
}

const source = await readFile(listFile, 'utf8');
const note = (id) => (source.match(new RegExp(`'${id.replace(/[-]/g, '\\$&')}',\\s*//\\s*(.*)`)) || [])[1] || '';
const dead = results.filter((r) => !r.ok);
const upcoming = dead.filter((r) => r.index > todayIndex);
const past = dead.filter((r) => r.index <= todayIndex);
const unknown = results.filter((r) => r.unknown).length;

if (args.has('--markdown')) {
  console.log(`Checked ${reels.length} clips. Today is position ${todayIndex + 1}.\n`);
  if (!upcoming.length) console.log('All upcoming clips play. ✅');
  else {
    console.log(`**${upcoming.length} upcoming clip(s) won't play.** Run \`node check-clips.mjs --fix\` in \`one-reel\` to remove them.\n`);
    console.log('| Position | Clip | Problem | Note |\n|---|---|---|---|');
    for (const r of upcoming) console.log(`| ${r.index + 1} | [${r.id}](https://youtube.com/shorts/${r.id}) | ${r.why} | ${note(r.id)} |`);
  }
  if (unknown) console.log(`\n${unknown} clip(s) couldn't be checked (network); they'll be retried next run.`);
} else {
  console.log(`Checked ${reels.length} clips. Today is position ${todayIndex + 1}.`);
  for (const r of upcoming) console.log(`  DEAD  #${r.index + 1}  ${r.id}  ${r.why}  ${note(r.id)}`);
  if (past.length) console.log(`  (${past.length} dead clip(s) at or before today are left in place; the app swaps in a stand-in for them.)`);
  if (unknown) console.log(`  ${unknown} clip(s) couldn't be checked (network).`);
  if (!upcoming.length) console.log('  All upcoming clips play.');
}

if (args.has('--fix') && upcoming.length) {
  const kill = new Set(upcoming.map((r) => r.id));
  let n = -1;
  const kept = source.split('\n').filter((line) => {
    const m = line.match(/^\s*'([^']+)',/);
    if (!m) return true;
    n += 1;
    return !(n > todayIndex && kill.has(m[1]));
  });
  await writeFile(listFile, kept.join('\n'));
  console.log(`Removed ${kill.size} dead upcoming clip(s) from data/reels.mjs.`);
}

process.exitCode = upcoming.length && !args.has('--fix') ? 1 : 0;
