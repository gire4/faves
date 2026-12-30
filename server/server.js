// Servidor de contas do Faves.
// Node >= 22.5. Banco: Postgres (com DATABASE_URL) ou o SQLite que vem no Node.
//
// Variáveis de ambiente:
//   PORT             porta HTTP (padrão 3000)
//   DATABASE_URL     endereço de um banco Postgres (ex.: Neon). Se vazio, usa SQLite.
//   DB_PATH          arquivo do banco SQLite (padrão server/data/faves.db)
//   ALLOWED_ORIGINS  sites que podem chamar a API de outro domínio, separados por vírgula
//                    (ex.: https://gire4.github.io). Não precisa se o site for servido por aqui.
//   STATIC_DIR       pasta do site servida em / (padrão: a pasta acima de server/)
//   TRUST_PROXY      "1" se o servidor roda atrás de um proxy (Render, Fly, Railway...)
//   TMDB_TOKEN       Chave do TMDB (Token de leitura v4 ou chave v3) para a busca ao vivo de filmes e séries.
//   IGDB_CLIENT_ID / IGDB_CLIENT_SECRET  app da Twitch (dev.twitch.tv) para a busca de jogos na IGDB.
//   SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET  app do Spotify para o catálogo de música. Sem ele,
//                    a música vem da busca do iTunes (grátis, sem chave).
//   RAWG_KEY         chave da RAWG (rawg.io/apidocs): usada nos jogos quando a IGDB não está configurada.
//   GEMINI_API_KEY   chave do Google AI Studio (aistudio.google.com) para traduzir as sinopses que só existem
//                    em outra língua. Sem ela, essas sinopses aparecem no idioma original.
//                    GEMINI_MODEL troca o modelo.
//   GOOGLE_CLIENT_ID ID de cliente OAuth do Google (Google Cloud > Credenciais). Sem ele, o
//                    botão "Continuar com o Google" não aparece no site.
//   BREVO_API_KEY    chave da Brevo para enviar os e-mails de recuperação de senha e verificação
//                    (ou RESEND_API_KEY, da Resend). Junto vai MAIL_FROM, ex.: "Faves <voce@gmail.com>".
//   MOD_OWNER        @ de quem é dono do site (vários separados por vírgula). O dono tem todas as
//                    permissões de moderação e é o único que adiciona e remove moderadores.
//   SITE_URL         endereço do site usado nos links dos e-mails quando o pedido não informa um
//                    (ex.: https://gire4.github.io/faves/)
//   PIX_KEY          chave Pix que recebe os cafés (CPF, CNPJ, e-mail, celular +55... ou aleatória)
//   PIX_NAME         nome de quem recebe, como no banco (até 25 letras)
//   PIX_CITY         cidade de quem recebe (até 15 letras). Sem as três, a página de apoio avisa
//                    que o Pix ainda não foi configurado.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { openStore } from './store.js';
import { makeTmdb } from './tmdb.js';
import { makeGames, GENEROS } from './games.js';
import { makeGifs, GIF_RE } from './gifs.js';
import { makeBooks, GENEROS_LIVRO } from './books.js';
import { isPt, makeTranslator } from './pt.js';
import { makeMusic, GENEROS_MUSICA } from './music.js';
import { makeMailer, resetMail, verifyMail, supportMail } from './mail.js';
import { screen } from './automod.js';
import { makeCovers, cleanCover } from './covers.js';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(HERE, 'data', 'faves.db');
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(HERE, '..'));
const ALLOWED = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

const SESSION_DAYS = 30;
const MAX_BODY = 8 * 1024 * 1024; // a estante pode ter fotos em base64
const scrypt = promisify(crypto.scrypt);

// busca ignora acentos e maiúsculas: "João" acha com "joao"
const fold = v => String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const searchKey = (username, name) => fold(`${username} ${name || ''}`);

// ---------- banco ----------
// O servidor liga mesmo se o banco falhar, e tenta de novo a cada 10 s.
// Assim /api/health mostra o erro em vez de o serviço cair.
let db = null, dbError = null;
// sugestões do site: cada uma fica guardada por 15 dias. A limpeza roda ao ligar o servidor
// (no plano grátis ele dorme e acorda várias vezes) e depois de hora em hora.
const SUG_DAYS = 15, sugSince = () => Date.now() - SUG_DAYS * 864e5;
export const purgeSugs = () => db.delOldSugs(sugSince());
// mensagens do suporte: guardadas por 90 dias
const SUP_DAYS = 90, supSince = () => Date.now() - SUP_DAYS * 864e5;
export const purgeSups = () => db.delOldSups(supSince());
const hideUrls = t => String(t).replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[endereço oculto]');
export const ready = (async () => {
  for (;;) {
    try {
      db = await openStore({ databaseUrl: process.env.DATABASE_URL, dbPath: DB_PATH });
      // contas antigas ganham a chave de busca sem acento
      for (const u of await db.missingKeys()) await db.setKey(u.id, searchKey(u.username, u.display_name));
      await purgeSugs();
      await purgeSups();
      dbError = null;
      console.log(`Banco conectado (${db.kind})`);
      return;
    } catch (e) {
      dbError = hideUrls(`${e.code ? e.code + ': ' : ''}${e.message}`);
      console.error('Falha ao conectar no banco:', dbError);
      await new Promise(r => setTimeout(r, 10000).unref());
    }
  }
})();
export const getDb = () => db;
process.on('unhandledRejection', e => console.error('Erro não tratado:', hideUrls(e && e.message || e)));

// ---------- senhas e sessões ----------
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw.normalize('NFKC'), salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function checkPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const want = Buffer.from(h, 'base64');
  const got = await scrypt(pw.normalize('NFKC'), Buffer.from(s, 'base64'), want.length);
  return crypto.timingSafeEqual(got, want);
}
// usado quando o usuário não existe, para a resposta levar o mesmo tempo
const DUMMY_HASH = await hashPassword(crypto.randomBytes(12).toString('hex'));

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
// nome do aparelho a partir do navegador (só isso é guardado: nada de IP)
export function deviceName(ua) {
  ua = String(ua || '');
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const o = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  return [b, o].filter(Boolean).join(' no ') || 'Aparelho desconhecido';
}
async function newSession(userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await db.addSession(sha(token), userId, now, now + SESSION_DAYS * 864e5, req ? deviceName(req.headers['user-agent']) : '');
  return token;
}
async function auth(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const s = await db.session(sha(m[1]));
  if (!s || s.expires_at < Date.now()) return null;
  const user = await db.userById(s.user_id);
  if (user && Date.now() - Number(s.last_at || 0) > 5 * 60e3) db.touchSession(s.token_hash, Date.now()).catch(() => {});
  return user ? { user, tokenHash: s.token_hash } : null;
}
setInterval(() => db && Promise.all([db.delExpired(Date.now()), db.delExpiredTokens(Date.now()), purgeSugs(), purgeSups()]).catch(e => console.error(hideUrls(e.message))), 36e5).unref();

// ---------- limite de tentativas ----------
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return false; }
  h.n++;
  return h.n > max;
}
function clearLimit(key) { hits.delete(key); }
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset < now) hits.delete(k); }, 6e5).unref();

// ---------- validação ----------
const USER_RE = /^[a-z0-9._]{3,20}$/i;
// @ que ninguém pode registrar: enganariam os outros se passando pela equipe, ou são nomes internos do JavaScript
const RESERVED = new Set(['admin', 'administrador', 'administracao', 'moderacao', 'moderador', 'moderadora', 'suporte', 'support', 'support.faves', 'support.faves.app', 'faves', 'faves.app', 'favesapp', 'equipe.faves', 'suporte.faves', 'oficial', 'root', 'system', 'sistema']);
const reserved = h => RESERVED.has(h) || h in {};
const STATE_MAX = 5 * 1024 * 1024; // a estante inteira, com as fotos
function stateText(v) {
  const t = JSON.stringify(v);
  if (t.length > STATE_MAX) throw new HttpError(413, 'Sua estante ficou grande demais para salvar. Diminua as imagens do perfil.');
  return t;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hasPassword = u => String(u.pass).startsWith('scrypt$');
const publicUser = u => ({ username: u.username, displayName: u.display_name || u.username, email: u.email, bio: u.bio, hasPassword: hasPassword(u), google: !!u.google_sub, emailVerified: Number(u.email_verified) === 1 });
// nome de exibição: 1 a 40 caracteres, sem símbolos que poderiam virar código na página
const BAD_NAME = /[<>"'`&\\\u0000-\u001f\u007f]/;
function checkName(v) {
  const n = str(v).normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!n) throw new HttpError(400, 'Digite um nome de exibição.');
  if (n.length > 40) throw new HttpError(400, 'O nome de exibição pode ter até 40 caracteres.');
  if (BAD_NAME.test(n)) throw new HttpError(400, 'O nome de exibição não pode ter < > " \' ` & ou \\.');
  return n;
}
const cleanHandle = v => str(v).trim().replace(/^@/, '').toLowerCase();
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
// ---------- o que sai das estantes para outras pessoas ----------
// A estante é enviada pelo navegador de cada um, então pode conter qualquer coisa. Só passa daqui o que
// tem o formato esperado: um código escondido num id ou numa chave rodaria no navegador de quem visita.
const okId = v => typeof v === 'string' && /^[\w:.-]{1,80}$/.test(v) && !(v in {});
const REV_KEY = /^me-?\d{1,14}$/;
// capas só de serviços de imagem conhecidos: de outro site, o dono dele veria o IP de quem abre a página
const COVER_HOST = /(^|\.)(tmdb\.org|anilist\.co|igdb\.com|rawg\.io|openlibrary\.org|scdn\.co|spotifycdn\.com|mzstatic\.com|wikimedia\.org)$/;
function okPoster(v) {
  if (typeof v !== 'string' || v.length > 600 || /[\s'"()<>\\]/.test(v)) return '';
  if (!/^https:/.test(v)) return /^[a-z][a-z0-9+.-]*:|^\/\//i.test(v) ? '' : v; // caminho curto do TMDB ou da Wikimedia
  try { const u = new URL(v); return u.protocol === 'https:' && !u.port && !u.username && COVER_HOST.test(u.hostname) ? v : ''; } catch { return ''; }
}
const pubCat = x => ({ id: x.id, t: str(x.t).slice(0, 300), y: String(x.y ?? '').slice(0, 10), p: okPoster(x.p), h: str(x.h).slice(0, 200), b: str(x.b).slice(0, 300), g: (Array.isArray(x.g) ? x.g : []).filter(g => typeof g === 'string').slice(0, 6).map(g => g.slice(0, 40)) });
const PF_KEYS = ['fr', 'bn', 'bc', 'av', 'bi', 'ch', 'mu', 'so', 'ln', 'cc', 'top', 'col', 'pc'];
const SECS = ['fav', 'top', 'doing', 'cols', 'act'];
// parte pública da estante: nada de e-mail, moedas, anotações, coleções privadas, envios ou seções que a pessoa desligou
function publicProfile(u, data) {
  const d = obj(data) || {}, raw = obj(d.lib) || {}, lib = {};
  const hid = SECS.filter(k => Array.isArray(d.hid) && d.hid.includes(k)), off = k => hid.includes(k);
  for (const [id, l] of Object.entries(raw)) {
    if (!okId(id) || !obj(l) || (l.s === 'doing' && off('doing'))) continue;
    lib[id] = { s: str(l.s).slice(0, 10), r: nota(l.r), f: l.f && !off('fav') ? 1 : 0, ...(DAY_RE.test(str(l.d)) ? { d: l.d } : {}) };
  }
  const cols = (off('cols') || !Array.isArray(d.cols) ? [] : d.cols).filter(c => obj(c) && c.o === 'me' && c.p === 'pub').slice(0, 100)
    .map(c => ({ id: str(c.id).slice(0, 40), n: str(c.n).slice(0, 80), d: str(c.d).slice(0, 300), it: (Array.isArray(c.it) ? c.it : []).filter(okId).slice(0, 500) }));
  const pf = Object.fromEntries(PF_KEYS.filter(k => obj(d.pf) && d.pf[k] !== undefined && !(k === 'top' && off('top'))).map(k => [k, d.pf[k]]));
  const topIds = Object.values(obj(pf.top) || {}).flatMap(v => (Array.isArray(v) ? v.slice(0, 5) : [])).map(String);
  const img = obj(obj(pf.pc) && pf.pc.img);
  const ids = new Set([...Object.keys(lib), ...cols.flatMap(c => c.it), ...topIds, ...(img && img.t === 'cv' ? [img.id] : [])]);
  const cat = (Array.isArray(d.cat) ? d.cat : []).filter(x => obj(x) && okId(x.id) && ids.has(x.id)).slice(0, 2000)
    .map(x => ({ ...pubCat(x), d: str(x.d).slice(0, 3000) }));
  return { username: u.username, displayName: u.display_name || u.username, bio: u.bio,
    lib, cols, cat, pf, hid, following: Array.isArray(d.fol) ? d.fol.length : 0 };
}

// ---------- HTTP ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---------- login com o Google ----------
// O site recebe do Google um "ID token" (JWT assinado). Aqui conferimos a assinatura com as
// chaves públicas do Google, para quem ele foi emitido (o nosso ID de cliente) e a validade.
const TMDB = makeTmdb({ token: process.env.TMDB_TOKEN, base: process.env.TMDB_BASE || undefined });
const tmdbType = v => (v === 'tv' || v === 'serie' ? 'tv' : 'movie');
async function tmdbCall(req, fn) {
  if (!TMDB.on) throw new HttpError(503, 'A busca no TMDB ainda não está configurada no servidor.');
  if (limited('tmdb:' + ip(req), 120, 60e3)) throw new HttpError(429, 'Muitas buscas seguidas. Espere um pouco.');
  try { return [200, await fn()]; }
  catch (e) { if (e instanceof HttpError) throw e; console.error('TMDB:', e.message); throw new HttpError(502, 'O TMDB não respondeu agora. Tente de novo.'); }
}
const COVERS_LATE = () => makeCovers({ tmdb: TMDB, games: GAMES, anilistBase: process.env.ANILIST_BASE || undefined, olBase: process.env.OPENLIBRARY_BASE || undefined, itunesBase: process.env.ITUNES_BASE || undefined });
const GAMES = makeGames({ igdbId: process.env.IGDB_CLIENT_ID, igdbSecret: process.env.IGDB_CLIENT_SECRET, rawgKey: process.env.RAWG_KEY, igdbBase: process.env.IGDB_BASE || undefined, twitchBase: process.env.TWITCH_BASE || undefined, rawgBase: process.env.RAWG_BASE || undefined });
const BOOKS = makeBooks({ olBase: process.env.OPENLIBRARY_BASE || undefined });
const TRAD = makeTranslator({ key: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL, base: process.env.GEMINI_BASE || undefined });
const ANILIST = process.env.ANILIST_BASE || 'https://graphql.anilist.co';
const tira = v => String(v || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
// sinopse original de uma obra, buscada na fonte dela (o texto nunca vem de quem chama a API)
async function sinopseOrig(h) {
  if (/^olh?:/.test(h)) { const b = await BOOKS.item(h); return b && { t: b.t, d: b.d }; }
  if (/^(igdb|rawg):/.test(h)) { const g = await GAMES.item(h); return g && { t: g.t, d: g.d }; }
  const r = await fetch(ANILIST, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ query: 'query($id:Int){Media(id:$id){title{romaji english native} startDate{year} format description(asHtml:false)}}', variables: { id: +h.slice(4) } }) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('AniList ' + r.status);
  const m = ((await r.json()).data || {}).Media; if (!m) return null;
  return { t: m.title.english || m.title.romaji || '', d: tira(m.description), an: { n: m.title.native, e: m.title.english || m.title.romaji, y: (m.startDate || {}).year, m: m.format === 'MOVIE' } };
}
const sinBusy = new Map();
// devolve { d, src }: a sinopse em português e de onde ela veio, ou d vazio quando não há
function sinopse(h) {
  if (sinBusy.has(h)) return sinBusy.get(h);
  const p = (async () => {
    const c = await db.synopsis(h); if (c) return { d: c.body, src: c.src };
    const o = await sinopseOrig(h); if (!o) return { d: '', src: '' };
    let d = '', src = '', why = '';
    if (h.startsWith('ala:') && TMDB.on) { const t = await TMDB.anime(o.an).catch(() => null); if (t && isPt(t.d)) { d = t.d; src = 'tmdb'; } }
    if (!d && isPt(o.d)) return { d: o.d, src: 'original' };
    if (!d && o.d) { ({ d, why } = await TRAD.toPt(o.d, o.t)); src = d ? 'traducao' : ''; }
    if (d) await db.putSynopsis(h, d, src, Date.now());
    return why ? { d, src, why } : { d, src };
  })().finally(() => sinBusy.delete(h));
  sinBusy.set(h, p); return p;
}
async function booksCall(req, fn) {
  if (limited('books:' + ip(req), 120, 60e3)) throw new HttpError(429, 'Muitas buscas seguidas. Espere um pouco.');
  try { return [200, await fn()]; }
  catch (e) { if (e instanceof HttpError) throw e; console.error('Livros:', e.message); throw new HttpError(502, 'A Open Library não respondeu agora. Tente de novo.'); }
}
const MUSIC = makeMusic({ spotifyId: process.env.SPOTIFY_CLIENT_ID, spotifySecret: process.env.SPOTIFY_CLIENT_SECRET, spBase: process.env.SPOTIFY_BASE || undefined, spAccounts: process.env.SPOTIFY_ACCOUNTS || undefined, itBase: process.env.ITUNES_BASE || undefined, rssBase: process.env.APPLE_RSS_BASE || undefined });
async function musicCall(req, fn) {
  if (limited('music:' + ip(req), 120, 60e3)) throw new HttpError(429, 'Muitas buscas seguidas. Espere um pouco.');
  try { return [200, await fn()]; }
  catch (e) { if (e instanceof HttpError) throw e; console.error('Música:', e.message); throw new HttpError(502, 'A base de músicas não respondeu agora. Tente de novo.'); }
}
const GIFS = makeGifs();
async function gamesCall(req, fn) {
  if (!GAMES.on) throw new HttpError(503, 'A busca de jogos ainda não está configurada no servidor.');
  if (limited('games:' + ip(req), 120, 60e3)) throw new HttpError(429, 'Muitas buscas seguidas. Espere um pouco.');
  try { return [200, await fn()]; }
  catch (e) { if (e instanceof HttpError) throw e; console.error('Jogos:', e.message); throw new HttpError(502, 'A base de jogos não respondeu agora. Tente de novo.'); }
}
const pageNum = v => Math.min(Math.max(parseInt(v, 10) || 1, 1), 500);
const GOOGLE_IDS = (process.env.GOOGLE_CLIENT_ID || '').split(',').map(s => s.trim()).filter(Boolean);
// ---------- Pix do "Me pague um café" ----------
const ascii = (v, n) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .,-]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
export function pixConfig(env) {
  let k = String(env.PIX_KEY || '').trim();
  const name = ascii(env.PIX_NAME, 25), city = ascii(env.PIX_CITY, 15);
  if (!k || !name || !city) return null;
  if (/^[\d.\-/]+$/.test(k) && [11, 14].includes(k.replace(/\D/g, '').length)) k = k.replace(/\D/g, '');        // CPF ou CNPJ
  else if (/^\+?[\d\s()-]+$/.test(k)) { const d = k.replace(/\D/g, ''); k = '+' + (d.startsWith('55') ? d : '55' + d); } // celular
  else k = k.toLowerCase();
  const ok = /^\d{11}$|^\d{14}$/.test(k) || /^\+55\d{10,11}$/.test(k) || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(k) && k.length <= 77)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(k);
  if (!ok) { console.error('PIX_KEY em formato não reconhecido: a página de apoio fica sem Pix.'); return null; }
  return { k, n: name, c: city };
}
const PIX = pixConfig(process.env);
// ---------- e-mails: recuperação de senha e verificação ----------
let MAIL = makeMailer({ brevoKey: process.env.BREVO_API_KEY, resendKey: process.env.RESEND_API_KEY, from: process.env.MAIL_FROM, brevoBase: process.env.BREVO_BASE || undefined, resendBase: process.env.RESEND_BASE || undefined });
export function _testMail(m) { MAIL = m; }
const RESET_MS = 36e5, VERIFY_MS = 864e5;
// endereço do site para os links: o que o site informou (se for de um domínio permitido) ou SITE_URL
function siteBase(req, v) {
  const tryUrl = x => { try { const u = new URL(String(x || '')); return /^https?:$/.test(u.protocol) ? u : null; } catch { return null; } };
  // no Render, só vale o endereço que o próprio Render informa: o cabeçalho Host vem de quem chama
  const host = process.env.RENDER_EXTERNAL_HOSTNAME, u = tryUrl(v), own = host ? [`https://${host}`] : req.headers.host ? [`https://${req.headers.host}`, `http://${req.headers.host}`] : [];
  if (u && (ALLOWED.includes(u.origin) || own.includes(u.origin))) return u.origin + u.pathname;
  const env = tryUrl(process.env.SITE_URL);
  if (env) return env.origin + env.pathname;
  throw new HttpError(400, 'Endereço do site inválido.');
}
async function mailToken(user, kind) {
  const t = crypto.randomBytes(32).toString('hex'), now = Date.now();
  await db.delTokens(user.id, kind);
  await db.addToken(sha(t), user.id, kind, user.email, now, now + (kind === 'reset' ? RESET_MS : VERIFY_MS));
  return t;
}
async function useToken(t, kind) {
  const bad = new HttpError(400, kind === 'reset' ? 'Esse link de redefinição é inválido ou já expirou. Peça um novo.' : 'Esse link de verificação é inválido ou já expirou. Peça um novo em Minha conta.');
  if (!/^[0-9a-f]{64}$/.test(str(t))) throw bad;
  const row = await db.token(sha(t));
  if (!row || row.kind !== kind || Number(row.expires_at) < Date.now()) throw bad;
  const user = await db.userById(row.user_id);
  if (!user || user.email !== row.email) throw bad; // o e-mail mudou depois do pedido
  return user;
}
const GOOGLE_ISS = ['accounts.google.com', 'https://accounts.google.com'];
let gKeys = null, gKeysExp = 0;
export function _testGoogle(keys, ids) { gKeys = keys; gKeysExp = Infinity; GOOGLE_IDS.splice(0, GOOGLE_IDS.length, ...ids); }
async function googleKeys(force) {
  if (!force && gKeys && gKeysExp > Date.now()) return gKeys;
  if (gKeysExp === Infinity) return gKeys;
  let r;
  try { r = await fetch('https://www.googleapis.com/oauth2/v3/certs'); } catch { r = null; }
  if (!r || !r.ok) throw new HttpError(502, 'Não foi possível falar com o Google. Tente de novo.');
  const j = await r.json(), m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  gKeys = Array.isArray(j.keys) ? j.keys : [];
  gKeysExp = Date.now() + Math.min(m ? Number(m[1]) : 3600, 86400) * 1000;
  return gKeys;
}
async function verifyGoogle(cred) {
  const bad = new HttpError(401, 'O login com o Google expirou ou é inválido. Tente de novo.');
  const parts = String(cred).split('.');
  if (parts.length !== 3) throw bad;
  let head, pay;
  try { head = JSON.parse(Buffer.from(parts[0], 'base64url')); pay = JSON.parse(Buffer.from(parts[1], 'base64url')); } catch { throw bad; }
  if (!head || head.alg !== 'RS256' || !pay) throw bad;
  let key = (await googleKeys()).find(k => k.kid === head.kid);
  if (!key) key = (await googleKeys(true)).find(k => k.kid === head.kid); // o Google troca as chaves de tempos em tempos
  if (!key) throw bad;
  let ok = false;
  try { ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url')); } catch { ok = false; }
  const now = Date.now() / 1000;
  if (!ok || !GOOGLE_ISS.includes(pay.iss) || !GOOGLE_IDS.includes(pay.aud) || !(Number(pay.exp) > now - 60) || !pay.sub) throw bad;
  if (pay.email_verified !== true && pay.email_verified !== 'true') throw new HttpError(403, 'O e-mail dessa conta do Google ainda não foi verificado.');
  return { sub: String(pay.sub), email: str(pay.email).trim().toLowerCase(), name: str(pay.name) };
}
// sugestão de @ a partir do e-mail: "Luna.Pixel+x@gmail.com" vira "luna.pixel"
async function suggestHandle(email, name) {
  let base = fold(email.split('@')[0].split('+')[0] || name).replace(/[^a-z0-9._]/g, '').replace(/^[._]+|[._]+$/g, '').slice(0, 16);
  if (base.length < 3) base = (base + 'fave').slice(0, 16);
  if (!reserved(base) && !(await db.handleTaken(base))) return base;
  for (let i = 0; i < 30; i++) { const h = base + (Math.floor(Math.random() * 9000) + 100); if (!(await db.handleTaken(h))) return h; }
  return '';
}

function ip(req) {
  // no Render a Cloudflare informa o IP de verdade aqui; o começo do x-forwarded-for pode ser inventado por quem chama
  if (TRUST_PROXY && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']).trim();
  if (TRUST_PROXY) { const f = req.headers['x-forwarded-for']; if (f) return f.split(',')[0].trim(); }
  return req.socket.remoteAddress || '?';
}
function cors(req, res) {
  const o = req.headers.origin;
  if (o && ALLOWED.includes(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}
function send(res, status, body) {
  const s = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(s);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new HttpError(415, 'Envie JSON.'));
    let size = 0; const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'Dados grandes demais.')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) resolve(v); else reject(new HttpError(400, 'JSON inválido.')); }
      catch { reject(new HttpError(400, 'JSON inválido.')); }
    });
    req.on('error', reject);
  });
}
const str = v => (typeof v === 'string' ? v : '');

// ---------- rotas da API ----------
const routes = {
  'POST /api/signup': async (req) => {
    if (limited('signup:' + ip(req), 10, 36e5)) throw new HttpError(429, 'Muitas contas criadas daqui. Tente mais tarde.');
    const b = await readJson(req);
    const username = cleanHandle(b.username), email = str(b.email).trim().toLowerCase(), password = str(b.password);
    if (!USER_RE.test(username)) throw new HttpError(400, 'Usuário: 3 a 20 caracteres, só letras, números, ponto e underline.');
    if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Digite um e-mail válido.');
    if (password.length < 8) throw new HttpError(400, 'A senha precisa ter pelo menos 8 caracteres.');
    if (password.length > 200) throw new HttpError(400, 'Senha longa demais.');
    if (reserved(username)) throw new HttpError(409, 'Esse @ já está em uso. Escolha outro.');
    const displayName = b.displayName === undefined ? username : checkName(b.displayName);
    const first = obj(b.state) ? stateText(b.state) : '';
    const pass = await hashPassword(password);
    let id;
    try {
      if (await db.taken(username.toLowerCase(), email)) throw new HttpError(409, (await db.handleTaken(username)) ? 'Esse @ já está em uso. Escolha outro.' : 'Esse e-mail já está cadastrado.');
      id = await db.addUser(username, username, email, pass, Date.now(), displayName, searchKey(username, displayName));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (/UNIQUE|duplicate key/i.test(e.message)) throw new HttpError(409, 'Esse @ ou e-mail já está em uso.');
      throw e;
    }
    let state = null;
    if (first) {
      const now = Date.now();
      await db.putState(id, first, now);
      await screenReviews({ id, username_lc: username }, b.state, now);
      state = { data: b.state, updatedAt: now };
    }
    return [201, { token: await newSession(id, req), user: publicUser(await db.userById(id)), state }];
  },

  'POST /api/login': async (req) => {
    const b = await readJson(req);
    const login = cleanHandle(b.login), password = str(b.password);
    if (!login || !password) throw new HttpError(400, 'Preencha usuário e senha.');
    const ipKey = 'login-ip:' + ip(req), accKey = 'login-acc:' + login;
    if (limited(ipKey, 30, 9e5) || limited(accKey, 8, 9e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const user = await db.userByLogin(login);
    const ok = await checkPassword(password.slice(0, 200), user ? user.pass : DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Usuário ou senha incorretos.');
    clearLimit(accKey);
    const s = await db.getState(user.id);
    return [200, { token: await newSession(user.id, req), user: publicUser(user), state: s ? { data: JSON.parse(s.data), updatedAt: s.updated_at } : null }];
  },

  // o site pergunta o que está ligado (hoje: só o ID de cliente do Google, que é público)
  'GET /api/config': async () => [200, { google: GOOGLE_IDS[0] || null, pix: PIX, tmdb: TMDB.on, games: GAMES.src, books: BOOKS.on, music: MUSIC.src, mail: MAIL.on }],
  'GET /api/tmdb/search': async (req, a, url) => {
    const q = str(url.searchParams.get('q')).trim().slice(0, 100);
    if (q.length < 2) throw new HttpError(400, 'Digite pelo menos 2 letras.');
    return tmdbCall(req, () => TMDB.search(tmdbType(url.searchParams.get('type')), q, pageNum(url.searchParams.get('page'))));
  },
  'GET /api/tmdb/discover': async (req, a, url) => {
    const sp = url.searchParams, year = str(sp.get('year')), sort = str(sp.get('sort')) || 'pop';
    if (year && !/^(18|19|20)\d{2}s?$/.test(year)) throw new HttpError(400, 'Ano inválido.');
    if (!['pop', 'new', 'old', 'top'].includes(sort)) throw new HttpError(400, 'Ordem inválida.');
    return tmdbCall(req, () => TMDB.discover(tmdbType(sp.get('type')), { year, genre: str(sp.get('genre')).slice(0, 40), sort, p: pageNum(sp.get('page')) }));
  },
  'GET /api/games/list': async (req, a, url) => {
    const sp = url.searchParams, q = str(sp.get('q')).trim().slice(0, 100), year = str(sp.get('year')), sort = str(sp.get('sort')) || 'pop', genre = str(sp.get('genre'));
    if (year && !/^(19|20)\d{2}s?$/.test(year)) throw new HttpError(400, 'Ano inválido.');
    if (!['pop', 'new', 'old', 'top', 'trend'].includes(sort)) throw new HttpError(400, 'Ordem inválida.');
    if (genre && !GENEROS[genre]) throw new HttpError(400, 'Gênero inválido.');
    const per = Math.min(Math.max(parseInt(sp.get('per'), 10) || 30, 1), 40);
    return gamesCall(req, () => GAMES.list({ q, genre, year, sort, page: Math.min(pageNum(sp.get('page')), 100), per }));
  },
  'GET /api/books/list': async (req, a, url) => {
    const sp = url.searchParams, kind = str(sp.get('kind')) || 'livro', q = str(sp.get('q')).trim().slice(0, 100), year = str(sp.get('year')), sort = str(sp.get('sort')) || 'pop', genre = str(sp.get('genre'));
    if (!['livro', 'hq'].includes(kind)) throw new HttpError(400, 'Tipo inválido.');
    if (year && !/^(1[5-9]|20)\d{2}s?$/.test(year)) throw new HttpError(400, 'Ano inválido.');
    if (!['pop', 'new', 'old', 'top', 'trend'].includes(sort)) throw new HttpError(400, 'Ordem inválida.');
    if (genre && !GENEROS_LIVRO[genre]) throw new HttpError(400, 'Gênero inválido.');
    const per = Math.min(Math.max(parseInt(sp.get('per'), 10) || 30, 1), 40);
    return booksCall(req, () => BOOKS.list({ kind, q, genre, year, sort, page: Math.min(pageNum(sp.get('page')), 100), per }));
  },
  'GET /api/books/item': async (req, a, url) => {
    const id = str(url.searchParams.get('id'));
    if (!/^olh?:OL\d{1,10}W$/.test(id)) throw new HttpError(400, 'Livro inválido.');
    return booksCall(req, async () => { const b = await BOOKS.item(id); if (!b) throw new HttpError(404, 'Livro não encontrado.'); return b; });
  },
  'GET /api/synopsis': async (req, a, url) => {
    const h = str(url.searchParams.get('h'));
    if (!/^(olh?:OL\d{1,10}W|(igdb|rawg|al[am]):\d{1,9})$/.test(h)) throw new HttpError(400, 'Obra inválida.');
    if (limited('sin:' + ip(req), 40, 60e3)) throw new HttpError(429, 'Muitas buscas seguidas. Espere um pouco.');
    try { return [200, await sinopse(h)]; }
    catch (e) { console.error('Sinopse:', e.message); throw new HttpError(502, 'Não deu para buscar a sinopse agora.'); }
  },
  // animes: nomes em português de uma lista da AniList, na mesma ordem (null quando não há)
  'POST /api/anime/titles': async (req) => {
    const l = ((await readJson(req)).l || []); if (!Array.isArray(l) || !l.length || l.length > 40) throw new HttpError(400, 'Lista inválida.');
    return tmdbCall(req, async () => {
      const out = new Array(l.length).fill(null); let i = 0;
      const work = async () => { while (i < l.length) { const k = i++, x = l[k] || {}; const r = await TMDB.anime({ n: str(x.n).slice(0, 150), e: str(x.e).slice(0, 150), y: +x.y || 0, m: !!x.m }).catch(() => null); out[k] = r && r.t || null; } };
      await Promise.all(Array.from({ length: 6 }, work));
      return { t: out };
    });
  },
  'GET /api/anime/search': async (req, a, url) => {
    const q = str(url.searchParams.get('q')).trim().slice(0, 100); if (q.length < 2) throw new HttpError(400, 'Digite pelo menos 2 letras.');
    return tmdbCall(req, async () => ({ n: await TMDB.animeNames(q) }));
  },
  // títulos em português das obras já salvas na estante
  'GET /api/books/titles': async (req, a, url) => {
    const ids = str(url.searchParams.get('ids')).split(',').filter(i => /^olh?:OL\d{1,10}W$/.test(i)).slice(0, 40);
    if (!ids.length) throw new HttpError(400, 'Livro inválido.');
    return booksCall(req, () => BOOKS.titles(ids));
  },
  'GET /api/music/list': async (req, a, url) => {
    const sp = url.searchParams, type = str(sp.get('type')) || 'track', q = str(sp.get('q')).trim().slice(0, 100), year = str(sp.get('year')), sort = str(sp.get('sort')) || 'pop', genre = str(sp.get('genre'));
    if (!['track', 'album'].includes(type)) throw new HttpError(400, 'Tipo inválido.');
    if (year && !/^(19|20)\d{2}s?$/.test(year)) throw new HttpError(400, 'Ano inválido.');
    if (!['pop', 'new', 'old', 'top', 'trend'].includes(sort)) throw new HttpError(400, 'Ordem inválida.');
    if (genre && !GENEROS_MUSICA[genre]) throw new HttpError(400, 'Gênero inválido.');
    const per = Math.min(Math.max(parseInt(sp.get('per'), 10) || 30, 1), 40);
    return musicCall(req, () => MUSIC.list({ type, q, genre, year, sort, page: Math.min(pageNum(sp.get('page')), 20), per }));
  },
  'GET /api/music/item': async (req, a, url) => {
    const id = str(url.searchParams.get('id'));
    if (!/^(sp|it):[ta]:[A-Za-z0-9]{1,30}$/.test(id)) throw new HttpError(400, 'Música inválida.');
    return musicCall(req, async () => { const m = await MUSIC.item(id); if (!m) throw new HttpError(404, 'Música não encontrada.'); return m; });
  },
  'GET /api/gif': async (req, a, url) => {
    if (limited('gif:' + ip(req), 40, 60e3)) throw new HttpError(429, 'Muitos links seguidos. Espere um pouco.');
    let u; try { u = await GIFS.resolve(str(url.searchParams.get('u'))); } catch (e) { console.error('GIF:', e.message); throw new HttpError(502, 'O site do GIF não respondeu agora. Tente de novo.'); }
    if (!u) throw new HttpError(404, 'Não achamos um GIF nesse link. Confira se ele abre a página de um GIF do Tenor ou do Giphy.');
    return [200, { u }];
  },
  'GET /api/games/item': async (req, a, url) => {
    const id = str(url.searchParams.get('id'));
    if (!/^(igdb|rawg):\d{1,10}$/.test(id)) throw new HttpError(400, 'Jogo inválido.');
    return gamesCall(req, async () => { const g = await GAMES.item(id); if (!g) throw new HttpError(404, 'Jogo não encontrado.'); return g; });
  },
  'GET /api/tmdb/item': async (req, a, url) => {
    const id = str(url.searchParams.get('id'));
    if (!/^\d{1,9}$/.test(id)) throw new HttpError(400, 'Obra inválida.');
    return tmdbCall(req, () => TMDB.item(tmdbType(url.searchParams.get('type')), id));
  },

  // entrar ou criar conta com o Google
  'POST /api/google': async (req) => {
    if (!GOOGLE_IDS.length) throw new HttpError(503, 'O login com o Google ainda não foi configurado.');
    if (limited('google:' + ip(req), 30, 9e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const b = await readJson(req);
    const g = await verifyGoogle(str(b.credential).slice(0, 8192));
    const loginWith = async user => {
      const s = await db.getState(user.id);
      return [200, { token: await newSession(user.id, req), user: publicUser(user), state: s ? { data: JSON.parse(s.data), updatedAt: s.updated_at } : null }];
    };
    let user = await db.userByGoogle(g.sub);
    if (user) {
      if (!Number(user.email_verified) && user.email === g.email) { await db.setVerified(user.id, 1); user = await db.userById(user.id); }
      return loginWith(user);
    }
    // já existe conta com esse e-mail: liga o Google a ela (o Google confirmou que o e-mail é da pessoa)
    user = g.email ? await db.userByEmail(g.email) : null;
    if (user) {
      if (user.google_sub) throw new HttpError(409, 'Esse e-mail já está ligado a outra conta do Google.');
      // e-mail nunca confirmado: outra pessoa pode ter criado a conta com ele. A senha antiga e os
      // aparelhos conectados deixam de valer, e só quem é dono do e-mail continua com acesso.
      if (!Number(user.email_verified)) {
        await db.setPass('google$', user.id);
        await db.delOtherSessions(user.id, '');
        await db.delTokens(user.id, 'reset');
      }
      await db.setGoogle(user.id, g.sub);
      await db.setVerified(user.id, 1);
      return loginWith(await db.userById(user.id));
    }
    // conta nova: primeiro a pessoa escolhe o @
    if (!g.email) throw new HttpError(400, 'A conta do Google não informou um e-mail.');
    const nameOk = n => n.replace(new RegExp(BAD_NAME.source, 'g'), '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (b.username === undefined) return [200, { needUsername: true, suggestion: await suggestHandle(g.email, g.name), name: nameOk(g.name), email: g.email }];
    const username = cleanHandle(b.username);
    if (!USER_RE.test(username)) throw new HttpError(400, 'Usuário: 3 a 20 caracteres, só letras, números, ponto e underline.');
    if (reserved(username)) throw new HttpError(409, 'Esse @ já está em uso. Escolha outro.');
    const displayName = b.displayName ? checkName(b.displayName) : (nameOk(g.name) || username);
    const first = obj(b.state) ? stateText(b.state) : '';
    let id;
    try {
      if (await db.handleTaken(username)) throw new HttpError(409, 'Esse @ já está em uso. Escolha outro.');
      id = await db.addUser(username, username, g.email, 'google$', Date.now(), displayName, searchKey(username, displayName));
      await db.setGoogle(id, g.sub);
      await db.setVerified(id, 1);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (/UNIQUE|duplicate key/i.test(e.message)) throw new HttpError(409, 'Esse @ ou e-mail já está em uso.');
      throw e;
    }
    let state = null;
    if (first) {
      const now = Date.now();
      await db.putState(id, first, now);
      await screenReviews({ id, username_lc: username }, b.state, now);
      state = { data: b.state, updatedAt: now };
    }
    return [201, { token: await newSession(id, req), user: publicUser(await db.userById(id)), state }];
  },

  'POST /api/logout': async (req) => {
    const a = await auth(req);
    if (a) await db.delSession(a.tokenHash);
    return [204];
  },

  'GET /api/me': async (req, a) => {
    const s = await db.getState(a.user.id);
    return [200, { user: publicUser(a.user), mod: await modInfo(a.user), state: s ? { data: JSON.parse(s.data), updatedAt: s.updated_at } : null }];
  },

  'PUT /api/me': async (req, a) => {
    const b = await readJson(req);
    if (typeof b.bio === 'string') await db.setBio(b.bio.slice(0, 160), a.user.id);
    if (b.displayName !== undefined) { const dn = checkName(b.displayName); await db.setDisplayName(dn, a.user.id, searchKey(a.user.username, dn)); }
    return [200, { user: publicUser(await db.userById(a.user.id)) }];
  },

  'PUT /api/state': async (req, a) => {
    if (limited('state:' + a.user.id, 120, 6e4)) throw new HttpError(429, 'Muitas mudanças seguidas. Aguarde um pouco.');
    const b = await readJson(req);
    if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) throw new HttpError(400, 'Estado inválido.');
    const text = stateText(b.data);
    // base: versão que o aparelho tinha. Se outro aparelho salvou depois, devolve a versão nova para o site juntar as duas.
    const cur = b.base === undefined ? null : await db.stateAt(a.user.id);
    if (cur && Number(cur.updated_at) > (Number(b.base) || 0)) {
      const s = await db.getState(a.user.id);
      return [200, { conflict: true, state: { data: JSON.parse(s.data), updatedAt: s.updated_at } }];
    }
    const now = Math.max(Date.now(), cur ? Number(cur.updated_at) + 1 : 0);
    await db.putState(a.user.id, text, now);
    const held = await screenReviews(a.user, b.data, now);
    return [200, { updatedAt: now, held }];
  },

  // só a data da última versão salva: o site confere ao voltar para a aba, sem baixar a estante inteira
  'GET /api/state/version': async (req, a) => {
    const s = await db.stateAt(a.user.id);
    return [200, { updatedAt: s ? Number(s.updated_at) : 0 }];
  },

  // o @ está livre?
  'GET /api/handle': async (req, a, url) => {
    if (limited('handle:' + ip(req), 120, 6e4)) throw new HttpError(429, 'Muitas consultas. Aguarde um pouco.');
    const h = cleanHandle(url.searchParams.get('u'));
    if (!USER_RE.test(h)) return [200, { handle: h, valid: false, available: false }];
    return [200, { handle: h, valid: true, available: !reserved(h) && !(await db.handleTaken(h)) }];
  },

  'GET /api/search': async (req, a, url) => {
    if (limited('search:' + ip(req), 120, 6e4)) throw new HttpError(429, 'Muitas buscas. Aguarde um pouco.');
    const q = fold(str(url.searchParams.get('q')).trim().replace(/^@/, '')).replace(/\s+/g, ' ').slice(0, 40);
    if (q.length < 2) return [200, { users: [] }];
    const like = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
    const rows = await db.search(like, 8);
    return [200, { users: rows.map(r => ({ username: r.username, displayName: r.display_name || r.username, bio: str(r.bio).slice(0, 80) })) }];
  },

  'GET /api/profile': async (req, a, url) => {
    if (limited('profile:' + ip(req), 120, 6e4)) throw new HttpError(429, 'Muitas consultas. Aguarde um pouco.');
    const u = await db.userByHandle(cleanHandle(url.searchParams.get('u')));
    if (!u) throw new HttpError(404, 'Perfil não encontrado.');
    const s = await db.getState(u.id);
    return [200, { profile: publicProfile(u, s ? JSON.parse(s.data) : null) }];
  },

  'PUT /api/password': async (req, a) => {
    if (limited('pw:' + a.user.id, 8, 9e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const b = await readJson(req);
    const cur = str(b.current), next = str(b.next);
    // quem entrou só com o Google ainda não tem senha: pode criar uma sem a atual
    if (hasPassword(a.user) && !(await checkPassword(cur.slice(0, 200), a.user.pass))) throw new HttpError(403, 'A senha atual está errada.');
    if (next.length < 8) throw new HttpError(400, 'A nova senha precisa ter pelo menos 8 caracteres.');
    if (next.length > 200) throw new HttpError(400, 'Senha longa demais.');
    await db.setPass(await hashPassword(next), a.user.id);
    await db.delTokens(a.user.id, 'reset'); // um link de recuperação pedido antes deixa de valer
    await db.delOtherSessions(a.user.id, a.tokenHash); // sai dos outros aparelhos
    return [204];
  },

  // ---------- segurança da conta ----------
  'GET /api/sessions': async (req, a) => {
    const now = Date.now();
    const l = (await db.sessionsOf(a.user.id)).filter(x => Number(x.expires_at) > now);
    return [200, { sessions: l.map(x => ({ id: x.token_hash.slice(0, 16), device: x.device || 'Aparelho desconhecido', createdAt: Number(x.created_at), lastAt: Number(x.last_at) || Number(x.created_at), current: x.token_hash === a.tokenHash })) }];
  },
  'DELETE /api/sessions': async (req, a, url) => {
    const id = str(url.searchParams.get('id'));
    if (id === 'others') { await db.delOtherSessions(a.user.id, a.tokenHash); return [204]; }
    if (!/^[0-9a-f]{16}$/.test(id)) throw new HttpError(400, 'Aparelho inválido.');
    const s = (await db.sessionsOf(a.user.id)).find(x => x.token_hash.startsWith(id));
    if (!s) throw new HttpError(404, 'Esse aparelho já saiu da conta.');
    if (s.token_hash === a.tokenHash) throw new HttpError(400, 'Para sair deste aparelho, use "Sair da conta".');
    await db.delSession(s.token_hash);
    return [204];
  },
  'PUT /api/email': async (req, a) => {
    if (limited('email:' + a.user.id, 6, 9e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const b = await readJson(req);
    const email = str(b.email).trim().toLowerCase();
    if (!hasPassword(a.user)) throw new HttpError(403, 'Crie uma senha antes de trocar o e-mail.');
    if (!(await checkPassword(str(b.password).slice(0, 200), a.user.pass))) throw new HttpError(403, 'A senha está errada.');
    if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Digite um e-mail válido.');
    if (email === a.user.email) throw new HttpError(400, 'Esse já é o seu e-mail.');
    if (await db.userByEmail(email)) throw new HttpError(409, 'Esse e-mail já está cadastrado em outra conta.');
    try { await db.setEmail(email, a.user.id); }
    catch (e) { if (/UNIQUE|duplicate key/i.test(e.message)) throw new HttpError(409, 'Esse e-mail já está cadastrado em outra conta.'); throw e; }
    await db.delOtherSessions(a.user.id, a.tokenHash);
    return [200, { user: publicUser(await db.userById(a.user.id)) }];
  },
  // ---------- esqueci a senha ----------
  // Sempre responde igual, exista a conta ou não, para ninguém descobrir quem tem conta.
  'POST /api/password/forgot': async (req) => {
    if (!MAIL.on) throw new HttpError(503, 'A recuperação de senha por e-mail ainda não foi configurada.');
    const b = await readJson(req);
    const login = cleanHandle(b.login);
    if (!login) throw new HttpError(400, 'Digite seu @ ou e-mail.');
    if (limited('forgot-ip:' + ip(req), 10, 36e5) || limited('forgot:' + login, 3, 9e5)) throw new HttpError(429, 'Muitos pedidos seguidos. Aguarde alguns minutos.');
    const base = siteBase(req, b.site);
    const user = await db.userByLogin(login);
    if (user) {
      // o envio segue sem segurar a resposta: a demora ou um erro mostrariam que a conta existe
      mailToken(user, 'reset').then(t => MAIL.send({ to: user.email, ...resetMail(user.username, `${base}#redefinir-${t}`) }))
        .catch(e => console.error('E-mail de recuperação:', hideUrls(e.message)));
    }
    return [200, { ok: true }];
  },
  'POST /api/password/reset': async (req) => {
    if (limited('reset-ip:' + ip(req), 20, 36e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const b = await readJson(req);
    const next = str(b.password);
    if (next.length < 8) throw new HttpError(400, 'A nova senha precisa ter pelo menos 8 caracteres.');
    if (next.length > 200) throw new HttpError(400, 'Senha longa demais.');
    const user = await useToken(b.token, 'reset');
    await db.setPass(await hashPassword(next), user.id);
    // e-mail nunca confirmado: outra pessoa pode ter criado a conta com ele e ligado o próprio Google
    if (!Number(user.email_verified) && user.google_sub) await db.setGoogle(user.id, null);
    await db.delTokens(user.id, 'reset');
    await db.delOtherSessions(user.id, ''); // sai de todos os aparelhos
    await db.setVerified(user.id, 1);       // quem abriu o link provou que o e-mail é seu
    return [200, { ok: true, username: user.username }];
  },
  // ---------- verificação do e-mail ----------
  'POST /api/email/verify/send': async (req, a) => {
    if (!MAIL.on) throw new HttpError(503, 'A verificação por e-mail ainda não foi configurada.');
    if (Number(a.user.email_verified) === 1) throw new HttpError(400, 'Seu e-mail já está verificado.');
    if (limited('verify:' + a.user.id, 3, 9e5)) throw new HttpError(429, 'Você já pediu alguns e-mails. Confira a caixa de entrada e o spam, ou aguarde alguns minutos.');
    const b = await readJson(req);
    const base = siteBase(req, b.site);
    const t = await mailToken(a.user, 'verify');
    try { await MAIL.send({ to: a.user.email, ...verifyMail(a.user.username, `${base}#verificar-${t}`) }); }
    catch (e) { console.error('E-mail de verificação:', e.message); throw new HttpError(502, 'Não foi possível enviar o e-mail agora. Tente de novo em alguns minutos.'); }
    return [200, { ok: true, email: a.user.email }];
  },
  'POST /api/email/verify': async (req) => {
    if (limited('verify-ip:' + ip(req), 30, 36e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const b = await readJson(req);
    const user = await useToken(b.token, 'verify');
    await db.setVerified(user.id, 1);
    await db.delTokens(user.id, 'verify');
    return [200, { ok: true, username: user.username, email: user.email }];
  },
  'GET /api/export': async (req, a) => {
    if (limited('export:' + a.user.id, 10, 36e5)) throw new HttpError(429, 'Muitos downloads seguidos. Tente mais tarde.');
    const s = await db.getState(a.user.id);
    const u = a.user;
    return [200, { exportadoEm: new Date().toISOString(), conta: { usuario: u.username, nome: u.display_name || u.username, email: u.email, bio: u.bio, criadaEm: new Date(Number(u.created_at)).toISOString(), google: !!u.google_sub, emailVerificado: Number(u.email_verified) === 1 }, estante: s ? JSON.parse(s.data) : null }];
  },
  'POST /api/account/delete': async (req, a) => {
    if (limited('del:' + a.user.id, 6, 9e5)) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    const b = await readJson(req);
    if (cleanHandle(b.confirm) !== a.user.username_lc) throw new HttpError(400, 'Digite o seu @ para confirmar.');
    if (hasPassword(a.user) && !(await checkPassword(str(b.password).slice(0, 200), a.user.pass))) throw new HttpError(403, 'A senha está errada.');
    // o @ de quem é dono do site dá todas as permissões: se ficasse livre, quem o pegasse viraria dono
    if (owners().has(a.user.username_lc)) throw new HttpError(403, 'Esta conta é dona do site. Antes de excluir, tire o @ dela de MOD_OWNER no servidor.');
    // o @ volta a ficar livre: sem isto, quem o pegasse herdaria os comentários das avaliações antigas
    await db.delReviewsOf(a.user.username_lc);
    await db.delUser(a.user.id); // apaga junto as sessões, a estante e os comentários
    stateCache.delete(a.user.id);
    feedChanged();
    return [204];
  },
};

// ---------- atividade de todos os perfis (aba "Atividade" do site) ----------
// Monta a lista a partir das estantes salvas: resenhas, registros (visto/concluído) e favoritos.
// Curtidas vêm do campo lk de cada estante, com chaves "@usuario:chave-da-resenha".
const FEED_USERS = 400, FEED_MAX = 300, FEED_TTL = 30000;
const AVATAR_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=]+)$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOG_VERBS = new Set(['assistiu', 'concluiu']);
let feedCache = null, feedLikes = {};
// As estantes podem ter fotos de centenas de KB. Para não baixar todas do banco a cada atualização,
// guardamos na memória só o que a lista usa e relemos apenas as que mudaram.
const stateCache = new Map(); // id da conta -> { at, d }
function slimState(data) {
  let d; try { d = obj(JSON.parse(data)); } catch { d = null; }
  if (!d) return {};
  const cat = (Array.isArray(d.cat) ? d.cat : []).filter(obj).map(({ id, t, y, p, h, b, g }) => ({ id, t, y, p, h, b, g }));
  return { lib: d.lib, rev: d.rev, act: d.act, lk: d.lk, cat, avp: avPub(str((obj(d.pf) || {}).av)) };
}
async function cachedStates(heads) {
  const old = heads.filter(h => (stateCache.get(h.user_id) || {}).at !== Number(h.updated_at));
  for (let i = 0; i < old.length; i += 20) {
    for (const s of await db.statesOf(old.slice(i, i + 20).map(h => h.user_id))) stateCache.set(Number(s.user_id), { at: Number(s.updated_at), d: slimState(s.data) });
  }
  return id => (stateCache.get(id) || {}).d || {};
}
let feedBusy = null, feedGen = 0;
async function getFeed() {
  while (!feedCache || feedCache.at + FEED_TTL < Date.now()) {
    // várias visitas ao mesmo tempo esperam a mesma atualização
    feedBusy = feedBusy || (async () => {
      const gen = feedGen, heads = await db.recentHeads(FEED_USERS), of = await cachedStates(heads);
      const f = buildFeed(heads.map(h => ({ ...h, d: of(h.user_id) })), await hiddenSet());
      const ids = new Set(heads.map(h => h.user_id));
      if (stateCache.size > FEED_USERS * 3) for (const id of stateCache.keys()) if (!ids.has(id)) stateCache.delete(id);
      if (gen === feedGen) feedCache = f;
      return f;
    })().finally(() => { feedBusy = null; });
    const f = await feedBusy;
    if (!feedCache) return f;
  }
  return feedCache;
}
function feedChanged() { feedCache = null; feedGen++; }
const avTag = av => crypto.createHash('sha1').update(av).digest('base64url').slice(0, 10);
// o recorte de um GIF fica no fim do endereço (#c=esquerda-topo-largura-altura); o site aplica na hora de mostrar
const avCut = av => { const i = av.lastIndexOf('#c='); return i < 0 ? [av, ''] : [av.slice(0, i), /^#c=\d{1,5}(-\d{1,5}){3}$/.test(av.slice(i)) ? av.slice(i) : '']; };
// foto de perfil para as listas: link do GIF, ou só uma etiqueta quando a foto está guardada no banco
const avPub = av => { const [u, c] = avCut(av); return AVATAR_RE.test(u) ? avTag(u) + c : GIF_RE.test(u) ? u + c : ''; };
const PEOPLE_MAX = 40;
/* nota de 0 a 5, de meia em meia estrela */
const nota = v => Math.max(0, Math.min(5, Math.round((Number(v) || 0) * 2) / 2));
/* atividade sem resenha também abre e recebe curtidas e comentários: n_<obra> é a nota ou o registro, f_<obra> é o favorito */
const ACT_KEY = /^([nf])_(\w{1,38})$/;
const actKey = (p, id, l) => (l && (p === 'f' ? l.f : nota(l.r) || l.s === 'done') && ACT_KEY.test(p + '_' + id) ? p + '_' + id : '');
export function buildFeed(rows, hidden = new Set()) {
  const ev = [], users = {}, cat = {}, likes = {}, people = [];
  for (const row of rows) {
    let d = row.d; if (!d) try { d = obj(JSON.parse(row.data)); } catch { d = null; }
    if (!d) continue;
    const h = String(row.username).toLowerCase();
    const lk = obj(d.lk) || {};
    for (const k of Object.keys(lk)) { const m = /^@([a-z0-9._]{3,20}):(.{1,80})$/.exec(k); if (m && m[1] !== h) likes[k] = (likes[k] || 0) + 1; }
    const lib = obj(d.lib) || {}, rev = obj(d.rev) || {}, mine = [];
    const cats = new Map((Array.isArray(d.cat) ? d.cat : []).filter(x => obj(x) && typeof x.id === 'string').map(x => [x.id, x]));
    const revDays = new Set(), revKeys = new Set();
    for (const [id, list] of Object.entries(rev)) {
      if (!okId(id) || !Array.isArray(list)) continue;
      for (const r of list) {
        if (!obj(r) || r.u !== 'me' || !str(r.t).trim()) continue;
        const k = str(r.k).slice(0, 80), m = /^me(\d{12,14})$/.exec(k);
        const ts = m ? Number(m[1]) : DAY_RE.test(str(r.d)) ? Date.parse(r.d + 'T12:00:00Z') : 0;
        if (!ts || hidden.has(h + ':' + k)) continue;
        // chave repetida (só a primeira passa pela triagem) ou fora do formato: não entra sem conferir o texto
        if (REV_KEY.test(k) ? revKeys.has(k) : screen(r.t).action !== 'ok') continue;
        revKeys.add(k);
        if (DAY_RE.test(str(r.d))) revDays.add(id + '|' + r.d);
        mine.push({ t: 'review', id, ts, r: nota(r.r), x: str(r.t).slice(0, 1500), k: REV_KEY.test(k) ? k : '', d: DAY_RE.test(str(r.d)) ? r.d : '', e: r.e ? 1 : 0 });
      }
    }
    const logged = new Set();
    for (const a of (Array.isArray(d.act) ? d.act : []).slice(0, 400)) {
      if (!obj(a) || a.u !== 'me' || !okId(a.id) || typeof a.ts !== 'number' || a.x) continue;
      const t = LOG_VERBS.has(a.t) ? 'log' : a.t === 'favoritou' ? 'fav' : null;
      if (!t) continue;
      if (t === 'log') logged.add(a.id);
      const l = obj(lib[a.id]) || {};
      mine.push({ t, id: a.id, ts: a.ts, r: t === 'log' ? nota(a.r || l.r) : 0, d: t === 'log' && DAY_RE.test(str(l.d)) ? l.d : '', k: actKey(t === 'fav' ? 'f' : 'n', a.id, l) });
    }
    for (const [id, l] of Object.entries(lib)) {
      if (!okId(id) || !obj(l) || l.s !== 'done' || !DAY_RE.test(str(l.d)) || logged.has(id) || revDays.has(id + '|' + l.d)) continue;
      mine.push({ t: 'log', id, ts: Date.parse(l.d + 'T12:00:00Z'), r: nota(l.r), d: l.d, k: actKey('n', id, l) });
    }
    const pf = obj(d.pf) || {}, av = str(pf.av);
    users[h] = { n: row.display_name || row.username, h: row.username, av: d.avp === undefined ? avPub(av) : d.avp };
    people.push({ u: h, a: mine.length, o: Object.keys(lib).length });
    if (!mine.length) continue;
    mine.sort((a, b) => b.ts - a.ts);
    for (const e of mine.slice(0, 60)) {
      e.u = h; ev.push(e);
      const c = cats.get(e.id);
      if (c && !cat[e.id]) cat[e.id] = pubCat(c);
    }
  }
  ev.sort((a, b) => b.ts - a.ts);
  const out = ev.slice(0, FEED_MAX);
  for (const e of out) if (e.k) e.n = likes['@' + e.u + ':' + e.k] || 0;
  /* perfis para sugerir: os mais ativos e com estante maior, mesmo sem atividade recente */
  const pp = people.sort((a, b) => b.a - a.a || b.o - a.o).slice(0, PEOPLE_MAX);
  const used = new Set([...out.map(e => e.u), ...pp.map(x => x.u)]), ids = new Set(out.map(e => e.id));
  feedLikes = likes;
  return { events: out, users: Object.fromEntries(Object.entries(users).filter(([k]) => used.has(k))), people: pp, cat: Object.values(cat).filter(c => ids.has(c.id)), at: Date.now() };
}
routes['GET /api/feed'] = async (req) => {
  if (limited('feed:' + ip(req), 60, 6e4)) throw new HttpError(429, 'Muitas consultas. Aguarde um pouco.');
  const f = await getFeed(), cc = {};
  for (const x of await db.commentCounts()) cc[x.review_user + ':' + x.review_key] = Number(x.n);
  return [200, { ...f, events: f.events.map(e => (e.k ? { ...e, c: cc[e.u + ':' + e.k] || 0 } : e)) }];
};

// ---------- uma avaliação aberta, com comentários ----------
const avOf = data => { let av = ''; try { av = str((obj(obj(JSON.parse(data)) && JSON.parse(data).pf) || {}).av); } catch { av = ''; } return avPub(av); };
async function findReview(handle, key) {
  const u = await db.userByHandle(cleanHandle(handle));
  const nk = ACT_KEY.exec(str(key));
  if (!u || !(nk || /^me\d{6,14}$|^me-?\d{1,12}$/.test(str(key)))) return null;
  const s = await db.getState(u.id);
  let d = null; try { d = obj(JSON.parse(s.data)); } catch { d = null; }
  if (!d) return null;
  if (nk) {
    const fav = nk[1] === 'f', id = nk[2], lib = obj(d.lib) || {}, l = Object.hasOwn(lib, id) ? obj(lib[id]) : null;
    if (!actKey(nk[1], id, l)) return null;
    const c = (Array.isArray(d.cat) ? d.cat : []).find(x => obj(x) && x.id === id);
    const a = (Array.isArray(d.act) ? d.act : []).find(x => obj(x) && x.u === 'me' && x.id === id && !x.x && typeof x.ts === 'number' && (fav ? x.t === 'favoritou' : LOG_VERBS.has(x.t) || x.t === 'avaliou'));
    const day = !fav && DAY_RE.test(str(l.d)) ? l.d : '';
    return { u, review: { id, x: '', r: fav ? 0 : nota(l.r), d: day, e: 0, ts: a ? a.ts : day ? Date.parse(day + 'T12:00:00Z') : 0, f: l.f ? 1 : 0 },
      cat: c && okId(c.id) ? pubCat(c) : null, av: avOf(s.data) };
  }
  for (const [id, list] of Object.entries(obj(d.rev) || {})) {
    if (!Array.isArray(list) || !okId(id)) continue;
    const r = list.find(x => obj(x) && x.u === 'me' && x.k === key && str(x.t).trim());
    if (!r) continue;
    const c = (Array.isArray(d.cat) ? d.cat : []).find(x => obj(x) && x.id === id);
    const l = obj(obj(d.lib) && d.lib[id]) || {};
    const m = /^me(\d{12,14})$/.exec(key);
    return { u, review: { id, x: str(r.t).slice(0, 5000), r: nota(r.r), d: DAY_RE.test(str(r.d)) ? r.d : '', e: r.e ? 1 : 0, ts: m ? Number(m[1]) : 0, f: l.f ? 1 : 0 },
      cat: c && okId(c.id) ? pubCat(c) : null, av: avOf(s.data) };
  }
  return null;
}
const pubComment = c => ({ id: c.id, u: c.username, n: c.display_name || c.username, av: c.av === undefined ? avOf(c.data || '') : c.av, x: c.body, ts: Number(c.created_at), ...(c.status && c.status !== 'ok' ? { held: 1 } : {}) });
routes['GET /api/review'] = async (req, a, url) => {
  if (limited('review:' + ip(req), 120, 6e4)) throw new HttpError(429, 'Muitas consultas. Aguarde um pouco.');
  const h = cleanHandle(url.searchParams.get('u')), k = str(url.searchParams.get('k')).slice(0, 40);
  const f = await findReview(h, k);
  if (!f) throw new HttpError(404, 'Essa avaliação não existe mais.');
  const viewer = await auth(req).catch(() => null), fl = await db.flag(f.u.username_lc, k);
  const isAuthor = viewer && viewer.user.id === f.u.id, isMod = viewer && (await can(viewer.user, 'comments'));
  if (fl && fl.status !== 'ok' && !isAuthor && !isMod) throw new HttpError(404, fl.status === 'held' ? 'Essa avaliação está em análise pela moderação.' : 'Essa avaliação não existe mais.');
  await getFeed();
  const lk = feedLikes['@' + f.u.username_lc + ':' + k] || 0;
  const vid = viewer ? viewer.user.id : 0;
  const rows = (await db.comments(f.u.username_lc, k)).filter(c => c.status === 'ok' || Number(c.author_id) === vid || isMod);
  const authors = new Map(rows.filter(c => c.updated_at).map(c => [Number(c.author_id), { user_id: Number(c.author_id), updated_at: c.updated_at }]));
  const of = await cachedStates([...authors.values()]);
  const comments = rows.map(c => pubComment({ ...c, av: (authors.has(Number(c.author_id)) && of(Number(c.author_id)).avp) || '' }));
  return [200, { review: { ...f.review, k, u: f.u.username, n: f.u.display_name || f.u.username, av: f.av, likes: lk, held: fl && fl.status !== 'ok' ? fl.status : '' }, cat: f.cat, comments }];
};
routes['POST /api/comments'] = async (req, a) => {
  if (limited('comment:' + a.user.id, 20, 6e4)) throw new HttpError(429, 'Você comentou muitas vezes seguidas. Aguarde um pouco.');
  const b = await readJson(req);
  const text = str(b.t).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new HttpError(400, 'Escreva um comentário.');
  if (text.length > 1000) throw new HttpError(400, 'O comentário pode ter até 1000 caracteres.');
  const f = await findReview(b.u, str(b.k).slice(0, 40));
  if (!f) throw new HttpError(404, 'Essa avaliação não existe mais.');
  const fl = await db.flag(f.u.username_lc, str(b.k));
  if (fl && fl.status !== 'ok' && f.u.id !== a.user.id) throw new HttpError(404, 'Essa avaliação está em análise pela moderação.');
  const last = lastComment.get(a.user.id), now = Date.now();
  if (last && last.t === text.toLowerCase() && now - last.at < 10 * 60e3) throw new HttpError(400, 'Você já enviou esse comentário.');
  const sc = screen(text);
  if (sc.action === 'block') throw new HttpError(400, 'Seu comentário não foi publicado: ' + sc.reasons.join(', ') + '.');
  lastComment.set(a.user.id, { t: text.toLowerCase(), at: now });
  const held = sc.action === 'review', id = await db.addComment(f.u.username_lc, str(b.k), a.user.id, text, now, held ? 'held' : 'ok', sc.reasons.join(', '));
  if (!held && f.u.id !== a.user.id) await notify(f.u.id, 'comment', { u: a.user.username, n: a.user.display_name || a.user.username, ru: f.u.username_lc, rk: str(b.k), x: excerpt(text) });
  const s = await db.getState(a.user.id);
  return [201, { held, comment: pubComment({ id, body: text, created_at: now, username: a.user.username, display_name: a.user.display_name, data: s ? s.data : '', status: held ? 'held' : 'ok' }) }];
};
routes['DELETE /api/comments'] = async (req, a, url) => {
  const c = await db.commentById(Number(url.searchParams.get('id')) || 0);
  if (!c) return [204, undefined];
  if (Number(c.author_id) !== a.user.id && c.review_user !== a.user.username_lc && !(await can(a.user, 'comments'))) throw new HttpError(403, 'Você só pode apagar os seus comentários ou os da sua avaliação.');
  await db.delComment(c.id);
  return [204, undefined];
};

// ---------- moderação ----------
// MOD_OWNER: @ (ou vários, separados por vírgula) de quem é dono do site. O dono tem todas as
// permissões e é o único que adiciona, edita e remove moderadores.
const PERMS = ['review', 'catalog', 'comments', 'support'];
const SUB_CATS = ['jogo', 'filme', 'serie', 'anime', 'livro', 'manga', 'hq', 'musica'];
const owners = () => new Set(str(process.env.MOD_OWNER).split(/[\s,;]+/).map(x => x.replace(/^@/, '').toLowerCase()).filter(Boolean));
const cleanPerms = v => PERMS.filter(p => (Array.isArray(v) ? v : str(v).split(',')).includes(p));
async function modInfo(u) {
  if (owners().has(u.username_lc)) return { owner: true, perms: [...PERMS] };
  const m = await db.modOf(u.id);
  if (!m) return null;
  const perms = cleanPerms(m.perms);
  return perms.length ? { owner: false, perms } : null;
}
async function can(u, perm) { const m = await modInfo(u); return !!m && (perm === 'owner' ? m.owner : m.perms.includes(perm)); }
async function need(a, perm) { if (!(await can(a.user, perm))) throw new HttpError(403, perm === 'owner' ? 'Só o dono do site pode mexer na equipe de moderação.' : 'Você não tem permissão para isso.'); }
const clip = (v, n) => str(v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
function subFields(b) {
  const c = str(b.c), t = clip(b.t, 120), y = str(b.y).replace(/\D/g, '').slice(0, 4), au = clip(b.b, 120);
  const d = str(b.d).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000);
  if (!SUB_CATS.includes(c)) throw new HttpError(400, 'Escolha uma categoria.');
  if (!t) throw new HttpError(400, 'Informe o título.');
  if (d.length < 20) throw new HttpError(400, 'A descrição precisa ter pelo menos 20 caracteres.');
  if (y && (+y < 1800 || +y > new Date().getFullYear() + 5)) throw new HttpError(400, 'Ano inválido.');
  return { c, t, y, au, d };
}
function cleanLink(v) {
  const l = str(v).trim().slice(0, 500);
  if (!l) return '';
  try { const u = new URL(l); if (u.protocol === 'https:' || u.protocol === 'http:') return u.href; } catch { /* inválido */ }
  throw new HttpError(400, 'O link precisa começar com https://');
}
const pubSub = (x, full) => ({ id: x.id, c: x.cat, t: x.title, y: x.year, b: x.author, d: x.descr, p: x.cover || '', status: x.status, reason: x.reason, at: Number(x.created_at), rat: Number(x.reviewed_at) || 0,
  ...(full ? { l: x.link, u: x.username || null, n: x.display_name || x.username || null, rev: x.reviewer || null } : {}) });
let catCache = null, COVERS = null;
// notificações: cada perfil recebe as da própria rede (comentários, respostas da moderação)
const notify = (uid, kind, data) => (uid ? db.addNote(uid, kind, JSON.stringify(data), Date.now()).catch(e => console.error(hideUrls(e && e.stack || e))) : Promise.resolve());
const excerpt = t => { t = str(t).replace(/\s+/g, ' ').trim(); return t.length > 120 ? t.slice(0, 117) + '…' : t; };
routes['GET /api/notifications'] = async (req, a) => [200, { items: (await db.notes(a.user.id)).map(n => { let d = {}; try { d = JSON.parse(n.data); } catch { d = {}; } return { id: n.id, kind: n.kind, data: d, at: Number(n.created_at), read: Number(n.read) === 1 }; }), unread: await db.unread(a.user.id) }];
routes['POST /api/notifications/read'] = async (req, a) => { const b = await readJson(req); await db.readNotes(a.user.id, Number(b.id) || 0); return [200, { unread: await db.unread(a.user.id) }]; };
routes['GET /api/mod/covers'] = async (req, a, url) => {
  if (!(await can(a.user, 'review')) && !(await can(a.user, 'catalog'))) throw new HttpError(403, 'Você não tem permissão para isso.');
  if (limited('covers:' + a.user.id, 60, 6e4)) throw new HttpError(429, 'Muitas buscas seguidas. Aguarde um pouco.');
  const x = await db.subById(Number(url.searchParams.get('id')) || 0);
  if (!x) throw new HttpError(404, 'Esse pedido não existe mais.');
  const q = clip(url.searchParams.get('q'), 100) || x.title;
  COVERS = COVERS || COVERS_LATE();
  return [200, await COVERS.find(str(url.searchParams.get('c')) || x.cat, q, str(url.searchParams.get('y')) || x.year)];
};
function setCoverFrom(b) { if (b.cover === undefined) return undefined; try { return cleanCover(b.cover); } catch (e) { throw new HttpError(400, e.message); } }

routes['POST /api/submissions'] = async (req, a) => {
  if (limited('sub:' + a.user.id, 10, 3600e3)) throw new HttpError(429, 'Você enviou muitos pedidos seguidos. Tente de novo mais tarde.');
  const b = await readJson(req), f = subFields(b), l = cleanLink(b.l);
  if ((await db.pendingOf(a.user.id)) >= 20) throw new HttpError(429, 'Você já tem 20 pedidos esperando análise. Aguarde a resposta deles.');
  const id = await db.addSub(a.user.id, f.c, f.t, f.y, f.au, f.d, l, Date.now());
  return [201, { submission: pubSub(await db.subById(id)) }];
};
routes['GET /api/submissions/mine'] = async (req, a) => [200, { submissions: (await db.subsOf(a.user.id)).map(x => pubSub(x)) }];
routes['GET /api/catalog'] = async () => {
  if (!catCache || Date.now() - catCache.at > 60e3) catCache = { at: Date.now(), items: (await db.subs('approved', 2000)).map(x => pubSub(x)).map(({ status, reason, rat, ...x }) => x) };
  return [200, { items: catCache.items }];
};

routes['GET /api/mod/overview'] = async (req, a) => {
  const m = await modInfo(a.user);
  if (!m) throw new HttpError(403, 'Você não faz parte da moderação.');
  const counts = Object.fromEntries((await db.subCounts()).map(x => [x.status, Number(x.n)]));
  if (m.perms.includes('comments')) counts.held = (await db.heldComments()).length + (await db.flagsByStatus('held')).length;
  counts.sugs = await db.sugsNew(sugSince());
  if (m.perms.includes('support')) counts.sup = await db.supsOpen(supSince());
  return [200, { mod: m, counts, ownerConfigured: owners().size > 0 }];
};
// sugestões para o site (menu "Sugestões"): qualquer pessoa com conta envia, toda a moderação lê
routes['POST /api/suggestions'] = async (req, a) => {
  if (limited('sug:' + a.user.id, 5, 3600e3)) throw new HttpError(429, 'Você enviou muitas sugestões seguidas. Tente de novo mais tarde.');
  const b = await readJson(req), t = str(b.t).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length < 10) throw new HttpError(400, 'Escreva um pouco mais: a sugestão precisa ter pelo menos 10 caracteres.');
  if (t.length > 1000) throw new HttpError(400, 'A sugestão pode ter no máximo 1000 caracteres.');
  const sc = screen(t);
  if (sc.action === 'block') throw new HttpError(400, `Essa sugestão não pode ser enviada: ${sc.reasons.join(', ')}.`);
  if ((await db.sugsOf(a.user.id, sugSince())) >= 20) throw new HttpError(429, 'Você já enviou 20 sugestões nos últimos dias. Aguarde um pouco para enviar outra.');
  await db.addSug(a.user.id, t, Date.now());
  return [201, { ok: true }];
};
async function needMod(a) { if (!(await modInfo(a.user))) throw new HttpError(403, 'Você não faz parte da moderação.'); }
routes['GET /api/mod/suggestions'] = async (req, a) => {
  await needMod(a);
  return [200, { days: SUG_DAYS, suggestions: (await db.sugs(sugSince())).map(x => ({ id: x.id, t: x.body, u: x.username, n: x.display_name || x.username, at: x.created_at, exp: x.created_at + SUG_DAYS * 864e5, read: Number(x.read) === 1 })) }];
};
routes['POST /api/mod/suggestions/read'] = async (req, a) => { await needMod(a); await db.readSug(Number((await readJson(req)).id) || 0); return [200, { ok: true }]; };
routes['DELETE /api/mod/suggestions'] = async (req, a, url) => { await needMod(a); await db.delSug(Number(url.searchParams.get('id')) || 0); return [204]; };
// ---------- suporte (menu "Suporte") ----------
// Quem tem conta recebe a resposta no site (sininho e "Minhas mensagens"). Quem não consegue entrar
// deixa um e-mail e recebe por lá. Só vê as mensagens quem tem a permissão "support".
const SUP_TOPICS = { conta: 'Conta e acesso', erro: 'Erro no site', estante: 'Biblioteca e avaliações', denuncia: 'Denúncia', pix: 'Apoio e Pix', outro: 'Outro assunto' };
const cleanMsg = v => str(v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim();
const pubSup = x => ({ id: x.id, c: x.topic, t: x.body, status: x.status, r: x.reply, at: x.created_at, rat: Number(x.replied_at) || 0 });
routes['POST /api/support'] = async (req) => {
  const b = await readJson(req), a = await auth(req);
  if (!a && req.headers.authorization) throw new HttpError(401, 'Sessão expirada. Entre de novo.');
  const t = cleanMsg(b.t), topic = str(b.c), email = a ? '' : str(b.email).trim().toLowerCase();
  if (!Object.hasOwn(SUP_TOPICS, topic)) throw new HttpError(400, 'Escolha um assunto.');
  if (!a && (!EMAIL_RE.test(email) || email.length > 254)) throw new HttpError(400, 'Digite um e-mail válido para receber a resposta.');
  if (t.length < 10) throw new HttpError(400, 'Escreva um pouco mais: a mensagem precisa ter pelo menos 10 caracteres.');
  if (t.length > 2000) throw new HttpError(400, 'A mensagem pode ter no máximo 2000 caracteres.');
  // aqui só barra spam de links: quem denuncia uma ofensa pode precisar citar o texto
  if ((t.match(/https?:\/\/|www\./gi) || []).length > 5) throw new HttpError(400, 'A mensagem tem links demais. Deixe no máximo 5.');
  if (limited('sup:' + (a ? a.user.id : 'ip:' + ip(req)), a ? 5 : 3, 36e5) || (!a && limited('sup-sem-login', 100, 864e5))) throw new HttpError(429, 'Muitas mensagens seguidas. Tente de novo mais tarde.');
  await db.addSup(a ? a.user.id : null, email, topic, t, Date.now());
  return [201, { ok: true }];
};
routes['GET /api/support/mine'] = async (req, a) => [200, { days: SUP_DAYS, messages: (await db.supsOf(a.user.id, supSince())).map(pubSup) }];
routes['GET /api/mod/support'] = async (req, a, url) => {
  await need(a, 'support');
  const list = await db.sups(url.searchParams.get('status') !== 'done', supSince());
  return [200, { days: SUP_DAYS, mail: MAIL.on, messages: list.map(x => ({ ...pubSup(x), u: x.username || null, n: x.display_name || x.username || null, e: x.email, rev: x.replier || null })) }];
};
routes['POST /api/mod/support/reply'] = async (req, a) => {
  await need(a, 'support');
  const b = await readJson(req), x = await db.supById(Number(b.id) || 0), r = cleanMsg(b.t);
  if (!x) throw new HttpError(404, 'Essa mensagem não existe mais.');
  if (r.length < 2) throw new HttpError(400, 'Escreva a resposta.');
  if (r.length > 2000) throw new HttpError(400, 'A resposta pode ter no máximo 2000 caracteres.');
  if (!x.user_id && !MAIL.on) throw new HttpError(503, 'O envio de e-mails não está ligado no servidor.');
  if (!(await db.setSup(x.id, 'open', 'answered', r, a.user.id, Date.now()))) throw new HttpError(409, 'Essa mensagem já foi respondida ou encerrada por outra pessoa.');
  if (x.user_id) await notify(x.user_id, 'sup', { x: excerpt(r) });
  else {
    try { await MAIL.send({ to: x.email, ...supportMail(x.body, r) }); }
    catch (e) {
      console.error('Suporte:', hideUrls(e.message));
      await db.setSup(x.id, 'answered', 'open', '', null, 0); // não saiu: volta para a fila
      throw new HttpError(502, 'O e-mail não foi enviado. A mensagem continua em aberto, tente de novo.');
    }
  }
  return [200, { ok: true }];
};
routes['POST /api/mod/support/close'] = async (req, a) => {
  await need(a, 'support');
  if (!(await db.setSup(Number((await readJson(req)).id) || 0, 'open', 'closed', '', a.user.id, Date.now()))) throw new HttpError(409, 'Essa mensagem já foi respondida ou encerrada por outra pessoa.');
  return [200, { ok: true }];
};
routes['DELETE /api/mod/support'] = async (req, a, url) => { await need(a, 'support'); await db.delSup(Number(url.searchParams.get('id')) || 0); return [204]; };
routes['GET /api/mod/submissions'] = async (req, a, url) => {
  const st = str(url.searchParams.get('status')) || 'pending';
  if (!['pending', 'approved', 'rejected', 'removed'].includes(st)) throw new HttpError(400, 'Status inválido.');
  if (st === 'approved') { if (!(await can(a.user, 'review')) && !(await can(a.user, 'catalog'))) throw new HttpError(403, 'Você não tem permissão para isso.'); }
  else await need(a, st === 'pending' || st === 'rejected' ? 'review' : 'catalog');
  return [200, { submissions: (await db.subs(st, 300)).map(x => pubSub(x, true)) }];
};
routes['POST /api/mod/submissions/decide'] = async (req, a) => {
  const b = await readJson(req), x = await db.subById(Number(b.id) || 0);
  if (!x) throw new HttpError(404, 'Esse pedido não existe mais.');
  const act = str(b.action), reason = clip(b.reason, 300);
  if (act === 'approve' || act === 'reject') {
    await need(a, 'review');
    if (x.status !== 'pending') throw new HttpError(409, 'Esse pedido já foi analisado por outra pessoa.');
    if (act === 'reject' && !reason) throw new HttpError(400, 'Escreva o motivo da recusa. Quem enviou vai ver.');
    const cv = act === 'approve' ? setCoverFrom(b) : undefined;
    if (act === 'approve' && b.edit) { const f = subFields(b.edit); await db.editSub(x.id, f.c, f.t, f.y, f.au, f.d); }
    if (cv !== undefined) await db.setCover(x.id, cv);
    await db.decideSub(x.id, act === 'approve' ? 'approved' : 'rejected', reason, a.user.id, Date.now());
    const y = await db.subById(x.id);
    await notify(x.user_id, 'sub', { id: x.id, t: y.title, status: y.status, reason });
  } else if (act === 'unapprove') {
    // desfazer uma aprovação feita sem querer: a obra sai do catálogo e volta para a fila
    await need(a, 'review');
    if (x.status !== 'approved') throw new HttpError(409, 'Essa obra não está aprovada.');
    await db.decideSub(x.id, 'pending', '', null, 0);
    await notify(x.user_id, 'sub', { id: x.id, t: x.title, status: 'pending', reason: '' });
  } else if (act === 'edit') {
    await need(a, 'catalog');
    if (x.status !== 'approved') throw new HttpError(409, 'Só dá para editar obras que já estão no catálogo.');
    const cv = setCoverFrom(b), f = subFields(b.edit || {}); await db.editSub(x.id, f.c, f.t, f.y, f.au, f.d);
    if (cv !== undefined) await db.setCover(x.id, cv);
  } else if (act === 'remove' || act === 'restore') {
    await need(a, 'catalog');
    if (act === 'remove' && x.status !== 'approved') throw new HttpError(409, 'Essa obra não está no catálogo.');
    if (act === 'restore' && x.status !== 'removed') throw new HttpError(409, 'Essa obra não foi removida.');
    if (act === 'remove' && !reason) throw new HttpError(400, 'Escreva o motivo da remoção.');
    await db.decideSub(x.id, act === 'remove' ? 'removed' : 'approved', act === 'remove' ? reason : '', a.user.id, Date.now());
    await notify(x.user_id, 'sub', { id: x.id, t: x.title, status: act === 'remove' ? 'removed' : 'approved', reason: act === 'remove' ? reason : '' });
  } else throw new HttpError(400, 'Ação inválida.');
  catCache = null;
  return [200, { submission: pubSub(await db.subById(x.id), true) }];
};
routes['GET /api/mod/comments'] = async (req, a) => {
  await need(a, 'comments');
  return [200, { comments: (await db.recentComments(200)).map(c => ({ id: c.id, t: c.body, at: Number(c.created_at), u: c.username, n: c.display_name || c.username, ru: c.review_user, rk: c.review_key })) }];
};

// equipe: só o dono
async function previewUser(u) {
  const s = await db.getState(u.id);
  let lib = 0;
  try { const d = s ? JSON.parse(s.data) : null; lib = d && d.lib ? Object.keys(d.lib).length : 0; } catch { /* estado inválido */ }
  const m = await db.modOf(u.id);
  return { username: u.username, displayName: u.display_name || u.username, createdAt: Number(u.created_at), emailVerified: Number(u.email_verified) === 1, library: lib,
    owner: owners().has(u.username_lc), perms: m ? cleanPerms(m.perms) : [] };
}
routes['GET /api/mod/user'] = async (req, a, url) => {
  await need(a, 'owner');
  const u = await db.userByHandle(cleanHandle(url.searchParams.get('u')));
  if (!u) throw new HttpError(404, 'Não existe nenhum perfil com esse @.');
  return [200, { user: await previewUser(u) }];
};
routes['GET /api/mod/team'] = async (req, a) => {
  await need(a, 'owner');
  return [200, { owners: [...owners()], team: (await db.mods()).map(m => ({ username: m.username, displayName: m.display_name || m.username, perms: cleanPerms(m.perms), since: Number(m.created_at) })) }];
};
routes['POST /api/mod/team'] = async (req, a) => {
  await need(a, 'owner');
  const b = await readJson(req), h = cleanHandle(b.username), perms = cleanPerms(b.perms);
  const u = await db.userByHandle(h);
  if (!u) throw new HttpError(404, 'Não existe nenhum perfil com esse @.');
  // confirmação: o dono precisa digitar de novo o @ exato da pessoa
  if (cleanHandle(b.confirm) !== u.username_lc) throw new HttpError(400, 'O @ digitado na confirmação não confere. Ninguém foi adicionado.');
  if (owners().has(u.username_lc)) throw new HttpError(400, 'Essa pessoa já é dona do site e tem todas as permissões.');
  if (!perms.length) throw new HttpError(400, 'Escolha pelo menos uma permissão.');
  const had = await db.modOf(u.id);
  if (had && b.add) throw new HttpError(409, 'Essa pessoa já é moderadora. Edite as permissões dela na lista.');
  await db.setMod(u.id, perms.join(','), a.user.id, Date.now());
  return [200, { user: await previewUser(u) }];
};
routes['DELETE /api/mod/team'] = async (req, a, url) => {
  await need(a, 'owner');
  const u = await db.userByHandle(cleanHandle(url.searchParams.get('u')));
  if (u) await db.delMod(u.id);
  return [204, undefined];
};

// ---------- triagem automática (automod.js) ----------
const lastComment = new Map();
const revHash = t => crypto.createHash('sha1').update(t).digest('base64url').slice(0, 16);
async function hiddenSet() { return new Set((await db.hiddenFlags()).map(x => x.review_user + ':' + x.review_key)); }
// confere as resenhas da pessoa a cada vez que a estante é salva: só o texto novo ou alterado passa pela triagem
async function screenReviews(u, data, now) {
  const d = obj(data) || {}, ulc = u.username_lc, flags = new Map((await db.flagsOf(ulc)).map(f => [f.review_key, f])), seen = new Set();
  let changed = false;
  for (const [id, list] of Object.entries(obj(d.rev) || {})) {
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      if (!obj(r) || r.u !== 'me') continue;
      const k = str(r.k).slice(0, 40), t = str(r.t).trim();
      // a mesma chave duas vezes: vale a primeira, que é a que aparece no site
      if (!REV_KEY.test(k) || !t || seen.has(k)) continue;
      seen.add(k);
      const h = revHash(t), f = flags.get(k);
      if (f && f.hash === h) continue;
      const sc = screen(t);
      // a moderação ocultou e a pessoa mudou o texto: volta para a fila em vez de reaparecer sozinha
      if (f && f.status === 'removed' && sc.action === 'ok') { sc.action = 'review'; sc.reasons.push('editada depois de ser ocultada'); }
      if (sc.action === 'ok') { if (f) { await db.delFlag(ulc, k); changed = true; } continue; }
      await db.putFlag(ulc, k, h, 'held', sc.reasons.join(', '), t.slice(0, 600), str(id).slice(0, 80), now);
      await notify(u.id, 'mod', { what: 'review_held', ru: ulc, rk: k, x: excerpt(t), why: sc.reasons.join(', ') });
      flags.set(k, { status: 'held', hash: h }); changed = true;
    }
  }
  for (const k of flags.keys()) if (!seen.has(k)) { await db.delFlag(ulc, k); changed = true; }
  if (changed) feedChanged();
  return [...flags.entries()].filter(([k, f]) => seen.has(k) && f.status !== 'ok').map(([k, f]) => ({ k, s: f.status }));
}
routes['GET /api/mod/queue'] = async (req, a) => {
  await need(a, 'comments');
  const comments = (await db.heldComments()).map(c => ({ id: c.id, t: c.body, at: Number(c.created_at), u: c.username, n: c.display_name || c.username, ru: c.review_user, rk: c.review_key, why: c.flag }));
  const reviews = (await db.flagsByStatus('held')).map(f => ({ ru: f.review_user, rk: f.review_key, t: f.excerpt, why: f.reason, at: Number(f.created_at), item: f.item }));
  return [200, { comments, reviews }];
};
routes['POST /api/mod/queue'] = async (req, a) => {
  await need(a, 'comments');
  const b = await readJson(req), act = str(b.action);
  if (!['approve', 'remove'].includes(act)) throw new HttpError(400, 'Ação inválida.');
  if (b.type === 'comment') {
    const c = await db.commentById(Number(b.id) || 0);
    if (!c) throw new HttpError(404, 'Esse comentário não existe mais.');
    if (act === 'approve') await db.setCommentStatus(c.id, 'ok'); else await db.delComment(c.id);
    const au = await db.userById(Number(c.author_id)), owner = await db.userByHandle(c.review_user);
    await notify(au && au.id, 'mod', { what: act === 'approve' ? 'comment_ok' : 'comment_removed', ru: c.review_user, rk: c.review_key, x: excerpt(c.body) });
    if (act === 'approve' && owner && au && owner.id !== au.id) await notify(owner.id, 'comment', { u: au.username, n: au.display_name || au.username, ru: c.review_user, rk: c.review_key, x: excerpt(c.body) });
  } else if (b.type === 'review') {
    const f = await db.flag(cleanHandle(b.ru), str(b.rk));
    if (!f) throw new HttpError(404, 'Essa resenha não está mais na fila.');
    await db.setFlag(f.review_user, f.review_key, act === 'approve' ? 'ok' : 'removed', a.user.id);
    const owner = await db.userByHandle(f.review_user);
    await notify(owner && owner.id, 'mod', { what: act === 'approve' ? 'review_ok' : 'review_removed', ru: f.review_user, rk: f.review_key, x: excerpt(f.excerpt) });
  } else throw new HttpError(400, 'Tipo inválido.');
  feedChanged();
  return [200, { ok: true }];
};
export function _clearFeedCache() { feedChanged(); }
// foto de perfil como imagem (a lista de atividade não carrega as fotos em base64)
async function serveAvatar(req, res, url) {
  if (limited('avatar:' + ip(req), 600, 6e4)) return send(res, 429, { error: 'Muitas consultas.' });
  const u = await db.userByHandle(cleanHandle(url.searchParams.get('u')));
  const s = u && await db.getState(u.id);
  let av = ''; try { av = str((obj(JSON.parse(s.data).pf) || {}).av); } catch { av = ''; }
  const m = AVATAR_RE.exec(avCut(av)[0]);
  if (!m) return send(res, 404, { error: 'Sem foto.' });
  const buf = Buffer.from(m[2], 'base64');
  res.writeHead(200, { 'Content-Type': 'image/' + (m[1] === 'jpg' ? 'jpeg' : m[1]), 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const PUBLIC = new Set(['POST /api/support', 'POST /api/signup', 'POST /api/login', 'POST /api/password/forgot', 'POST /api/password/reset', 'POST /api/email/verify', 'POST /api/google', 'GET /api/config', 'POST /api/logout', 'GET /api/handle', 'GET /api/search', 'GET /api/profile', 'GET /api/feed', 'GET /api/review', 'GET /api/tmdb/search', 'GET /api/tmdb/discover', 'GET /api/tmdb/item', 'GET /api/games/list', 'GET /api/gif', 'GET /api/games/item', 'GET /api/books/list', 'GET /api/books/item', 'GET /api/books/titles', 'GET /api/synopsis', 'POST /api/anime/titles', 'GET /api/anime/search', 'GET /api/music/list', 'GET /api/music/item', 'GET /api/catalog']);

// ---------- arquivos do site ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp' };
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, { error: 'Endereço inválido.' }); }
  if (rel.includes('\0')) return send(res, 400, { error: 'Endereço inválido.' });
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  // nada de arquivos ocultos (.git, .env) nem do código do servidor
  if (parts.some(p => p.startsWith('.')) || ['server', 'scripts'].includes(parts[0])) return send(res, 404, { error: 'Não encontrado.' });
  const file = path.resolve(STATIC_DIR, ...parts);
  if (!file.startsWith(STATIC_DIR + path.sep) || !TYPES[path.extname(file)]) return send(res, 404, { error: 'Não encontrado.' });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: 'Não encontrado.' });
    // ETag: quem já tem a versão atual recebe só um aviso, sem baixar o arquivo de novo
    const tag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const head = { ETag: tag, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Strict-Transport-Security': 'max-age=31536000', 'Content-Security-Policy': "frame-ancestors 'self'", 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cache-Control': 'no-cache' };
    if (String(req.headers['if-none-match'] || '').split(',').some(x => x.trim() === tag)) { res.writeHead(304, head); return res.end(); }
    res.writeHead(200, { ...head, 'Content-Type': TYPES[path.extname(file)], 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- servidor ----------
export const server = http.createServer(async (req, res) => {
  let url; try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { error: 'Endereço inválido.' }); }
  const { pathname } = url;
  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Método não permitido.' });
    return serveStatic(req, res, pathname);
  }
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (pathname === '/api/health') return send(res, 200, { ok: !!db, banco: db ? db.kind : 'sem conexão', erro: dbError ? 'O banco não respondeu. Veja o motivo nos logs do servidor.' : null });
  if (!db) return send(res, 503, { error: 'O servidor está sem conexão com o banco de dados. Tente de novo em instantes.' });
  if (pathname === '/api/avatar' && (req.method === 'GET' || req.method === 'HEAD')) {
    try { return await serveAvatar(req, res, url); } catch (e) { console.error(hideUrls(e && e.stack || e)); return send(res, 500, { error: 'Erro no servidor.' }); }
  }
  const key = `${req.method} ${pathname}`;
  const fn = routes[key];
  if (!fn) return send(res, 404, { error: 'Rota não encontrada.' });
  try {
    let a = null;
    if (!PUBLIC.has(key)) { a = await auth(req); if (!a) throw new HttpError(401, 'Sessão expirada. Entre de novo.'); }
    const [status, body] = await fn(req, a, url);
    send(res, status, body);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(hideUrls(e && e.stack || e));
    send(res, 500, { error: 'Erro no servidor.' });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log(`Faves rodando em http://localhost:${PORT}`));
  // deixa prontas as listas de livros mais abertas (Top 5 e página inicial), que são lentas na Open Library
  (async () => { for (const o of [{ per: 40 }, { sort: 'trend', per: 20 }, { kind: 'hq', per: 40 }]) await BOOKS.list(o).catch(() => {}); })();
}
