// Livros e quadrinhos da Open Library (openlibrary.org): grátis e sem chave.
// O servidor consulta a API, guarda as respostas por um tempo e devolve o mesmo formato de obra
// usado por filmes, animes e jogos no site.

// gêneros mostrados no site (em português) -> assunto na Open Library, e palavras para reconhecer o gênero
export const GENEROS_LIVRO = {
  'Ficção': { s: 'fiction', k: ['fiction'] },
  'Fantasia': { s: 'fantasy', k: ['fantasy'] },
  'Ficção científica': { s: 'science fiction', k: ['science fiction'] },
  'Romance': { s: 'romance', k: ['romance', 'love stories'] },
  'Mistério': { s: 'mystery', k: ['mystery', 'detective'] },
  'Suspense': { s: 'thrillers', k: ['thriller', 'suspense'] },
  'Terror': { s: 'horror', k: ['horror'] },
  'Clássicos': { s: 'classic literature', k: ['classic literature', 'classics'] },
  'Jovem adulto': { s: 'young adult fiction', k: ['young adult'] },
  'Infantil': { s: 'juvenile fiction', k: ['juvenile', "children's"] },
  'Humor': { s: 'humor', k: ['humor', 'humour'] },
  'Poesia': { s: 'poetry', k: ['poetry'] },
  'Biografia': { s: 'biography', k: ['biography', 'memoir'] },
  'História': { s: 'history', k: ['history'] },
  'Filosofia': { s: 'philosophy', k: ['philosophy'] },
  'Autoajuda': { s: 'self-help', k: ['self-help'] },
  'Super-heróis': { s: 'superheroes', k: ['superhero'] },
};
// ordem em que os gêneros aparecem no cartão (do mais específico ao mais geral)
const GORD = ['Super-heróis', 'Ficção científica', 'Fantasia', 'Terror', 'Suspense', 'Mistério', 'Romance', 'Jovem adulto', 'Infantil', 'Humor', 'Poesia', 'Clássicos', 'Biografia', 'História', 'Filosofia', 'Autoajuda', 'Ficção'];

const COV = id => `https://covers.openlibrary.org/b/id/${id}-L.jpg`;
const F = 'key,title,first_publish_year,cover_i,author_name,subject,ratings_average,ratings_count';
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 3).replace(/\s\S*$/, '') + '…' : s; };
const uniq = a => [...new Set(a.filter(Boolean))];
// texto livre da pessoa: tira o que a busca da Open Library entende como comando
const clean = q => String(q || '').replace(/[:"'()[\]{}^~*?\\/+!&|<>=-]/g, ' ').replace(/\b(AND|OR|NOT|TO)\b/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const isComicSub = s => /comic|graphic novel|cartoons/i.test(s);

// A Open Library junta os assuntos de todas as edições de uma obra: "Hamlet" tem edições em quadrinhos.
// Uma obra conta como quadrinho quando esse assunto aparece entre os primeiros ou é boa parte deles.
export function isComic(subjects) {
  const s = subjects || [], pos = [];
  s.forEach((x, i) => { if (isComicSub(x)) pos.push(i); });
  if (!pos.length) return false;
  return pos[0] <= 5 || (pos.length / s.length >= 0.15 && pos[0] <= 12);
}
const isManga = subjects => (subjects || []).slice(0, 8).some(x => /manga|manhwa/i.test(x));

function genres(subjects) {
  const low = (subjects || []).slice(0, 40).map(x => String(x).toLowerCase());
  const g = GORD.filter(g => GENEROS_LIVRO[g].k.some(k => low.some(x => x.includes(k))));
  // "Ficção" só aparece quando nenhum gênero mais específico foi encontrado
  return (g.length > 1 ? g.filter(x => x !== 'Ficção') : g).slice(0, 3);
}

export function makeBooks({ fetchFn = fetch, olBase = 'https://openlibrary.org' } = {}) {
  const base = olBase.replace(/\/$/, '');
  const cache = new Map(), TTL = 30 * 60e3, MAX = 800;
  const cached = async (key, fn) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return hit.v;
    const v = await fn();
    if (cache.size >= MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { t: Date.now(), v });
    return v;
  };
  async function get(path) {
    return cached(path, async () => {
      let r, err;
      for (let i = 0; i < 3; i++) {
        try { r = await fetchFn(base + path, { headers: { Accept: 'application/json', 'User-Agent': 'Faves (catalogo de livros)' }, signal: AbortSignal.timeout(12000) }); err = null; }
        catch (e) { err = e; r = null; }
        if (r && r.status !== 429 && r.status < 500) break;
        await new Promise(ok => setTimeout(ok, 700 * (i + 1)));
      }
      if (!r) throw err || new Error('Open Library sem resposta');
      if (r.status === 404) return null;
      if (!r.ok) { const e = new Error('Open Library ' + r.status); e.books = r.status; throw e; }
      return r.json();
    });
  }
  const pre = kind => (kind === 'hq' ? 'olh:' : 'ol:');
  function obj(d, kind) {
    const y = d.first_publish_year || '';
    return {
      t: d.title || 'Sem título', y, g: genres(d.subject),
      p: d.cover_i ? COV(d.cover_i) : '', d: '', c: uniq(d.author_name || []).slice(0, 2),
      h: pre(kind) + String(d.key || '').replace('/works/', ''),
      va: d.ratings_average ? Math.round(d.ratings_average * 20) / 10 : 0, vc: d.ratings_count || 0,
      r: y ? `${y}-01-01` : '', o: '', ts: '',
    };
  }

  // kind: 'livro' ou 'hq'
  async function list({ kind = 'livro', q = '', genre = '', year = '', sort = 'pop', page = 1, per = 30 }) {
    const hq = kind === 'hq', w = [], text = clean(q);
    if (text) w.push(`(${text})`);
    if (hq) w.push('subject:"Comic books, strips, etc."', '-subject:manga');
    const gf = GENEROS_LIVRO[genre]; if (gf) w.push(`subject:"${gf.s}"`);
    const ym = String(year).match(/^(\d{4})(s?)$/);
    if (ym) { const a = +ym[1], b = ym[2] ? a + 9 : a; w.push(`first_publish_year:[${a} TO ${b}]`); }
    const yr = new Date().getUTCFullYear();
    let s = '';
    if (!text) {
      // sem busca: só obras que alguém já leu ou quer ler, em português ou inglês, para a lista não vir cheia de registros vazios
      if (!hq) w.push('language:(por OR eng)');
      // em alta: para livros, só lançamentos dos últimos anos (senão a lista vem cheia de clássicos antigos)
      if (sort === 'trend') { w.push(`readinglog_count:[${hq ? 20 : 50} TO *]`); if (!hq && !ym) w.push(`first_publish_year:[${yr - 7} TO ${yr}]`); s = 'trending'; }
      else if (sort === 'top') { w.push(`ratings_count:[${hq ? 10 : 50} TO *]`); s = 'rating'; }
      else if (sort === 'new') { w.push(`readinglog_count:[${hq ? 3 : 20} TO *]`, `first_publish_year:[* TO ${yr}]`); s = 'new'; }
      else if (sort === 'old') { w.push(`readinglog_count:[${hq ? 3 : 20} TO *]`); s = 'old'; }
      else { w.push('readinglog_count:[1 TO *]'); s = 'readinglog'; }
    } else if (sort !== 'pop' && sort !== 'trend') s = { top: 'rating', new: 'new', old: 'old' }[sort] || '';
    // pede uma página maior e tira o que não é do tipo pedido (livro x quadrinho x mangá)
    const want = Math.min(Math.max(per, 1), 40), lim = Math.min(want * 2, 80);
    const p = new URLSearchParams({ q: w.join(' '), fields: F, limit: String(lim), page: String(page) });
    if (s) p.set('sort', s);
    const j = await get('/search.json?' + p);
    const docs = (j && j.docs) || [];
    const ok = docs.filter(d => d.key && d.title && !isManga(d.subject) && !/light novel|\(manga\)/i.test(d.title) && (hq ? isComic(d.subject) : !isComic(d.subject)));
    return { more: page * lim < ((j && j.numFound) || 0), results: ok.slice(0, want).map(d => obj(d, kind)) };
  }

  async function item(id) {
    const m = String(id).match(/^(ol|olh):(OL\d{1,10}W)$/);
    if (!m) return null;
    const kind = m[1] === 'olh' ? 'hq' : 'livro';
    let w = await get(`/works/${m[2]}.json`);
    for (let i = 0; w && w.type && w.type.key === '/type/redirect' && w.location && i < 2; i++) w = await get(w.location + '.json');
    if (!w || !w.title) return null;
    const desc = typeof w.description === 'string' ? w.description : w.description && w.description.value;
    const authors = await Promise.all((w.authors || []).slice(0, 2).map(a => a && a.author && /^\/authors\/OL\d+A$/.test(a.author.key) ? get(a.author.key + '.json').catch(() => null) : null));
    const y = (String(w.first_publish_date || '').match(/\b(1\d{3}|20\d{2})\b/) || [])[1] || '';
    const cov = (w.covers || []).find(c => c > 0);
    return {
      t: w.title, y: y ? +y : '', g: genres(w.subjects), p: cov ? COV(cov) : '',
      d: clip(String(desc || '').replace(/\r/g, '').replace(/\(\[source\]\[\d+\]\)|\[\d+\]: \S+|-{5,}[\s\S]*$/g, ''), 1500),
      c: uniq(authors.map(a => a && a.name)), h: m[1] + ':' + m[2],
      va: 0, vc: 0, r: y ? `${y}-01-01` : '', o: '', ts: '', kind,
    };
  }
  return { on: true, list, item };
}
