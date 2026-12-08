#!/usr/bin/env node
// One-time setup on your Cloudflare account: database, secrets, deploy. Safe to run again (it reuses what exists).
//   npm install && npm run setup
// Without questions (CI, scripts): SETUP_NAME=… SETUP_EMAIL=… APP_SECRET=… npm run setup
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONF_DIR = join(homedir(), '.config', 'comment-to-dm'), CONF = join(CONF_DIR, 'config.json');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const wr = (args, opts = {}) => execFileSync(npx, ['wrangler', ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts });
const say = s => console.log(s), step = s => console.log(`\n\x1b[1m${s}\x1b[0m`);
const rl = createInterface({ input: stdin, output: stdout });
const ask = async (q, def = '', env) => process.env[env] ?? ((await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim() || def);

async function askHidden(q) {          // reads a secret without echoing it (call after rl.close())
  if (process.env.APP_SECRET !== undefined || !stdin.isTTY) return (process.env.APP_SECRET || '').trim();
  stdout.write(q);
  return new Promise(res => {
    let s = '';
    stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding('utf8');
    const on = ch => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { stdin.setRawMode?.(false); stdin.off('data', on); stdin.pause(); stdout.write('\n'); return res(s.trim()); }
        if (c === '\u0003') process.exit(1);
        if (c === '\u007f' || c === '\b') s = s.slice(0, -1); else s += c;
      }
    };
    stdin.on('data', on);
  });
}
function putSecret(name, value) {
  const r = spawnSync(npx, ['wrangler', 'secret', 'put', name], { cwd: ROOT, input: value, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`could not save ${name}: ${(r.stderr || r.stdout).slice(-400)}`);
}

const conf = existsSync(CONF) ? JSON.parse(readFileSync(CONF, 'utf8')) : {};
let cfg = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
const field = k => cfg.match(new RegExp(`"${k}":\\s*"([^"]*)"`))?.[1];
const setField = (k, v) => { cfg = cfg.replace(new RegExp(`("${k}":\\s*)"[^"]*"`), `$1${JSON.stringify(v)}`); };

say('comment-to-dm setup: this creates a free Worker and database on your Cloudflare account.');

step('1/6 Cloudflare login');
try { say(wr(['whoami']).split('\n').find(l => /logged in|associated with/i.test(l)) || 'logged in'); }
catch { say('Opening the browser to log in to Cloudflare…'); spawnSync(npx, ['wrangler', 'login'], { cwd: ROOT, stdio: 'inherit' }); }

step('2/6 Names');
const name = await ask('Worker name (becomes part of your URL)', field('name') || 'comment-to-dm', 'SETUP_NAME');
const email = await ask('Email for data-deletion requests (shown on your privacy page)', field('CONTACT_EMAIL') || '', 'SETUP_EMAIL');
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error('the name may use only lowercase letters, digits and dashes');
setField('name', name); setField('database_name', name); setField('CONTACT_EMAIL', email);
rl.close();

step('3/6 Database');
let dbId = field('database_id');
if (!dbId || /^0{8}-/.test(dbId)) {
  const list = JSON.parse(wr(['d1', 'list', '--json']) || '[]');
  dbId = list.find(d => d.name === name)?.uuid;
  if (!dbId) { const made = wr(['d1', 'create', name]); dbId = made.match(/"database_id":\s*"([0-9a-f-]{36})"/)?.[1] || made.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0]; }
  if (!dbId) throw new Error('could not read the new database id: run `npx wrangler d1 list` and paste it into wrangler.jsonc');
  setField('database_id', dbId);
}
writeFileSync(join(ROOT, 'wrangler.jsonc'), cfg);
wr(['d1', 'execute', name, '--remote', '--yes', '--file', 'schema.sql']);
say(`database ${name} ready`);

step('4/6 Deploy');
const out = wr(['deploy']);
const url = out.match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
if (!url) throw new Error('deployed, but could not read the URL from:\n' + out);
say(url);

step('5/6 Secrets');
const admin = conf.url === url && conf.admin_key ? conf.admin_key : randomBytes(24).toString('hex');
const verify = conf.url === url && conf.verify_token ? conf.verify_token : randomBytes(16).toString('hex');
putSecret('ADMIN_KEY', admin); putSecret('VERIFY_TOKEN', verify);
mkdirSync(CONF_DIR, { recursive: true });
writeFileSync(CONF, JSON.stringify({ url, admin_key: admin, verify_token: verify }, null, 2), { mode: 0o600 });
say(`ADMIN_KEY and VERIFY_TOKEN saved (your copy: ${CONF})`);
const secret = await askHidden('Paste your Meta App secret (App settings → Basic), or press Enter to add it later: ');
if (secret) { putSecret('APP_SECRET', secret); say('APP_SECRET saved'); }
else say('Later: npx wrangler secret put APP_SECRET');

step('6/6 Done. Use these in the Meta dashboard (docs/setup.md walks through it):');
say(`  Redirect URL     ${url}/auth/callback`);
say(`  Callback URL     ${url}/webhook`);
say(`  Verify token     ${verify}`);
say(`  Privacy policy   ${url}/privacy`);
say('\nAfter the Meta steps, connect your account:  node bot.mjs login "<Login URL from the Meta dashboard>"');
process.exit(0);
