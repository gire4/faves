// Transforma o link da página de um GIF (Tenor ou Giphy) no endereço direto da imagem.
// Só visita endereços do Tenor e do Giphy: nunca segue para outro site, nem por redirecionamento.
export const GIF_RE = /^https:\/\/(media\d?\.giphy\.com|i\.giphy\.com|media\d?\.tenor\.com|c\.tenor\.com)\/[A-Za-z0-9._~/%+=&?-]+$/;
const TENOR = /^(www\.)?tenor\.com$/, GIPHY = /^(www\.)?giphy\.com$/;
const HOPS = 4, MAX = 2 * 1024 * 1024, TTL = 6 * 36e5, KEEP = 500;

function parse(v) {
  let s = String(v || '').trim();
  if (!s || s.length > 600) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u; try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return null;
  u.protocol = 'https:'; u.hash = '';
  return u;
}
// giphy.com/gifs/nome-do-gif-ID, /stickers/…, /clips/… e /embed/ID: o código do GIF já está no link
function giphyDirect(u) {
  const m = GIPHY.test(u.hostname) && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:gifs|stickers|clips|embed)\/(?:[^/]*-)?([A-Za-z0-9]{6,40})(?:\/|$)/i.exec(u.pathname);
  return m ? `https://i.giphy.com/${m[1]}.gif` : '';
}
const unesc = s => s.replace(/&#x2f;/gi, '/').replace(/&#x3d;/gi, '=').replace(/&amp;/g, '&');
function fromHtml(html) {
  const found = [];
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!/(?:property|name|itemprop)\s*=\s*["']?(?:og:image|og:image:url|og:image:secure_url|twitter:image|contentUrl)["'\s>]/i.test(tag)) continue;
    const c = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag), u = c && parse(unesc(c[1] ?? c[2])), v = u && u.href;
    if (v && GIF_RE.test(v)) found.push(v);
  }
  return found.find(v => /\.gif(\?|$)/i.test(v)) || found[0] || '';
}
async function readText(r) {
  const dec = new TextDecoder(); let out = '', n = 0;
  if (r.body) for await (const c of r.body) { n += c.length; out += dec.decode(c, { stream: true }); if (n >= MAX) break; }
  return out;
}

export function makeGifs({ fetchFn = fetch } = {}) {
  const cache = new Map();
  async function look(u) {
    for (let i = 0; i < HOPS; i++) {
      if (GIF_RE.test(u.href)) return u.href;
      const g = giphyDirect(u);
      if (g) return g;
      if (!TENOR.test(u.hostname) && u.hostname !== 'gph.is') return '';
      const r = await fetchFn(u.href, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; Faves/1.0)' } });
      if (r.status >= 300 && r.status < 400) {
        let next = ''; try { next = new URL(r.headers.get('location') || '', u).href; } catch { /* endereço inválido */ }
        await r.body?.cancel();
        u = parse(next); if (!u) return '';
        continue;
      }
      if (r.status === 404 || r.status === 410) { await r.body?.cancel(); return ''; }
      if (!r.ok) { await r.body?.cancel(); throw new Error('HTTP ' + r.status); }
      return fromHtml(await readText(r));
    }
    return '';
  }
  return {
    // devolve o endereço da imagem, ou '' quando o link não leva a um GIF do Tenor ou do Giphy
    async resolve(link) {
      const u = parse(link);
      if (!u) return '';
      const k = u.href, c = cache.get(k);
      if (c && c.at + TTL > Date.now()) return c.v;
      const v = await look(u);
      if (v) { if (cache.size >= KEEP) cache.delete(cache.keys().next().value); cache.set(k, { v, at: Date.now() }); }
      return v;
    },
  };
}
