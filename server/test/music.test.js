import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeMusic } from '../music.js';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
const ID = 'A'.repeat(22), AL = 'B'.repeat(22);
const ALB = { id: AL, name: 'Transa', album_type: 'album', release_date: '1972-01-01', total_tracks: 7, images: [{ url: 'https://i.scdn.co/small', width: 64 }, { url: 'https://i.scdn.co/big', width: 640 }], artists: [{ name: 'Caetano Veloso' }], label: 'Philips' };

test('Spotify: token, busca em blocos de 10, detalhes do álbum com faixas', async () => {
  const calls = []; let tokens = 0;
  const fetchFn = async (u, o = {}) => {
    const url = new URL(String(u)); calls.push(url);
    if (url.pathname === '/api/token') { tokens++; assert.ok(o.headers.Authorization.startsWith('Basic ')); return json({ access_token: 'tk', expires_in: 3600 }); }
    if (url.pathname === '/v1/search') return json({ tracks: { total: 500, items: [{ id: ID, name: 'Triste Bahia', duration_ms: 584000, popularity: 40, artists: [{ name: 'Caetano Veloso' }], album: ALB }] } });
    if (url.pathname === `/v1/albums/${AL}`) return json({ ...ALB, tracks: { items: [{ id: ID, name: 'Triste Bahia', track_number: 3, duration_ms: 584000, explicit: false, artists: [{ name: 'Caetano Veloso' }] }] } });
    return json({}, 404);
  };
  const m = makeMusic({ spotifyId: 'id', spotifySecret: 'sec', fetchFn, spBase: 'http://sp/v1', spAccounts: 'http://acc' });
  assert.equal(m.src, 'spotify');
  const r = await m.list({ q: 'triste: bahia', genre: 'MPB', year: '1970s', per: 20 });
  assert.equal(tokens, 1);
  const s = calls.filter(c => c.pathname === '/v1/search');
  assert.equal(s[0].searchParams.get('q'), 'triste bahia genre:"mpb" year:1970-1979');
  assert.deepEqual([s[0].searchParams.get('offset'), s[0].searchParams.get('limit')], ['0', '10']);
  assert.deepEqual(r.results[0], { t: 'Triste Bahia', y: 1972, g: [], p: 'https://i.scdn.co/big', d: '', c: ['Caetano Veloso'], h: 'sp:t:' + ID, va: 0, vc: 40, r: '1972-01-01', o: '', ts: 'Transa · 9:44', kind: 'track', al: { t: 'Transa', h: 'sp:a:' + AL } });
  const a = await m.item('sp:a:' + AL);
  assert.equal(a.label, 'Philips'); assert.equal(a.ts, 'Álbum · 7 faixas'); assert.deepEqual(a.player, { t: 'album', id: AL });
  assert.equal(a.tracks[0].no, 3); assert.equal(a.tracks[0].dur, '9:44'); assert.equal(a.tracks[0].p, 'https://i.scdn.co/big');
  assert.equal(await m.item('sp:t:curto'), null);
  calls.length = 0;
  await m.list({ type: 'album', genre: 'Sertanejo', per: 10 });
  assert.equal(calls.find(c => c.pathname === '/v1/search').searchParams.get('q'), 'sertanejo');
});

test('Spotify: blocos curtos (músicas indisponíveis no país) não encerram a lista', async () => {
  const offs = [];
  const fetchFn = async u => {
    const url = new URL(String(u));
    if (url.pathname === '/api/token') return json({ access_token: 'tk', expires_in: 3600 });
    const off = +url.searchParams.get('offset'), lim = +url.searchParams.get('limit'); offs.push(off);
    // só metade de cada bloco vem (as outras estão indisponíveis); depois da posição 100 acaba
    const items = off >= 100 ? [] : Array.from({ length: lim }, (_, i) => off + i).filter(n => n % 2 === 0).map(n => ({ id: 'x' + n, name: 'M' + n, artists: [], album: {} }));
    return json({ tracks: { total: 100, items } });
  };
  const m = makeMusic({ spotifyId: 'id', spotifySecret: 'sec', fetchFn, spBase: 'http://sp/v1', spAccounts: 'http://acc' });
  const r = await m.list({ per: 30 });
  assert.equal(r.results.length, 30);
  assert.equal(r.more, true);
  assert.deepEqual([...offs].sort((a, b) => a - b), [0, 10, 20, 30, 40, 50]);
  assert.equal(r.results[1].t, 'M2');
  const p2 = await m.list({ per: 30, page: 2 });
  assert.equal(p2.results[0].t, 'M60');
  assert.equal(p2.more, false);
  const q = await m.list({ q: 'x', per: 30 });
  assert.equal(q.results.length, 15);
});
