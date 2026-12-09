// End-to-end test against the fake Instagram: node test/e2e.mjs (starts the mock and `wrangler dev` with a throwaway D1).
import { spawn, execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMock } from './mock-graph.mjs';

const ROOT = new URL('..', import.meta.url).pathname, MOCK = 8799, PORT = 8788, W = `http://127.0.0.1:${PORT}`, M = `http://127.0.0.1:${MOCK}`;
const ADMIN = 'test-admin', SECRET = 'test-secret', sleep = ms => new Promise(r => setTimeout(r, ms));
const state = mkdtempSync(join(tmpdir(), 'igdm-'));
const DB_NAME = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8').match(/"database_name":\s*"([^"]+)"/)[1];
const KEEP = join(ROOT, '.dev.vars.before-test');           // a .dev.vars of your own is put back afterwards
if (existsSync(join(ROOT, '.dev.vars'))) renameSync(join(ROOT, '.dev.vars'), KEEP);
writeFileSync(join(ROOT, '.dev.vars'), `ADMIN_KEY=${ADMIN}\nAPP_SECRET=${SECRET}\nIG_TOKEN=tok1\nVERIFY_TOKEN=vt\nGRAPH_BASE=${M}\n`);
execFileSync('npx', ['wrangler', 'd1', 'execute', DB_NAME, '--local', '--persist-to', state, '--file', 'schema.sql'], { cwd: ROOT, stdio: 'ignore' });
const mock = await startMock(MOCK);
const dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state, '--test-scheduled'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
let devLog = ''; dev.stdout.on('data', d => devLog += d); dev.stderr.on('data', d => devLog += d);
for (let i = 0; i < 60; i++) { try { if ((await fetch(W + '/')).ok) break; } catch {} await sleep(500); }

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { cond ? pass++ : fail++; console.log(`${cond ? '✓' : '✗'} ${name}${!cond && extra !== undefined ? '  →  ' + JSON.stringify(extra).slice(0, 400) : ''}`); };
const call = async (method, path, body) => { const r = await fetch(W + path, { method, headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => null) }; };
const ctl = async (path, body) => (await fetch(M + path, { method: 'POST', body: JSON.stringify(body || {}) })).json();
const log = async () => (await fetch(M + '/_log')).json();
const tap = async (uid, text, payload) => { await ctl('/_message', { user: uid, text }); return hook(msgEvent(uid, text, payload)); };
const hook = async (payload, secret = SECRET) => { const raw = JSON.stringify(payload); return fetch(W + '/webhook', { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') } }); };
const msgEvent = (uid, text, payload) => ({ object: 'instagram', entry: [{ id: '1784', time: Date.now(), messaging: [{ sender: { id: uid }, recipient: { id: '1784' }, timestamp: Date.now(), message: { mid: 'x' + Math.random(), text, ...(payload ? { quick_reply: { payload } } : {}) } }] }] });
const sentTo = (l, uid) => l.sent.filter(s => s.to === uid);
const status = async () => Object.fromEntries((await call('GET', '/api/stats')).j.latest.map(r => [r.username, r.status]));
const LINK_A = 'https://example.com/guide-a', LINK_B = 'https://example.com/guide-b';

try {
  // ——— API basics
  ok((await fetch(W + '/api/rules')).status === 403, 'API refuses calls without the key');
  ok((await call('POST', '/api/connect')).j?.username === 'yourbrand', 'connect reads the account');
  let r = await call('POST', '/api/rules', { post: 'default', keywords: ['prompt'], link: LINK_A, message: 'Here you go 🙌 the guide: {link}', label: 'reel A' });
  ok(r.status === 201 && r.j.rule.post === 'default', 'add a default rule', r);
  const aId = r.j.rule.id;
  r = await call('POST', '/api/rules', { post: 'https://www.instagram.com/reel/REELB1/?igsh=abc', keywords: 'prompt', link: LINK_B });
  ok(r.status === 201 && r.j.rule.media_id === '1802' && r.j.rule.label === 'Reel B', 'add a rule for a reel by its link', r);
  const bId = r.j.rule.id;
  r = await call('POST', '/api/rules', { post: 'https://www.instagram.com/reel/REELB1/', keywords: ['PROMPT'], link: LINK_B });
  ok(r.status === 409, 'a second rule for the same word on the same reel is refused', r);
  ok((await call('POST', '/api/rules', { post: 'https://www.instagram.com/reel/NOPE/', keywords: ['x'], link: LINK_B })).status === 404, 'an unknown reel link is a 404');
  ok((await call('POST', '/api/rules', { keywords: ['x'], link: 'example.com' })).status === 400, 'a link without https is refused');
  r = await call('GET', '/api/match?text=Prompt%20please&post=https://www.instagram.com/reel/REELB1/');
  ok(r.j.rule?.id === bId && r.j.dm.includes(LINK_B), 'match: reel B answers with its own link', r);
  r = await call('GET', '/api/match?text=PROMPT!!&post=1801');
  ok(r.j.rule?.id === aId && r.j.dm.startsWith('Here you go 🙌 the guide'), 'match: a reel without a rule uses the default', r);
  ok((await call('GET', '/api/match?text=promptly&post=1801')).j.rule === null, 'match: "promptly" does not count');
  for (const t of ['promt', 'Propmt', 'PROMPTTTT', 'prompr pls', 'Promts 🙏', 'prommpt'])
    ok((await call('GET', `/api/match?text=${encodeURIComponent(t)}&post=1801`)).j.rule?.id === aId, `match: typo "${t}" still counts`);
  for (const t of ['promo', 'prom', 'romp', 'prompted'])
    ok((await call('GET', `/api/match?text=${encodeURIComponent(t)}&post=1801`)).j.rule === null, `match: "${t}" does not count`);
  r = await call('GET', '/api/posts');
  ok(r.j.length === 3 && r.j[1].rules[0].startsWith(`#${bId}`) && r.j[0].rules[0].includes('(default)'), 'posts list shows which rule answers each', r);

  // ——— comments → opening DM with a button + public reply (via the 2-minute job)
  await ctl('/_comment', { media: '1801', user: 'A', text: 'PROMPT 🙏' });
  await ctl('/_comment', { media: '1802', user: 'B', text: 'prompts please' });
  await ctl('/_comment', { media: '1801', user: 'C', text: 'nice one' });
  await ctl('/_comment', { media: '1801', user: 'D', text: 'Prompt' });
  await ctl('/_comment', { media: '1801', user: '1784', username: 'yourbrand', text: 'prompt test' });
  await ctl('/_follow', { user: 'D', follows: true });
  r = await call('POST', '/api/run');
  let l = await log();
  const openers = l.sent.filter(s => s.private_reply);
  ok(openers.length === 3 && openers.every(s => s.quick_replies?.[0]?.title === 'Send me the link'), 'run: 3 opening DMs, each with the button (not C, not ourselves)', { run: r.j, sent: l.sent });
  ok(openers.find(s => s.to === 'A')?.text.startsWith('Hey @user_A 👋'), 'opening DM greets them by name', openers);
  ok(l.replies.length === 3, 'run: 3 public "check your DMs" replies', l.replies);
  await call('POST', '/api/run');
  ok((await log()).sent.length === 3, 'a second run sends nothing twice');
  await ctl('/_comment', { media: '1801', user: 'A', text: 'promt' });
  await call('POST', '/api/run');
  ok((await log()).sent.length === 3, 'the same person commenting again on that reel gets no second DM');

  // ——— A taps (webhook), doesn't follow → asked to follow; follows and taps again → link
  await sleep(1100);
  await tap('A', 'Send me the link', 'LINK'); await sleep(1500);
  l = await log();
  ok(sentTo(l, 'A').at(-1)?.text.includes('Follow @yourbrand first') && sentTo(l, 'A').at(-1)?.quick_replies?.[0].title === 'I followed ✅', 'A not following → asked to follow, with "I followed" button', sentTo(l, 'A'));
  await sleep(1100);
  await tap('A', 'I followed ✅', 'FOLLOWED'); await sleep(1500);
  l = await log();
  ok(sentTo(l, 'A').at(-1)?.text.includes("can't see your follow yet"), 'A taps without following → told again', sentTo(l, 'A').at(-1));
  await ctl('/_follow', { user: 'A', follows: true }); await sleep(1100);
  await tap('A', 'I followed ✅', 'FOLLOWED'); await sleep(1500);
  l = await log();
  ok(sentTo(l, 'A').at(-1)?.text === `Here you go 🙌 the guide: ${LINK_A}`, 'A follows → gets the reel A link', sentTo(l, 'A').at(-1));
  const aCount = sentTo(l, 'A').length;
  await sleep(1100); await tap('A', 'thanks!'); await sleep(1500);
  ok(sentTo(await log(), 'A').length === aCount, 'A writes again later → nothing more is sent');

  await call('POST', '/api/run');
  ok(sentTo(await log(), 'A').length === aCount, 'a job run after the webhook does not act on the same messages again');

  // ——— D already follows: one tap → link at once
  await sleep(100); await tap('D', 'Send me the link', 'LINK'); await sleep(1500);
  l = await log();
  ok(sentTo(l, 'D').at(-1)?.text.includes(LINK_A) && sentTo(l, 'D').length === 2, 'D already follows → link right after the tap', sentTo(l, 'D'));

  // ——— B: no webhook, the job reads the inbox instead
  await ctl('/_message', { user: 'B', text: 'Send me the link' });
  await call('POST', '/api/run');
  l = await log();
  ok(sentTo(l, 'B').at(-1)?.text.includes('Follow @yourbrand first'), 'B replies (no webhook) → the job finds it and asks to follow', sentTo(l, 'B'));
  await call('POST', '/api/run');
  ok(sentTo(await log(), 'B').length === 2, 'the next run does not ask B twice for the same message');
  await ctl('/_follow', { user: 'B', follows: true }); await sleep(1100);
  await ctl('/_message', { user: 'B', text: 'I followed ✅' });
  await call('POST', '/api/run');
  l = await log();
  ok(sentTo(l, 'B').at(-1)?.text.includes(LINK_B), 'B follows → gets reel B link (its own rule)', sentTo(l, 'B').at(-1));
  // the same message arriving by webhook too must not send again
  await hook(msgEvent('B', 'I followed ✅', 'FOLLOWED')); await sleep(1500);
  ok(sentTo(await log(), 'B').length === 3, 'a late webhook for a handled message sends nothing');

  // ——— comment by webhook → opening DM straight away
  const c = await ctl('/_comment', { media: '1801', user: 'E', text: 'PROMPT' });
  await hook({ object: 'instagram', entry: [{ id: '1784', time: Date.now(), changes: [{ field: 'comments', value: { comment_id: c.id, text: c.text, from: { id: 'E', username: 'user_E' }, media: { id: '1801', media_product_type: 'REELS' } } }] }] });
  await sleep(1500);
  ok(sentTo(await log(), 'E').length === 1, 'comment webhook → opening DM at once');
  await call('POST', '/api/run');
  ok(sentTo(await log(), 'E').length === 1, 'the job then skips that comment');
  ok((await hook({ entry: [] }, 'wrong-secret')).status === 401, 'a webhook with a bad signature is refused');

  // ——— Instagram refuses a button in the opening DM → plain text from then on
  await ctl('/_mode', { noQuick: true });
  await ctl('/_comment', { media: '1801', user: 'F', text: 'prompt' });
  await call('POST', '/api/run');
  l = await log();
  ok(sentTo(l, 'F')[0]?.text.includes('Reply "link"') && !sentTo(l, 'F')[0]?.quick_replies, 'button refused → plain-text opening DM instead', sentTo(l, 'F'));
  ok((await call('GET', '/api/stats')).j.opener.startsWith('plain'), 'stats show the plain-text mode');

  // ——— no follow check on a rule → the link goes in the first DM
  ok((await call('PATCH', `/api/rules/${bId}`, { require_follow: false })).j.require_follow === false, 'PATCH switches the follow check off');
  await ctl('/_comment', { media: '1802', user: 'G', text: 'PROMPT' });
  await call('POST', '/api/run');
  l = await log();
  ok(sentTo(l, 'G')[0]?.text.includes(LINK_B), 'no follow check → link in the opening DM', sentTo(l, 'G'));
  ok((await status()).user_G === 'sent', 'G is marked sent');

  // ——— a new default for the next reel moves the old one onto the reel A
  r = await call('POST', '/api/rules', { post: 'default', keywords: ['prompt'], link: 'https://example.com/guide-next' });
  ok(r.j.replaced?.[0]?.old_default === aId && r.j.replaced[0].now_on_posts.length === 1 && r.j.replaced[0].now_on_posts[0].post.includes('REELA1'), 'new default → old default pinned to the reel A only', r.j);
  r = await call('GET', '/api/match?text=prompt&post=1801');
  ok(r.j.dm?.includes(LINK_A), 'reel A still answers with the reel A link', r.j);
  r = await call('GET', '/api/match?text=prompt&post=1803');
  ok(r.j.dm?.includes('/guide-next'), 'a reel without a rule now gets the new default', r.j);

  // ——— settings
  ok((await call('PATCH', '/api/settings', { opener_button: 'Send me the link please!!' })).status === 400, 'a button over 20 characters is refused');
  r = await call('PATCH', '/api/settings', { link_text: 'Link 👉 {link}' });
  ok(r.j.link_text === 'Link 👉 {link}', 'settings change');
  ok((await call('PATCH', '/api/settings', { link_text: null })).j.link_text === 'Here you go 🙌 {link}', 'null resets a setting');
  ok((await call('DELETE', `/api/rules/${bId}`)).j.deleted === bId, 'delete a rule');
  // ——— a viral reel: 130 comments at once; every run stays inside the free plan and nobody is skipped or doubled
  for (let i = 0; i < 130; i++) await ctl('/_comment', { media: '1801', user: 'V' + i, text: i % 2 ? 'PROMPT' : 'prompt pls' });
  const before = (await log()).sent.length, runs = [];
  for (let i = 0; i < 20; i++) { const x = (await call('POST', '/api/run')).j; runs.push(x); if ((await log()).sent.length - before >= 130 && !x.matched) break; }
  l = await log();
  const viral = l.sent.slice(before).filter(x => x.private_reply), uniq = new Set(viral.map(x => x.private_reply));
  ok(viral.length === 130 && uniq.size === 130, `viral: all 130 got one opening DM, over ${runs.length} runs`, { got: viral.length, uniq: uniq.size });
  ok(runs.every(x => x.requests <= 45 && x.queries <= 45), 'viral: every run under 45 requests and 45 database queries', runs.map(x => [x.requests, x.queries]));
  console.log('  runs (requests, queries):', runs.map(x => `${x.requests}/${x.queries}`).join(' '));
  // ——— comments made before their rule existed are left alone (they may have been answered by hand)
  const oldC = await ctl('/_comment', { media: '1801', user: 'OLD1', text: 'prompt', at: Date.now() - 2 * 3600e3 });
  const newC = await ctl('/_comment', { media: '1801', user: 'NEW1', text: 'prompt' });
  await call('POST', '/api/run');
  l = await log();
  ok(!l.sent.some(x => x.private_reply === oldC.id) && l.sent.some(x => x.private_reply === newC.id), 'a comment older than its rule gets nothing; a new one is answered', l.sent.slice(-3));
  // ——— connect by logging in (Meta's Login URL → /auth/callback → token saved, never shown)
  ok((await call('POST', '/api/login', { url: 'https://evil.example/x?client_id=1' })).status === 400, 'login: only a Meta Login URL is accepted');
  r = await call('POST', '/api/login', { url: `https://www.facebook.com/dialog/oauth?client_id=1104&config_id=9&response_type=code&redirect_uri=${encodeURIComponent(W + '/auth/callback')}` });
  const st8 = new URL(r.j.open).searchParams.get('state');
  ok(r.j.open?.startsWith('https://www.facebook.com/dialog/oauth?') && st8?.length === 32, 'login: one-time link with a state', r.j);
  ok((await fetch(`${W}/auth/callback?code=good&state=wrong`)).status === 400, 'login: a wrong state is refused');
  let cb = await fetch(`${W}/auth/callback?code=good&state=${st8}`), cbText = await cb.text();
  ok(cb.status === 200 && cbText.includes('Connected @yourbrand') && !cbText.includes('tok-login'), 'login: callback connects without showing the token', cbText.slice(0, 200));
  ok((await fetch(`${W}/auth/callback?code=good&state=${st8}`)).status === 400, 'login: the link works only once');
  await call('POST', '/api/run');
  ok((await log()).lastAuth === 'Bearer tok-login', 'login: the bot now uses the new token', (await log()).lastAuth);
  r = await call('POST', '/api/login');
  cb = await fetch(`${W}/auth/callback?code=bad&state=${new URL(r.j.open).searchParams.get('state')}`);
  ok(cb.status === 400 && (await cb.text()).includes('bad code'), 'login: a bad code shows Meta\'s error');
  await call('POST', '/api/run');
  ok((await log()).lastAuth === 'Bearer tok-login', 'login: a failed login keeps the working token');
  const s = (await call('GET', '/api/stats')).j;
  console.log('\nfinal statuses:', JSON.stringify(Object.fromEntries(s.latest.map(x => [x.username, x.status]))));
} catch (e) { fail++; console.error('test crashed:', e); }
finally {
  if (fail) console.log('\n--- worker log (tail) ---\n' + devLog.split('\n').slice(-40).join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  dev.kill(); mock.close(); rmSync(join(ROOT, '.dev.vars'), { force: true }); if (existsSync(KEEP)) renameSync(KEEP, join(ROOT, '.dev.vars')); rmSync(state, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
