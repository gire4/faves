import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

process.env.DB_PATH = ':memory:';
process.env.TRUST_PROXY = '1';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { server, ready, getDb, _testGoogle, _clearFeedCache } = await import('../server.js');
await ready;

let base, port;
before(() => new Promise(r => server.listen(0, () => { port = server.address().port; base = `http://127.0.0.1:${port}`; r(); })));
after(async () => { await new Promise(r => server.close(r)); await getDb().close(); });
const call = async (method, path, body, token, headers) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const signup = async (username, state) => (await call('POST', '/api/signup', { username, email: username + '@lan.com', password: 'senha12345', state }, null, { 'cf-connecting-ip': '9.9.9.' + Math.floor(Math.random() * 250) })).body.token;

test('dois aparelhos: quem salva com uma versão antiga recebe a nova em vez de apagar', async () => {
  const t = await signup('lan.dois');
  const v1 = (await call('PUT', '/api/state', { data: { lib: { a: { s: 'want' } } }, base: 0 }, t)).body.updatedAt;
  const v2 = (await call('PUT', '/api/state', { data: { lib: { a: { s: 'want' }, b: { s: 'done' } } }, base: v1 }, t)).body.updatedAt;
  assert.ok(v2 > v1);
  const old = (await call('PUT', '/api/state', { data: { lib: { a: { s: 'done' } } }, base: v1 }, t)).body;
  assert.equal(old.conflict, true);
  assert.ok(old.state.data.lib.b);
  assert.equal(old.state.updatedAt, v2);
  assert.equal((await call('GET', '/api/state/version', null, t)).body.updatedAt, v2);
  assert.ok((await call('PUT', '/api/state', { data: { lib: {} } }, t)).body.updatedAt >= v2); // página antiga, sem base
  assert.equal((await call('GET', '/api/state/version')).status, 401);
});

test('Google numa conta com e-mail nunca confirmado: a senha antiga e os aparelhos deixam de valer', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  _testGoogle([{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }], ['app']);
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (sub, email) => { const p = b64({ alg: 'RS256', kid: 'k' }) + '.' + b64({ iss: 'accounts.google.com', aud: 'app', exp: Date.now() / 1000 + 600, sub, email, email_verified: true }); return p + '.' + crypto.sign('RSA-SHA256', Buffer.from(p), privateKey).toString('base64url'); };
  const intruso = await signup('lan.vitima');
  const g = await call('POST', '/api/google', { credential: jwt('g1', 'lan.vitima@lan.com') });
  assert.equal(g.status, 200);
  assert.equal(g.body.user.hasPassword, false);
  assert.equal((await call('GET', '/api/me', null, intruso)).status, 401);
  assert.equal((await call('POST', '/api/login', { login: 'lan.vitima', password: 'senha12345' })).status, 401);
  assert.equal((await call('GET', '/api/me', null, g.body.token)).status, 200);
  // e-mail já confirmado: a senha continua valendo
  const ok = await signup('lan.ok');
  await getDb().setVerified((await getDb().userByHandle('lan.ok')).id, 1);
  assert.equal((await call('POST', '/api/google', { credential: jwt('g2', 'lan.ok@lan.com') })).body.user.hasPassword, true);
  assert.equal((await call('GET', '/api/me', null, ok)).status, 200);
});

test('conta excluída: os comentários das avaliações dela não sobram para quem pegar o mesmo @', async () => {
  const st = { lib: { x1: { s: 'done', r: 4, d: '2026-12-01' } } };
  const a = await signup('lan.sai', st), b = await signup('lan.fica');
  assert.equal((await call('POST', '/api/comments', { u: 'lan.sai', k: 'n_x1', t: 'Também gostei' }, b)).status, 201);
  assert.equal((await call('POST', '/api/account/delete', { confirm: 'lan.sai', password: 'senha12345' }, a)).status, 204);
  await signup('lan.sai', st);
  assert.deepEqual((await call('GET', '/api/review?u=lan.sai&k=n_x1')).body.comments, []);
});

test('limite de tentativas usa o IP informado pela Cloudflare, não o que a pessoa inventa', async () => {
  let last;
  for (let i = 0; i < 125; i++) last = await call('GET', '/api/handle?u=livre', null, null, { 'cf-connecting-ip': '7.7.7.7', 'x-forwarded-for': '1.1.1.' + i });
  assert.equal(last.status, 429);
});

test('resenha ocultada e depois editada volta para a fila', async () => {
  const t = await signup('lan.res'), k = 'me1700000000000', db = getDb();
  const save = x => call('PUT', '/api/state', { data: { rev: { a: [{ u: 'me', k, t: x, r: 3 }] } } }, t);
  assert.equal((await save('que porra de filme')).body.held.length, 1);
  await db.setFlag('lan.res', k, 'removed', null);
  assert.deepEqual((await save('texto comum e limpo')).body.held, [{ k, s: 'held' }]);
});

test('atividade: visitas simultâneas e mudanças aparecem depois da atualização', async () => {
  const t = await signup('lan.feed', { lib: { z1: { s: 'done', r: 5, d: '2026-12-02' } }, cat: [{ id: 'z1', t: 'Obra Z' }], pf: { av: 'data:image/png;base64,AAAA' } });
  _clearFeedCache();
  const [f] = await Promise.all([1, 2, 3].map(() => call('GET', '/api/feed')));
  assert.ok(f.body.events.some(e => e.u === 'lan.feed' && e.id === 'z1'));
  assert.match(f.body.users['lan.feed'].av, /^[\w-]{10}$/);
  await call('PUT', '/api/state', { data: { lib: {} } }, t);
  _clearFeedCache();
  assert.ok(!(await call('GET', '/api/feed')).body.events.some(e => e.u === 'lan.feed'));
});

test('arquivos do site: ETag evita baixar de novo, e endereço inválido não trava o servidor', async () => {
  const r = await fetch(base + '/'), tag = r.headers.get('etag');
  assert.ok(tag); assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN'); await r.text();
  assert.equal((await fetch(base + '/', { headers: { 'If-None-Match': tag } })).status, 304);
  const st = await new Promise((ok, no) => http.get({ port, path: '//' }, x => { x.resume(); ok(x.statusCode); }).on('error', no).setTimeout(3000, () => no(new Error('travou'))));
  assert.equal(st, 400);
});
