import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGifs, GIF_RE } from '../gifs.js';

const page = (head, status = 200) => new Response(`<html><head>${head}</head></html>`, { status });
const go = location => new Response(null, { status: 302, headers: { location } });
const none = async u => { throw new Error('não devia buscar ' + u); };

test('Tenor: a página do GIF vira o endereço da imagem, e fica em cache', async () => {
  const calls = [];
  const g = makeGifs({ fetchFn: async (u, o) => { calls.push(u); assert.equal(o.redirect, 'manual'); return page('<meta property="og:image" content="https://media.tenor.com/abcAAAAe/x.png"><meta content="https://media1.tenor.com/m/abcAAAAC/x.gif" itemprop="contentUrl">'); } });
  const link = 'https://tenor.com/pt-BR/view/tayama-yamada-gif-451448364608869496';
  assert.equal(await g.resolve(' ' + link + ' '), 'https://media1.tenor.com/m/abcAAAAC/x.gif');
  await g.resolve('tenor.com/pt-BR/view/tayama-yamada-gif-451448364608869496');
  assert.deepEqual(calls, [link]);
});

test('Tenor: link curto segue o redirecionamento dentro do próprio Tenor', async () => {
  const g = makeGifs({ fetchFn: async u => u.endsWith('/bXyZ.gif') ? go('/view/oi-gif-1') : page('<meta property="og:image" content="https://media.tenor.com/aAAAC/oi.gif">') });
  assert.equal(await g.resolve('https://tenor.com/bXyZ.gif'), 'https://media.tenor.com/aAAAC/oi.gif');
});

test('Giphy: usa o código do link, sem abrir a página', async () => {
  const g = makeGifs({ fetchFn: none });
  for (const l of ['https://giphy.com/gifs/cat-hello-3o7abKhOpu0NwenH3O', 'https://giphy.com/gifs/3o7abKhOpu0NwenH3O', 'http://www.giphy.com/stickers/oi-3o7abKhOpu0NwenH3O?x=1', 'https://giphy.com/embed/3o7abKhOpu0NwenH3O'])
    assert.equal(await g.resolve(l), 'https://i.giphy.com/3o7abKhOpu0NwenH3O.gif');
  assert.equal(await g.resolve('https://media.giphy.com/media/abc123/giphy.gif'), 'https://media.giphy.com/media/abc123/giphy.gif');
});

test('Outros sites nunca são visitados, nem por redirecionamento', async () => {
  const g = makeGifs({ fetchFn: none });
  for (const l of ['https://exemplo.com/a.gif', 'http://127.0.0.1/', 'https://tenor.com.exemplo.com/view/1', 'https://tenor.com@exemplo.com/', 'https://tenor.com:8080/view/1', 'file:///etc/passwd', 'javascript:alert(1)', ''])
    assert.equal(await g.resolve(l), '');
  let n = 0;
  const r = makeGifs({ fetchFn: async () => { n++; return go('http://169.254.169.254/x'); } });
  assert.equal(await r.resolve('https://tenor.com/view/a-gif-1'), ''); assert.equal(n, 1);
  const o = makeGifs({ fetchFn: async () => page('<meta property="og:image" content="https://exemplo.com/a.gif">') });
  assert.equal(await o.resolve('https://tenor.com/view/a-gif-2'), '');
});

test('Página que não existe devolve vazio; Tenor fora do ar dá erro', async () => {
  assert.equal(await makeGifs({ fetchFn: async () => page('', 404) }).resolve('https://tenor.com/view/a-gif-1'), '');
  await assert.rejects(makeGifs({ fetchFn: async () => page('', 503) }).resolve('https://tenor.com/view/a-gif-1'));
  assert.ok(GIF_RE.test('https://media1.tenor.com/m/abc/x.gif') && !GIF_RE.test('https://media1.tenor.com.x.com/a.gif'));
});
