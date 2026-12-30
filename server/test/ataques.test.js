// Verificação de segurança de 30/12/2026: cada teste reproduz um ataque.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

process.env.DB_PATH = ':memory:';
process.env.TRUST_PROXY = '1';
process.env.MOD_OWNER = '@dona.sg';
process.env.SITE_URL = 'https://gire4.github.io/faves/';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { server, ready, getDb, _testGoogle, _testMail, _clearFeedCache } = await import('../server.js');
await ready;

let base, port, n = 0;
const mails = [];
_testMail({ on: true, src: 'fake', send: async m => { mails.push(m); } });
before(() => new Promise(r => server.listen(0, () => { port = server.address().port; base = `http://127.0.0.1:${port}`; r(); })));
after(async () => { await new Promise(r => server.close(r)); await getDb().close(); });
const call = async (method, path, body, token) => {
  const res = await fetch(base + path, { method, headers: { 'cf-connecting-ip': '7.7.' + (n >> 8) + '.' + (n++ & 255), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const signup = async (username, email) => (await call('POST', '/api/signup', { username, email: email || username + '@sg.com', password: 'senha12345' })).body.token;
const raw = path => new Promise((ok, no) => { const r = http.request({ port, path, timeout: 3000 }, x => { x.resume(); x.on('end', () => ok(x.statusCode)); }); r.on('timeout', () => { r.destroy(); no(new Error('sem resposta')); }); r.on('error', no); r.end(); });
const agora = () => Date.now();

test('chave de resenha com código não chega a quem abre a Atividade', async () => {
  const t = await signup('sg.mau');
  const mau = "');alert(1);//";
  await call('PUT', '/api/state', { data: { lib: { x1: { s: 'done', d: '2026-12-01' } }, rev: { x1: [{ u: 'me', t: 'Resenha comum', d: '2026-12-30', k: mau }] },
    act: [{ u: 'me', t: 'favoritou', id: "x');alert(2)//", ts: agora() }, { u: 'me', t: 'favoritou', id: 'constructor', ts: agora() }] } }, t);
  _clearFeedCache();
  const f = (await call('GET', '/api/feed')).body;
  assert.ok(!JSON.stringify(f).includes('alert('));
  assert.ok(f.events.every(e => /^[\w:.-]+$/.test(e.id) && e.id !== 'constructor'));
});

test('resenha com chave inventada ou repetida não escapa da moderação', async () => {
  const t = await signup('sg.burla');
  await call('PUT', '/api/state', { data: { lib: {}, rev: { a1: [{ u: 'me', t: 'que merda de filme', d: '2026-12-30', k: 'zz' }] } } }, t);
  const k = 'me' + agora();
  await call('PUT', '/api/state', { data: { lib: {}, rev: { a1: [{ u: 'me', t: 'que merda de filme', d: '2026-12-30', k: 'zz' }, { u: 'me', t: 'que bosta, porra', d: '2026-12-30', k }, { u: 'me', t: 'texto limpo', d: '2026-12-30', k }] } } }, t);
  _clearFeedCache();
  const txt = JSON.stringify((await call('GET', '/api/feed')).body);
  assert.ok(!txt.includes('merda') && !txt.includes('porra'));
  assert.equal((await call('GET', `/api/review?u=sg.burla&k=${k}`)).status, 404);
});

test('perfil público entrega só o necessário', async () => {
  const t = await signup('sg.perfil');
  await call('PUT', '/api/state', { data: { coins: 9, lib: { x1: { s: 'done', r: 4, f: 1, d: '2026-12-01', x: 'anotação minha', segredo: 1 } }, cols: [{ id: 'c1', o: 'me', p: 'priv', n: 'Presente surpresa', it: ['x9'] }],
    cat: [{ id: 'x1', t: 'Obra', p: 'https://espiao.exemplo/pixel.png' }, { id: 'x9', t: 'Só na privada' }], pf: { fr: 'fr0', rascunho: 'segredo', top: { filme: ['x1'] } } } }, t);
  const p = (await call('GET', '/api/profile?u=sg.perfil')).body.profile, s = JSON.stringify(p);
  assert.deepEqual(p.lib.x1, { s: 'done', r: 4, f: 1, d: '2026-12-01' });
  for (const x of ['anotação', 'segredo', 'surpresa', 'Só na privada', 'espiao', '@sg.com', 'senha', 'scrypt']) assert.ok(!s.includes(x), x);
  assert.deepEqual(p.pf.top, { filme: ['x1'] });
});

test('nenhum endereço público mostra e-mail', async () => {
  for (const u of ['/api/feed', '/api/search?q=sg', '/api/profile?u=sg.perfil', '/api/catalog', '/api/config', '/api/health']) assert.ok(!/@sg\.com|scrypt/.test(JSON.stringify((await call('GET', u)).body)), u);
});

test('quem cadastrou o e-mail de outra pessoa perde o acesso quando o dono recupera a conta', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  _testGoogle([{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }], ['id-teste']);
  const cred = (sub, email) => { const b = o => Buffer.from(JSON.stringify(o)).toString('base64url'), h = b({ alg: 'RS256', kid: 'k1' }) + '.' + b({ iss: 'accounts.google.com', aud: 'id-teste', exp: agora() / 1000 + 600, sub, email, email_verified: true, name: 'X' }); return h + '.' + crypto.sign('RSA-SHA256', Buffer.from(h), privateKey).toString('base64url'); };
  const t = (await call('POST', '/api/google', { credential: cred('mau-1', 'mau@sg.com'), username: 'sg.golpe' })).body.token;
  await call('PUT', '/api/password', { next: 'senha12345' }, t);
  assert.equal((await call('PUT', '/api/email', { email: 'vitima@sg.com', password: 'senha12345' }, t)).status, 200);
  await call('POST', '/api/password/forgot', { login: 'vitima@sg.com', site: 'https://gire4.github.io/faves/' });
  await new Promise(r => setTimeout(r, 50));
  const token = /#redefinir-([0-9a-f]{64})/.exec(mails.at(-1).text)[1];
  assert.equal((await call('POST', '/api/password/reset', { token, password: 'novasenha123' })).status, 200);
  assert.equal((await call('GET', '/api/me', null, t)).status, 401);
  assert.equal((await call('POST', '/api/google', { credential: cred('mau-1', 'mau@sg.com') })).body.needUsername, true);
});

test('trocar a senha invalida o link de recuperação pedido antes', async () => {
  const t = await signup('sg.link');
  await call('POST', '/api/password/forgot', { login: 'sg.link', site: 'https://gire4.github.io/faves/' });
  await new Promise(r => setTimeout(r, 50));
  const token = /#redefinir-([0-9a-f]{64})/.exec(mails.at(-1).text)[1];
  await call('PUT', '/api/password', { current: 'senha12345', next: 'outrasenha1' }, t);
  assert.equal((await call('POST', '/api/password/reset', { token, password: 'invasor12345' })).status, 400);
});

test('recuperar senha responde igual quando a conta não existe, mesmo com o e-mail fora do ar', async () => {
  _testMail({ on: true, src: 'fake', send: async () => { await new Promise(r => setTimeout(r, 300)); throw new Error('fora do ar'); } });
  const a = agora(), x = await call('POST', '/api/password/forgot', { login: 'sg.link', site: 'https://gire4.github.io/faves/' }), d = agora() - a;
  const y = await call('POST', '/api/password/forgot', { login: 'sg.ninguem', site: 'https://gire4.github.io/faves/' });
  assert.deepEqual([x.status, x.body], [y.status, y.body]);
  assert.ok(d < 250, 'o tempo de resposta entrega que a conta existe');
});

test('a conta de quem é dono do site não libera o @ para outra pessoa', async () => {
  const t = await signup('dona.sg');
  assert.equal((await call('POST', '/api/account/delete', { confirm: 'dona.sg', password: 'senha12345' }, t)).status, 403);
  for (const u of ['admin', 'suporte', '__proto__', 'constructor']) { assert.equal((await call('POST', '/api/signup', { username: u, email: 'r' + n + '@sg.com', password: 'senha12345' })).status, 409, u); assert.equal((await call('GET', '/api/handle?u=' + u)).body.available, false, u); }
});

test('endereço com caractere nulo não trava, e estante enorme é recusada', async () => {
  assert.equal(await raw('/%00.html'), 400);
  const t = await signup('sg.peso');
  assert.equal((await call('PUT', '/api/state', { data: { lib: {}, lixo: 'x'.repeat(6 * 1024 * 1024) } }, t)).status, 413);
});

test('o site vai com as proteções do navegador', async () => {
  const r = await fetch(base + '/');
  assert.match(r.headers.get('strict-transport-security') || '', /max-age/);
  assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors/);
  assert.match(await r.text(), /http-equiv="Content-Security-Policy"/);
});
