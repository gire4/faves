import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPt } from '../pt.js';

// AniList, TMDB e Gemini falsos no mesmo servidor
const seen = []; let gemini = 200, recita = 0;
const fake = http.createServer((req, res) => {
  let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
    const u = new URL(req.url, 'http://x'), ok = (b, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    seen.push({ p: u.pathname, body, key: req.headers['x-goog-api-key'] });
    if (u.pathname === '/anilist') {
      const id = JSON.parse(body).variables.id;
      return ok({ data: { Media: { title: { english: id === 1 ? 'Spirited Away' : 'Obscure Show', native: id === 1 ? '千と千尋の神隠し' : 'なし' }, startDate: { year: 2001 }, format: id === 1 ? 'MOVIE' : 'TV', description: 'The girl is lost in a world of spirits.<br>And she must work for the witch.' } } });
    }
    if (u.pathname === '/tmdb/search/movie') return ok({ results: [
      { title: 'Outro', original_title: '千と千尋の神隠し', release_date: '2023-01-01', genre_ids: [18], overview: 'Peça.' },
      { title: 'A Viagem de Chihiro', original_title: '千と千尋の神隠し', release_date: '2001-07-20', genre_ids: [16], original_language: 'ja', vote_count: 9, overview: 'Chihiro e os seus pais estão de mudança para uma cidade diferente.' }] });
    if (u.pathname === '/tmdb/search/tv') return ok({ results: [] });
    if (u.pathname.includes(':generateContent') && recita > 0) { recita--; return ok({ candidates: [{ finishReason: 'RECITATION' }] }); }
    if (u.pathname.includes(':generateContent')) return ok({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'A menina está perdida em um mundo de espíritos e precisa trabalhar para a bruxa.' }] } }] }, gemini);
    ok({}, 404);
  });
});
await new Promise(r => fake.listen(0, r));
const F = `http://127.0.0.1:${fake.address().port}`;
Object.assign(process.env, { TMDB_BASE: F + '/tmdb', TMDB_TOKEN: 'x', ANILIST_BASE: F + '/anilist', GEMINI_API_KEY: 'chave', GEMINI_BASE: F + '/gem', DB_PATH: ':memory:' });
const { server, ready, getDb } = await import('../server.js');
await ready;
let base;
before(() => new Promise(r => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { await new Promise(r => server.close(r)); await new Promise(r => fake.close(r)); await getDb().close(); });
const get = async p => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('reconhece português', () => {
  assert.ok(isPt('Uma menina que não sabe para onde vai quando a sua família se muda.'));
  for (const s of ['The story of a girl who is lost in the city.', 'La historia de una niña que se pierde en la ciudad con su familia.', '']) assert.equal(isPt(s), false, s);
});

test('nomes de animes em português, na ordem pedida', async () => {
  const r = await fetch(base + '/api/anime/titles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ l: [{ n: 'なし', y: 2001 }, { n: '千と千尋の神隠し', y: 2001, m: 1 }] }) });
  assert.deepEqual(await r.json(), { t: [null, 'A Viagem de Chihiro'] });
  assert.deepEqual((await get('/api/anime/search?q=chihiro')).body, { n: ['千と千尋の神隠し'] });
});

test('sinopse: TMDB em português primeiro, depois tradução guardada no banco', async () => {
  const a = await get('/api/synopsis?h=ala:1');
  assert.equal(a.body.src, 'tmdb'); assert.match(a.body.d, /^Chihiro/);
  assert.equal(seen.filter(s => s.p.startsWith('/gem')).length, 0);
  const n = () => seen.filter(s => s.p.startsWith('/gem')).length;
  const b = await get('/api/synopsis?h=ala:2');
  assert.equal(b.body.src, 'traducao'); assert.match(b.body.d, /^A menina/);
  await get('/api/synopsis?h=ala:2');
  assert.equal(n(), 1);
  assert.equal(seen.find(s => s.p.startsWith('/gem')).key, 'chave');
  assert.equal((await get('/api/synopsis?h=evil')).status, 400);
  recita = 1; // resposta interrompida: tenta de novo com outras palavras
  assert.match((await get('/api/synopsis?h=alm:4')).body.d, /^A menina/);
  recita = 2;
  assert.deepEqual((await get('/api/synopsis?h=alm:5')).body, { d: '', src: '', why: 'RECITATION' });
  gemini = 429; // limite do plano grátis: sem tradução agora, sem erro e sem guardar vazio
  assert.deepEqual((await get('/api/synopsis?h=alm:3')).body, { d: '', src: '', why: 'limite' });
  assert.ok(!(await getDb().synopsis('alm:3')));
});
