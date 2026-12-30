// Livros e quadrinhos da Open Library (openlibrary.org): grátis e sem chave.
// O servidor consulta a API, guarda as respostas por um tempo e devolve o mesmo formato de obra
// usado por filmes, animes e jogos no site.

import { isPt } from './pt.js';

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
const FE = 'subtitle,editions,editions.title,editions.subtitle,editions.language';
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 3).replace(/\s\S*$/, '') + '…' : s; };
const uniq = a => [...new Set(a.filter(Boolean))];
// texto livre da pessoa: tira o que a busca da Open Library entende como comando
const clean = q => String(q || '').replace(/[:"'()[\]{}^~*?\\/+!&|<>=-]/g, ' ').replace(/\b(AND|OR|NOT|TO)\b/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// "Morro dos Ventos Uivantes, O" -> "O Morro dos Ventos Uivantes"
const artigo = t => String(t || '').replace(/\s+/g, ' ').trim().replace(/^(.+), (Os?|As?|Uma?)$/i, '$2 $1');
// Com lang=pt, a Open Library manda junto de cada obra a edição mais próxima da busca, de preferência em português.
// Devolve o título dessa edição, ou '' quando não há edição em português.
export function ptTitle(d) {
  // título que é só o nome do personagem ("Batman") ganha o subtítulo ("Batman: A piada mortal")
  const e = ((d && d.editions && d.editions.docs) || []).find(e => e && e.title && [].concat(e.language || []).includes('por'));
  return e ? full(e) : '';
}
const full = e => { const t = artigo(e.title), s = artigo(e.subtitle); return s && s.length < 60 && /^(batman|superman|sandman|the sandman|wolverine|demolidor|daredevil|homem aranha|spider man|x men|vingadores|tintim|asterix|hellboy|spawn)$/.test(fold(t)) ? `${t}: ${s}` : t; };
const txt = v => String((typeof v === 'string' ? v : v && v.value) || '').replace(/\*\*|__/g, '').trim();
const isComicSub = s => /comic|graphic novel|cartoons/i.test(s);

// A Open Library junta os assuntos de todas as edições de uma obra: "Hamlet" tem edições em quadrinhos.
// Uma obra conta como quadrinho quando esse assunto aparece entre os primeiros ou é boa parte deles.
export function isComic(subjects) {
  const s = subjects || [], pos = [];
  s.forEach((x, i) => { if (isComicSub(x)) pos.push(i); });
  if (!pos.length) return false;
  return pos[0] <= 5 || (pos.length / s.length >= 0.15 && pos[0] <= 12);
}
// Quadrinhos publicados no Brasil quase sempre vêm sem nenhum assunto na Open Library: aí valem o autor e o título.
const HQ_AUT = /mauricio de sousa|herge\b|goscinny|uderzo|alan moore|frank miller|\bquino\b|ziraldo|laerte|angeli\b|stan lee|jack kirby|bill watterson|jim davis|charles m? ?schulz|vitor cafaggi|lu cafaggi|danilo beyruth|marcello quintanilha|marjane satrapi|art spiegelman|mike mignola|robert kirkman|mark millar|grant morrison|brian k vaughan|will eisner|milo manara|hugo pratt|alex ross|geoff johns|scott snyder/;
const HQ_TIT = /turma da monica|chico bento|cebolinha|\bcascao\b|\bmagali\b|graphic msp|mafalda|\btintim\b|\basterix\b|\bbatman\b|superman|homem aranha|mulher maravilha|liga da justica|vingadores|\bx men\b|wolverine|demolidor|\bsandman\b|watchmen|hellboy|spawn|calvin e haroldo|garfield|quadrinhos|\bhqs?\b|graphic novel|menino maluquinho|tio patinhas|pato donald/;
const comicName = d => !(d.subject || []).length && !/filosofia|guia|dicionario|colorir|atividades/.test(fold(d.title)) && (HQ_TIT.test(fold(d.title + ' ' + ptTitle(d))) || (d.author_name || []).some(a => HQ_AUT.test(fold(a))));
const isManga = subjects => (subjects || []).slice(0, 8).some(x => /manga|manhwa/i.test(x));

function genres(subjects) {
  const low = (subjects || []).slice(0, 40).map(x => String(x).toLowerCase());
  const g = GORD.filter(g => GENEROS_LIVRO[g].k.some(k => low.some(x => x.includes(k))));
  // "Ficção" só aparece quando nenhum gênero mais específico foi encontrado
  return (g.length > 1 ? g.filter(x => x !== 'Ficção') : g).slice(0, 3);
}

export function makeBooks({ fetchFn = fetch, olBase = 'https://openlibrary.org', ptWait = 2500 } = {}) {
  const base = olBase.replace(/\/$/, '');
  const cache = new Map(), busy = new Map(), TTL = 30 * 60e3, OLD = 24 * 3600e3, MAX = 800;
  const cached = async (key, fn) => {
    const hit = cache.get(key), age = hit ? Date.now() - hit.t : Infinity;
    if (age < TTL) return hit.v;
    // pedidos iguais ao mesmo tempo esperam a mesma resposta
    let p = busy.get(key);
    if (!p) {
      p = fn().then(v => {
        if (cache.size >= MAX) cache.delete(cache.keys().next().value);
        cache.set(key, { t: Date.now(), v });
        return v;
      }).finally(() => busy.delete(key));
      busy.set(key, p);
    }
    // resposta vencida há pouco tempo: devolve na hora e atualiza por trás
    if (age < OLD) { p.catch(() => {}); return hit.v; }
    return p;
  };
  async function get(path, tries = 3) {
    return cached(path, async () => {
      let r, err;
      for (let i = 0; i < tries; i++) {
        try { r = await fetchFn(base + path, { headers: { Accept: 'application/json', 'User-Agent': 'Faves (catalogo de livros)' }, signal: AbortSignal.timeout(12000) }); err = null; }
        catch (e) { err = e; r = null; }
        if (r && r.status !== 429 && r.status < 500) break;
        if (i < tries - 1) await new Promise(ok => setTimeout(ok, 700 * (i + 1)));
      }
      if (!r) throw err || new Error('Open Library sem resposta');
      if (r.status === 404) return null;
      if (!r.ok) { const e = new Error('Open Library ' + r.status); e.books = r.status; throw e; }
      return r.json();
    });
  }
  const pre = kind => (kind === 'hq' ? 'olh:' : 'ol:');
  function obj(d, kind) {
    const y = d.first_publish_year || '', t = ptTitle(d) || (d.title && full(d)) || 'Sem título';
    return {
      t, y, g: genres(d.subject),
      p: d.cover_i ? COV(d.cover_i) : '', d: '', c: uniq(d.author_name || []).slice(0, 2),
      h: pre(kind) + String(d.key || '').replace('/works/', ''),
      va: d.ratings_average ? Math.round(d.ratings_average * 20) / 10 : 0, vc: d.ratings_count || 0,
      r: y ? `${y}-01-01` : '', o: d.title && !fold(t).startsWith(fold(d.title)) ? d.title : '', ts: '',
    };
  }

  // kind: 'livro' ou 'hq'
  async function list({ kind = 'livro', q = '', genre = '', year = '', sort = 'pop', page = 1, per = 30 }) {
    const hq = kind === 'hq', w = [], text = clean(q);
    if (text) w.push(`(${text})`);
    const HQS = ['subject:"Comic books, strips, etc."', '-subject:manga'];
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
    const p = new URLSearchParams({ q: w.join(' '), fields: text ? F + ',' + FE : F, limit: String(lim), page: String(page) });
    if (text) p.set('lang', 'pt');
    if (s) p.set('sort', s);
    if (hq) p.set('q', [...w, ...HQS].join(' '));
    // quadrinhos com busca: procura também entre as obras sem assunto cadastrado, onde está boa parte das edições brasileiras
    const p2 = new URLSearchParams(p); p2.set('q', w.join(' '));
    const [j, j2] = await Promise.all([get('/search.json?' + p, 2), hq && text ? get('/search.json?' + p2).catch(() => null) : null]);
    const docs = [...((j && j.docs) || [])], tem = new Set(docs.map(d => d.key));
    ((j2 && j2.docs) || []).forEach(d => { if (!tem.has(d.key) && comicName(d)) docs.push(d); });
    const ok = docs.filter(d => d.key && d.title && !isManga(d.subject) && !/light novel|\(manga\)/i.test(d.title) && (hq ? isComic(d.subject) || comicName(d) : !isComic(d.subject) && !comicName(d)));
    const results = rank(ok.map(d => obj(d, kind)), s ? '' : text).slice(0, want);
    // sem busca, a lista já é pesada para a Open Library: os títulos em português vêm num segundo pedido, e sem eles fica o original
    // e esse pedido tem um tempo curto: a consulta das edições brasileiras às vezes leva mais de 10 s ou falha
    if (!text) { const pt = await titlesFast(results.map(x => x.h)); results.forEach(x => Object.assign(x, pt[x.h])); }
    return { more: page * lim < Math.max((j && j.numFound) || 0, (j2 && j2.numFound) || 0), results };
  }
  // na busca por relevância, a obra com exatamente o título procurado vem antes, e entre elas a mais avaliada
  function rank(l, text) {
    const f = fold(text); if (!f) return l;
    const hit = x => fold(x.t) === f || fold(x.o) === f;
    return [...l.filter(hit).sort((a, b) => b.vc - a.vc), ...l.filter(x => !hit(x))];
  }

  // títulos em português de várias obras de uma vez: { 'ol:OL1W': { t, o } }, só das que têm edição em português
  // de preferência o do Brasil (ISBN que começa com 978-85 ou 978-65); senão, o de Portugal
  async function titles(ids) {
    const [pt, br] = await Promise.all([titlesOf(ids, false), titlesOf(ids, true).catch(() => ({}))]);
    return { ...pt, ...br };
  }
  // o mesmo, mas só com o que chegar dentro de ptWait; o resto termina por trás e fica guardado para a próxima vez
  async function titlesFast(ids) {
    const got = [{}, {}], all = Promise.all([false, true].map((br, i) => titlesOf(ids, br).then(v => { got[i] = v; }, () => {})));
    let t; await Promise.race([all, new Promise(ok => { t = setTimeout(ok, ptWait); })]); clearTimeout(t);
    return { ...got[0], ...got[1] };
  }
  const brOff = new Map(); // consultas de edições brasileiras que falharam há pouco: espera 10 min antes de repetir
  async function titlesOf(ids, br) {
    const by = new Map(ids.map(i => String(i).match(/^olh?:(OL\d{1,10}W)$/)).filter(Boolean).slice(0, 40).map(m => [m[0], m[1]]));
    if (!by.size) return {};
    const keys = uniq([...by.values()]).sort();
    const p = new URLSearchParams({ q: `key:(${keys.map(k => `"/works/${k}"`).join(' OR ')})` + (br ? ' (isbn:97885* OR isbn:97865*)' : ''), fields: 'key,title,' + FE, limit: String(keys.length), lang: 'pt' });
    const path = '/search.json?' + p;
    if (br && Date.now() - (brOff.get(path) || 0) < 10 * 60e3) return {};
    const j = await get(path, br ? 1 : 3).catch(e => { if (br) { if (brOff.size > 200) brOff.clear(); brOff.set(path, Date.now()); } throw e; });
    const docs = new Map(((j || {}).docs || []).map(d => [String(d.key).replace('/works/', ''), d]));
    const out = {};
    for (const [id, k] of by) { const d = docs.get(k), t = ptTitle(d); if (t) out[id] = { t, o: d.title && fold(d.title) !== fold(t) ? d.title : '' }; }
    return out;
  }

  async function item(id) {
    const m = String(id).match(/^(ol|olh):(OL\d{1,10}W)$/);
    if (!m) return null;
    const kind = m[1] === 'olh' ? 'hq' : 'livro';
    let w = await get(`/works/${m[2]}.json`);
    for (let i = 0; w && w.type && w.type.key === '/type/redirect' && w.location && i < 2; i++) w = await get(w.location + '.json');
    if (!w || !w.title) return null;
    const desc = txt(w.description);
    const authors = await Promise.all((w.authors || []).slice(0, 2).map(a => a && a.author && /^\/authors\/OL\d+A$/.test(a.author.key) ? get(a.author.key + '.json').catch(() => null) : null));
    // edições em português: título e sinopse, de preferência da edição brasileira
    const eds = (((await get(`/works/${String(w.key || m[2]).replace('/works/', '')}/editions.json?limit=500`).catch(() => null)) || {}).entries || [])
      .filter(e => e && e.title && (e.languages || []).some(l => l && l.key === '/languages/por'))
      .map(e => ({ t: full(e), d: txt(e.description), br: [...(e.isbn_13 || []), ...(e.isbn_10 || [])].some(i => /^(978)?(85|65)/.test(String(i).replace(/-/g, ''))) }))
      .sort((a, b) => b.br - a.br);
    const dp = eds.map(e => e.d).filter(d => d.length > 160 && isPt(d)).sort((a, b) => b.length - a.length)[0];
    const tt = eds.length ? { t: eds[0].t, o: fold(eds[0].t) !== fold(w.title) ? w.title : '' } : { t: w.title, o: '' };
    const y = (String(w.first_publish_date || '').match(/\b(1\d{3}|20\d{2})\b/) || [])[1] || '';
    const cov = (w.covers || []).find(c => c > 0);
    return {
      t: tt.t, y: y ? +y : '', g: genres(w.subjects), p: cov ? COV(cov) : '',
      d: clip(String(isPt(desc) ? desc : dp || desc).replace(/\r/g, '').replace(/\(\[source\]\[\d+\]\)|\[\d+\]: \S+|-{5,}[\s\S]*$/g, ''), 1500),
      c: uniq(authors.map(a => a && a.name)), h: m[1] + ':' + m[2],
      va: 0, vc: 0, r: y ? `${y}-01-01` : '', o: tt.o, ts: '', kind,
    };
  }
  return { on: true, list, item, titles };
}
