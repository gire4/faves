import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MOD_OWNER = '@dona';
const { server, ready, getDb, purgeSugs } = await import('../server.js');
await ready;

let base;
before(() => new Promise(r => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { await new Promise(r => server.close(r)); await getDb().close(); });

const call = async (method, path, body, token) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
};
const TOK = {};
const signup = async u => TOK[u] || (TOK[u] = (await call('POST', '/api/signup', { username: u, email: u + '@ex.com', password: '12345678' })).body.token);
const list = async t => (await call('GET', '/api/mod/suggestions', null, t)).body.suggestions;

test('sugestões: qualquer conta envia e só a moderação lê, marca e apaga', async () => {
  const dona = await signup('dona'), mod = await signup('moderadora'), ana = await signup('ana');
  await call('POST', '/api/mod/team', { username: 'moderadora', confirm: 'moderadora', perms: ['catalog'], add: 1 }, dona);

  assert.equal((await call('POST', '/api/suggestions', { t: 'Uma ideia bem legal' })).status, 401);
  assert.equal((await call('POST', '/api/suggestions', { t: 'curta' }, ana)).status, 400);
  assert.equal((await call('POST', '/api/suggestions', { t: 'x'.repeat(1001) }, ana)).status, 400);
  assert.equal((await call('POST', '/api/suggestions', { t: 'Ordenar a biblioteca\npor nota' }, ana)).status, 201);

  assert.equal((await call('GET', '/api/mod/suggestions', null, ana)).status, 403);
  // qualquer permissão de moderação basta
  const [x, ...rest] = await list(mod);
  assert.equal(rest.length, 0);
  assert.deepEqual([x.t, x.u, x.read], ['Ordenar a biblioteca\npor nota', 'ana', false]);
  assert.equal((await call('GET', '/api/mod/overview', null, mod)).body.counts.sugs, 1);

  assert.equal((await call('POST', '/api/mod/suggestions/read', { id: x.id }, ana)).status, 403);
  assert.equal((await call('POST', '/api/mod/suggestions/read', { id: x.id }, mod)).status, 200);
  assert.equal((await list(dona))[0].read, true);
  assert.equal((await call('GET', '/api/mod/overview', null, dona)).body.counts.sugs, 0);

  assert.equal((await call('DELETE', '/api/mod/suggestions?id=' + x.id, null, ana)).status, 403);
  assert.equal((await call('DELETE', '/api/mod/suggestions?id=' + x.id, null, mod)).status, 204);
  assert.deepEqual(await list(mod), []);
});

test('sugestões: passados 15 dias somem da lista e são apagadas do banco', async () => {
  await signup('bia'); // antes de excluir a ana: no SQLite, uma conta nova reaproveitaria o id dela
  const dona = await signup('dona'), ana = await signup('ana'), db = getDb(), day = 864e5;
  const uid = (await db.userByHandle('ana')).id;
  await db.addSug(uid, 'enviada há 16 dias', Date.now() - 16 * day);
  await db.addSug(uid, 'enviada há 14 dias', Date.now() - 14 * day);
  assert.deepEqual((await list(dona)).map(x => x.t), ['enviada há 14 dias']);
  assert.equal((await db.sugs(0)).length, 2);
  await purgeSugs();
  assert.deepEqual((await db.sugs(0)).map(x => x.body), ['enviada há 14 dias']);

  // excluir a conta leva as sugestões junto
  await call('POST', '/api/account/delete', { confirm: 'ana', password: '12345678' }, ana);
  assert.deepEqual(await db.sugs(0), []);
});

test('sugestões: limite de envios seguidos', async () => {
  const bia = await signup('bia'), st = [];
  for (let i = 0; i < 6; i++) st.push((await call('POST', '/api/suggestions', { t: 'Sugestão número ' + i }, bia)).status);
  assert.deepEqual(st, [201, 201, 201, 201, 201, 429]);
});
