// Triagem automática de resenhas e comentários.
// screen(texto) devolve { action, reasons }:
//   'ok'     publica normalmente
//   'review' publica só depois que alguém da moderação aprovar
//   'block'  nem publica (só para casos óbvios: spam de links e ofensas graves)
// As listas comparam palavras inteiras depois de tirar acentos, números usados como letras
// (p0rr4 → porra) e letras repetidas (merdaaa → merda), para não pegar pedaços de outras palavras.

// ofensas de ódio graves: bloqueia na hora
const HATE = ['nigger', 'niggers', 'faggot', 'faggots', 'kike', 'kikes', 'chink', 'chinks', 'spic', 'spics', 'tranny', 'trannies'];
// insultos e preconceito que dependem do contexto: vai para revisão humana
const SLURS = ['viado', 'viadinho', 'bicha', 'bichona', 'traveco', 'sapatao', 'macaco', 'macaca', 'crioulo', 'crioula', 'retardado', 'retardada',
  'mongoloide', 'aleijado', 'judeuzinho', 'baianada', 'retard', 'retarded'];
// palavrões: vai para revisão humana (fica de fora o que é comum falar de personagens e cenas,
// como idiota, morre ou nazista, para não segurar resenhas normais)
const PROFANITY = ['porra', 'caralho', 'caralha', 'merda', 'puta', 'putaria', 'foda', 'fodase', 'foder', 'fodido', 'fudido', 'fdp', 'vsf', 'vtnc',
  'pqp', 'cu', 'cuzao', 'buceta', 'boceta', 'piroca', 'cacete', 'arrombado', 'arrombada', 'desgracado', 'desgracada', 'vagabunda', 'vadia', 'fuck', 'fucking', 'shit', 'bitch', 'cunt', 'dick', 'asshole', 'motherfucker'];
// ameaças e incentivo a se machucar: sempre revisão humana
const THREATS = [/\bvou te matar\b/, /\bvou matar voce\b/, /\bte mato\b/, /\bse mata\b/, /\bvai se matar\b/, /\bse matar logo\b/, /\bkys\b/, /\bkill yourself\b/, /\bsei onde voce mora\b/];

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
export function normalize(text) {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[013457@$]/g, c => LEET[c]).replace(/(\p{L})\1{2,}/gu, '$1$1').replace(/(\p{L})\1/gu, (m, c) => (/[rs]/.test(c) ? m : c));
}
const NH = HATE.map(normalize), NS = SLURS.map(normalize), NP = PROFANITY.map(normalize);
const words = t => t.split(/[^\p{L}]+/u).filter(Boolean);
const LINK_RE = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(com|net|org|io|xyz|ru|br|info|biz|link|site|shop|top|click)(\/\S*)?\b/gi;

export function screen(text) {
  const raw = String(text || ''), t = normalize(raw), w = new Set(words(t)), reasons = [];
  let action = 'ok';
  const flag = (a, why) => { if (!reasons.includes(why)) reasons.push(why); if (a === 'block' || (a === 'review' && action === 'ok')) action = a; };
  const links = (raw.match(LINK_RE) || []).length;
  if (links >= 3) flag('block', 'muitos links (parece spam)');
  else if (links) flag('review', 'tem link');
  if (NH.some(x => w.has(x))) flag('block', 'ofensa de ódio');
  if (NS.some(x => w.has(x))) flag('review', 'possível ofensa ou preconceito');
  if (NP.some(x => w.has(x))) flag('review', 'palavrão');
  if (THREATS.some(re => re.test(t))) flag('review', 'possível ameaça');
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(raw) || /(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/.test(raw) || /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/.test(raw)) flag('review', 'dados pessoais (e-mail, telefone ou CPF)');
  if (/(.)\1{14,}/s.test(raw) || /\b(\p{L}{2,})(\s+\1\b){5,}/iu.test(raw)) flag('review', 'texto repetido');
  const letters = raw.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 25 && letters.replace(/[^\p{Lu}]/gu, '').length / letters.length > 0.8) flag('review', 'tudo em maiúsculas');
  return { action, reasons };
}
