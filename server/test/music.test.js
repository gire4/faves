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
  assert.equal(s.length, 2);
  assert.equal(s[0].searchParams.get('q'), 'triste bahia genre:"mpb" year:1970-1979');
  assert.deepEqual([s[0].searchParams.get('offset'), s[1].searchParams.get('offset'), s[0].searchParams.get('limit')], ['0', '10', '10']);
  assert.deepEqual(r.results[0], { t: 'Triste Bahia', y: 1972, g: [], p: 'https://i.scdn.co/big', d: '', c: ['Caetano Veloso'], h: 'sp:t:' + ID, va: 0, vc: 40, r: '1972-01-01', o: '', ts: 'Transa · 9:44', kind: 'track', al: { t: 'Transa', h: 'sp:a:' + AL } });
  const a = await m.item('sp:a:' + AL);
  assert.equal(a.label, 'Philips'); assert.equal(a.ts, 'Álbum · 7 faixas'); assert.deepEqual(a.player, { t: 'album', id: AL });
  assert.equal(a.tracks[0].no, 3); assert.equal(a.tracks[0].dur, '9:44'); assert.equal(a.tracks[0].p, 'https://i.scdn.co/big');
  assert.equal(await m.item('sp:t:curto'), null);
  calls.length = 0;
  await m.list({ type: 'album', genre: 'Sertanejo', per: 10 });
  assert.equal(calls.find(c => c.pathname === '/v1/search').searchParams.get('q'), 'sertanejo');
});

test('iTunes: sem chave, paradas quando não há busca, faixas do álbum com prévia', async () => {
  const fetchFn = async u => {
    const url = new URL(String(u));
    if (url.pathname.includes('/most-played/')) return json({ feed: { results: [{ id: '11', name: 'Hit', artistName: 'Ana & Bia', releaseDate: '2026-11-01', artworkUrl100: 'https://x/100x100bb.jpg', genres: [{ name: 'Pop' }] }] } });
    if (url.pathname === '/search') return json({ results: [{ trackId: 1, trackName: 'Velha', collectionId: 9, collectionName: 'Disco - Single', artistName: 'Zé', releaseDate: '1985-02-02T00:00:00Z', trackTimeMillis: 61000, primaryGenreName: 'Rock', artworkUrl100: 'https://x/100x100bb.jpg' }, { trackId: 2, trackName: 'Nova', releaseDate: '2020-01-01T00:00:00Z', primaryGenreName: 'Rock' }] });
    if (url.pathname === '/lookup') return json({ results: [{ wrapperType: 'collection', collectionId: 9, collectionName: 'Disco', artistName: 'Zé', trackCount: 2, releaseDate: '1985-02-02T00:00:00Z', copyright: '℗ 1985 Selo X', artworkUrl100: 'https://x/100x100bb.jpg' }, { wrapperType: 'track', trackId: 2, trackNumber: 2, trackName: 'B', previewUrl: 'https://p/2.m4a' }, { wrapperType: 'track', trackId: 1, trackNumber: 1, trackName: 'A', previewUrl: 'https://p/1.m4a', trackExplicitness: 'explicit' }] });
    return json({}, 404);
  };
  const m = makeMusic({ fetchFn, itBase: 'http://it', rssBase: 'http://rss' });
  assert.equal(m.src, 'itunes');
  const top = await m.list({});
  assert.deepEqual([top.results[0].h, top.results[0].c, top.results[0].p, top.results[0].g], ['it:t:11', ['Ana', 'Bia'], 'https://x/600x600bb.jpg', ['Pop']]);
  const r = await m.list({ q: 'velha', year: '1980s' });
  assert.deepEqual(r.results.map(x => [x.h, x.ts, x.al.t]), [['it:t:1', 'Disco · 1:01', 'Disco']]);
  const a = await m.item('it:a:9');
  assert.deepEqual(a.tracks.map(t => [t.no, t.t, t.preview, t.ex]), [[1, 'A', 'https://p/1.m4a', true], [2, 'B', 'https://p/2.m4a', false]]);
  assert.equal(a.label, 'Selo X');
  assert.equal(await m.item('sp:t:' + ID), null);
});
