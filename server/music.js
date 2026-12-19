// Música para o catálogo: Spotify quando SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET estão configurados,
// senão (ou se o Spotify falhar) a busca do iTunes, que é grátis e sem chave.
// As duas devolvem o mesmo formato de obra para o site. Ids: sp:t:<id> / sp:a:<id> (Spotify),
// it:t:<id> / it:a:<id> (iTunes); t = música, a = álbum.

// gêneros mostrados no site -> termo de busca no Spotify (genre:) e palavra para o iTunes
export const GENEROS_MUSICA = {
  'Pop': 'pop', 'Rock': 'rock', 'Hip-hop': 'hip hop', 'MPB': 'mpb', 'Sertanejo': 'sertanejo', 'Funk': 'funk carioca',
  'Pagode e samba': 'pagode', 'Forró': 'forro', 'Eletrônica': 'electronic', 'Indie': 'indie', 'R&B': 'r&b',
  'K-pop': 'k-pop', 'Jazz': 'jazz', 'Clássica': 'classical', 'Metal': 'metal', 'Reggae': 'reggae', 'Gospel': 'gospel',
};
const ITG = { Pop: 'Pop', Rock: 'Rock', 'Hip-Hop/Rap': 'Hip-hop', 'Hip-Hop': 'Hip-hop', Rap: 'Hip-hop', MPB: 'MPB', Sertanejo: 'Sertanejo', 'Funk Brasileiro': 'Funk', Funk: 'Funk', Samba: 'Pagode e samba', Pagode: 'Pagode e samba', 'Forró': 'Forró', Electronic: 'Eletrônica', Dance: 'Eletrônica', 'Eletrônica': 'Eletrônica', Alternative: 'Indie', Alternativo: 'Indie', Indie: 'Indie', 'R&B/Soul': 'R&B', 'K-Pop': 'K-pop', Jazz: 'Jazz', Classical: 'Clássica', 'Clássica': 'Clássica', Metal: 'Metal', 'Hard Rock': 'Rock', Reggae: 'Reggae', Gospel: 'Gospel', 'Cristã e gospel': 'Gospel', 'Christian & Gospel': 'Gospel', Country: 'Country', Latin: 'Latina', 'Latina': 'Latina', Afrobeats: 'Afrobeats', Soundtrack: 'Trilha sonora', 'Trilha Sonora': 'Trilha sonora', Axé: 'Axé', 'Bossa Nova': 'MPB', 'Música Brasileira': 'MPB' };
const spGenre = g => { g = String(g || '').toLowerCase(); for (const [pt, k] of Object.entries(GENEROS_MUSICA)) if (g.includes(k.split(' ')[0])) return pt; return ''; };

const uniq = a => [...new Set(a.filter(Boolean))];
const clean = q => String(q || '').replace(/[:"'()[\]{}^~*?\\/+!|<>=]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const mmss = ms => { ms = +ms || 0; if (!ms) return ''; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const yearOf = d => { const m = String(d || '').match(/^(\d{4})/); return m ? +m[1] : ''; };
const dayOf = d => { const m = String(d || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/); return m ? `${m[1]}-${m[2] || '01'}-${m[3] || '01'}` : ''; };
const noSingle = s => String(s || '').replace(/ - (Single|EP)$/, '');
const splitArt = s => uniq(String(s || '').split(/\s*(?:,|&| e | feat\.? )\s*/i)).slice(0, 3);
const art = (u, n = 600) => String(u || '').replace(/\/\d+x\d+bb\.(jpg|png)$/, `/${n}x${n}bb.jpg`);

export function makeMusic({ spotifyId = '', spotifySecret = '', fetchFn = fetch, spBase = 'https://api.spotify.com/v1', spAccounts = 'https://accounts.spotify.com', itBase = 'https://itunes.apple.com', rssBase = 'https://rss.marketingtools.apple.com', market = 'BR' } = {}) {
  spotifyId = String(spotifyId || '').trim(); spotifySecret = String(spotifySecret || '').trim();
  const src = spotifyId && spotifySecret ? 'spotify' : 'itunes';
  const cache = new Map(), TTL = 30 * 60e3, MAX = 800;
  const cached = async (key, fn) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return hit.v;
    const v = await fn();
    if (cache.size >= MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { t: Date.now(), v });
    return v;
  };
  const fail = (name, s) => { const e = new Error(name + ' ' + s); e.music = s; return e; };
  async function retry(fn) {
    let r, err;
    for (let i = 0; i < 3; i++) {
      try { r = await fn(); err = null; } catch (e) { err = e; r = null; }
      if (r && r.status !== 429 && r.status < 500) break;
      await new Promise(ok => setTimeout(ok, 600 * (i + 1)));
    }
    if (!r) throw err || new Error('sem resposta');
    return r;
  }

  /* ---------- Spotify ---------- */
  let tok = null;
  let tokP = null; // pedido de token em andamento, para os blocos em paralelo não pedirem vários
  function spToken(force) {
    if (!force && tok && Date.now() < tok.exp) return Promise.resolve(tok.v);
    if (!tokP) tokP = spNewToken().finally(() => { tokP = null; });
    return tokP;
  }
  async function spNewToken() {
    const r = await fetchFn(spAccounts.replace(/\/$/, '') + '/api/token', { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(spotifyId + ':' + spotifySecret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw fail('Spotify token', r.status);
    const j = await r.json();
    tok = { v: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 3600) - 300) * 1000 };
    return tok.v;
  }
  async function sp(path) {
    return cached('sp|' + path, async () => {
      const go = async t => retry(() => fetchFn(spBase.replace(/\/$/, '') + path, { headers: { Authorization: 'Bearer ' + t, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }));
      let r = await go(await spToken());
      if (r.status === 401) r = await go(await spToken(true));
      if (r.status === 404) return null;
      if (!r.ok) throw fail('Spotify', r.status);
      return r.json();
    });
  }
  const spImg = imgs => ((imgs || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0] || {}).url || '';
  function spTrack(t, al) {
    al = al || t.album || {};
    return {
      t: t.name || 'Sem título', y: yearOf(al.release_date), g: [], p: spImg(al.images), d: '',
      c: uniq((t.artists || []).map(a => a.name)).slice(0, 3), h: 'sp:t:' + t.id,
      va: 0, vc: t.popularity || 0, r: dayOf(al.release_date), o: '',
      ts: [al.name, mmss(t.duration_ms)].filter(Boolean).join(' · '), kind: 'track',
      al: al.id ? { t: al.name || '', h: 'sp:a:' + al.id } : null,
    };
  }
  function spAlbum(a) {
    const n = a.total_tracks || (a.tracks && a.tracks.total) || 0;
    return {
      t: a.name || 'Sem título', y: yearOf(a.release_date), g: uniq((a.genres || []).map(spGenre)).slice(0, 3), p: spImg(a.images), d: '',
      c: uniq((a.artists || []).map(x => x.name)).slice(0, 3), h: 'sp:a:' + a.id,
      va: 0, vc: a.popularity || 0, r: dayOf(a.release_date), o: '',
      ts: [a.album_type === 'single' ? 'Single' : a.album_type === 'compilation' ? 'Coletânea' : 'Álbum', n ? `${n} ${n > 1 ? 'faixas' : 'faixa'}` : ''].filter(Boolean).join(' · '), kind: 'album',
    };
  }
  // o filtro genre: do Spotify só vale para músicas e às vezes volta vazio: aí o gênero vira palavra de busca
  async function spList(o) {
    const g = GENEROS_MUSICA[o.genre];
    if (g && o.type === 'track') { const r = await spList1(o, false); if (r.results.length || o.page > 1) return r; }
    return spList1(o, !!g);
  }
  async function spList1({ type, q, genre, year, sort, page, per }, plain) {
    const w = [], text = clean(q), yr = new Date().getUTCFullYear();
    if (text) w.push(text);
    const g = GENEROS_MUSICA[genre]; if (g) w.push(plain ? clean(g) : `genre:"${g}"`);
    const ym = String(year).match(/^(\d{4})(s?)$/);
    if (ym) w.push(ym[2] ? `year:${ym[1]}-${+ym[1] + 9}` : `year:${ym[1]}`);
    if (!text && !g && !ym) w.push(sort === 'trend' && type === 'album' ? 'tag:new' : `year:${yr - 1}-${yr}`);
    // O Spotify devolve no máximo alguns itens por pedido (às vezes menos que o limite pedido).
    // Avança pelo número que realmente chegou, para não pular resultados, até juntar a página.
    const Q = w.join(' '), off0 = (page - 1) * per, end = Math.min(off0 + per, 1000), out = [];
    const get = (off, lim) => sp(`/search?${new URLSearchParams({ q: Q, type, market, limit: String(lim), offset: String(off) })}`).then(j => ((j && j[type + 's'] && j[type + 's'].items) || []).filter(Boolean));
    let off = off0, step = 0, done = false;
    const first = await get(off, Math.min(10, end - off));
    out.push(...first); off += first.length; step = first.length;
    if (!step) done = true;
    while (!done && off < end) {
      // depois do primeiro pedido já se sabe quantos vêm por vez: pede o resto em paralelo
      const offs = []; for (let o = off; o < end && offs.length < 8; o += step) offs.push(o);
      const got = await Promise.all(offs.map(o => get(o, Math.min(10, end - o))));
      for (const g of got) { out.push(...g); if (g.length < Math.min(step, end - off)) done = true; off += step; if (done) break; }
    }
    const seen = new Set(), items = out.filter(x => x && x.id && !seen.has(x.id) && seen.add(x.id));
    return { more: !done && off >= end && end < 1000, results: items.slice(0, per).map(x => type === 'album' ? spAlbum(x) : spTrack(x)) };
  }
  async function spItem(kind, id) {
    if (kind === 't') {
      const t = await sp(`/tracks/${id}?market=${market}`);
      if (!t) return null;
      const o = spTrack(t);
      const al = t.album || {};
      return { ...o, dur: mmss(t.duration_ms), no: t.track_number || 0, of: al.total_tracks || 0, ex: !!t.explicit, album: al.id ? { t: al.name, h: 'sp:a:' + al.id, p: spImg(al.images), y: yearOf(al.release_date) } : null, player: { t: 'track', id } };
    }
    const a = await sp(`/albums/${id}?market=${market}`);
    if (!a) return null;
    const o = spAlbum(a);
    const tracks = ((a.tracks && a.tracks.items) || []).filter(Boolean).map(t => ({ ...spTrack(t, a), no: t.track_number || 0, dur: mmss(t.duration_ms), ex: !!t.explicit }));
    return { ...o, label: a.label || '', tracks, player: { t: 'album', id } };
  }

  /* ---------- iTunes ---------- */
  async function it(path) {
    return cached('it|' + path, async () => {
      const r = await retry(() => fetchFn(itBase.replace(/\/$/, '') + path, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) }));
      if (!r.ok) throw fail('iTunes', r.status);
      return JSON.parse(await r.text());
    });
  }
  const itG = x => uniq([ITG[x.primaryGenreName] || '']).slice(0, 1);
  function itTrack(x) {
    return {
      t: x.trackName || 'Sem título', y: yearOf(x.releaseDate), g: itG(x), p: art(x.artworkUrl100), d: '',
      c: uniq(String(x.artistName || '').split(/\s*(?:,|&| e | feat\.? )\s*/i)).slice(0, 3), h: 'it:t:' + x.trackId,
      va: 0, vc: 0, r: dayOf(x.releaseDate), o: '', ts: [noSingle(x.collectionName), mmss(x.trackTimeMillis)].filter(Boolean).join(' · '), kind: 'track',
      al: x.collectionId ? { t: noSingle(x.collectionName), h: 'it:a:' + x.collectionId } : null,
    };
  }
  function itAlbum(x) {
    const n = x.trackCount || 0;
    return {
      t: String(x.collectionName || 'Sem título').replace(/ - (Single|EP)$/, ''), y: yearOf(x.releaseDate), g: itG(x), p: art(x.artworkUrl100), d: '',
      c: uniq(String(x.artistName || '').split(/\s*(?:,|&| e )\s*/)).slice(0, 3), h: 'it:a:' + x.collectionId,
      va: 0, vc: 0, r: dayOf(x.releaseDate), o: '',
      ts: [/ - Single$/.test(x.collectionName || '') ? 'Single' : / - EP$/.test(x.collectionName || '') ? 'EP' : 'Álbum', n ? `${n} ${n > 1 ? 'faixas' : 'faixa'}` : ''].join(' · '), kind: 'album',
    };
  }
  async function chart(type) {
    return cached('rss|' + type, async () => {
      const r = await retry(() => fetchFn(`${rssBase.replace(/\/$/, '')}/api/v2/${market.toLowerCase()}/music/most-played/50/${type === 'album' ? 'albums' : 'songs'}.json`, { signal: AbortSignal.timeout(10000) }));
      if (!r.ok) throw fail('Apple RSS', r.status);
      const j = await r.json();
      return ((j.feed && j.feed.results) || []).map(x => type === 'album'
        ? { t: x.name, y: yearOf(x.releaseDate), g: uniq((x.genres || []).map(g => ITG[g.name])).slice(0, 2), p: art(x.artworkUrl100), d: '', c: splitArt(x.artistName), h: 'it:a:' + x.id, va: 0, vc: 0, r: dayOf(x.releaseDate), o: '', ts: 'Álbum', kind: 'album' }
        : { t: x.name, y: yearOf(x.releaseDate), g: uniq((x.genres || []).map(g => ITG[g.name])).slice(0, 2), p: art(x.artworkUrl100), d: '', c: splitArt(x.artistName), h: 'it:t:' + x.id, va: 0, vc: 0, r: dayOf(x.releaseDate), o: '', ts: '', kind: 'track', al: null });
    });
  }
  async function itList({ type, q, genre, year, sort, page, per }) {
    const text = clean(q), g = GENEROS_MUSICA[genre] ? genre : '';
    const ym = String(year).match(/^(\d{4})(s?)$/), y0 = ym ? +ym[1] : 0, y1 = ym ? (ym[2] ? y0 + 9 : y0) : 0;
    if (!text && !g && !ym) { // sem busca: as mais tocadas no Brasil (Apple Music)
      const l = await chart(type);
      return { more: page * per < l.length, results: l.slice((page - 1) * per, page * per) };
    }
    const term = [text, g && !text ? GENEROS_MUSICA[g] : '', !text && !g && ym ? String(y0) : ''].filter(Boolean).join(' ') || String(y0);
    const lim = Math.min(200, page * per * (ym || g ? 3 : 1));
    const j = await it(`/search?${new URLSearchParams({ term, entity: type === 'album' ? 'album' : 'song', country: market, limit: String(lim) })}`);
    let l = (j.results || []).filter(x => type === 'album' ? x.collectionId : x.trackId);
    if (ym) l = l.filter(x => { const y = yearOf(x.releaseDate); return y >= y0 && y <= y1; });
    if (g) l = l.filter(x => (ITG[x.primaryGenreName] || '') === g);
    const seen = new Set(); l = l.filter(x => { const k = type === 'album' ? x.collectionId : x.trackId; return !seen.has(k) && seen.add(k); });
    return { more: (j.results || []).length >= lim && lim < 200, results: l.slice((page - 1) * per, page * per).map(type === 'album' ? itAlbum : itTrack) };
  }
  async function itItem(kind, id) {
    if (kind === 't') {
      const j = await it(`/lookup?${new URLSearchParams({ id, country: market })}`);
      const x = (j.results || []).find(r => r.trackId === +id);
      if (!x) return null;
      return { ...itTrack(x), dur: mmss(x.trackTimeMillis), no: x.trackNumber || 0, of: x.trackCount || 0, ex: x.trackExplicitness === 'explicit', album: x.collectionId ? { t: noSingle(x.collectionName), h: 'it:a:' + x.collectionId, p: art(x.artworkUrl100), y: yearOf(x.releaseDate) } : null, preview: x.previewUrl || '', link: x.trackViewUrl || '' };
    }
    const j = await it(`/lookup?${new URLSearchParams({ id, entity: 'song', country: market, limit: '200' })}`);
    const a = (j.results || []).find(r => r.wrapperType === 'collection');
    if (!a) return null;
    const tracks = (j.results || []).filter(r => r.wrapperType === 'track' && r.trackId)
      .sort((p, q) => (p.discNumber || 1) - (q.discNumber || 1) || (p.trackNumber || 0) - (q.trackNumber || 0))
      .map(x => ({ ...itTrack(x), no: x.trackNumber || 0, dur: mmss(x.trackTimeMillis), ex: x.trackExplicitness === 'explicit', preview: x.previewUrl || '' }));
    return { ...itAlbum(a), label: String(a.copyright || '').replace(/^[℗©]\s*\d{4}\s*/, '').slice(0, 80), tracks, link: a.collectionViewUrl || '' };
  }

  async function list(o) {
    const opt = { type: o.type === 'album' ? 'album' : 'track', q: o.q || '', genre: o.genre || '', year: o.year || '', sort: o.sort || 'pop', page: Math.max(1, o.page || 1), per: Math.min(Math.max(o.per || 30, 1), 40) };
    if (src === 'spotify') { try { return await spList(opt); } catch (e) { console.error('Spotify falhou, usando o iTunes:', e.message); } }
    return itList(opt);
  }
  async function item(id) {
    const m = String(id).match(/^(sp|it):([ta]):([A-Za-z0-9]{1,30})$/);
    if (!m) return null;
    if (m[1] === 'sp') { if (src !== 'spotify' || !/^[A-Za-z0-9]{22}$/.test(m[3])) return null; return spItem(m[2], m[3]); }
    if (!/^\d{1,15}$/.test(m[3])) return null;
    return itItem(m[2], m[3]);
  }
  return { on: true, src, list, item };
}
