import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { server, ready, getDb, _testMail } = await import('../server.js');
const { makeMailer, parseFrom } = await import('../mail.js');
await ready;

let base;
const sent = [];
// o e-mail de recuperação sai depois da resposta: espera chegar o próximo
const waitMail = async n => { for (let i = 0; i < 100 && sent.length < n; i++) await new Promise(r => setTimeout(r, 20)); };
before(() => new Promise(r => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { await new Promise(r => server.close(r)); await getDb().close(); });
const call = async (method, path, body, token) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const fakeMail = () => { _testMail({ on: true, src: 'fake', send: async m => { sent.push(m); } }); };
const linkOf = (m, kind) => { const x = new RegExp(`#${kind}-([0-9a-f]{64})`).exec(m.text); return x && x[1]; };

test('remetente e envio pela Brevo e pela Resend', async () => {
  assert.deepEqual(parseFrom('Faves <Oi@Ex.com>'), { name: 'Faves', email: 'oi@ex.com' });
  assert.deepEqual(parseFrom('oi@ex.com'), { name: 'Faves', email: 'oi@ex.com' });
  assert.equal(parseFrom('sem email'), null);
  assert.equal(makeMailer({ brevoKey: 'k' }).on, false); // sem MAIL_FROM não liga
  assert.equal(makeMailer({}).on, false);
  const calls = [];
  const fetchFn = async (url, o) => { calls.push({ url, o }); return { ok: true, text: async () => '' }; };
  const b = makeMailer({ brevoKey: 'kb', from: 'Faves <oi@ex.com>', fetchFn, brevoBase: 'https://b' });
  assert.equal(b.src, 'brevo');
  await b.send({ to: 'x@y.com', subject: 'S', html: '<b>h</b>', text: 't' });
  assert.equal(calls[0].url, 'https://b/v3/smtp/email');
  assert.equal(calls[0].o.headers['api-key'], 'kb');
  assert.deepEqual(JSON.parse(calls[0].o.body).to, [{ email: 'x@y.com' }]);
  const rs = makeMailer({ resendKey: 'kr', from: 'oi@ex.com', fetchFn, resendBase: 'https://r' });
  assert.equal(rs.src, 'resend');
  await rs.send({ to: 'x@y.com', subject: 'S', html: 'h', text: 't' });
  assert.equal(calls[1].url, 'https://r/emails');
  assert.equal(calls[1].o.headers.Authorization, 'Bearer kr');
  const bad = makeMailer({ brevoKey: 'kb', from: 'oi@ex.com', fetchFn: async () => ({ ok: false, status: 401, text: async () => 'unauthorized' }) });
  await assert.rejects(bad.send({ to: 'x@y.com', subject: 'S', html: 'h', text: 't' }), /401/);
});

test('sem e-mail configurado: recuperação avisa e config diz mail:false', async () => {
  _testMail({ on: false, src: null, send: async () => { throw new Error('off'); } });
  assert.equal((await call('GET', '/api/config')).body.mail, false);
  assert.equal((await call('POST', '/api/password/forgot', { login: 'ninguem', site: base + '/' })).status, 503);
});

test('esqueci a senha: link por e-mail troca a senha uma vez só e tira todos os aparelhos', async () => {
  fakeMail();
  assert.equal((await call('GET', '/api/config')).body.mail, true);
  const s = (await call('POST', '/api/signup', { username: 'rec.bia', email: 'bia@ex.com', password: 'antiga123' })).body;
  assert.equal(s.user.emailVerified, false);
  // conta que não existe: mesma resposta, nenhum e-mail
  const n0 = sent.length;
  assert.deepEqual((await call('POST', '/api/password/forgot', { login: 'nao.existe', site: base + '/faves/' })).body, { ok: true });
  assert.equal(sent.length, n0);
  // site de outro domínio não vira link
  assert.equal((await call('POST', '/api/password/forgot', { login: 'rec.bia', site: 'https://malicioso.example/' })).status, 400);
  assert.deepEqual((await call('POST', '/api/password/forgot', { login: '@rec.bia', site: base + '/faves/' })).body, { ok: true });
  await waitMail(n0 + 1);
  const m = sent.at(-1);
  assert.equal(m.to, 'bia@ex.com');
  assert.match(m.text, new RegExp(`^[\\s\\S]*${base.replace(/[.]/g, '\\.')}/faves/#redefinir-[0-9a-f]{64}`));
  const t = linkOf(m, 'redefinir');
  assert.equal((await call('POST', '/api/password/reset', { token: t, password: 'curta' })).status, 400);
  assert.equal((await call('POST', '/api/password/reset', { token: 'f'.repeat(64), password: 'novasenha1' })).status, 400);
  const r = await call('POST', '/api/password/reset', { token: t, password: 'novasenha1' });
  assert.deepEqual(r.body, { ok: true, username: 'rec.bia' });
  assert.equal((await call('POST', '/api/password/reset', { token: t, password: 'outrasenha' })).status, 400); // uso único
  assert.equal((await call('GET', '/api/me', null, s.token)).status, 401);                                   // saiu de tudo
  assert.equal((await call('POST', '/api/login', { login: 'rec.bia', password: 'antiga123' })).status, 401);
  const li = await call('POST', '/api/login', { login: 'bia@ex.com', password: 'novasenha1' });
  assert.equal(li.status, 200);
  assert.equal(li.body.user.emailVerified, true); // abrir o link prova que o e-mail é dela
});

test('pedido novo invalida o link anterior; troca de e-mail invalida o link', async () => {
  fakeMail();
  const s = (await call('POST', '/api/signup', { username: 'rec.caio', email: 'caio@ex.com', password: '12345678' })).body;
  const n0 = sent.length;
  await call('POST', '/api/password/forgot', { login: 'caio@ex.com', site: base + '/' });
  await waitMail(n0 + 1);
  const t1 = linkOf(sent.at(-1), 'redefinir');
  await call('POST', '/api/password/forgot', { login: 'rec.caio', site: base + '/' });
  await waitMail(n0 + 2);
  const t2 = linkOf(sent.at(-1), 'redefinir');
  assert.equal((await call('POST', '/api/password/reset', { token: t1, password: 'abcdefgh' })).status, 400);
  await call('PUT', '/api/email', { email: 'caio2@ex.com', password: '12345678' }, s.token);
  assert.equal((await call('POST', '/api/password/reset', { token: t2, password: 'abcdefgh' })).status, 400);
  // muitos pedidos seguidos para a mesma conta são barrados
  await call('POST', '/api/password/forgot', { login: 'limite.x', site: base + '/' });
  await call('POST', '/api/password/forgot', { login: 'limite.x', site: base + '/' });
  await call('POST', '/api/password/forgot', { login: 'limite.x', site: base + '/' });
  assert.equal((await call('POST', '/api/password/forgot', { login: 'limite.x', site: base + '/' })).status, 429);
});

test('verificação do e-mail: enviar, confirmar e trocar o e-mail volta a não verificado', async () => {
  fakeMail();
  const s = (await call('POST', '/api/signup', { username: 'ver.duda', email: 'duda@ex.com', password: '12345678' })).body;
  assert.equal((await call('POST', '/api/email/verify/send', { site: base + '/' })).status, 401);
  const r = await call('POST', '/api/email/verify/send', { site: base + '/faves/' }, s.token);
  assert.deepEqual(r.body, { ok: true, email: 'duda@ex.com' });
  const m = sent.at(-1);
  assert.equal(m.to, 'duda@ex.com');
  assert.match(m.subject, /Confirme/);
  const t = linkOf(m, 'verificar');
  assert.equal((await call('POST', '/api/email/verify', { token: 'abc' })).status, 400);
  const v = await call('POST', '/api/email/verify', { token: t }); // funciona sem estar logado (link aberto no celular)
  assert.deepEqual(v.body, { ok: true, username: 'ver.duda', email: 'duda@ex.com' });
  assert.equal((await call('POST', '/api/email/verify', { token: t })).status, 400);
  assert.equal((await call('GET', '/api/me', null, s.token)).body.user.emailVerified, true);
  assert.equal((await call('POST', '/api/email/verify/send', { site: base + '/' }, s.token)).status, 400); // já verificado
  const e = await call('PUT', '/api/email', { email: 'duda.nova@ex.com', password: '12345678' }, s.token);
  assert.equal(e.body.user.emailVerified, false);
  assert.equal((await call('GET', '/api/export', null, s.token)).body.conta.emailVerificado, false);
});

test('falha no envio não revela que a conta existe nem quebra a conta', async () => {
  _testMail({ on: true, src: 'fake', send: async () => { throw new Error('Brevo 401'); } });
  await call('POST', '/api/signup', { username: 'rec.eva', email: 'eva@ex.com', password: '12345678' });
  const r = await call('POST', '/api/password/forgot', { login: 'rec.eva', site: base + '/' });
  assert.equal(r.status, 200); // igual à resposta de uma conta que não existe
  assert.equal((await call('POST', '/api/login', { login: 'rec.eva', password: '12345678' })).status, 200);
});
