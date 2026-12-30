# Faves

Biblioteca pessoal e rede social de cultura e entretenimento: filmes, séries, animes, mangás, livros, jogos, quadrinhos e música.

O site é um arquivo só (`index.html`), sem etapa de build. O servidor (`server/`) cuida das contas, guarda a estante de cada pessoa e consulta os catálogos.

- No ar: https://gire4.github.io/faves/ (site) e https://faves-mldk.onrender.com/ (site e servidor)

## Onde fica cada coisa
- `index.html`: o site inteiro (estilos, telas e lógica)
- `icones/`, `manifest.json`: símbolo do Faves e ícones do app
- `vendor/qrcode.js`: gera o QR Code do Pix
- `filmes.json`, `tmdb.json`: catálogo de filmes e séries em destaque
- `scripts/`: atualização diária do `tmdb.json`
- `server/`: servidor (`server.js`), banco (`store.js`), triagem de textos (`automod.js`), e-mails (`mail.js`) e uma fonte por arquivo (`tmdb.js`, `games.js`, `books.js`, `music.js`, `gifs.js`, `covers.js`, `pt.js`)

## Como atualizar
Tudo o que entra na branch `main` vai ao ar sozinho: o GitHub Pages publica o site em cerca de 1 minuto, e o Render reinicia o servidor em alguns minutos.

## Filmes
A página **Filmes** junta três fontes:
- `filmes.json`: catálogo de 2000 a 2023 gerado a partir de [wikipedia-movie-data](https://github.com/prust/wikipedia-movie-data) (licença MIT).
- `tmdb.json`: filmes em cartaz e em breve no Brasil e os mais populares de cada ano, em português, vindos do [TMDB](https://www.themoviedb.org/). Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB.
- Wikipédia ao vivo: busca de qualquer ano e sinopses em português.

### Atualização automática (TMDB)
O `tmdb.json` é refeito todo dia às 06:17 (Brasília) pela GitHub Action `.github/workflows/atualizar-filmes.yml`, que roda `scripts/atualizar-filmes.mjs`.

Para funcionar, a dona do repositório precisa fazer uma vez:
1. Criar uma conta em themoviedb.org e pedir uma chave da API (Configurações > API, uso "Developer", não comercial).
2. Copiar o **Token de leitura da API**.
3. No GitHub: Settings > Secrets and variables > Actions > New repository secret. Nome: `TMDB_TOKEN`. Valor: o token.
4. Em Actions > "Atualizar filmes (TMDB)", clicar em **Run workflow** para a primeira rodada.

O site lê o `tmdb.json` direto do GitHub, então a lista nova aparece logo depois de cada rodada.

## Nomes e sinopses em português
- **Livros e quadrinhos**: o título vem da edição em português da Open Library, de preferência a brasileira. O título original continua valendo na busca.
- **Animes**: o nome e a sinopse vêm do TMDB em português, achados pelo título original e pelo ano.
- **Sinopses**: o servidor usa, nesta ordem, o texto que já existe em português e a tradução automática (guardada no banco, para não traduzir duas vezes). Se não houver nenhum dos dois, o site procura a introdução da Wikipédia em português.
- **Tradução automática (opcional)**: crie uma chave em aistudio.google.com e cole no Render em `GEMINI_API_KEY`. Sem a chave, o que não existir em português aparece no idioma original.

## Contas e servidor
A pasta `server/` tem o servidor de contas, em Node.js 22.5 ou mais novo. Ele guarda os dados num banco Postgres (no ar, usamos o Neon) ou, no computador, num arquivo SQLite.

O que ele faz:
- Cadastro com nome de exibição e @ (único, conferido enquanto a pessoa digita). Login com @ ou e-mail.
- Busca de pessoas pelo nome ou pelo @, e perfil público em `#u-@usuario` (sem e-mail nem coleções privadas). A senha é guardada com hash scrypt e sal próprio, nunca em texto.
- Sessão por token, válida por 30 dias. O token fica no navegador, e o servidor guarda só o hash dele.
- A estante, o perfil e a biografia ficam no servidor, então dá para entrar de qualquer aparelho. O site salva no navegador na hora e envia ao servidor logo depois.
- Redes sociais e um link na bio (Instagram, X, TikTok, YouTube, Twitch e Letterboxd). A pessoa digita o usuário ou cola o link do perfil, sem login na outra rede. O link livre só aceita endereços `http` e `https`. Ícones do [Simple Icons](https://simpleicons.org/) (CC0).
- Troca de senha (os outros aparelhos saem da conta).
- Dois aparelhos na mesma conta: se os dois mudarem a estante, o site junta as duas versões em vez de uma apagar a outra.
- Limite de tentativas de login e de cadastro.
- Moderação: `MOD_OWNER` define quem é dona do site; ela adiciona moderadores e escolhe as permissões de cada um.
- Sugestões para o site (`#sugestoes`): quem tem conta envia, e toda a equipe de moderação lê na aba **Sugestões** da Moderação. Cada sugestão é apagada sozinha 15 dias depois do envio (`SUG_DAYS` em `server/server.js`).
- Suporte (`#suporte`): dúvidas frequentes e contato. Quem tem conta recebe a resposta no site; quem não consegue entrar deixa um e-mail e recebe por lá (precisa do envio de e-mails ligado). As mensagens chegam na aba **Suporte** da Moderação, visível só para o dono e para quem tiver a permissão "Responder ao suporte", e são apagadas 90 dias depois do envio (`SUP_DAYS` em `server/server.js`).
- Serve também o próprio site (`index.html`, `filmes.json`, `tmdb.json`).

### Rodar no computador
```
cd server
npm install
npm start
```
Depois abra http://localhost:3000. Sem `DATABASE_URL`, o banco fica em `server/data/faves.db`, que não vai para o Git.

Testes: `cd server && npm test`. Para testar também com Postgres, passe um banco vazio em `TEST_DATABASE_URL`.

### No ar (grátis): Render + Neon
- **Neon** (neon.tech) guarda o banco. No painel do projeto, o botão **Connect** mostra o endereço do banco (começa com `postgresql://`). Esse endereço tem a senha do banco: não coloque no código nem mostre para ninguém.
- **Render** (render.com) roda o servidor, usando o `render.yaml` deste repositório: **New > Blueprint**, escolha este repositório e cole o endereço do Neon em `DATABASE_URL`.
- No `index.html`, `<meta name="faves-api" content="https://faves-mldk.onrender.com">` aponta para o endereço do Render, para o login funcionar no GitHub Pages. O servidor aceita chamadas de `https://gire4.github.io` (variável `ALLOWED_ORIGINS`).

No plano grátis o Render "dorme" após uns 15 minutos sem uso. A primeira visita depois disso pode levar até 1 minuto, e o site avisa isso na tela de login.

Chaves dos catálogos e serviços (todas opcionais, preenchidas no painel do Render): `TMDB_TOKEN`, `IGDB_CLIENT_ID` e `IGDB_CLIENT_SECRET` (ou `RAWG_KEY`), `SPOTIFY_CLIENT_ID` e `SPOTIFY_CLIENT_SECRET`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID`, `BREVO_API_KEY` e `MAIL_FROM`, `PIX_KEY`, `PIX_NAME` e `PIX_CITY`. O começo de `server/server.js` explica cada uma.

Outras variáveis: `PORT` (porta, padrão 3000), `DB_PATH` (arquivo SQLite quando não há `DATABASE_URL`) e `TRUST_PROXY=1` (atrás do proxy da hospedagem). O `Dockerfile` da raiz serve para outras hospedagens.

Contas criadas na versão antiga (que ficavam só no navegador) não passam para o servidor: é preciso criar a conta de novo.
