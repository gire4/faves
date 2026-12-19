import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGames } from '../games.js';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });

test('IGDB: pede o token da Twitch, busca, filtra e converte para o formato do site', async () => {
  const calls = [];
  let tokens = 0;
  const fetchFn = async (u, o = {}) => {
    const url = String(u);
    calls.push({ url, body: o.body, headers: o.headers });
    if (url.includes('/oauth2/token')) { tokens++; return json({ access_token: 'tk' + tokens, expires_in: 5000000 }); }
    if (url.endsWith('/games')) {
      if (o.headers.Authorization === 'Bearer tk1' && o.body.includes('where id = 9')) return json({ message: 'expired' }, 401);
      return json([{ id: 7346, name: 'The Legend of Zelda: Breath of the Wild', first_release_date: 1488499200, genres: [31, 12], themes: [1, 38], cover: { image_id: 'co3p2d' }, summary: 'Link acorda.', total_rating: 93.46, total_rating_count: 2100, involved_companies: [{ developer: true, company: { name: 'Nintendo EPD' } }, { developer: false, company: { name: 'Nintendo' } }], platforms: [{ abbreviation: 'Switch' }, { abbreviation: 'WiiU' }] }]);
    }
    return json({}, 404);
  };
  const g = makeGames({ igdbId: 'id', igdbSecret: 'sec', rawgKey: 'rk', fetchFn, igdbBase: 'http://igdb', twitchBase: 'http://tw' });
  assert.equal(g.on, true);
  assert.equal(g.src, 'igdb');
  const r = await g.list({ q: 'zel"da', genre: 'RPG', year: '2010s', page: 2, per: 1 });
  assert.equal(r.more, true);
  assert.deepEqual(r.results[0], { t: 'The Legend of Zelda: Breath of the Wild', y: 2017, g: ['Ação', 'Aventura', 'RPG'], p: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co3p2d.jpg', d: 'Link acorda.', c: ['Nintendo EPD'], h: 'igdb:7346', va: 9.3, vc: 2100, r: '2017-03-03', o: '', ts: 'Switch · WiiU' });
  const q = calls.find(c => c.url.endsWith('/games'));
  assert.equal(q.headers['Client-ID'], 'id');
  assert.ok(q.body.startsWith('search "zel da"; fields '));
  assert.ok(q.body.includes('genres = (12)') && q.body.includes(`first_release_date >= ${Date.UTC(2010, 0, 1) / 1000}`) && q.body.includes(`first_release_date < ${Date.UTC(2020, 0, 1) / 1000}`));
  assert.ok(q.body.includes('limit 1; offset 1;') && !q.body.includes('sort '));
  /* em cache: a mesma busca não chama de novo */
  const n = calls.length; await g.list({ q: 'zel"da', genre: 'RPG', year: '2010s', page: 2, per: 1 }); assert.equal(calls.length, n);
  /* token vencido: renova uma vez e repete */
  const it = await g.item('igdb:9');
  assert.equal(it.h, 'igdb:7346');
  assert.equal(tokens, 2);
  const t = await g.list({ sort: 'trend' });
  assert.ok(calls.at(-1).body.includes('sort hypes desc;'));
  assert.equal(t.results.length, 1);
});

test('RAWG: usada quando a IGDB não está configurada', async () => {
  const urls = [];
  const fetchFn = async u => {
    const url = new URL(String(u)); urls.push(url);
    if (url.pathname.endsWith('/games/3498')) return json({ id: 3498, name: 'Grand Theft Auto V', released: '2013-09-17', genres: [{ name: 'Action' }], background_image: 'https://media.rawg.io/media/games/456/abc.jpg', description_raw: 'Los Santos.', developers: [{ name: 'Rockstar North' }], rating: 4.47, ratings_count: 6800, platforms: [{ platform: { name: 'PC' } }] });
    return json({ next: 'x', results: [{ id: 3498, name: 'Grand Theft Auto V', released: '2013-09-17', genres: [{ name: 'Action' }, { name: 'Shooter' }], background_image: 'https://media.rawg.io/media/games/456/abc.jpg', rating: 4.47, ratings_count: 6800 }] });
  };
  const g = makeGames({ rawgKey: 'rk', fetchFn, rawgBase: 'http://rawg/api' });
  assert.equal(g.src, 'rawg');
  const r = await g.list({ genre: 'Terror', year: '2013', sort: 'top' });
  assert.equal(r.more, true);
  assert.deepEqual(r.results[0].g, ['Ação', 'Tiro']);
  assert.equal(r.results[0].p, 'https://media.rawg.io/media/resize/420/-/games/456/abc.jpg');
  assert.equal(r.results[0].va, 8.9);
  const p = urls[0].searchParams;
  assert.equal(p.get('key'), 'rk'); assert.equal(p.get('tags'), 'horror'); assert.equal(p.get('dates'), '2013-01-01,2013-12-31'); assert.equal(p.get('ordering'), '-metacritic');
  const it = await g.item('rawg:3498');
  assert.deepEqual([it.c, it.ts, it.d], [['Rockstar North'], 'PC', 'Los Santos.']);
  assert.equal(await g.item('igdb:1'), null);
  assert.equal(await g.item('lixo'), null);
});

test('sem chaves: jogos desligados', () => {
  const g = makeGames({});
  assert.equal(g.on, false);
  assert.equal(g.src, null);
});
