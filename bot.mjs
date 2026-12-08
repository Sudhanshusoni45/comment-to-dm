#!/usr/bin/env node
// Talk to your bot from the terminal. Reads the URL and admin key that `npm run setup` saved.
//
//   node bot.mjs login "<Login URL from the Meta dashboard>"   connect your Instagram account (one-time link)
//   node bot.mjs status                                       what was sent lately
//   node bot.mjs posts                                        your latest posts and the rule answering each
//   node bot.mjs rules                                        all rules
//   node bot.mjs GET /api                                     every API route, with examples
//   node bot.mjs POST /api/rules '{"post":"default","keywords":["guide"],"link":"https://…"}'
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CONF = join(homedir(), '.config', 'comment-to-dm', 'config.json');
let conf;
try { conf = JSON.parse(readFileSync(CONF, 'utf8')); } catch { console.error(`No ${CONF} yet: run \`npm run setup\` first.`); process.exit(1); }

const [a = 'GET', b, c] = process.argv.slice(2);
const short = { status: ['GET', '/api/stats'], posts: ['GET', '/api/posts'], rules: ['GET', '/api/rules'], help: ['GET', '/api'] };
let [method, path, body] = short[a] || [a.toUpperCase(), b || '/api', c];
if (a === 'login') {
  [method, path, body] = ['POST', '/api/login', b ? JSON.stringify({ url: b }) : undefined];
}

const res = await fetch(conf.url + path, {
  method,
  headers: { authorization: `Bearer ${conf.admin_key}`, 'content-type': 'application/json' },
  body,
});
const text = await res.text();
let out; try { out = JSON.parse(text); } catch { out = text; }
if (a === 'login' && out.open) {
  console.log('\nOpen this link in your browser, log in with your Instagram account and approve.');
  console.log('It works once, for 30 minutes. The page should end with "Connected @yourname".\n');
  console.log(out.open + '\n');
} else console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
process.exit(res.ok ? 0 : 1);
