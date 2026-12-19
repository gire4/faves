import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.ALLOWED_ORIGINS = 'https://exemplo.github.io';
process.env.MOD_OWNER = '@Dona.Site';
const { server, ready, getDb } = await import('../server.js');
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
// o cadastro tem limite por IP: cada conta é criada uma vez só e reaproveitada
const TOK = {};
const signup = async u => TOK[u] || (TOK[u] = (await call('POST', '/api/signup', { username: u, email: u + '@ex.com', password: '12345678' })).body.token);
const SUB = { c: 'livro', t: 'Livro Raro', y: '1987', b: 'Autora X', d: 'Uma descrição com mais de vinte caracteres.', l: 'https://ex.com/livro' };

test('equipe: só o dono adiciona, com confirmação do @, e controla as permissões', async () => {
  const dona = await signup('dona.site'), mod = await signup('mari.mod'), outra = await signup('outra');
  assert.deepEqual((await call('GET', '/api/me', null, dona)).body.mod, { owner: true, perms: ['review', 'catalog', 'comments'] });
  assert.equal((await call('GET', '/api/me', null, mod)).body.mod, null);
  assert.equal((await call('GET', '/api/mod/team', null, outra)).status, 403);

  const pv = await call('GET', '/api/mod/user?u=@Mari.Mod', null, dona);
  assert.equal(pv.status, 200);
  assert.equal(pv.body.user.username, 'mari.mod');
  assert.equal((await call('GET', '/api/mod/user?u=ninguem', null, dona)).status, 404);

  // @ de confirmação errado: ninguém vira moderador
  const bad = await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: 'mari.mo', perms: ['review'], add: 1 }, dona);
  assert.equal(bad.status, 400);
  assert.equal((await call('GET', '/api/me', null, mod)).body.mod, null);
  assert.equal((await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: 'mari.mod', perms: [], add: 1 }, dona)).status, 400);
  // um moderador não consegue adicionar outro
  assert.equal((await call('POST', '/api/mod/team', { username: 'outra', confirm: 'outra', perms: ['review'] }, mod)).status, 403);

  const ok = await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: '@MARI.MOD', perms: ['review', 'hackear'], add: 1 }, dona);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.user.perms, ['review']);
  assert.equal((await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: 'mari.mod', perms: ['review'], add: 1 }, dona)).status, 409);
  assert.deepEqual((await call('GET', '/api/me', null, mod)).body.mod, { owner: false, perms: ['review'] });
  assert.equal((await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: 'mari.mod', perms: ['review'] }, mod)).status, 403);

  // editar permissões e remover
  await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: 'mari.mod', perms: ['review', 'comments'] }, dona);
  const team = (await call('GET', '/api/mod/team', null, dona)).body.team;
  assert.deepEqual(team.map(m => [m.username, m.perms]), [['mari.mod', ['review', 'comments']]]);
  assert.equal((await call('DELETE', '/api/mod/team?u=mari.mod', null, dona)).status, 204);
  assert.equal((await call('GET', '/api/me', null, mod)).body.mod, null);
});

test('envios: chegam à moderação, respeitam as permissões e o aprovado entra no catálogo', async () => {
  const dona = await signup('dona.site'), rev = await signup('mari.mod'), cat = await signup('cat.mod'), autor = await signup('outra');
  await call('POST', '/api/mod/team', { username: 'mari.mod', confirm: 'mari.mod', perms: ['review'], add: 1 }, dona);
  await call('POST', '/api/mod/team', { username: 'cat.mod', confirm: 'cat.mod', perms: ['catalog'], add: 1 }, dona);

  assert.equal((await call('POST', '/api/submissions', SUB)).status, 401);
  assert.equal((await call('POST', '/api/submissions', { ...SUB, d: 'curta' }, autor)).status, 400);
  assert.equal((await call('POST', '/api/submissions', { ...SUB, l: 'javascript:alert(1)' }, autor)).status, 400);
  const s1 = (await call('POST', '/api/submissions', SUB, autor)).body.submission;
  const s2 = (await call('POST', '/api/submissions', { ...SUB, t: 'Spam' }, autor)).body.submission;
  assert.equal(s1.status, 'pending');
  assert.equal((await call('GET', '/api/submissions/mine', null, autor)).body.submissions.length, 2);

  assert.equal((await call('GET', '/api/mod/submissions', null, cat)).status, 403);
  const pend = (await call('GET', '/api/mod/submissions', null, rev)).body.submissions;
  assert.equal(pend.length, 2);
  assert.equal(pend.find(x => x.id === s1.id).u, 'outra');

  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s2.id, action: 'reject' }, rev)).status, 400);
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s2.id, action: 'reject', reason: 'Não é uma obra.' }, rev)).status, 200);
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s1.id, action: 'approve' }, cat)).status, 403);
  const ap = await call('POST', '/api/mod/submissions/decide', { id: s1.id, action: 'approve', edit: { ...SUB, t: 'Livro Raro (ed. revista)' } }, rev);
  assert.equal(ap.status, 200);
  assert.equal(ap.body.submission.rev, 'mari.mod');
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s1.id, action: 'reject', reason: 'x' }, rev)).status, 409);

  const mine = (await call('GET', '/api/submissions/mine', null, autor)).body.submissions;
  assert.deepEqual(mine.map(x => [x.t, x.status]).sort(), [['Livro Raro (ed. revista)', 'approved'], ['Spam', 'rejected']]);
  assert.equal(mine.find(x => x.t === 'Spam').reason, 'Não é uma obra.');
  assert.equal(mine[0].u, undefined);

  const catalog = (await call('GET', '/api/catalog')).body.items;
  assert.deepEqual(catalog.map(x => x.t), ['Livro Raro (ed. revista)']);

  // catálogo: só quem tem a permissão edita e remove
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s1.id, action: 'remove', reason: 'Duplicado' }, rev)).status, 403);
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s1.id, action: 'remove', reason: 'Duplicado' }, cat)).status, 200);
  assert.deepEqual((await call('GET', '/api/catalog')).body.items, []);
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s1.id, action: 'restore' }, cat)).status, 200);
  assert.equal((await call('GET', '/api/catalog')).body.items.length, 1);
});

test('comentários: moderador com a permissão apaga qualquer comentário', async () => {
  const dona = await signup('dona.site'), cm = await signup('cat.mod'), sem = await signup('mari.mod'), a = await signup('outra'), c = await signup('chato');
  await call('POST', '/api/mod/team', { username: 'cat.mod', confirm: 'cat.mod', perms: ['comments'] }, dona);
  const k = 'me' + Date.UTC(2026, 11, 1);
  await call('PUT', '/api/state', { data: { lib: { x: { s: 'done', r: 4 } }, rev: { x: [{ u: 'me', t: 'Gostei muito.', r: 4, k }] } } }, a);
  const id = (await call('POST', '/api/comments', { u: 'outra', k, t: 'comentário ofensivo' }, c)).body.comment.id;
  assert.equal((await call('GET', '/api/mod/comments', null, sem)).status, 403);
  const list = (await call('GET', '/api/mod/comments', null, cm)).body.comments;
  assert.equal(list[0].u, 'chato');
  assert.equal((await call('DELETE', '/api/comments?id=' + id, null, sem)).status, 403);
  assert.equal((await call('DELETE', '/api/comments?id=' + id, null, cm)).status, 204);
  assert.equal((await call('GET', '/api/mod/comments', null, cm)).body.comments.length, 0);
});
