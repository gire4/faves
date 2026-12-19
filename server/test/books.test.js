import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBooks, isComic } from '../books.js';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
const DOCS = [
  { key: '/works/OL1W', title: 'Watchmen', first_publish_year: 1986, cover_i: 99, author_name: ['Alan Moore', 'Dave Gibbons'], subject: ['Graphic novels', 'Superheroes', 'Comic books, strips, etc.'], ratings_average: 4.45, ratings_count: 244 },
  { key: '/works/OL2W', title: 'Hamlet', first_publish_year: 1603, cover_i: 5, author_name: ['William Shakespeare'], subject: ['Drama', 'Tragedy', 'Classic Literature', 'Kings', 'Denmark', 'Revenge', 'Princes', 'Ghosts', 'Fathers', 'Mothers', 'Plays', 'Murder', 'Comic books, strips, etc.'] },
  { key: '/works/OL3W', title: 'Berserk', first_publish_year: 1990, author_name: ['Kentaro Miura'], subject: ['Manga', 'Comic books, strips, etc.', 'Fantasy'] },
];

test('Open Library: separa livros de quadrinhos e converte para o formato do site', async () => {
  const calls = [];
  const fetchFn = async u => { calls.push(String(u)); return json({ numFound: 200, docs: DOCS }); };
  const b = makeBooks({ fetchFn, olBase: 'http://ol' });
  const hq = await b.list({ kind: 'hq', q: 'watch:men"', genre: 'Super-heróis', year: '1980s', per: 10 });
  assert.equal(hq.more, true);
  assert.deepEqual(hq.results, [{ t: 'Watchmen', y: 1986, g: ['Super-heróis'], p: 'https://covers.openlibrary.org/b/id/99-L.jpg', d: '', c: ['Alan Moore', 'Dave Gibbons'], h: 'olh:OL1W', va: 8.9, vc: 244, r: '1986-01-01', o: '', ts: '' }]);
  const q = new URL(calls[0]).searchParams.get('q');
  assert.ok(q.startsWith('(watch men)') && q.includes('subject:"Comic books, strips, etc."') && q.includes('-subject:manga') && q.includes('subject:"superheroes"') && q.includes('first_publish_year:[1980 TO 1989]'), q);
  const lv = await b.list({ kind: 'livro', sort: 'top' });
  assert.deepEqual(lv.results.map(x => x.h), ['ol:OL2W']);
  const u = new URL(calls[1]);
  assert.equal(u.searchParams.get('sort'), 'rating');
  assert.ok(u.searchParams.get('q').includes('ratings_count:[50 TO *]'));
  assert.equal(isComic(DOCS[1].subject), false);
});

test('Open Library: detalhes seguem o redirecionamento e buscam os autores', async () => {
  const fetchFn = async u => {
    const p = new URL(String(u)).pathname;
    if (p === '/works/OL9W.json') return json({ type: { key: '/type/redirect' }, location: '/works/OL8W' });
    if (p === '/works/OL8W.json') return json({ title: 'Dune', first_publish_date: '1965', covers: [-1, 42], description: { value: 'Arrakis.' }, subjects: ['Science fiction'], authors: [{ author: { key: '/authors/OL7A' } }] });
    if (p === '/authors/OL7A.json') return json({ name: 'Frank Herbert' });
    return json({}, 404);
  };
  const b = makeBooks({ fetchFn, olBase: 'http://ol' });
  const it = await b.item('ol:OL9W');
  assert.equal(it.t, 'Dune'); assert.equal(it.y, 1965); assert.equal(it.p, 'https://covers.openlibrary.org/b/id/42-L.jpg');
  assert.equal(it.d, 'Arrakis.'); assert.deepEqual(it.c, ['Frank Herbert']); assert.deepEqual(it.g, ['Ficção científica']);
  assert.equal(await b.item('ol:OL404W'), null);
  assert.equal(await b.item('bad'), null);
});
