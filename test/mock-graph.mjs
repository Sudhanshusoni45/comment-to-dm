// A fake graph.instagram.com for local tests: posts, comments, private replies, DMs, follow status, conversations.
// Control routes start with /_ (add a comment, a user message, change follow status, read what was sent).
import http from 'node:http';

export function startMock(port) {
  let st;
  const reset = () => {
    const now = Date.now();
    st = {
      me: { user_id: '1784', username: 'yourbrand', account_type: 'MEDIA_CREATOR' },
      media: [
        { id: '1801', permalink: 'https://www.instagram.com/reel/REELA1/', timestamp: igt(now - 3600e3), caption: 'Reel A\nmore', media_product_type: 'REELS', comments_count: 0 },
        { id: '1802', permalink: 'https://www.instagram.com/reel/REELB1/', timestamp: igt(now - 3 * 86400e3), caption: 'Reel B', media_product_type: 'REELS', comments_count: 0 },
        { id: '1803', permalink: 'https://www.instagram.com/p/OLDPOST/', timestamp: igt(now - 10 * 86400e3), caption: 'old', media_product_type: 'FEED', comments_count: 0 },
      ],
      comments: { 1801: [], 1802: [], 1803: [] }, users: {}, sent: [], replies: [], privateReplied: new Set(), conv: {}, noQuick: false, n: 0,
    };
  };
  reset();
  const user = id => (st.users[id] ||= { follows: false, consent: false, lastIn: 0, username: 'user_' + id });
  const addConv = (uid, from, text) => (st.conv[uid] ||= []).unshift({ id: 'mid' + ++st.n, created_time: igt(Date.now()), from, message: text });
  const send = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  const err = (res, code, e) => send(res, code, { error: { type: 'OAuthException', ...e } });

  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const ch of req) raw += ch;
    const body = raw ? JSON.parse(raw) : {};
    const u = new URL(req.url, 'http://x');
    const seg = u.pathname.replace(/^\/v[\d.]+\//, '/').split('/').filter(Boolean);
    // ——— control
    if (seg[0] === '_reset') { reset(); return send(res, 200, { ok: 1 }); }
    if (seg[0] === '_log') return send(res, 200, { sent: st.sent, replies: st.replies, lastAuth: st.lastAuth });
    if (seg[0] === '_mode') { st.noQuick = !!body.noQuick; return send(res, 200, { ok: 1 }); }
    if (seg[0] === '_follow') { user(body.user).follows = !!body.follows; return send(res, 200, { ok: 1 }); }
    if (seg[0] === '_comment') {
      const c = { id: 'c' + ++st.n, text: body.text, timestamp: igt(body.at || Date.now()), username: body.username || 'user_' + body.user, from: { id: body.user, username: body.username || 'user_' + body.user } };
      user(body.user); st.comments[body.media].unshift(c); return send(res, 200, c);
    }
    if (seg[0] === '_message') { const x = user(body.user); x.consent = true; x.lastIn = Date.now(); addConv(body.user, { id: body.user, username: x.username }, body.text); return send(res, 200, { ok: 1, at: x.lastIn }); }
    // ——— graph
    st.lastAuth = req.headers.authorization;
    if (seg.join('/') === 'oauth/access_token') return u.searchParams.get('code') === 'good' && u.searchParams.get('client_secret') === 'test-secret' ? send(res, 200, { access_token: 'tok-login', token_type: 'bearer' }) : err(res, 400, { code: 100, message: 'mock: bad code' });
    if (seg[0] === 'refresh_access_token') return send(res, 200, { access_token: 'tok-refreshed', expires_in: 5184000 });
    // Unified login: /me is the system user; the account is listed here and addressed by its id
    if (seg.join('/') === 'me/assigned_instagram_accounts') return send(res, 200, { data: [{ id: '1784', username: 'yourbrand' }] });
    if (seg[0] === 'me' && seg.length > 1) return err(res, 400, { code: 100, message: 'mock: under Unified login /me is the system user; use the account id' });
    if (seg[0] === '1784') seg[0] = 'me';
    if (seg.join('/') === 'me/media') return send(res, 200, { data: st.media.slice(0, Number(u.searchParams.get('limit')) || 25) });
    if (seg.join('/') === 'me/subscribed_apps') return send(res, 200, { data: [], success: req.method === 'POST' || undefined });
    if (seg.join('/') === 'me/conversations') return send(res, 200, { data: Object.entries(st.conv).map(([uid, msgs]) => ({ id: 'conv_' + uid, updated_time: msgs[0].created_time, messages: { data: msgs.slice(0, 5) } })) });
    if (seg[1] === 'comments') {
      const all = st.comments[seg[0]] || [], lim = Number(u.searchParams.get('limit')) || 25, from = Number(u.searchParams.get('after') || 0);
      const page = all.slice(from, from + lim), more = from + lim < all.length;
      return send(res, 200, { data: page, paging: more ? { cursors: { after: String(from + lim) }, next: 'https://next' } : { cursors: {} } });
    }
    if (seg[1] === 'replies' && req.method === 'POST') { st.replies.push({ comment: seg[0], message: body.message }); return send(res, 200, { id: 'r' + ++st.n }); }
    if (seg[1] === 'messages' && req.method === 'POST') {
      const r = body.recipient || {};
      if (r.comment_id) {
        const c = Object.values(st.comments).flat().find(x => x.id === r.comment_id);
        if (!c) return err(res, 400, { code: 100, message: 'no such comment' });
        if (st.privateReplied.has(c.id)) return err(res, 400, { code: 10, message: 'already sent a private reply' });
        if (st.noQuick && body.message.quick_replies) return err(res, 400, { code: 100, message: 'Invalid parameter' });
        st.privateReplied.add(c.id); st.sent.push({ to: c.from.id, private_reply: c.id, ...body.message }); addConv(c.from.id, { id: '1784', username: 'yourbrand' }, body.message.text);
        return send(res, 200, { recipient_id: c.from.id, message_id: 'mid' + ++st.n });
      }
      const x = user(r.id);
      if (Date.now() - x.lastIn > 86400e3) return err(res, 400, { code: 10, error_subcode: 2534022, message: 'outside the allowed window' });
      st.sent.push({ to: r.id, ...body.message }); addConv(r.id, { id: '1784', username: 'yourbrand' }, body.message.text);
      return send(res, 200, { recipient_id: r.id, message_id: 'mid' + ++st.n });
    }
    if (seg.length === 1 && req.method === 'GET') {
      const x = st.users[seg[0]];
      if (!x) return err(res, 400, { code: 100, message: 'unknown user' });
      if (!x.consent) return err(res, 400, { code: 230, message: 'User consent is required to access user profile' });
      return send(res, 200, { id: seg[0], username: x.username, is_user_follow_business: x.follows });
    }
    err(res, 404, { code: 803, message: 'mock: no route ' + req.method + ' ' + u.pathname });
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r(server)));
}
function igt(ms) { return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', '+0000'); }
