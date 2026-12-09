// Instagram comment → DM with a follow check, on Cloudflare Workers (free plan). See README.md.
//
// The flow (the usual "follow us to get the link" pattern):
//   1. Someone comments a keyword (e.g. PROMPT) → one private DM, "tap below and I'll send you the link", with a button,
//      plus a public "check your DMs" reply under their comment.
//   2. They tap the button (or send anything). Instagram only shows whether someone follows us after they have messaged
//      us, which is why the button step exists.
//   3. They follow → the link. They don't → "follow first, then tap 'I followed'"; every tap checks again.
// Rules (keyword → link, for one post or as the default for any post) live in D1 and are managed with /api/*.
// Comments arrive by webhook if Meta sends them (that needs Advanced Access) and by a cron every 2 minutes that reads
// them itself; DMs likewise, by webhook or by the cron reading recent conversations.

const DAY = 86400000;
const MAX_FETCH = 45, MAX_QUERIES = 45;   // the free plan allows 50 outside requests and 50 D1 queries per run
const COMMENT_PAGES = 3;                  // comment pages (50 each) read per post per run

const DEFAULTS = {
  opener_text: "Hey {name} 👋 Thanks for commenting! Tap the button below and I'll send you the link.",
  opener_text_plain: "Hey {name} 👋 Thanks for commenting! Reply \"link\" to this message and I'll send it to you.",
  opener_button: 'Send me the link',
  follow_text: 'Almost there 🙏 Follow @{account} first, then tap the button below and the link is yours.',
  follow_again_text: "I can't see your follow yet 🙈 Follow @{account}, then tap the button again.",
  follow_button: 'I followed ✅',
  link_text: 'Here you go 🙌 {link}',
  public_replies: ['Sent! Check your DMs 📩', 'Just sent it to your DMs 🙌', 'Check your DMs ✨', 'Sent you a DM 🙏'],
};

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/webhook') return req.method === 'GET' ? verifySubscription(url, env) : await webhook(req, env, ctx);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await api(req, url, env);
      if (url.pathname === '/auth/callback') return await authCallback(url, env);
      if (url.pathname === '/privacy') return new Response(privacyPage(env, (await load(env)).account), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      if (url.pathname === '/') return new Response('comment-to-dm is running');
      return new Response('not found', { status: 404 });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error('fetch', e?.stack || e);
      return json({ error: 'server error' }, 500);
    }
  },
  async scheduled(_ev, env, ctx) {
    ctx.waitUntil(tick(env).then(s => console.log('tick', JSON.stringify(s))).catch(e => console.error('tick', e?.stack || e)));
  },
};

// ———————————————————————— state for one run ————————————————————————
async function load(env) {
  const S = { env, fetches: 0, queries: 0, kv: {}, settings: { ...DEFAULTS }, rules: [], log: {} };
  for (const r of (await q(S, 'SELECT key, value FROM kv').all()).results) S.kv[r.key] = r.value;
  for (const k of Object.keys(DEFAULTS)) if (S.kv['setting:' + k] != null) try { S.settings[k] = JSON.parse(S.kv['setting:' + k]); } catch {}
  S.rules = (await q(S, 'SELECT * FROM rules WHERE active = 1 ORDER BY id').all()).results.map(parseRule);
  // the token saved by the weekly refresh, unless a different token was put in the secret since
  S.token = S.kv.token && S.kv.token_from === hash(env.IG_TOKEN || '') ? S.kv.token : env.IG_TOKEN || null;
  S.me = S.kv.ig_user_id || null;
  S.account = S.kv.ig_username || '';
  return S;
}
function q(S, sql, ...binds) { S.queries++; const st = S.env.DB.prepare(sql); return binds.length ? st.bind(...binds) : st; }
async function setKV(S, k, v) {
  S.kv[k] = v;
  await q(S, 'INSERT INTO kv (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', k, v, Date.now()).run();
}
const room = (S, f = 3, n = 3) => S.fetches <= MAX_FETCH - f && S.queries <= MAX_QUERIES - n;
const tally = (S, k) => { S.log[k] = (S.log[k] || 0) + 1; };
const hash = s => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return String(h); };
const igTime = s => Date.parse(String(s || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) || 0;
const parseRule = r => ({ ...r, keywords: JSON.parse(r.keywords || '[]') });

// ———————————————————————— Instagram calls ————————————————————————
async function ig(S, method, path, body) {
  if (S.fetches >= MAX_FETCH) return { error: { message: 'out of requests for this run', budget: true } };
  if (!S.token) return { error: { message: 'no Instagram token yet' } };
  S.fetches++;
  const url = /^https?:\/\//.test(path) ? path : `${graphBase(S)}/${S.env.GRAPH_VERSION}/${path}`;
  const init = { method, headers: { Authorization: `Bearer ${S.token}` } };
  if (body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  try {
    const r = await fetch(url, init);
    const j = await r.json().catch(() => ({}));
    if (!r.ok && !j.error) j.error = { message: `HTTP ${r.status}` };
    if (j.error) j.error.http = r.status;
    return j;
  } catch (e) { return { error: { message: String(e?.message || e), is_transient: true } }; }
}
const graphBase = S => S.env.GRAPH_BASE || 'https://graph.facebook.com';
// The Instagram account the calls act for. Under Unified login /me is the system user, so the account id is required.
const acct = S => S.me || 'me';
const transient = e => !!(e.budget || e.is_transient || e.http >= 500 || [1, 2, 4, 17, 32, 613].includes(e.code));
const errText = e => `${e.http || ''} ${e.code || ''}/${e.error_subcode || ''} ${e.message || ''}`.trim().slice(0, 300);
const sendTo = (S, recipient, message) => ig(S, 'POST', `${acct(S)}/messages`, { recipient, message });
const withButton = (text, title, payload) => ({ text, quick_replies: [{ content_type: 'text', title, payload }] });
const fill = (S, t, v = {}) => String(t).replace(/\{(\w+)\}/g, (m, k) => (k === 'account' ? S.account || m : v[k] ?? m));

// Finds the Instagram account behind the token: Unified login (a system-user token, Meta's default for new apps)
// lists it under assigned_instagram_accounts; Instagram login answers on /me.
async function connect(S) {
  let acc = null, login = '';
  const a = await ig(S, 'GET', 'me/assigned_instagram_accounts?fields=id,username');
  if (a.data?.length) { acc = a.data.find(x => x.id === S.env.IG_ACCOUNT_ID) || a.data[0]; login = 'unified'; }
  let me = null;
  if (!acc) {
    me = await ig(S, 'GET', 'me?fields=user_id,username');
    if (me.user_id) { acc = { id: me.user_id, username: me.username }; login = 'instagram'; }
  }
  if (!acc) return { error: 'no Instagram account found for this token', unified: a.error || a, instagram: me?.error || me };
  S.me = String(acc.id); S.account = acc.username || '';
  await setKV(S, 'ig_user_id', S.me); await setKV(S, 'ig_username', S.account); await setKV(S, 'login', login);
  return { account_id: S.me, username: S.account, login, accounts: a.data || undefined };
}

// Logging in through Meta's Login URL instead of copying a token: POST /api/login (optionally with Meta's Login URL to
// remember) answers with a one-time link; Meta sends the browser back to /auth/callback with a code, which is swapped
// here for the token. The token is saved in D1 and never shown.
async function loginLink(S, origin, given) {
  if (given) {
    let u; try { u = new URL(given); } catch { throw new HttpError(400, 'url must be the Login URL from the Meta dashboard'); }
    if (!/(^|\.)(facebook|instagram)\.com$/.test(u.hostname) || !u.searchParams.get('client_id')) throw new HttpError(400, 'url must be the Login URL from the Meta dashboard');
    await setKV(S, 'login_url', u.href);
  }
  if (!S.kv.login_url) throw new HttpError(400, 'send {"url": "<the Login URL from the Meta dashboard>"} once first');
  const u = new URL(S.kv.login_url), state = crypto.randomUUID().replace(/-/g, '');
  if (!u.searchParams.get('redirect_uri')) u.searchParams.set('redirect_uri', `${origin}/auth/callback`);
  u.searchParams.set('state', state);
  await setKV(S, 'login_state', `${state}.${Date.now()}`);
  return { open: u.href, note: 'Open this link in the browser where you are logged in to Facebook, log in with the Instagram account, approve. Works once, for 30 minutes.' };
}

async function authCallback(url, env) {
  const S = await load(env), p = url.searchParams;
  const page = (msg, ok = false) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>comment-to-dm</title><body style="font:18px/1.5 system-ui;padding:40px;max-width:560px">${esc(msg)}</body>`, { status: ok ? 200 : 400, headers: { 'content-type': 'text/html; charset=utf-8' } });
  const [state, at] = String(S.kv.login_state || '').split('.');
  if (!state || p.get('state') !== state || Date.now() - Number(at) > 30 * 60e3) return page('This login link is used or expired. Ask for a fresh one.');
  await setKV(S, 'login_state', '');
  if (!p.get('code')) return page('Login did not finish: ' + (p.get('error_description') || p.get('error_reason') || p.get('error') || 'no code came back from Meta'));
  if (!env.APP_SECRET) return page('The APP_SECRET secret is not set yet.');
  const login = new URL(S.kv.login_url);
  const x = new URL(`${graphBase(S)}/${env.GRAPH_VERSION}/oauth/access_token`);
  x.search = new URLSearchParams({ client_id: login.searchParams.get('client_id'), client_secret: env.APP_SECRET, redirect_uri: login.searchParams.get('redirect_uri') || `${url.origin}/auth/callback`, code: p.get('code') });
  S.fetches++;
  const j = await fetch(x).then(r => r.json()).catch(e => ({ error: { message: String(e?.message || e) } }));
  if (!j.access_token) return page('Meta did not give a token: ' + (j.error?.message || 'unknown error'));
  S.token = j.access_token; S.me = null;
  const c = await connect(S);
  if (c.error) return page('Got a token, but no Instagram account came with it. Log in again and pick the Instagram account when asked.');
  await setKV(S, 'token', j.access_token); await setKV(S, 'token_from', hash(env.IG_TOKEN || '')); await setKV(S, 'token_saved_at', String(Date.now()));
  return page(`Connected @${c.username} ✅ The bot is using this account now. You can close this tab.`, true);
}
const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

// An Instagram-login token lasts 60 days: swap it for a fresh one every week and keep that in D1.
// (A Unified-login system-user token gets its lifetime when the configuration is made; it has no refresh call.)
async function maybeRefresh(S) {
  if (!S.token || S.kv.login !== 'instagram' || Date.now() - (Number(S.kv.token_refreshed_at) || 0) < 7 * DAY) return;
  const j = await ig(S, 'GET', `${graphBase(S)}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(S.token)}`);
  if (!j.access_token) { console.warn('token refresh failed', j.error ? errText(j.error) : ''); await setKV(S, 'token_refreshed_at', String(Date.now() - 6 * DAY)); return; }
  S.token = j.access_token;
  await setKV(S, 'token', j.access_token); await setKV(S, 'token_from', hash(S.env.IG_TOKEN || '')); await setKV(S, 'token_refreshed_at', String(Date.now()));
  tally(S, 'token-refreshed');
}

// ———————————————————————— rules ————————————————————————
const kwRe = k => new RegExp(`(^|[^\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?($|[^\\p{L}\\p{N}])`, 'iu');
// Typos: a one-word keyword of 5+ letters also matches a word one slip away (a missing, extra, wrong or swapped
// letter, e.g. promt, propmt, prompr), and doubled letters count once (promptttt). Exact matches win over typo matches.
const fold = s => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/(.)\1+/gu, '$1');
function oneSlip(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
function typoHit(k, text) {
  const kw = fold(k.trim());
  if (kw.length < 5 || /[^\p{L}\p{N}]/u.test(kw)) return false;
  return (text || '').split(/[^\p{L}\p{N}]+/u).map(fold).some(w => w.length >= 4 && (oneSlip(w, kw) || (w.endsWith('s') && oneSlip(w.slice(0, -1), kw))));
}
// A post's own rules decide alone; a post with none falls back to the default rules.
function ruleFor(S, mediaId, text) {
  const own = S.rules.filter(r => r.media_id && r.media_id === mediaId);
  const pool = own.length ? own : S.rules.filter(r => !r.media_id);
  return pool.find(r => r.keywords.some(k => kwRe(k).test(text || '')))
    || pool.find(r => r.keywords.some(k => typoHit(k, text))) || null;
}
function linkText(S, rule) {
  const t = rule.message || S.settings.link_text;
  let s = fill(S, t, { link: rule.link || '' });
  if (rule.link && !s.includes(rule.link)) s += `\n${rule.link}`;
  return s;
}

// ———————————————————————— step 1: a matching comment → the opening DM ————————————————————————
// c: { id, text, userId, username, mediaId, at }. Saves the new matches as 'new'; returns their comment ids.
async function intake(S, comments) {
  const fresh = [];
  for (const c of comments) {
    if (!c.id || !c.text) continue;
    if ((S.me && c.userId === S.me) || (S.account && c.username === S.account)) continue;
    if (c.at && Date.now() - c.at > 6.9 * DAY) continue;              // Instagram allows the private reply for 7 days
    const rule = ruleFor(S, c.mediaId, c.text);
    if (!rule) continue;
    if (c.at && rule.created_at && c.at < rule.created_at - 60e3) continue;  // made before the rule existed: maybe answered by hand
    fresh.push({ c, rule });
  }
  if (!fresh.length) return [];
  const known = new Set(), had = new Set(), who = c => `${c.mediaId}|${c.userId || '@' + c.username}`;
  for (let i = 0; i < fresh.length; i += 90) {
    const ids = fresh.slice(i, i + 90).map(f => f.c.id);
    (await q(S, `SELECT comment_id FROM deliveries WHERE comment_id IN (${ids.map(() => '?').join(',')})`, ...ids).all()).results.forEach(r => known.add(r.comment_id));
  }
  // One opening DM per person per post: a second comment (say "promt", then "Prompt") is left alone.
  const medias = [...new Set(fresh.filter(f => !known.has(f.c.id)).map(f => f.c.mediaId).filter(Boolean))];
  for (const m of medias) (await q(S, "SELECT user_id, username FROM deliveries WHERE media_id = ? AND status IN ('new','sending','retry','asked','need_follow','sent')", m).all()).results
    .forEach(r => { if (r.user_id) had.add(`${m}|${r.user_id}`); if (r.username) had.add(`${m}|@${r.username}`); });
  const now = Date.now(), rows = [];
  for (const { c, rule } of fresh) {
    if (known.has(c.id)) continue;
    known.add(c.id);
    if (c.mediaId && (had.has(who(c)) || (c.username && had.has(`${c.mediaId}|@${c.username}`)))) { S.log.repeat = (S.log.repeat || 0) + 1; continue; }
    if (c.mediaId) { had.add(who(c)); if (c.username) had.add(`${c.mediaId}|@${c.username}`); }
    rows.push([c.id, rule.id, c.mediaId || null, c.userId || null, c.username || null, c.text.slice(0, 300), linkText(S, rule),
      rule.require_follow ? 1 : 0, rule.public_reply ? 1 : 0, 'new', c.at || now, now, now]);
  }
  for (let i = 0; i < rows.length && room(S, 0, 4); i += 7) {             // 7 rows × 13 values stays under D1's 100
    const chunk = rows.slice(i, i + 7);
    await q(S, `INSERT OR IGNORE INTO deliveries (comment_id, rule_id, media_id, user_id, username, text, dm, gate, public_reply, status, commented_at, created_at, updated_at) VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`, ...chunk.flat()).run();
  }
  S.log.matched = (S.log.matched || 0) + rows.length;
  return rows.map(r => r[0]);
}

// Claims queued comments in one query (so the webhook and the cron never both send) and sends their opening DMs.
async function processQueue(S, onlyIds) {
  const n = Math.min(15, Math.floor((MAX_FETCH - S.fetches - 1) / 2), MAX_QUERIES - S.queries - 2);
  if (n <= 0 || (onlyIds && !onlyIds.length)) return;
  const now = Date.now(), only = onlyIds ? `comment_id IN (${onlyIds.map(() => '?').join(',')}) AND ` : '';
  const claimed = (await q(S, `UPDATE deliveries SET status = 'sending', updated_at = ? WHERE comment_id IN (SELECT comment_id FROM deliveries WHERE ${only}status IN ('new','retry') AND tries < 6 AND commented_at > ? ORDER BY created_at LIMIT ?) RETURNING comment_id, username, dm, gate, public_reply`,
    now, ...(onlyIds || []), now - 6.9 * DAY, n).all()).results;
  for (const row of claimed) await opener(S, row);
}

async function opener(S, row) {
  const to = { comment_id: row.comment_id }, name = row.username ? '@' + row.username : 'there';
  let res;
  if (!row.gate) res = await sendTo(S, to, { text: row.dm });             // no follow check: the link goes straight away
  else if (S.kv.opener_mode !== 'plain') {
    res = await sendTo(S, to, withButton(fill(S, S.settings.opener_text, { name }), S.settings.opener_button, 'LINK'));
    if (res.error && !transient(res.error) && res.error.code === 100) {   // Instagram refused a button here: plain text instead
      const plain = await sendTo(S, to, { text: fill(S, S.settings.opener_text_plain, { name }) });
      if (!plain.error) { await setKV(S, 'opener_mode', 'plain'); console.warn('the opening DM refused a button; plain text from now on:', errText(res.error)); }
      res = plain;
    }
  } else res = await sendTo(S, to, { text: fill(S, S.settings.opener_text_plain, { name }) });

  const now = Date.now();
  if (res.error) {
    const st = res.error.budget ? 'new' : transient(res.error) ? 'retry' : 'error';
    await q(S, 'UPDATE deliveries SET status = ?, tries = tries + ?, error = ?, updated_at = ? WHERE comment_id = ?', st, res.error.budget ? 0 : 1, errText(res.error), now, row.comment_id).run();
    tally(S, 'opener-' + st);
    return;
  }
  let replied = 0;
  if (row.public_reply && room(S, 1, 1)) {
    const list = S.settings.public_replies;
    const rr = await ig(S, 'POST', `${row.comment_id}/replies`, { message: list[Number(hash(row.comment_id)) % list.length] });
    if (rr.error) console.warn('public reply failed', errText(rr.error)); else replied = 1;
  }
  await q(S, 'UPDATE deliveries SET status = ?, user_id = COALESCE(?, user_id), tries = tries + 1, error = NULL, replied = ?, asked_at = ?, sent_at = ?, updated_at = ? WHERE comment_id = ?',
    row.gate ? 'asked' : 'sent', res.recipient_id || null, replied, row.gate ? now : null, row.gate ? null : now, now, row.comment_id).run();
  tally(S, row.gate ? 'asked' : 'sent');
}

// ———————————————————————— steps 2–3: they message us → follow check → the link ————————————————————————
async function onUserMessage(S, uid, at) {
  at = Math.floor((at || Date.now()) / 1000) * 1000;                      // whole seconds, so webhook and polling agree
  const now = Date.now();
  // claim this message for every comment of theirs that is waiting (one query; a second path handling it gets nothing)
  const rows = (await q(S, "UPDATE deliveries SET last_in_at = ?, updated_at = ? WHERE user_id = ? AND status IN ('asked','need_follow') AND COALESCE(last_in_at, 0) < ? RETURNING comment_id, dm, gate, status",
    at, now, uid, at).all()).results;
  if (!rows.length) return 'nothing-waiting';
  const ids = rows.map(r => r.comment_id), inIds = `comment_id IN (${ids.map(() => '?').join(',')})`, to = { id: uid };

  if (rows.some(r => r.gate)) {
    const p = await ig(S, 'GET', `${uid}?fields=is_user_follow_business,username`);
    if (p.error) console.warn('follow check failed, sending the link anyway', errText(p.error));   // never leave them stuck
    else if (p.is_user_follow_business !== true) {
      const again = rows.some(r => r.status === 'need_follow');
      const res = await sendTo(S, to, withButton(fill(S, again ? S.settings.follow_again_text : S.settings.follow_text), S.settings.follow_button, 'FOLLOWED'));
      await q(S, `UPDATE deliveries SET status = 'need_follow', follow_checks = follow_checks + 1, error = ?, updated_at = ? WHERE ${inIds}`, res.error ? errText(res.error) : null, now, ...ids).run();
      return 'asked-to-follow';
    }
  }
  const sent = new Set();
  let err = null;
  for (const r of rows) {
    if (sent.has(r.dm)) continue;                                         // same link twice → one message
    const res = await sendTo(S, to, { text: r.dm });
    if (res.error) { err = res.error; break; }
    sent.add(r.dm);
  }
  const ok = ids.filter((_, i) => sent.has(rows[i].dm)), bad = ids.filter((_, i) => !sent.has(rows[i].dm));
  if (ok.length) await q(S, `UPDATE deliveries SET status = 'sent', follow_checks = follow_checks + 1, sent_at = ?, error = NULL, updated_at = ? WHERE comment_id IN (${ok.map(() => '?').join(',')})`, now, now, ...ok).run();
  if (bad.length) await q(S, `UPDATE deliveries SET error = ?, last_in_at = 0, updated_at = ? WHERE comment_id IN (${bad.map(() => '?').join(',')})`, errText(err), now, ...bad).run();
  return err ? 'link-failed' : 'link-sent';
}

// ———————————————————————— the webhook ————————————————————————
function verifySubscription(url, env) {
  const ok = url.searchParams.get('hub.mode') === 'subscribe' && env.VERIFY_TOKEN && url.searchParams.get('hub.verify_token') === env.VERIFY_TOKEN;
  return ok ? new Response(url.searchParams.get('hub.challenge') || '') : new Response('forbidden', { status: 403 });
}

async function webhook(req, env, ctx) {
  const raw = await req.text();
  if (!(await signatureOk(raw, req.headers.get('x-hub-signature-256'), env.APP_SECRET))) { console.warn('webhook: bad signature'); return new Response('bad signature', { status: 401 }); }
  let body; try { body = JSON.parse(raw); } catch { return new Response('bad json', { status: 400 }); }
  ctx.waitUntil(onEvents(env, body).catch(e => console.error('webhook', e?.stack || e)));
  return new Response('EVENT_RECEIVED');
}

async function onEvents(env, body) {
  const S = await load(env), comments = [], msgs = [];
  for (const entry of body.entry || []) {
    if (!S.me && entry.id) S.me = String(entry.id);
    for (const ch of entry.changes || []) {
      if (ch.field !== 'comments' && ch.field !== 'live_comments') continue;
      const v = ch.value || {};
      comments.push({ id: v.comment_id || v.id, text: v.text, userId: v.from?.id, username: v.from?.username, mediaId: v.media?.id, at: Date.now() });
    }
    for (const ev of entry.messaging || []) {
      const m = ev.message, uid = ev.sender?.id;
      if (m?.is_echo || m?.is_deleted || !uid || uid === String(entry.id) || uid === S.me || (!m && !ev.postback)) continue;
      msgs.push({ uid, at: ev.timestamp });
    }
  }
  console.log('webhook:', comments.length, 'comment(s),', msgs.length, 'message(s)');
  if (comments.length) await processQueue(S, await intake(S, comments));
  const seen = new Set();
  for (const m of msgs) if (!seen.has(m.uid)) { seen.add(m.uid); console.log('message', await onUserMessage(S, m.uid, m.at)); }
  if (msgs.length) await setKV(S, 'msg_webhook_at', String(Date.now()));
}

async function signatureOk(raw, header, secret) {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  const want = [...mac].map(b => b.toString(16).padStart(2, '0')).join(''), got = header.slice(7).toLowerCase();
  if (want.length !== got.length) return false;
  let d = 0; for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return d === 0;
}

// ———————————————————————— the 2-minute job ————————————————————————
async function tick(env) {
  const S = await load(env), now = Date.now();
  await maybeRefresh(S);
  if (!S.token) return { note: 'no Instagram token yet' };
  if (!S.me) await connect(S);
  await env.DB.batch([
    env.DB.prepare("UPDATE deliveries SET status = 'retry' WHERE status = 'sending' AND updated_at < ?").bind(now - 600000),
    env.DB.prepare("UPDATE deliveries SET status = 'expired' WHERE status IN ('new','retry') AND commented_at < ?").bind(now - 7 * DAY),
    env.DB.prepare('DELETE FROM deliveries WHERE created_at < ?').bind(now - 90 * DAY),
  ]);
  S.queries += 3;
  await pollComments(S);
  await pollInbox(S);
  await processQueue(S);
  return { ...S.log, requests: S.fetches, queries: S.queries };
}

// Reads the comments of the newest posts and of posts with their own rule (older ones a few per run, in turn).
async function pollComments(S) {
  const posts = new Set();
  const list = await ig(S, 'GET', `${acct(S)}/media?fields=id,timestamp&limit=${Number(S.env.POLL_RECENT) || 3}`);
  if (list.error) S.log.media_error = errText(list.error);
  for (const m of list.data || []) if (Date.now() - igTime(m.timestamp) < 7 * DAY) posts.add(m.id);
  const pinned = new Map();
  for (const r of S.rules) if (r.media_id && !posts.has(r.media_id)) pinned.set(r.media_id, r.posted_at || 0);
  const old = [];
  for (const [id, at] of pinned) (Date.now() - at < 7 * DAY ? posts.add(id) : old.push(id));
  if (old.length) {
    const start = (Number(S.kv.rr) || 0) % old.length;
    for (let i = 0; i < Math.min(3, old.length); i++) posts.add(old[(start + i) % old.length]);
    if (old.length > 3) await setKV(S, 'rr', String((start + 3) % old.length));
  }
  for (const id of posts) { if (!room(S, 10, 10)) break; await readPost(S, id); }
}

// Page 1 every run (new comments, if Instagram lists newest first), then onward from a saved cursor (if oldest first).
async function readPost(S, mediaId) {
  const F = 'id,text,timestamp,username,from{id,username}', found = [];
  const take = j => { for (const c of j.data || []) found.push({ id: c.id, text: c.text, userId: c.from?.id, username: c.username || c.from?.username, mediaId, at: igTime(c.timestamp) }); };
  let j = await ig(S, 'GET', `${mediaId}/comments?fields=${F}&limit=50`);
  if (j.error) { S.log.read_error = errText(j.error); return; }
  take(j);
  const key = `cur:${mediaId}`, saved = S.kv[key] || '';
  let after = saved || (j.paging?.next ? j.paging?.cursors?.after || '' : '');
  for (let p = 1; p < COMMENT_PAGES && after && room(S, 10, 10); p++) {
    j = await ig(S, 'GET', `${mediaId}/comments?fields=${F}&limit=50&after=${encodeURIComponent(after)}`);
    if (j.error) break;
    take(j);
    after = j.paging?.next ? j.paging?.cursors?.after || '' : '';
  }
  if (after !== saved) await setKV(S, key, after);
  S.log.comments_read = (S.log.comments_read || 0) + found.length;
  await intake(S, found);
}

// Fallback for the messages webhook: people who were asked to tap a button, and replied since.
async function pollInbox(S) {
  const waiting = (await q(S, "SELECT user_id, MAX(MAX(COALESCE(asked_at, 0)), MAX(COALESCE(last_in_at, 0))) AS since FROM deliveries WHERE status IN ('asked','need_follow') AND user_id IS NOT NULL AND updated_at > ? GROUP BY user_id",
    Date.now() - 14 * DAY).all()).results;
  if (!waiting.length || !room(S, 6, 6)) return;
  const since = new Map(waiting.map(r => [String(r.user_id), r.since]));
  const j = await ig(S, 'GET', `${acct(S)}/conversations?platform=instagram&fields=updated_time,messages.limit(5){id,created_time,from,message}&limit=25`);
  if (j.error) { S.log.inbox_error = errText(j.error); return; }
  for (const conv of j.data || []) {
    const theirs = (conv.messages?.data || []).filter(m => m.from?.id && m.from.id !== S.me && since.has(m.from.id) && igTime(m.created_time) > since.get(m.from.id));
    if (!theirs.length || !room(S, 4, 4)) continue;
    const uid = theirs[0].from.id;
    since.delete(uid);
    tally(S, 'inbox-' + await onUserMessage(S, uid, Math.max(...theirs.map(m => igTime(m.created_time)))));
  }
}

// ———————————————————————— the API (Authorization: Bearer <ADMIN_KEY>) ————————————————————————
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (o, status = 200) => new Response(JSON.stringify(o, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

const HELP = {
  auth: 'Authorization: Bearer <ADMIN_KEY>',
  routes: {
    'GET /api/rules': 'rules in use, with counts (?all=1 adds switched-off ones)',
    'POST /api/rules': 'add one: {"post": "<reel link> | <post id> | latest | default", "keywords": ["prompt"], "link": "https://…", "message": "optional; {link} is replaced", "require_follow": true, "public_reply": true, "label": "optional"}',
    'PATCH /api/rules/<id>': 'change any of those fields; {"active": false} switches a rule off',
    'DELETE /api/rules/<id>': 'delete a rule',
    'GET /api/posts': 'latest posts with their ids and the rule answering each',
    'GET /api/match?text=PROMPT&post=<link|id>': 'which rule a comment would trigger (sends nothing)',
    'GET /api/settings': 'the DM texts and buttons',
    'PATCH /api/settings': 'change them; a value of null resets one to its default',
    'GET /api/stats': 'what happened, by rule and status, plus the latest 20',
    'POST /api/run': 'run the 2-minute job now',
    'POST /api/connect': 'check the Instagram token and remember the account',
    'GET /api/subscribe': 'which webhook fields the account sends',
    'POST /api/subscribe': 'turn on comments, messages, messaging_postbacks (or {"fields": "..."})',
    'GET /api/comments?post=<link|id>': 'raw comments of a post (debugging)',
    'GET /api/inbox': 'raw recent conversations (debugging)',
    'POST /api/login {url?}': 'a one-time link to connect the Instagram account by logging in (url = the Login URL from the Meta dashboard, needed once)',
  },
  default_rule: 'A rule with post "default" answers every post that has no rule of its own. Adding a new default with the same keyword moves the old one onto the posts published while it was the default.',
  new_rules: 'A rule only answers comments made after it was added, so comments you already answered by hand are left alone.',
  statuses: 'new → sending → asked (opening DM sent, waiting for their tap) → need_follow (asked them to follow) → sent (link delivered); retry, error, expired, cancelled',
};

async function api(req, url, env) {
  if (!env.ADMIN_KEY || req.headers.get('authorization') !== `Bearer ${env.ADMIN_KEY}`) return json({ error: 'forbidden' }, 403);
  const S = await load(env), method = req.method, path = url.pathname.replace(/\/+$/, ''), arg = k => url.searchParams.get(k);
  let body = {};
  if (['POST', 'PATCH', 'PUT'].includes(method)) {
    const raw = await req.text();
    try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, 'the body must be JSON'); }
  }
  if (path === '/api/login' && method === 'POST') return json(await loginLink(S, url.origin, body.url));
  if (!S.me && S.token && path !== '/api/connect') await connect(S);
  let m;
  if (path === '/api') return json(HELP);
  if (path === '/api/connect' && method === 'POST') return json(await connect(S));
  if (path === '/api/subscribe' && method === 'GET') return json(await ig(S, 'GET', `${acct(S)}/subscribed_apps`));
  if (path === '/api/subscribe' && method === 'POST') return json(await ig(S, 'POST', `${acct(S)}/subscribed_apps?subscribed_fields=${encodeURIComponent(body.fields || 'comments,messages,messaging_postbacks')}`));
  if (path === '/api/posts' && method === 'GET') return json(await listPosts(S, Number(arg('limit')) || 12));
  if (path === '/api/rules' && method === 'GET') return json(await listRules(S, arg('all')));
  if (path === '/api/rules' && method === 'POST') return json(await createRule(S, body), 201);
  if ((m = path.match(/^\/api\/rules\/(\d+)$/))) {
    if (method === 'GET') return json(show(await getRule(S, +m[1])));
    if (method === 'PATCH') return json(await updateRule(S, +m[1], body));
    if (method === 'DELETE') { await getRule(S, +m[1]); await q(S, 'DELETE FROM rules WHERE id = ?', +m[1]).run(); return json({ deleted: +m[1] }); }
  }
  if (path === '/api/match' && method === 'GET') {
    const post = arg('post') && arg('post') !== 'default' ? await resolvePost(S, arg('post')) : null;
    const rule = ruleFor(S, post?.id || null, arg('text') || '');
    return json({ post: post ? post.permalink : 'a post with no rule of its own', rule: rule ? show(rule) : null, dm: rule ? linkText(S, rule) : null });
  }
  if (path === '/api/settings' && method === 'GET') return json(S.settings);
  if (path === '/api/settings' && method === 'PATCH') return json(await saveSettings(S, body));
  if (path === '/api/stats' && method === 'GET') return json(await stats(S));
  if (path === '/api/run' && method === 'POST') return json(await tick(env));
  if (path === '/api/comments' && method === 'GET') {
    const post = await resolvePost(S, arg('post') || 'latest');
    return json(await ig(S, 'GET', `${post.id}/comments?fields=id,text,timestamp,username,from{id,username}&limit=${Number(arg('limit')) || 20}`));
  }
  if (path === '/api/inbox' && method === 'GET') return json(await ig(S, 'GET', `${acct(S)}/conversations?platform=instagram&fields=updated_time,messages.limit(5){id,created_time,from,message}&limit=10`));
  throw new HttpError(404, 'no such route; GET /api lists them');
}

const show = r => r && ({
  id: r.id, label: r.label, post: r.media_id ? r.permalink || r.media_id : 'default', media_id: r.media_id || null,
  keywords: Array.isArray(r.keywords) ? r.keywords : JSON.parse(r.keywords || '[]'), link: r.link, message: r.message,
  require_follow: !!r.require_follow, public_reply: !!r.public_reply, active: !!r.active,
  created: r.created_at ? new Date(r.created_at).toISOString() : null,
});
async function getRule(S, id) {
  const r = await q(S, 'SELECT * FROM rules WHERE id = ?', id).first();
  if (!r) throw new HttpError(404, `no rule ${id}`);
  return parseRule(r);
}

// A post link (…/reel/CODE/), a post id, "latest" → the post, from your newest 200.
async function resolvePost(S, post) {
  const p = String(post).trim();
  let code = null;
  if (p !== 'latest' && !/^\d+$/.test(p)) {
    const mm = p.match(/instagram\.com\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([\w-]+)/);
    if (!mm) throw new HttpError(400, 'post must be a post link, a post id, "latest" or "default"');
    code = mm[1];
  }
  let next = `${acct(S)}/media?fields=id,permalink,timestamp,caption,media_product_type&limit=50`;
  for (let i = 0; i < 4 && next; i++) {
    const j = await ig(S, 'GET', next);
    if (j.error) throw new HttpError(502, 'Instagram said: ' + errText(j.error));
    for (const m of j.data || []) {
      if (p === 'latest' || m.id === p || (code && String(m.permalink || '').split('/').includes(code))) return m;
    }
    next = j.paging?.next || null;
  }
  throw new HttpError(404, `couldn't find ${p} among your newest 200 posts`);
}

async function ruleFields(S, b) {
  const f = {};
  if ('post' in b) {
    if (b.post == null || b.post === 'default' || b.post === '*') Object.assign(f, { media_id: null, permalink: null, posted_at: null });
    else {
      const m = await resolvePost(S, b.post);
      Object.assign(f, { media_id: m.id, permalink: m.permalink || null, posted_at: igTime(m.timestamp) });
      if (!b.label) f.label = String(m.caption || '').split('\n')[0].slice(0, 60) || null;
    }
  }
  if ('keywords' in b || 'keyword' in b) {
    const k = [].concat(b.keywords ?? b.keyword ?? []).map(s => String(s).trim()).filter(Boolean);
    if (!k.length) throw new HttpError(400, 'keywords needs at least one word');
    f.keywords = JSON.stringify(k);
  }
  if ('link' in b) {
    if (b.link && !/^https?:\/\/\S+$/.test(b.link)) throw new HttpError(400, 'link must start with http:// or https://');
    f.link = b.link || null;
  }
  if ('message' in b) f.message = b.message ? String(b.message) : null;
  if ('label' in b) f.label = b.label ? String(b.label) : null;
  for (const k of ['require_follow', 'public_reply', 'active']) if (k in b) f[k] = b[k] ? 1 : 0;
  return f;
}

async function createRule(S, b) {
  const f = await ruleFields(S, { post: 'default', ...b });
  if (!f.keywords) throw new HttpError(400, 'keywords is required, e.g. ["prompt"]');
  if (!f.link && !f.message) throw new HttpError(400, 'link (or a message holding the link) is required');
  const kws = JSON.parse(f.keywords).map(k => k.toLowerCase()), clash = r => r.keywords.some(k => kws.includes(k.toLowerCase()));
  const replaced = [];
  if (f.media_id) {
    const dup = S.rules.find(r => r.media_id === f.media_id && clash(r));
    if (dup) throw new HttpError(409, `rule ${dup.id} already answers that word on this post; change it with PATCH /api/rules/${dup.id}`);
  } else for (const r of S.rules.filter(r => !r.media_id && clash(r))) replaced.push(await retireDefault(S, r));
  const now = Date.now();
  const row = await q(S, 'INSERT INTO rules (label, media_id, permalink, posted_at, keywords, link, message, require_follow, public_reply, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?) RETURNING *',
    f.label ?? null, f.media_id ?? null, f.permalink ?? null, f.posted_at ?? null, f.keywords, f.link ?? null, f.message ?? null,
    f.require_follow ?? 1, f.public_reply ?? 1, now, now).first();
  return { rule: show(parseRule(row)), replaced };
}

// An old default moves onto the posts published while it was the default (from 12 hours before it was made).
async function retireDefault(S, r) {
  const j = await ig(S, 'GET', `${acct(S)}/media?fields=id,permalink,timestamp,caption&limit=25`);
  if (j.error) throw new HttpError(502, 'Instagram said: ' + errText(j.error));
  const now = Date.now(), pinned = [];
  for (const m of j.data || []) {
    const at = igTime(m.timestamp);
    if (at < (r.created_at || 0) - DAY / 2 || S.rules.some(x => x.media_id === m.id)) continue;
    const row = await q(S, 'INSERT INTO rules (label, media_id, permalink, posted_at, keywords, link, message, require_follow, public_reply, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?) RETURNING id',
      r.label || String(m.caption || '').split('\n')[0].slice(0, 60) || null, m.id, m.permalink || null, at, JSON.stringify(r.keywords), r.link, r.message, r.require_follow, r.public_reply, r.created_at || now, now).first();   // keeps the old default's start time
    pinned.push({ rule: row.id, post: m.permalink || m.id });
  }
  await q(S, 'UPDATE rules SET active = 0, updated_at = ? WHERE id = ?', now, r.id).run();
  return { old_default: r.id, switched_off: true, now_on_posts: pinned };
}

async function updateRule(S, id, b) {
  const r = await getRule(S, id), f = await ruleFields(S, b), keys = Object.keys(f);
  if (!keys.length) throw new HttpError(400, 'nothing to change');
  await q(S, `UPDATE rules SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map(k => f[k]), Date.now(), r.id).run();
  return show(await getRule(S, id));
}

async function listRules(S, all) {
  const rules = all ? (await q(S, 'SELECT * FROM rules ORDER BY id DESC').all()).results.map(parseRule) : [...S.rules].reverse();
  const counts = {};
  for (const c of (await q(S, 'SELECT rule_id, status, COUNT(*) AS n FROM deliveries GROUP BY rule_id, status').all()).results) (counts[c.rule_id] ||= {})[c.status] = c.n;
  return rules.map(r => ({ ...show(r), counts: counts[r.id] || {} }));
}

async function listPosts(S, limit) {
  const j = await ig(S, 'GET', `${acct(S)}/media?fields=id,permalink,timestamp,caption,media_product_type,comments_count&limit=${Math.min(limit, 50)}`);
  if (j.error) throw new HttpError(502, 'Instagram said: ' + errText(j.error));
  return (j.data || []).map(m => {
    const own = S.rules.filter(r => r.media_id === m.id), uses = own.length ? own : S.rules.filter(r => !r.media_id);
    return { id: m.id, link: m.permalink, posted: m.timestamp, type: m.media_product_type, comments: m.comments_count,
      caption: String(m.caption || '').split('\n')[0].slice(0, 80),
      rules: uses.map(r => `#${r.id} ${r.keywords.join('/')} → ${r.link || '(message)'}${r.media_id ? '' : ' (default)'}`) };
  });
}

async function saveSettings(S, b) {
  for (const [k, v] of Object.entries(b)) {
    if (!(k in DEFAULTS)) throw new HttpError(400, `unknown setting ${k}; known: ${Object.keys(DEFAULTS).join(', ')}`);
    if (v === null) continue;
    if (k === 'public_replies' ? !(Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x.trim())) : typeof v !== 'string' || !v.trim())
      throw new HttpError(400, `${k} must be ${k === 'public_replies' ? 'a list of texts' : 'a text'}`);
    if (k.endsWith('_button') && [...v].length > 20) throw new HttpError(400, `${k}: Instagram buttons hold at most 20 characters`);
  }
  for (const [k, v] of Object.entries(b)) {
    if (v === null) { await q(S, 'DELETE FROM kv WHERE key = ?', 'setting:' + k).run(); S.settings[k] = DEFAULTS[k]; }
    else { await setKV(S, 'setting:' + k, JSON.stringify(v)); S.settings[k] = v; }
  }
  return S.settings;
}

async function stats(S) {
  const by = (await q(S, 'SELECT rule_id, status, COUNT(*) AS n, SUM(replied) AS public_replies FROM deliveries GROUP BY rule_id, status ORDER BY rule_id').all()).results;
  const latest = (await q(S, "SELECT comment_id, rule_id, username, text, status, error, replied, follow_checks, datetime(updated_at / 1000, 'unixepoch') AS at FROM deliveries ORDER BY updated_at DESC LIMIT 20").all()).results;
  return { account: S.account || null, by_rule_and_status: by, latest, opener: S.kv.opener_mode === 'plain' ? 'plain text (a button was refused)' : 'with a button',
    messages_webhook_last_seen: S.kv.msg_webhook_at ? new Date(Number(S.kv.msg_webhook_at)).toISOString() : 'never' };
}

// Meta asks every app for a privacy policy and data-deletion instructions; this is ours.
// The privacy page Meta asks for. CONTACT_EMAIL (wrangler.jsonc vars) is where people ask for their data to be deleted.
const privacyPage = (env, account) => {
  const who = account ? `@${esc(account)}` : 'this Instagram account', mail = esc(env.CONTACT_EMAIL || '');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacy policy · comment replies for ${who}</title>
<body style="font:16px/1.6 system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 20px;color:#1f1e1c">
<h1>Privacy policy</h1>
<p>This small app replies to comments on ${who}'s own Instagram posts. When you comment a keyword, it sends you a direct message and may reply under your comment. When you reply to that message, it may check whether you follow the account, then sends you the link you asked for.</p>
<p><strong>What it stores:</strong> the comment's ID, your Instagram user ID and username, the comment text, and whether the messages were sent. Nothing else. It is used only to send you the link once, is never sold or shared, and is deleted after 90 days.</p>
<p><strong>Deleting your data:</strong> ${mail ? `email <a href="mailto:${mail}">${mail}</a>` : 'message ' + who} with your Instagram username and it will be deleted within 7 days.</p>
</body></html>`;
};
