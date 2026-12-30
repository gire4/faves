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
  const u = new URL(calls.find(c => c.includes('sort=rating')));
  assert.equal(u.searchParams.get('sort'), 'rating');
  assert.ok(u.searchParams.get('q').includes('ratings_count:[50 TO *]'));
  assert.equal(isComic(DOCS[1].subject), false);
});

test('Open Library: detalhes seguem o redirecionamento e buscam os autores', async () => {
  const fetchFn = async u => {
    const p = new URL(String(u)).pathname;
    if (p === '/works/OL9W.json') return json({ type: { key: '/type/redirect' }, location: '/works/OL8W' });
    if (p === '/works/OL8W.json') return json({ key: '/works/OL8W', title: 'Dune', first_publish_date: '1965', covers: [-1, 42], description: { value: 'Arrakis.' }, subjects: ['Science fiction'], authors: [{ author: { key: '/authors/OL7A' } }] });
    if (p === '/works/OL8W/editions.json') return json({ entries: [
      { title: 'Dune (PT)', languages: [{ key: '/languages/por' }], isbn_13: ['978-989-1'] },
      { title: 'Duna', languages: [{ key: '/languages/por' }], isbn_13: ['9788576574941'], description: 'Em um planeta de areia, o jovem Paul e a sua família precisam lutar para que o deserto não seja tomado de quem vive nele, enquanto as casas nobres disputam a especiaria mais valiosa do universo.' },
      { title: 'Dune', languages: [{ key: '/languages/eng' }] }] });
    if (p === '/authors/OL7A.json') return json({ name: 'Frank Herbert' });
    return json({}, 404);
  };
  const b = makeBooks({ fetchFn, olBase: 'http://ol' });
  const it = await b.item('ol:OL9W');
  assert.equal(it.t, 'Duna'); assert.equal(it.o, 'Dune'); assert.equal(it.y, 1965); assert.equal(it.p, 'https://covers.openlibrary.org/b/id/42-L.jpg');
  assert.match(it.d, /^Em um planeta/); assert.deepEqual(it.c, ['Frank Herbert']); assert.deepEqual(it.g, ['Ficção científica']);
  assert.equal(await b.item('ol:OL404W'), null);
  assert.equal(await b.item('bad'), null);
});

const ed = (title, language = ['por']) => ({ docs: [{ title, language }] });
test('Open Library: título em português na busca, com o original guardado', async () => {
  const docs = [
    { key: '/works/OL28W', title: 'O Morro Dos Ventos Uivantes', author_name: ['Angel Vara'], ratings_count: 1 },
    { key: '/works/OL21W', title: 'Wuthering Heights', author_name: ['Emily Brontë'], ratings_count: 316, editions: ed('Morro dos Ventos Uivantes, O') },
    { key: '/works/OL22W', title: 'The Women', ratings_count: 5, editions: ed('Las Mujeres', ['spa']) },
  ];
  const calls = [];
  const b = makeBooks({ fetchFn: async u => { calls.push(new URL(String(u))); return json({ numFound: 3, docs }); }, olBase: 'http://ol' });
  const r = await b.list({ q: 'o morro dos ventos uivantes' });
  assert.deepEqual(r.results.map(x => [x.t, x.o, x.h]), [['O Morro dos Ventos Uivantes', 'Wuthering Heights', 'ol:OL21W'], ['O Morro Dos Ventos Uivantes', '', 'ol:OL28W'], ['The Women', '', 'ol:OL22W']]);
  assert.equal(calls[0].searchParams.get('lang'), 'pt');
});

test('Open Library: sem busca, prefere o título brasileiro, e continua funcionando se os títulos falharem', async () => {
  let cai = false;
  const fetchFn = async u => {
    const q = new URL(String(u)).searchParams.get('q');
    if (!q.startsWith('key:')) return json({ numFound: 1, docs: [{ key: '/works/OL5W', title: 'It Ends With Us' }] });
    if (cai) return json({}, 400);
    return json({ docs: [{ key: '/works/OL5W', title: 'It Ends With Us', editions: ed(q.includes('97885') ? 'É assim que acaba' : 'Isto Acaba Aqui') }] });
  };
  assert.deepEqual((await makeBooks({ fetchFn, olBase: 'http://ol' }).list({})).results.map(x => [x.t, x.o]), [['É assim que acaba', 'It Ends With Us']]);
  cai = true;
  assert.equal((await makeBooks({ fetchFn, olBase: 'http://ol' }).list({})).results[0].t, 'It Ends With Us');
});

test('Open Library: quadrinhos brasileiros sem assunto entram em quadrinhos, não em livros', async () => {
  const docs = [{ key: '/works/OL1W', title: 'Turma da Mônica', author_name: ['Mauricio de Sousa'] }, { key: '/works/OL2W', title: 'Batman e a Filosofia' }, { key: '/works/OL3W', title: 'Batman', subtitle: 'A piada mortal' }];
  const fetchFn = async u => json(new URL(String(u)).searchParams.get('q').includes('subject:') ? { numFound: 0, docs: [] } : { numFound: 3, docs });
  const b = makeBooks({ fetchFn, olBase: 'http://ol' });
  assert.deepEqual((await b.list({ kind: 'hq', q: 'x' })).results.map(x => x.t), ['Turma da Mônica', 'Batman: A piada mortal']);
  assert.deepEqual((await b.list({ kind: 'livro', q: 'x' })).results.map(x => x.t), ['Batman e a Filosofia']);
});

test('Open Library: a lista não espera a consulta lenta de títulos e não a repete', async () => {
  let br = 0;
  const fetchFn = async u => {
    const q = new URL(String(u)).searchParams.get('q');
    if (q.includes('isbn:')) { br++; await new Promise(ok => setTimeout(ok, 300)); return json({}, 503); }
    if (q.startsWith('key:')) return json({ docs: [{ key: '/works/OL5W', title: 'Dune', editions: ed('Duna') }] });
    return json({ numFound: 1, docs: [{ key: '/works/OL5W', title: 'Dune' }] });
  };
  const b = makeBooks({ fetchFn, olBase: 'http://ol', ptWait: 50 }), t0 = Date.now();
  const [r] = await Promise.all([b.list({}), b.list({})]);
  assert.ok(Date.now() - t0 < 250, 'esperou a consulta lenta');
  assert.equal(r.results[0].t, 'Duna');
  await new Promise(ok => setTimeout(ok, 400));
  await b.list({});
  assert.equal(br, 1);
});
