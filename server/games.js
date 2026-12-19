// Busca ao vivo de jogos, com as chaves guardadas no servidor.
// Usa a IGDB quando IGDB_CLIENT_ID e IGDB_CLIENT_SECRET (app da Twitch) estão configurados,
// senão a RAWG com RAWG_KEY. As duas devolvem o mesmo formato de obra para o site.

const IMG = 'https://images.igdb.com/igdb/image/upload/t_cover_big/';

// gêneros mostrados no site (em português) -> filtro em cada API
export const GENEROS = {
  'Ação': { igdb: 'themes = (1)', rawg: { genres: 'action' } },
  'Aventura': { igdb: 'genres = (31)', rawg: { genres: 'adventure' } },
  'RPG': { igdb: 'genres = (12)', rawg: { genres: 'role-playing-games-rpg' } },
  'Tiro': { igdb: 'genres = (5)', rawg: { genres: 'shooter' } },
  'Estratégia': { igdb: 'genres = (15,11,16,24)', rawg: { genres: 'strategy' } },
  'Plataforma': { igdb: 'genres = (8)', rawg: { genres: 'platformer' } },
  'Luta': { igdb: 'genres = (4)', rawg: { genres: 'fighting' } },
  'Corrida': { igdb: 'genres = (10)', rawg: { genres: 'racing' } },
  'Esportes': { igdb: 'genres = (14)', rawg: { genres: 'sports' } },
  'Simulação': { igdb: 'genres = (13)', rawg: { genres: 'simulation' } },
  'Quebra-cabeça': { igdb: 'genres = (9)', rawg: { genres: 'puzzle' } },
  'Terror': { igdb: 'themes = (19)', rawg: { tags: 'horror' } },
  'Indie': { igdb: 'genres = (32)', rawg: { genres: 'indie' } },
  'Arcade': { igdb: 'genres = (33)', rawg: { genres: 'arcade' } },
  'Visual novel': { igdb: 'genres = (34)', rawg: { tags: 'visual-novel' } },
  'Cartas e tabuleiro': { igdb: 'genres = (35)', rawg: { genres: 'board-games' } },
};
// nomes que vêm das APIs -> português
const IGDB_G = { 2: 'Point-and-click', 4: 'Luta', 5: 'Tiro', 7: 'Música', 8: 'Plataforma', 9: 'Quebra-cabeça', 10: 'Corrida', 11: 'Estratégia', 12: 'RPG', 13: 'Simulação', 14: 'Esportes', 15: 'Estratégia', 16: 'Estratégia', 24: 'Tática', 25: 'Hack and slash', 26: 'Quiz', 30: 'Pinball', 31: 'Aventura', 32: 'Indie', 33: 'Arcade', 34: 'Visual novel', 35: 'Cartas e tabuleiro', 36: 'MOBA' };
const IGDB_T = { 1: 'Ação', 17: 'Ficção científica', 18: 'Fantasia', 19: 'Terror', 21: 'Sobrevivência', 22: 'Histórico', 23: 'Furtividade', 38: 'Mundo aberto' };
const RAWG_G = { Action: 'Ação', Adventure: 'Aventura', RPG: 'RPG', Shooter: 'Tiro', Strategy: 'Estratégia', Platformer: 'Plataforma', Fighting: 'Luta', Racing: 'Corrida', Sports: 'Esportes', Simulation: 'Simulação', Puzzle: 'Quebra-cabeça', Indie: 'Indie', Arcade: 'Arcade', Casual: 'Casual', 'Massively Multiplayer': 'MMO', Family: 'Família', 'Board Games': 'Cartas e tabuleiro', Card: 'Cartas e tabuleiro', Educational: 'Educativo' };

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 3).replace(/\s\S*$/, '') + '…' : s; };
const uniq = a => [...new Set(a.filter(Boolean))];
const day = d => d.toISOString().slice(0, 10);

export function makeGames({ igdbId = '', igdbSecret = '', rawgKey = '', fetchFn = fetch, igdbBase = 'https://api.igdb.com/v4', twitchBase = 'https://id.twitch.tv', rawgBase = 'https://api.rawg.io/api' } = {}) {
  igdbId = String(igdbId || '').trim(); igdbSecret = String(igdbSecret || '').trim(); rawgKey = String(rawgKey || '').trim();
  const src = igdbId && igdbSecret ? 'igdb' : rawgKey ? 'rawg' : null;
  const cache = new Map(), TTL = 30 * 60e3, MAX = 800;
  const cached = async (key, fn) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return hit.v;
    const v = await fn();
    if (cache.size >= MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { t: Date.now(), v });
    return v;
  };
  const fail = (name, s) => { const e = new Error(name + ' ' + s); e.games = s; return e; };
  async function retry(fn) {
    let r;
    for (let i = 0; i < 3; i++) { r = await fn(); if (r.status !== 429 && r.status < 500) break; await new Promise(ok => setTimeout(ok, 600 * (i + 1))); }
    return r;
  }

  /* ---------- IGDB ---------- */
  let tok = null; // { v, exp }
  async function igdbToken(force) {
    if (!force && tok && Date.now() < tok.exp) return tok.v;
    const u = new URL(twitchBase.replace(/\/$/, '') + '/oauth2/token');
    u.searchParams.set('client_id', igdbId); u.searchParams.set('client_secret', igdbSecret); u.searchParams.set('grant_type', 'client_credentials');
    const r = await fetchFn(u, { method: 'POST', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw fail('Twitch', r.status);
    const j = await r.json();
    tok = { v: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 3600) - 300) * 1000 };
    return tok.v;
  }
  async function igdb(body) {
    return cached('igdb|' + body, async () => {
      const go = async t => retry(() => fetchFn(igdbBase.replace(/\/$/, '') + '/games', { method: 'POST', headers: { 'Client-ID': igdbId, Authorization: 'Bearer ' + t, Accept: 'application/json', 'Content-Type': 'text/plain' }, body, signal: AbortSignal.timeout(8000) }));
      let r = await go(await igdbToken());
      if (r.status === 401) r = await go(await igdbToken(true));
      if (!r.ok) throw fail('IGDB', r.status);
      return r.json();
    });
  }
  const IF = 'fields name,first_release_date,genres,themes,cover.image_id,summary,total_rating,total_rating_count,involved_companies.company.name,involved_companies.developer,platforms.abbreviation,platforms.name';
  function igdbObj(m) {
    const ts = m.first_release_date ? new Date(m.first_release_date * 1000) : null;
    const dev = (m.involved_companies || []).filter(c => c && c.developer && c.company).map(c => c.company.name);
    const g = uniq([...(m.themes || []).filter(id => id === 1 || id === 19).map(id => IGDB_T[id]), ...(m.genres || []).map(id => IGDB_G[id])]).slice(0, 3);
    const pl = uniq((m.platforms || []).map(p => p && (p.abbreviation || p.name)));
    return {
      t: m.name || 'Sem título', y: ts ? ts.getUTCFullYear() : '', g,
      p: m.cover && m.cover.image_id ? IMG + m.cover.image_id + '.jpg' : '',
      d: clip(m.summary, 1200), c: uniq(dev).slice(0, 2), h: 'igdb:' + m.id,
      va: m.total_rating ? Math.round(m.total_rating) / 10 : 0, vc: m.total_rating_count || 0,
      r: ts ? day(ts) : '', o: '', ts: pl.length ? pl.slice(0, 6).join(' · ') : '',
    };
  }
  async function igdbList({ q = '', genre = '', year = '', sort = 'pop', page = 1, per = 30 }) {
    const now = Math.floor(Date.now() / 1000), w = ['version_parent = null', 'parent_game = null'];
    const gf = GENEROS[genre]; if (gf) w.push(gf.igdb);
    const ym = String(year).match(/^(\d{4})(s?)$/);
    if (ym) { const a = +ym[1], b = ym[2] ? a + 9 : a; w.push(`first_release_date >= ${Date.UTC(a, 0, 1) / 1000}`, `first_release_date < ${Date.UTC(b + 1, 0, 1) / 1000}`); }
    let order = '';
    if (!q) {
      if (sort === 'trend') { w.push(`first_release_date >= ${now - 200 * 86400}`, `first_release_date <= ${now}`, 'cover != null'); order = 'sort hypes desc;'; }
      else if (sort === 'top') { w.push('total_rating_count >= 150'); order = 'sort total_rating desc;'; }
      else if (sort === 'new') { w.push(`first_release_date <= ${now}`, 'cover != null', 'hypes >= 15'); order = 'sort first_release_date desc;'; }
      else if (sort === 'old') { w.push('first_release_date != null', 'total_rating_count >= 3'); order = 'sort first_release_date asc;'; }
      else { w.push('total_rating_count >= 1'); order = 'sort total_rating_count desc;'; }
    }
    const body = `${q ? `search "${q.replace(/["\\]/g, ' ')}"; ` : ''}${IF}; where ${w.join(' & ')}; ${order} limit ${per}; offset ${(page - 1) * per};`;
    const l = (await igdb(body)).map(igdbObj);
    return { page, more: l.length >= per, results: l };
  }

  /* ---------- RAWG ---------- */
  async function rawg(path, params) {
    const u = new URL(rawgBase.replace(/\/$/, '') + path);
    for (const [k, v] of Object.entries(params || {})) if (v !== '' && v != null) u.searchParams.set(k, v);
    const key = u.toString();
    return cached('rawg|' + key, async () => {
      u.searchParams.set('key', rawgKey);
      const r = await retry(() => fetchFn(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }));
      if (!r.ok) throw fail('RAWG', r.status);
      return r.json();
    });
  }
  const rawgImg = s => String(s || '').replace('/media/games/', '/media/resize/420/-/games/').replace('/media/screenshots/', '/media/resize/420/-/screenshots/');
  function rawgObj(m) {
    const pl = uniq((m.platforms || []).map(p => p && p.platform && p.platform.name));
    return {
      t: m.name || 'Sem título', y: m.released ? +m.released.slice(0, 4) : '',
      g: uniq((m.genres || []).map(g => RAWG_G[g.name] || g.name)).slice(0, 3),
      p: rawgImg(m.background_image), d: clip(m.description_raw, 1200),
      c: uniq((m.developers || []).map(d => d.name)).slice(0, 2), h: 'rawg:' + m.id,
      va: m.rating ? Math.round(m.rating * 20) / 10 : 0, vc: m.ratings_count || 0,
      r: m.released || '', o: '', ts: pl.slice(0, 6).join(' · '),
    };
  }
  async function rawgList({ q = '', genre = '', year = '', sort = 'pop', page = 1, per = 30 }) {
    const today = day(new Date()), p = { page, page_size: Math.min(per, 40) };
    if (q) { p.search = q; p.search_precise = 'true'; }
    Object.assign(p, (GENEROS[genre] || {}).rawg || {});
    const ym = String(year).match(/^(\d{4})(s?)$/);
    if (ym) { const a = +ym[1], b = ym[2] ? a + 9 : a; p.dates = `${a}-01-01,${b}-12-31`; }
    if (!q || sort !== 'pop') {
      if (sort === 'trend') { p.dates = `${day(new Date(Date.now() - 200 * 864e5))},${today}`; p.ordering = '-added'; }
      else if (sort === 'top') { p.ordering = '-metacritic'; p.metacritic = '1,100'; }
      else if (sort === 'new') { p.ordering = '-released'; if (!ym) p.dates = `1950-01-01,${today}`; }
      else if (sort === 'old') p.ordering = 'released';
      else p.ordering = '-added';
    }
    const j = await rawg('/games', p);
    return { page, more: !!j.next, results: (j.results || []).map(rawgObj) };
  }

  return {
    on: !!src, src,
    list: o => (src === 'igdb' ? igdbList : rawgList)({ ...o, per: Math.max(1, Math.min(o.per || 30, 50)) }),
    async item(h) {
      const m = /^(igdb|rawg):(\d{1,10})$/.exec(String(h || ''));
      if (!m) return null;
      if (m[1] === 'igdb') {
        if (src !== 'igdb') return null;
        const l = await igdb(`${IF}; where id = ${m[2]}; limit 1;`);
        return l[0] ? igdbObj(l[0]) : null;
      }
      if (!rawgKey) return null;
      return rawgObj(await rawg('/games/' + m[2]));
    },
  };
}
