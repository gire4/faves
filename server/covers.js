// Busca de capas para as obras enviadas pela comunidade, usada pela moderação na hora de aprovar.
// Cada categoria procura na fonte que o site já usa (ou numa fonte grátis, sem chave):
//   filmes e séries → TMDB · animes e mangás → AniList · jogos → IGDB/RAWG
//   livros e quadrinhos → Open Library · música → iTunes (capas de álbum)
const TMDB_IMG = 'https://image.tmdb.org/t/p/w342';

export function makeCovers({ tmdb, games, fetchFn = fetch, anilistBase = 'https://graphql.anilist.co', olBase = 'https://openlibrary.org', itunesBase = 'https://itunes.apple.com' } = {}) {
  const getJson = async (url, opt) => {
    const r = await fetchFn(url, { ...opt, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  const SRC = { filme: 'TMDB', serie: 'TMDB', anime: 'AniList', manga: 'AniList', jogo: games && games.src === 'rawg' ? 'RAWG' : 'IGDB', livro: 'Open Library', hq: 'Open Library', musica: 'iTunes' };

  async function search(cat, q) {
    if (cat === 'filme' || cat === 'serie') {
      if (!tmdb || !tmdb.on) return null;
      const r = await tmdb.search(cat === 'serie' ? 'tv' : 'movie', q);
      return r.results.filter(x => x[3]).map(x => ({ url: TMDB_IMG + x[3], t: x[0], y: x[1] }));
    }
    if (cat === 'anime' || cat === 'manga') {
      const query = 'query($q:String,$t:MediaType){Page(perPage:10){media(search:$q,type:$t,isAdult:false){title{romaji english} startDate{year} coverImage{large}}}}';
      const j = await getJson(anilistBase, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ query, variables: { q, t: cat === 'anime' ? 'ANIME' : 'MANGA' } }) });
      return ((((j || {}).data || {}).Page || {}).media || []).filter(m => m.coverImage && m.coverImage.large)
        .map(m => ({ url: m.coverImage.large, t: m.title.english || m.title.romaji || '', y: (m.startDate || {}).year || '' }));
    }
    if (cat === 'jogo') {
      if (!games || !games.on) return null;
      return (await games.list({ q, per: 10 })).results.filter(x => x.p).map(x => ({ url: x.p, t: x.t, y: x.y }));
    }
    if (cat === 'livro' || cat === 'hq') {
      const j = await getJson(`${olBase}/search.json?title=${encodeURIComponent(q)}&limit=12&fields=title,first_publish_year,cover_i,author_name`);
      return (j.docs || []).filter(d => d.cover_i).map(d => ({ url: `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`, t: d.title + (d.author_name ? ' · ' + d.author_name[0] : ''), y: d.first_publish_year || '' }));
    }
    if (cat === 'musica') {
      const j = await getJson(`${itunesBase}/search?term=${encodeURIComponent(q)}&entity=album&limit=10&country=BR`);
      return (j.results || []).filter(a => a.artworkUrl100).map(a => ({ url: a.artworkUrl100.replace(/100x100bb/, '600x600bb'), t: a.collectionName + (a.artistName ? ' · ' + a.artistName : ''), y: a.releaseDate ? +a.releaseDate.slice(0, 4) : '' }));
    }
    return [];
  }

  return {
    async find(cat, title, year) {
      const src = SRC[cat] || '';
      let list;
      try { list = await search(cat, String(title || '').slice(0, 100)); } catch { return { src, items: [], error: `Não foi possível buscar no ${src} agora.` }; }
      if (list === null) return { src, items: [], error: `A busca no ${src} não está configurada no servidor.` };
      const y = +year || 0, seen = new Set();
      const items = list.filter(x => /^https:\/\//.test(x.url) && !seen.has(x.url) && seen.add(x.url))
        .sort((a, b) => (y ? Math.abs((+a.y || 0) - y) - Math.abs((+b.y || 0) - y) : 0)).slice(0, 8);
      return { src, items };
    },
  };
}

// capa escolhida pela moderação: só https, sem caracteres que quebrariam o HTML ou o CSS
export function cleanCover(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (s.length > 600 || !/^https:\/\/[^\s'"()<>\\]+$/i.test(s)) throw new Error('O link da capa precisa começar com https:// e ser o endereço de uma imagem.');
  try { new URL(s); } catch { throw new Error('O link da capa não é válido.'); }
  return s;
}
