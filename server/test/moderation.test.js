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
  assert.deepEqual((await call('GET', '/api/me', null, dona)).body.mod, { owner: true, perms: ['review', 'catalog', 'comments', 'support'] });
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

test('triagem automática: regras de palavrões, spam, ameaças e dados pessoais', async () => {
  const { screen } = await import('../automod.js');
  assert.equal(screen('Filme incrível, amei o final! O vilão morre de um jeito idiota.').action, 'ok');
  assert.equal(screen('Assisti com minha cunhada, que curta ótimo').action, 'ok');
  assert.deepEqual(screen('que p0rr4 de filme').reasons, ['palavrão']);
  assert.equal(screen('que merdaaaa').action, 'review');
  assert.equal(screen('compre https://a.com https://b.com www.c.xyz').action, 'block');
  assert.equal(screen('olha https://a.com').action, 'review');
  assert.equal(screen('vai se matar').action, 'review');
  assert.equal(screen('me chama no 11 98765-4321').action, 'review');
  assert.equal(screen('you are a f4ggot').action, 'block');
});

test('triagem automática: resenha e comentário duvidosos esperam a moderação', async () => {
  const dona = await signup('dona.site'), autora = await signup('outra'), leitor = await signup('chato'), mod = await signup('cat.mod');
  await call('POST', '/api/mod/team', { username: 'cat.mod', confirm: 'cat.mod', perms: ['comments'] }, dona);
  const k1 = 'me' + Date.UTC(2026, 11, 2), k2 = 'me' + Date.UTC(2026, 11, 3);
  const save = await call('PUT', '/api/state', { data: { lib: { a: { s: 'done', r: 2 }, b: { s: 'done', r: 5 } }, rev: {
    a: [{ u: 'me', t: 'Que merda de filme, perdi meu tempo.', r: 2, k: k1 }], b: [{ u: 'me', t: 'Lindo do começo ao fim.', r: 5, k: k2 }] } } }, autora);
  assert.deepEqual(save.body.held, [{ k: k1, s: 'held' }]);
  const { _clearFeedCache } = await import('../server.js'); _clearFeedCache();
  const keys = (await call('GET', '/api/feed')).body.events.filter(e => e.u === 'outra').map(e => e.k);
  assert.ok(keys.includes(k2) && !keys.includes(k1));
  assert.equal((await call('GET', `/api/review?u=outra&k=${k1}`, null, leitor)).status, 404);
  assert.equal((await call('GET', `/api/review?u=outra&k=${k1}`, null, autora)).body.review.held, 'held');

  // comentário: palavrão fica esperando, spam é bloqueado, repetido também
  const c1 = await call('POST', '/api/comments', { u: 'outra', k: k2, t: 'Que porra de resenha boa' }, leitor);
  assert.equal(c1.status, 201); assert.equal(c1.body.held, true);
  assert.equal((await call('POST', '/api/comments', { u: 'outra', k: k2, t: 'veja https://a.com https://b.com https://c.com' }, leitor)).status, 400);
  assert.equal((await call('POST', '/api/comments', { u: 'outra', k: k2, t: 'Concordo demais!' }, leitor)).status, 201);
  assert.equal((await call('POST', '/api/comments', { u: 'outra', k: k2, t: 'concordo demais!' }, leitor)).status, 400);
  assert.equal((await call('GET', `/api/review?u=outra&k=${k2}`)).body.comments.length, 1);
  assert.equal((await call('GET', `/api/review?u=outra&k=${k2}`, null, leitor)).body.comments.length, 2);

  // fila da moderação
  assert.equal((await call('GET', '/api/mod/queue', null, leitor)).status, 403);
  const q = (await call('GET', '/api/mod/queue', null, mod)).body;
  assert.equal(q.comments.length, 1); assert.equal(q.comments[0].why, 'palavrão');
  assert.deepEqual(q.reviews.map(r => [r.ru, r.rk]), [['outra', k1]]);
  assert.equal((await call('GET', '/api/mod/overview', null, mod)).body.counts.held, 2);
  await call('POST', '/api/mod/queue', { type: 'comment', id: q.comments[0].id, action: 'approve' }, mod);
  await call('POST', '/api/mod/queue', { type: 'review', ru: 'outra', rk: k1, action: 'approve' }, mod);
  assert.equal((await call('GET', `/api/review?u=outra&k=${k2}`)).body.comments.length, 2);
  assert.equal((await call('GET', `/api/review?u=outra&k=${k1}`)).status, 200);
  // aprovada não volta para a fila enquanto o texto não mudar; texto novo duvidoso volta
  const again = await call('PUT', '/api/state', { data: { lib: {}, rev: { a: [{ u: 'me', t: 'Que merda de filme, perdi meu tempo.', r: 2, k: k1 }] } } }, autora);
  assert.deepEqual(again.body.held, []);
  const edit = await call('PUT', '/api/state', { data: { lib: {}, rev: { a: [{ u: 'me', t: 'Editei: que caralho de filme ruim.', r: 1, k: k1 }] } } }, autora);
  assert.deepEqual(edit.body.held, [{ k: k1, s: 'held' }]);
  await call('POST', '/api/mod/queue', { type: 'review', ru: 'outra', rk: k1, action: 'remove' }, mod);
  assert.equal((await call('GET', `/api/review?u=outra&k=${k1}`)).status, 404);
  assert.equal((await call('GET', '/api/mod/queue', null, mod)).body.reviews.length, 0);
});

test('capas na aprovação e notificações para quem enviou e para quem recebe comentário', async () => {
  const http = await import('node:http');
  const ol = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ docs: [{ title: 'Outro', first_publish_year: 1950, cover_i: 1 }, { title: 'Livro Capa', first_publish_year: 1990, cover_i: 77 }, { title: 'Sem capa' }] })); });
  await new Promise(r => ol.listen(0, r));
  process.env.OPENLIBRARY_BASE = `http://127.0.0.1:${ol.address().port}`;
  try {
    const dona = await signup('dona.site'), autora = await signup('outra'), leitor = await signup('chato');
    const s = (await call('POST', '/api/submissions', { ...SUB, t: 'Livro Capa', y: '1990' }, autora)).body.submission;
    assert.equal((await call('GET', '/api/mod/covers?id=' + s.id, null, leitor)).status, 403);
    const cv = (await call('GET', '/api/mod/covers?id=' + s.id, null, dona)).body;
    assert.equal(cv.src, 'Open Library');
    assert.deepEqual(cv.items.map(x => x.url), ['https://covers.openlibrary.org/b/id/77-L.jpg', 'https://covers.openlibrary.org/b/id/1-L.jpg']);
    assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s.id, action: 'approve', cover: 'javascript:alert(1)' }, dona)).status, 400);
    assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s.id, action: 'approve', cover: cv.items[0].url }, dona)).status, 200);
    assert.equal((await call('GET', '/api/catalog')).body.items.find(x => x.id === s.id).p, cv.items[0].url);

    const n = (await call('GET', '/api/notifications', null, autora)).body;
    assert.ok(n.unread >= 1);
    const sub = n.items.find(x => x.kind === 'sub' && x.data.id === s.id);
    assert.equal(sub.data.status, 'approved'); assert.equal(sub.read, false);
    assert.equal((await call('POST', '/api/notifications/read', { id: sub.id }, autora)).status, 200);
    assert.equal((await call('GET', '/api/notifications', null, autora)).body.items.find(x => x.id === sub.id).read, true);

    // comentário na resenha gera notificação para a dona da resenha
    const k = 'me' + Date.UTC(2026, 11, 5);
    await call('PUT', '/api/state', { data: { lib: { z: { s: 'done', r: 5 } }, rev: { z: [{ u: 'me', t: 'Muito bom mesmo.', r: 5, k }] } } }, autora);
    await call('POST', '/api/comments', { u: 'outra', k, t: 'Que resenha bonita!' }, leitor);
    const c = (await call('GET', '/api/notifications', null, autora)).body.items.find(x => x.kind === 'comment' && x.data.rk === k);
    assert.equal(c.data.u, 'chato'); assert.equal(c.data.x, 'Que resenha bonita!');
    await call('POST', '/api/notifications/read', {}, autora);
    assert.equal((await call('GET', '/api/notifications', null, autora)).body.unread, 0);
    assert.equal((await call('GET', '/api/notifications', null)).status, 401);
  } finally { ol.close(); }
});

test('aprovação feita sem querer pode ser desfeita e volta para a fila', async () => {
  const dona = await signup('dona.site'), autora = await signup('outra'), leitor = await signup('chato');
  const s = (await call('POST', '/api/submissions', { ...SUB, t: 'Aprovada sem querer' }, autora)).body.submission;
  await call('POST', '/api/mod/submissions/decide', { id: s.id, action: 'approve' }, dona);
  assert.ok((await call('GET', '/api/catalog')).body.items.some(x => x.id === s.id));
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s.id, action: 'unapprove' }, leitor)).status, 403);
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s.id, action: 'unapprove' }, dona)).status, 200);
  assert.ok(!(await call('GET', '/api/catalog')).body.items.some(x => x.id === s.id));
  assert.ok((await call('GET', '/api/mod/submissions', null, dona)).body.submissions.some(x => x.id === s.id));
  assert.equal((await call('POST', '/api/mod/submissions/decide', { id: s.id, action: 'unapprove' }, dona)).status, 409);
  const n = (await call('GET', '/api/notifications', null, autora)).body.items.find(x => x.kind === 'sub' && x.data.id === s.id);
  assert.equal(n.data.status, 'pending');
});
