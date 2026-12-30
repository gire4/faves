import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MOD_OWNER = '@dona';
const { server, ready, getDb, purgeSups, _testMail } = await import('../server.js');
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

const list = async (t, st = 'open') => (await call('GET', '/api/mod/support?status=' + st, null, t)).body.messages;

test('suporte: com conta, a resposta chega no site e só quem tem permissão lê', async () => {
  const dona = await signup('dona'), mod = await signup('moderadora'), ana = await signup('ana'), bia = await signup('bia');
  await call('POST', '/api/mod/team', { username: 'moderadora', confirm: 'moderadora', perms: ['comments'], add: 1 }, dona);

  assert.equal((await call('POST', '/api/support', { c: 'erro', t: 'curta' }, ana)).status, 400);
  assert.equal((await call('POST', '/api/support', { c: 'toString', t: 'Assunto que não existe' }, ana)).status, 400);
  assert.equal((await call('POST', '/api/support', { c: 'erro', t: 'x'.repeat(2001) }, ana)).status, 400);
  assert.equal((await call('POST', '/api/support', { c: 'erro', t: 'A página não abre' }, 'token-vencido-token-vencido')).status, 401);
  assert.equal((await call('POST', '/api/support', { c: 'erro', t: 'A capa não aparece', email: 'x@ex.com' }, ana)).status, 201);

  // moderador sem a permissão de suporte não vê nem mexe
  for (const t of [ana, mod]) {
    assert.equal((await call('GET', '/api/mod/support', null, t)).status, 403);
    assert.equal((await call('POST', '/api/mod/support/reply', { id: 1, t: 'oi, tudo bem' }, t)).status, 403);
    assert.equal((await call('POST', '/api/mod/support/close', { id: 1 }, t)).status, 403);
    assert.equal((await call('DELETE', '/api/mod/support?id=1', null, t)).status, 403);
  }
  assert.equal((await call('GET', '/api/mod/overview', null, mod)).body.counts.sup, undefined);
  assert.equal((await call('GET', '/api/mod/overview', null, dona)).body.counts.sup, 1);

  const [x] = await list(dona);
  assert.deepEqual([x.t, x.u, x.e, x.c], ['A capa não aparece', 'ana', '', 'erro']);
  assert.equal((await call('POST', '/api/mod/support/reply', { id: x.id, t: 'Já arrumamos!' }, dona)).status, 200);
  assert.equal((await call('POST', '/api/mod/support/reply', { id: x.id, t: 'De novo' }, dona)).status, 409);
  assert.equal((await call('GET', '/api/mod/overview', null, dona)).body.counts.sup, 0);

  const mine = (await call('GET', '/api/support/mine', null, ana)).body.messages;
  assert.deepEqual([mine[0].status, mine[0].r], ['answered', 'Já arrumamos!']);
  assert.deepEqual((await call('GET', '/api/support/mine', null, bia)).body.messages, []);
  const nt = (await call('GET', '/api/notifications', null, ana)).body.items[0];
  assert.deepEqual([nt.kind, nt.data.x], ['sup', 'Já arrumamos!']);
  assert.equal((await list(dona, 'done'))[0].rev, 'dona');
});

test('suporte: sem conta, precisa de e-mail e a resposta vai por ele', async () => {
  const dona = await signup('dona'), sent = [];
  assert.equal((await call('POST', '/api/support', { c: 'conta', t: 'Não consigo entrar' })).status, 400);
  assert.equal((await call('POST', '/api/support', { c: 'conta', t: 'Não consigo <b>entrar</b>', email: 'Luna@Ex.com' })).status, 201);
  const [x] = await list(dona);
  assert.deepEqual([x.u, x.e], [null, 'luna@ex.com']);

  _testMail({ on: false });
  assert.equal((await call('POST', '/api/mod/support/reply', { id: x.id, t: 'Tente agora' }, dona)).status, 503);
  _testMail({ on: true, send: async () => { throw new Error('caiu'); } });
  assert.equal((await call('POST', '/api/mod/support/reply', { id: x.id, t: 'Tente agora' }, dona)).status, 502);
  assert.equal((await list(dona)).length, 1); // continua em aberto

  _testMail({ on: true, send: async m => sent.push(m) });
  assert.equal((await call('POST', '/api/mod/support/reply', { id: x.id, t: 'Tente agora' }, dona)).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'luna@ex.com');
  assert.ok(sent[0].html.includes('Tente agora') && sent[0].html.includes('&lt;b&gt;entrar') && !sent[0].html.includes('<b>entrar'));
  assert.equal((await list(dona)).length, 0);
});

test('suporte: encerrar sem responder, apagar, limite e limpeza de 90 dias', async () => {
  const dona = await signup('dona'), bia = await signup('bia'), db = getDb(), st = [];
  for (let i = 0; i < 6; i++) st.push((await call('POST', '/api/support', { c: 'outro', t: 'Mensagem número ' + i }, bia)).status);
  assert.deepEqual(st, [201, 201, 201, 201, 201, 429]);
  const L = await list(dona);
  assert.equal((await call('POST', '/api/mod/support/close', { id: L[0].id }, dona)).status, 200);
  assert.equal((await call('POST', '/api/mod/support/close', { id: L[0].id }, dona)).status, 409);
  assert.equal((await call('DELETE', '/api/mod/support?id=' + L[1].id, null, dona)).status, 204);
  assert.equal((await list(dona)).length, 3);

  const uid = (await db.userByHandle('bia')).id;
  await db.addSup(uid, '', 'outro', 'mensagem antiga', Date.now() - 91 * 864e5);
  assert.equal((await list(dona)).length, 3);
  assert.equal((await db.sups(true, 0)).length, 4);
  await purgeSups();
  assert.equal((await db.sups(true, 0)).length, 3);
  // excluir a conta leva as mensagens junto
  await call('POST', '/api/account/delete', { confirm: 'bia', password: '12345678' }, bia);
  assert.equal((await db.sups(true, 0)).length, 0);
});
