import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { server, ready, getDb, deviceName } = await import('../server.js');
await ready;

let base;
before(() => new Promise(r => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { await new Promise(r => server.close(r)); await getDb().close(); });
const call = async (method, path, body, token, ua) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(ua ? { 'User-Agent': ua } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

test('nome do aparelho', () => {
  assert.equal(deviceName(CHROME_WIN), 'Chrome no Windows');
  assert.equal(deviceName(SAFARI_IPHONE), 'Safari no iPhone');
  assert.equal(deviceName('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox no Linux');
  assert.equal(deviceName(''), 'Aparelho desconhecido');
});

test('aparelhos conectados: listar, encerrar um e encerrar os outros', async () => {
  const a = (await call('POST', '/api/signup', { username: 'seg.ana', email: 'seg@ex.com', password: '12345678' }, null, CHROME_WIN)).body.token;
  const b = (await call('POST', '/api/login', { login: 'seg.ana', password: '12345678' }, null, SAFARI_IPHONE)).body.token;
  const c = (await call('POST', '/api/login', { login: 'seg@ex.com', password: '12345678' }, null, CHROME_WIN)).body.token;
  let l = (await call('GET', '/api/sessions', null, a)).body.sessions;
  assert.equal(l.length, 3);
  assert.deepEqual(l.filter(x => x.current).map(x => x.device), ['Chrome no Windows']);
  assert.ok(l.some(x => x.device === 'Safari no iPhone'));
  assert.ok(l.every(x => /^[0-9a-f]{16}$/.test(x.id) && x.createdAt > 0));
  const me = l.find(x => x.current), iph = l.find(x => x.device === 'Safari no iPhone');
  assert.equal((await call('DELETE', '/api/sessions?id=' + me.id, null, a)).status, 400);
  assert.equal((await call('DELETE', '/api/sessions?id=' + iph.id, null, a)).status, 204);
  assert.equal((await call('GET', '/api/me', null, b)).status, 401);
  assert.equal((await call('DELETE', '/api/sessions?id=' + iph.id, null, a)).status, 404);
  /* não dá para encerrar aparelho de outra pessoa */
  const z = (await call('POST', '/api/signup', { username: 'seg.zed', email: 'zed@ex.com', password: '12345678' })).body.token;
  const zid = (await call('GET', '/api/sessions', null, z)).body.sessions[0].id;
  assert.equal((await call('DELETE', '/api/sessions?id=' + zid, null, a)).status, 404);
  assert.equal((await call('GET', '/api/me', null, z)).status, 200);
  assert.equal((await call('DELETE', '/api/sessions?id=others', null, a)).status, 204);
  assert.equal((await call('GET', '/api/me', null, c)).status, 401);
  l = (await call('GET', '/api/sessions', null, a)).body.sessions;
  assert.equal(l.length, 1);
  assert.equal((await call('GET', '/api/sessions')).status, 401);
});

test('trocar e-mail pede a senha e não aceita e-mail de outra conta', async () => {
  const a = (await call('POST', '/api/signup', { username: 'mail.ana', email: 'mail@ex.com', password: '12345678' })).body.token;
  const b = (await call('POST', '/api/login', { login: 'mail.ana', password: '12345678' })).body.token;
  await call('POST', '/api/signup', { username: 'mail.bia', email: 'bia@ex.com', password: '12345678' });
  assert.equal((await call('PUT', '/api/email', { email: 'novo@ex.com', password: 'errada123' }, a)).status, 403);
  assert.equal((await call('PUT', '/api/email', { email: 'nao-e-email', password: '12345678' }, a)).status, 400);
  assert.equal((await call('PUT', '/api/email', { email: 'BIA@ex.com', password: '12345678' }, a)).status, 409);
  const r = await call('PUT', '/api/email', { email: 'Novo@Ex.com', password: '12345678' }, a);
  assert.equal(r.status, 200);
  assert.equal(r.body.user.email, 'novo@ex.com');
  assert.equal((await call('GET', '/api/me', null, b)).status, 401); // os outros aparelhos saem
  assert.equal((await call('POST', '/api/login', { login: 'novo@ex.com', password: '12345678' })).status, 200);
});

test('baixar dados e excluir a conta', async () => {
  const a = (await call('POST', '/api/signup', { username: 'del.ana', email: 'del@ex.com', password: '12345678', state: { lib: { x: { s: 'done' } } } })).body.token;
  const ex = await call('GET', '/api/export', null, a);
  assert.equal(ex.status, 200);
  assert.equal(ex.body.conta.usuario, 'del.ana');
  assert.deepEqual(ex.body.estante, { lib: { x: { s: 'done' } } });
  assert.ok(!JSON.stringify(ex.body).includes('pass'));
  assert.equal((await call('POST', '/api/account/delete', { confirm: '@outro', password: '12345678' }, a)).status, 400);
  assert.equal((await call('POST', '/api/account/delete', { confirm: '@del.ana', password: 'errada123' }, a)).status, 403);
  assert.equal((await call('POST', '/api/account/delete', { confirm: '@Del.Ana', password: '12345678' }, a)).status, 204);
  assert.equal((await call('GET', '/api/me', null, a)).status, 401);
  assert.equal((await call('POST', '/api/login', { login: 'del.ana', password: '12345678' })).status, 401);
  assert.equal((await call('GET', '/api/profile?u=del.ana')).status, 404);
  /* o @ e o e-mail ficam livres de novo */
  assert.equal((await call('POST', '/api/signup', { username: 'del.ana', email: 'del@ex.com', password: '12345678' })).status, 201);
});
