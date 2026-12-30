// Banco de dados do Faves.
// Com DATABASE_URL (ex.: Neon), usa Postgres. Sem ela, usa um arquivo SQLite local.
import fs from 'node:fs';
import path from 'node:path';

const num = v => (v == null ? v : Number(v));
const row = r => r && { ...r, id: num(r.id), user_id: num(r.user_id), created_at: num(r.created_at), expires_at: num(r.expires_at), updated_at: num(r.updated_at) };

export async function openStore({ databaseUrl, dbPath }) {
  return databaseUrl ? openPostgres(databaseUrl) : openSqlite(dbPath);
}

async function openPostgres(url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 });
  pool.on('error', e => console.error('Postgres:', e.message));
  await pool.query(`
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  username_lc TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  pass TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS states (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS search_key TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_sub);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_at BIGINT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS comments (
  id SERIAL PRIMARY KEY,
  review_user TEXT NOT NULL,
  review_key TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_review ON comments(review_user, review_key);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS email_tokens_user ON email_tokens(user_id, kind);
CREATE TABLE IF NOT EXISTS moderators (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  perms TEXT NOT NULL DEFAULT '',
  added_by INTEGER,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cat TEXT NOT NULL,
  title TEXT NOT NULL,
  year TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  descr TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT NOT NULL DEFAULT '',
  reviewer_id INTEGER,
  created_at BIGINT NOT NULL,
  reviewed_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS submissions_status ON submissions(status, created_at);
CREATE INDEX IF NOT EXISTS submissions_user ON submissions(user_id);
ALTER TABLE comments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE comments ADD COLUMN IF NOT EXISTS flag TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS review_flags (
  review_user TEXT NOT NULL,
  review_key TEXT NOT NULL,
  hash TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  item TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  reviewer_id INTEGER,
  PRIMARY KEY (review_user, review_key)
);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS cover TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at BIGINT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS suggestions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS suggestions_date ON suggestions(created_at);
CREATE TABLE IF NOT EXISTS support (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reply TEXT NOT NULL DEFAULT '',
  replied_by INTEGER,
  created_at BIGINT NOT NULL,
  replied_at BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS support_status ON support(status, created_at);
CREATE INDEX IF NOT EXISTS support_user ON support(user_id);
CREATE TABLE IF NOT EXISTS synopses (
  h TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  src TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);`);
  const one = async (sql, args) => row((await pool.query(sql, args)).rows[0]);
  const run = (sql, args) => pool.query(sql, args);
  return {
    kind: 'postgres',
    userByLogin: login => one('SELECT * FROM users WHERE username_lc = $1 OR email = $1', [login]),
    userById: id => one('SELECT * FROM users WHERE id = $1', [id]),
    userByEmail: e => one('SELECT * FROM users WHERE email = $1', [e]),
    userByGoogle: g => one('SELECT * FROM users WHERE google_sub = $1', [g]),
    setGoogle: (id, g) => run('UPDATE users SET google_sub = $1 WHERE id = $2', [g, id]),
    taken: async (ulc, email) => !!(await one('SELECT 1 AS x FROM users WHERE username_lc = $1 OR email = $2', [ulc, email])),
    addUser: async (u, ulc, email, pass, now, dn, key) => (await one('INSERT INTO users (username, username_lc, email, pass, created_at, display_name, search_key) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [u, ulc, email, pass, now, dn || '', key || ''])).id,
    missingKeys: async () => (await pool.query("SELECT id, username, display_name FROM users WHERE search_key = ''")).rows,
    setKey: (id, key) => run('UPDATE users SET search_key = $1 WHERE id = $2', [key, id]),
    userByHandle: h => one('SELECT * FROM users WHERE username_lc = $1', [h]),
    handleTaken: async h => !!(await one('SELECT 1 AS x FROM users WHERE username_lc = $1', [h])),
    search: async (like, limit) => (await pool.query(`SELECT username, display_name, bio FROM users
      WHERE search_key LIKE $1 ESCAPE '\\'
      ORDER BY (username_lc LIKE $1 ESCAPE '\\') DESC, username_lc LIMIT $2`, [like, limit])).rows,
    setDisplayName: (dn, id, key) => run('UPDATE users SET display_name = $1, search_key = $3 WHERE id = $2', [dn, id, key]),
    setBio: (bio, id) => run('UPDATE users SET bio = $1 WHERE id = $2', [bio, id]),
    setPass: (pass, id) => run('UPDATE users SET pass = $1 WHERE id = $2', [pass, id]),
    addSession: (h, uid, now, exp, dev) => run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, device, last_at) VALUES ($1,$2,$3,$4,$5,$3)', [h, uid, now, exp, dev || '']),
    touchSession: (h, now) => run('UPDATE sessions SET last_at = $2 WHERE token_hash = $1', [h, now]),
    sessionsOf: async uid => (await pool.query('SELECT token_hash, device, created_at, last_at, expires_at FROM sessions WHERE user_id = $1 ORDER BY last_at DESC', [uid])).rows.map(row),
    setEmail: (e, id) => run('UPDATE users SET email = $1, email_verified = 0 WHERE id = $2', [e, id]),
    setVerified: (id, v) => run('UPDATE users SET email_verified = $1 WHERE id = $2', [v ? 1 : 0, id]),
    addToken: (h, uid, kind, email, now, exp) => run('INSERT INTO email_tokens (token_hash, user_id, kind, email, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6)', [h, uid, kind, email, now, exp]),
    token: h => one('SELECT * FROM email_tokens WHERE token_hash = $1', [h]),
    delTokens: (uid, kind) => run('DELETE FROM email_tokens WHERE user_id = $1 AND kind = $2', [uid, kind]),
    delExpiredTokens: now => run('DELETE FROM email_tokens WHERE expires_at < $1', [now]),
    delUser: id => run('DELETE FROM users WHERE id = $1', [id]),
    session: h => one('SELECT * FROM sessions WHERE token_hash = $1', [h]),
    delSession: h => run('DELETE FROM sessions WHERE token_hash = $1', [h]),
    delOtherSessions: (uid, h) => run('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [uid, h]),
    delExpired: now => run('DELETE FROM sessions WHERE expires_at < $1', [now]),
    getState: uid => one('SELECT data, updated_at FROM states WHERE user_id = $1', [uid]),
    addComment: async (ru, rk, aid, body, now, st, flag) => (await one('INSERT INTO comments (review_user, review_key, author_id, body, created_at, status, flag) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [ru, rk, aid, body, now, st || 'ok', flag || ''])).id,
    comments: async (ru, rk) => (await pool.query('SELECT c.id, c.body, c.created_at, c.author_id, c.status, u.username, u.display_name, s.updated_at FROM comments c JOIN users u ON u.id = c.author_id LEFT JOIN states s ON s.user_id = c.author_id WHERE c.review_user = $1 AND c.review_key = $2 ORDER BY c.created_at, c.id LIMIT 500', [ru, rk])).rows.map(row),
    commentById: id => one('SELECT * FROM comments WHERE id = $1', [id]),
    delComment: id => run('DELETE FROM comments WHERE id = $1', [id]),
    commentCounts: async () => (await pool.query("SELECT review_user, review_key, COUNT(*)::int AS n FROM comments WHERE status = 'ok' GROUP BY review_user, review_key")).rows,
    heldComments: async () => (await pool.query("SELECT c.id, c.body, c.created_at, c.review_user, c.review_key, c.flag, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.status = 'held' ORDER BY c.created_at LIMIT 300")).rows.map(row),
    setCommentStatus: (id, st) => run('UPDATE comments SET status = $2 WHERE id = $1', [id, st]),
    flagsOf: async ru => (await pool.query('SELECT * FROM review_flags WHERE review_user = $1', [ru])).rows.map(row),
    flag: (ru, rk) => one('SELECT * FROM review_flags WHERE review_user = $1 AND review_key = $2', [ru, rk]),
    putFlag: (ru, rk, h, st, reason, ex, item, now) => run(`INSERT INTO review_flags (review_user, review_key, hash, status, reason, excerpt, item, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (review_user, review_key) DO UPDATE SET hash = EXCLUDED.hash, status = EXCLUDED.status, reason = EXCLUDED.reason, excerpt = EXCLUDED.excerpt, item = EXCLUDED.item, created_at = EXCLUDED.created_at, reviewer_id = NULL`, [ru, rk, h, st, reason, ex, item, now]),
    setFlag: (ru, rk, st, rid) => run('UPDATE review_flags SET status = $3, reviewer_id = $4 WHERE review_user = $1 AND review_key = $2', [ru, rk, st, rid]),
    delFlag: (ru, rk) => run('DELETE FROM review_flags WHERE review_user = $1 AND review_key = $2', [ru, rk]),
    flagsByStatus: async st => (await pool.query('SELECT * FROM review_flags WHERE status = $1 ORDER BY created_at LIMIT 300', [st])).rows.map(row),
    hiddenFlags: async () => (await pool.query("SELECT review_user, review_key, status FROM review_flags WHERE status <> 'ok'")).rows,
    mods: async () => (await pool.query('SELECT m.user_id, m.perms, m.created_at, u.username, u.display_name FROM moderators m JOIN users u ON u.id = m.user_id ORDER BY m.created_at')).rows.map(row),
    modOf: uid => one('SELECT * FROM moderators WHERE user_id = $1', [uid]),
    setMod: (uid, perms, by, now) => run(`INSERT INTO moderators (user_id, perms, added_by, created_at) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id) DO UPDATE SET perms = EXCLUDED.perms`, [uid, perms, by, now]),
    delMod: uid => run('DELETE FROM moderators WHERE user_id = $1', [uid]),
    addSub: async (uid, c, t, y, au, d, l, now) => (await one('INSERT INTO submissions (user_id, cat, title, year, author, descr, link, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [uid, c, t, y, au, d, l, now])).id,
    subById: id => one('SELECT s.*, u.username, u.display_name, r.username AS reviewer FROM submissions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewer_id WHERE s.id = $1', [id]),
    subs: async (st, limit) => (await pool.query('SELECT s.*, u.username, u.display_name, r.username AS reviewer FROM submissions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewer_id WHERE s.status = $1 ORDER BY s.created_at DESC LIMIT $2', [st, limit])).rows.map(row),
    subsOf: async uid => (await pool.query('SELECT s.*, u.username, u.display_name, r.username AS reviewer FROM submissions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewer_id WHERE s.user_id = $1 ORDER BY s.created_at DESC LIMIT 100', [uid])).rows.map(row),
    pendingOf: async uid => Number((await one("SELECT COUNT(*) AS n FROM submissions WHERE user_id = $1 AND status = 'pending'", [uid])).n),
    subCounts: async () => (await pool.query('SELECT status, COUNT(*)::int AS n FROM submissions GROUP BY status')).rows,
    decideSub: (id, st, reason, rid, now) => run('UPDATE submissions SET status = $2, reason = $3, reviewer_id = $4, reviewed_at = $5 WHERE id = $1', [id, st, reason, rid, now]),
    editSub: (id, c, t, y, au, d) => run('UPDATE submissions SET cat = $2, title = $3, year = $4, author = $5, descr = $6 WHERE id = $1', [id, c, t, y, au, d]),
    setCover: (id, cv) => run('UPDATE submissions SET cover = $2 WHERE id = $1', [id, cv]),
    addNote: async (uid, kind, data, now) => { await run('INSERT INTO notifications (user_id, kind, data, created_at) VALUES ($1,$2,$3,$4)', [uid, kind, data, now]); await run('DELETE FROM notifications WHERE user_id = $1 AND id NOT IN (SELECT id FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 100)', [uid]); },
    notes: async uid => (await pool.query('SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [uid])).rows.map(row),
    unread: async uid => Number((await one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND read = 0', [uid])).n),
    readNotes: (uid, id) => (id ? run('UPDATE notifications SET read = 1 WHERE user_id = $1 AND id = $2', [uid, id]) : run('UPDATE notifications SET read = 1 WHERE user_id = $1', [uid])),
    addSug: (uid, body, now) => run('INSERT INTO suggestions (user_id, body, created_at) VALUES ($1,$2,$3)', [uid, body, now]),
    sugs: async since => (await pool.query('SELECT g.id, g.body, g.created_at, g.read, u.username, u.display_name FROM suggestions g JOIN users u ON u.id = g.user_id WHERE g.created_at >= $1 ORDER BY g.read, g.created_at DESC, g.id DESC LIMIT 300', [since])).rows.map(row),
    sugsNew: async since => Number((await one('SELECT COUNT(*) AS n FROM suggestions WHERE read = 0 AND created_at >= $1', [since])).n),
    sugsOf: async (uid, since) => Number((await one('SELECT COUNT(*) AS n FROM suggestions WHERE user_id = $1 AND created_at >= $2', [uid, since])).n),
    readSug: id => run('UPDATE suggestions SET read = 1 WHERE id = $1', [id]),
    delSug: id => run('DELETE FROM suggestions WHERE id = $1', [id]),
    synopsis: h => one('SELECT body, src FROM synopses WHERE h = $1', [h]),
    putSynopsis: (h, body, src, now) => run('INSERT INTO synopses (h, body, src, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (h) DO UPDATE SET body = excluded.body, src = excluded.src, created_at = excluded.created_at', [h, body, src, now]),
    addSup: (uid, email, topic, body, now) => run('INSERT INTO support (user_id, email, topic, body, created_at) VALUES ($1,$2,$3,$4,$5)', [uid, email, topic, body, now]),
    supById: id => one('SELECT p.*, u.username, u.display_name, r.username AS replier FROM support p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN users r ON r.id = p.replied_by WHERE p.id = $1', [id]),
    sups: async (open, since) => (await pool.query(`SELECT p.*, u.username, u.display_name, r.username AS replier FROM support p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN users r ON r.id = p.replied_by WHERE p.status ${open ? '=' : '<>'} 'open' AND p.created_at >= $1 ORDER BY ${open ? 'p.created_at, p.id' : 'p.replied_at DESC, p.id DESC'} LIMIT 300`, [since])).rows.map(row),
    supsOf: async (uid, since) => (await pool.query('SELECT * FROM support WHERE user_id = $1 AND created_at >= $2 ORDER BY created_at DESC, id DESC LIMIT 50', [uid, since])).rows.map(row),
    supsOpen: async since => Number((await one("SELECT COUNT(*) AS n FROM support WHERE status = 'open' AND created_at >= $1", [since])).n),
    // só muda o que ainda está no estado "from": duas pessoas não respondem a mesma mensagem
    setSup: async (id, from, to, reply, rid, now) => (await run('UPDATE support SET status = $3, reply = $4, replied_by = $5, replied_at = $6 WHERE id = $1 AND status = $2', [id, from, to, reply, rid, now])).rowCount,
    delSup: id => run('DELETE FROM support WHERE id = $1', [id]),
    delOldSups: before => run('DELETE FROM support WHERE created_at < $1', [before]),
    delOldSugs: before => run('DELETE FROM suggestions WHERE created_at < $1', [before]),
    recentComments: async limit => (await pool.query("SELECT c.id, c.body, c.created_at, c.review_user, c.review_key, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.status = 'ok' ORDER BY c.created_at DESC LIMIT $1", [limit])).rows.map(row),
    recentHeads: async limit => (await pool.query('SELECT s.user_id, u.username, u.display_name, s.updated_at FROM states s JOIN users u ON u.id = s.user_id ORDER BY s.updated_at DESC LIMIT $1', [limit])).rows.map(row),
    statesOf: async ids => (await pool.query('SELECT user_id, data, updated_at FROM states WHERE user_id = ANY($1::int[])', [ids])).rows,
    stateAt: uid => one('SELECT updated_at FROM states WHERE user_id = $1', [uid]),
    delReviewsOf: async h => { await run('DELETE FROM comments WHERE review_user = $1', [h]); await run('DELETE FROM review_flags WHERE review_user = $1', [h]); },
    putState: (uid, data, now) => run(`INSERT INTO states (user_id, data, updated_at) VALUES ($1,$2,$3)
      ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`, [uid, data, now]),
    close: () => pool.end(),
  };
}

async function openSqlite(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  username_lc TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  pass TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  review_user TEXT NOT NULL,
  review_key TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_review ON comments(review_user, review_key);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS states (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);`);
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'display_name'))
    db.exec("ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'search_key'))
    db.exec("ALTER TABLE users ADD COLUMN search_key TEXT NOT NULL DEFAULT ''");
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'google_sub'))
    db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_sub)');
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'email_verified'))
    db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_tokens_user ON email_tokens(user_id, kind);`);
  db.exec(`CREATE TABLE IF NOT EXISTS moderators (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  perms TEXT NOT NULL DEFAULT '',
  added_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cat TEXT NOT NULL,
  title TEXT NOT NULL,
  year TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  descr TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT NOT NULL DEFAULT '',
  reviewer_id INTEGER,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS submissions_status ON submissions(status, created_at);
CREATE INDEX IF NOT EXISTS submissions_user ON submissions(user_id);`);
  if (!db.prepare('PRAGMA table_info(comments)').all().some(c => c.name === 'status'))
    db.exec("ALTER TABLE comments ADD COLUMN status TEXT NOT NULL DEFAULT 'ok'; ALTER TABLE comments ADD COLUMN flag TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE TABLE IF NOT EXISTS review_flags (
  review_user TEXT NOT NULL,
  review_key TEXT NOT NULL,
  hash TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  item TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  reviewer_id INTEGER,
  PRIMARY KEY (review_user, review_key)
);`);
  if (!db.prepare('PRAGMA table_info(submissions)').all().some(c => c.name === 'cover'))
    db.exec("ALTER TABLE submissions ADD COLUMN cover TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS suggestions_date ON suggestions(created_at);
CREATE TABLE IF NOT EXISTS support (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reply TEXT NOT NULL DEFAULT '',
  replied_by INTEGER,
  created_at INTEGER NOT NULL,
  replied_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS support_status ON support(status, created_at);
CREATE INDEX IF NOT EXISTS support_user ON support(user_id);
CREATE TABLE IF NOT EXISTS synopses (
  h TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  src TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);`);
  if (!db.prepare('PRAGMA table_info(sessions)').all().some(c => c.name === 'device'))
    db.exec("ALTER TABLE sessions ADD COLUMN device TEXT NOT NULL DEFAULT ''; ALTER TABLE sessions ADD COLUMN last_at INTEGER NOT NULL DEFAULT 0");
  const p = sql => db.prepare(sql);
  const s = {
    userByLogin: p('SELECT * FROM users WHERE username_lc = ? OR email = ?'),
    userById: p('SELECT * FROM users WHERE id = ?'),
    userByEmail: p('SELECT * FROM users WHERE email = ?'),
    userByGoogle: p('SELECT * FROM users WHERE google_sub = ?'),
    setGoogle: p('UPDATE users SET google_sub = ? WHERE id = ?'),
    taken: p('SELECT 1 FROM users WHERE username_lc = ? OR email = ?'),
    addUser: p('INSERT INTO users (username, username_lc, email, pass, created_at, display_name, search_key) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    missingKeys: p("SELECT id, username, display_name FROM users WHERE search_key = ''"),
    setKey: p('UPDATE users SET search_key = ? WHERE id = ?'),
    userByHandle: p('SELECT * FROM users WHERE username_lc = ?'),
    search: p(`SELECT username, display_name, bio FROM users
      WHERE search_key LIKE ?1 ESCAPE '\\'
      ORDER BY (username_lc LIKE ?1 ESCAPE '\\') DESC, username_lc LIMIT ?2`),
    setDisplayName: p('UPDATE users SET display_name = ?, search_key = ? WHERE id = ?'),
    setBio: p('UPDATE users SET bio = ? WHERE id = ?'),
    setPass: p('UPDATE users SET pass = ? WHERE id = ?'),
    addSession: p('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, device, last_at) VALUES (?1, ?2, ?3, ?4, ?5, ?3)'),
    touchSession: p('UPDATE sessions SET last_at = ? WHERE token_hash = ?'),
    sessionsOf: p('SELECT token_hash, device, created_at, last_at, expires_at FROM sessions WHERE user_id = ? ORDER BY last_at DESC'),
    setEmail: p('UPDATE users SET email = ?, email_verified = 0 WHERE id = ?'),
    setVerified: p('UPDATE users SET email_verified = ? WHERE id = ?'),
    addToken: p('INSERT INTO email_tokens (token_hash, user_id, kind, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'),
    token: p('SELECT * FROM email_tokens WHERE token_hash = ?'),
    delTokens: p('DELETE FROM email_tokens WHERE user_id = ? AND kind = ?'),
    delExpiredTokens: p('DELETE FROM email_tokens WHERE expires_at < ?'),
    delUser: p('DELETE FROM users WHERE id = ?'),
    session: p('SELECT * FROM sessions WHERE token_hash = ?'),
    delSession: p('DELETE FROM sessions WHERE token_hash = ?'),
    delOtherSessions: p('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'),
    delExpired: p('DELETE FROM sessions WHERE expires_at < ?'),
    getState: p('SELECT data, updated_at FROM states WHERE user_id = ?'),
    addComment: p('INSERT INTO comments (review_user, review_key, author_id, body, created_at, status, flag) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    comments: p('SELECT c.id, c.body, c.created_at, c.author_id, c.status, u.username, u.display_name, s.updated_at FROM comments c JOIN users u ON u.id = c.author_id LEFT JOIN states s ON s.user_id = c.author_id WHERE c.review_user = ? AND c.review_key = ? ORDER BY c.created_at, c.id LIMIT 500'),
    commentById: p('SELECT * FROM comments WHERE id = ?'),
    delComment: p('DELETE FROM comments WHERE id = ?'),
    commentCounts: p("SELECT review_user, review_key, COUNT(*) AS n FROM comments WHERE status = 'ok' GROUP BY review_user, review_key"),
    heldComments: p("SELECT c.id, c.body, c.created_at, c.review_user, c.review_key, c.flag, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.status = 'held' ORDER BY c.created_at LIMIT 300"),
    setCommentStatus: p('UPDATE comments SET status = ? WHERE id = ?'),
    flagsOf: p('SELECT * FROM review_flags WHERE review_user = ?'),
    flag: p('SELECT * FROM review_flags WHERE review_user = ? AND review_key = ?'),
    putFlag: p(`INSERT INTO review_flags (review_user, review_key, hash, status, reason, excerpt, item, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(review_user, review_key) DO UPDATE SET hash = excluded.hash, status = excluded.status, reason = excluded.reason, excerpt = excluded.excerpt, item = excluded.item, created_at = excluded.created_at, reviewer_id = NULL`),
    setFlag: p('UPDATE review_flags SET status = ?, reviewer_id = ? WHERE review_user = ? AND review_key = ?'),
    delFlag: p('DELETE FROM review_flags WHERE review_user = ? AND review_key = ?'),
    flagsByStatus: p('SELECT * FROM review_flags WHERE status = ? ORDER BY created_at LIMIT 300'),
    hiddenFlags: p("SELECT review_user, review_key, status FROM review_flags WHERE status <> 'ok'"),
    mods: p('SELECT m.user_id, m.perms, m.created_at, u.username, u.display_name FROM moderators m JOIN users u ON u.id = m.user_id ORDER BY m.created_at'),
    modOf: p('SELECT * FROM moderators WHERE user_id = ?'),
    setMod: p(`INSERT INTO moderators (user_id, perms, added_by, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET perms = excluded.perms`),
    delMod: p('DELETE FROM moderators WHERE user_id = ?'),
    addSub: p('INSERT INTO submissions (user_id, cat, title, year, author, descr, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    subById: p('SELECT s.*, u.username, u.display_name, r.username AS reviewer FROM submissions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewer_id WHERE s.id = ?'),
    subs: p('SELECT s.*, u.username, u.display_name, r.username AS reviewer FROM submissions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewer_id WHERE s.status = ? ORDER BY s.created_at DESC LIMIT ?'),
    subsOf: p('SELECT s.*, u.username, u.display_name, r.username AS reviewer FROM submissions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users r ON r.id = s.reviewer_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 100'),
    pendingOf: p("SELECT COUNT(*) AS n FROM submissions WHERE user_id = ? AND status = 'pending'"),
    subCounts: p('SELECT status, COUNT(*) AS n FROM submissions GROUP BY status'),
    decideSub: p('UPDATE submissions SET status = ?, reason = ?, reviewer_id = ?, reviewed_at = ? WHERE id = ?'),
    editSub: p('UPDATE submissions SET cat = ?, title = ?, year = ?, author = ?, descr = ? WHERE id = ?'),
    setCover: p('UPDATE submissions SET cover = ? WHERE id = ?'),
    addNote: p('INSERT INTO notifications (user_id, kind, data, created_at) VALUES (?, ?, ?, ?)'),
    pruneNotes: p('DELETE FROM notifications WHERE user_id = ?1 AND id NOT IN (SELECT id FROM notifications WHERE user_id = ?1 ORDER BY id DESC LIMIT 100)'),
    notes: p('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50'),
    unread: p('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0'),
    readNote: p('UPDATE notifications SET read = 1 WHERE user_id = ? AND id = ?'),
    readAll: p('UPDATE notifications SET read = 1 WHERE user_id = ?'),
    addSug: p('INSERT INTO suggestions (user_id, body, created_at) VALUES (?, ?, ?)'),
    sugs: p('SELECT g.id, g.body, g.created_at, g.read, u.username, u.display_name FROM suggestions g JOIN users u ON u.id = g.user_id WHERE g.created_at >= ? ORDER BY g.read, g.created_at DESC, g.id DESC LIMIT 300'),
    sugsNew: p('SELECT COUNT(*) AS n FROM suggestions WHERE read = 0 AND created_at >= ?'),
    sugsOf: p('SELECT COUNT(*) AS n FROM suggestions WHERE user_id = ? AND created_at >= ?'),
    readSug: p('UPDATE suggestions SET read = 1 WHERE id = ?'),
    delSug: p('DELETE FROM suggestions WHERE id = ?'),
    synopsis: p('SELECT body, src FROM synopses WHERE h = ?'),
    putSynopsis: p('INSERT INTO synopses (h, body, src, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(h) DO UPDATE SET body = excluded.body, src = excluded.src, created_at = excluded.created_at'),
    addSup: p('INSERT INTO support (user_id, email, topic, body, created_at) VALUES (?, ?, ?, ?, ?)'),
    supById: p('SELECT p.*, u.username, u.display_name, r.username AS replier FROM support p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN users r ON r.id = p.replied_by WHERE p.id = ?'),
    supsOpenList: p("SELECT p.*, u.username, u.display_name, r.username AS replier FROM support p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN users r ON r.id = p.replied_by WHERE p.status = 'open' AND p.created_at >= ? ORDER BY p.created_at, p.id LIMIT 300"),
    supsDoneList: p("SELECT p.*, u.username, u.display_name, r.username AS replier FROM support p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN users r ON r.id = p.replied_by WHERE p.status <> 'open' AND p.created_at >= ? ORDER BY p.replied_at DESC, p.id DESC LIMIT 300"),
    supsOf: p('SELECT * FROM support WHERE user_id = ? AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 50'),
    supsOpen: p("SELECT COUNT(*) AS n FROM support WHERE status = 'open' AND created_at >= ?"),
    setSup: p('UPDATE support SET status = ?3, reply = ?4, replied_by = ?5, replied_at = ?6 WHERE id = ?1 AND status = ?2'),
    delSup: p('DELETE FROM support WHERE id = ?'),
    delOldSups: p('DELETE FROM support WHERE created_at < ?'),
    delOldSugs: p('DELETE FROM suggestions WHERE created_at < ?'),
    recentComments: p("SELECT c.id, c.body, c.created_at, c.review_user, c.review_key, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.author_id WHERE c.status = 'ok' ORDER BY c.created_at DESC LIMIT ?"),
    stateAt: p('SELECT updated_at FROM states WHERE user_id = ?'),
    delCommentsOn: p('DELETE FROM comments WHERE review_user = ?'),
    delFlagsOn: p('DELETE FROM review_flags WHERE review_user = ?'),
    recentHeads: p('SELECT s.user_id, u.username, u.display_name, s.updated_at FROM states s JOIN users u ON u.id = s.user_id ORDER BY s.updated_at DESC LIMIT ?'),
    putState: p(`INSERT INTO states (user_id, data, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`),
  };
  return {
    kind: 'sqlite',
    userByLogin: async login => row(s.userByLogin.get(login, login)),
    userById: async id => row(s.userById.get(id)),
    userByEmail: async e => row(s.userByEmail.get(e)),
    userByGoogle: async g => row(s.userByGoogle.get(g)),
    setGoogle: async (id, g) => { s.setGoogle.run(g, id); },
    taken: async (ulc, email) => !!s.taken.get(ulc, email),
    addUser: async (u, ulc, email, pass, now, dn, key) => Number(s.addUser.run(u, ulc, email, pass, now, dn || '', key || '').lastInsertRowid),
    missingKeys: async () => s.missingKeys.all(),
    setKey: async (id, key) => { s.setKey.run(key, id); },
    userByHandle: async h => row(s.userByHandle.get(h)),
    handleTaken: async h => !!s.userByHandle.get(h),
    search: async (like, limit) => s.search.all(like, limit),
    setDisplayName: async (dn, id, key) => { s.setDisplayName.run(dn, key, id); },
    setBio: async (bio, id) => { s.setBio.run(bio, id); },
    setPass: async (pass, id) => { s.setPass.run(pass, id); },
    addSession: async (h, uid, now, exp, dev) => { s.addSession.run(h, uid, now, exp, dev || ''); },
    touchSession: async (h, now) => { s.touchSession.run(now, h); },
    sessionsOf: async uid => s.sessionsOf.all(uid).map(row),
    setEmail: async (e, id) => { s.setEmail.run(e, id); },
    setVerified: async (id, v) => { s.setVerified.run(v ? 1 : 0, id); },
    addToken: async (h, uid, kind, email, now, exp) => { s.addToken.run(h, uid, kind, email, now, exp); },
    token: async h => row(s.token.get(h)),
    delTokens: async (uid, kind) => { s.delTokens.run(uid, kind); },
    delExpiredTokens: async now => { s.delExpiredTokens.run(now); },
    delUser: async id => { s.delUser.run(id); },
    session: async h => row(s.session.get(h)),
    delSession: async h => { s.delSession.run(h); },
    delOtherSessions: async (uid, h) => { s.delOtherSessions.run(uid, h); },
    delExpired: async now => { s.delExpired.run(now); },
    getState: async uid => row(s.getState.get(uid)),
    recentHeads: async limit => s.recentHeads.all(limit).map(row),
    statesOf: async ids => ids.map(id => s.getState.get(id) && { user_id: id, ...s.getState.get(id) }).filter(Boolean),
    stateAt: async uid => row(s.stateAt.get(uid)),
    delReviewsOf: async h => { s.delCommentsOn.run(h); s.delFlagsOn.run(h); },
    addComment: async (ru, rk, aid, body, now, st, flag) => Number(s.addComment.run(ru, rk, aid, body, now, st || 'ok', flag || '').lastInsertRowid),
    heldComments: async () => s.heldComments.all().map(row),
    setCommentStatus: async (id, st) => { s.setCommentStatus.run(st, id); },
    flagsOf: async ru => s.flagsOf.all(ru).map(row),
    flag: async (ru, rk) => row(s.flag.get(ru, rk)),
    putFlag: async (...a) => { s.putFlag.run(...a); },
    setFlag: async (ru, rk, st, rid) => { s.setFlag.run(st, rid, ru, rk); },
    delFlag: async (ru, rk) => { s.delFlag.run(ru, rk); },
    flagsByStatus: async st => s.flagsByStatus.all(st).map(row),
    hiddenFlags: async () => s.hiddenFlags.all(),
    comments: async (ru, rk) => s.comments.all(ru, rk).map(row),
    commentById: async id => row(s.commentById.get(id)),
    delComment: async id => { s.delComment.run(id); },
    commentCounts: async () => s.commentCounts.all().map(x => ({ ...x, n: Number(x.n) })),
    mods: async () => s.mods.all().map(row),
    modOf: async uid => row(s.modOf.get(uid)),
    setMod: async (uid, perms, by, now) => { s.setMod.run(uid, perms, by, now); },
    delMod: async uid => { s.delMod.run(uid); },
    addSub: async (...a) => Number(s.addSub.run(...a).lastInsertRowid),
    subById: async id => row(s.subById.get(id)),
    subs: async (st, limit) => s.subs.all(st, limit).map(row),
    subsOf: async uid => s.subsOf.all(uid).map(row),
    pendingOf: async uid => Number(s.pendingOf.get(uid).n),
    subCounts: async () => s.subCounts.all().map(x => ({ ...x, n: Number(x.n) })),
    decideSub: async (id, st, reason, rid, now) => { s.decideSub.run(st, reason, rid, now, id); },
    editSub: async (id, c, t, y, au, d) => { s.editSub.run(c, t, y, au, d, id); },
    setCover: async (id, cv) => { s.setCover.run(cv, id); },
    addNote: async (uid, kind, data, now) => { s.addNote.run(uid, kind, data, now); s.pruneNotes.run(uid); },
    notes: async uid => s.notes.all(uid).map(row),
    unread: async uid => Number(s.unread.get(uid).n),
    readNotes: async (uid, id) => { if (id) s.readNote.run(uid, id); else s.readAll.run(uid); },
    addSug: async (...a) => { s.addSug.run(...a); },
    sugs: async since => s.sugs.all(since).map(row),
    sugsNew: async since => Number(s.sugsNew.get(since).n),
    sugsOf: async (uid, since) => Number(s.sugsOf.get(uid, since).n),
    readSug: async id => { s.readSug.run(id); },
    delSug: async id => { s.delSug.run(id); },
    synopsis: async h => row(s.synopsis.get(h)),
    putSynopsis: async (h, body, src, now) => { s.putSynopsis.run(h, body, src, now); },
    addSup: async (...a) => { s.addSup.run(...a); },
    supById: async id => row(s.supById.get(id)),
    sups: async (open, since) => (open ? s.supsOpenList : s.supsDoneList).all(since).map(row),
    supsOf: async (uid, since) => s.supsOf.all(uid, since).map(row),
    supsOpen: async since => Number(s.supsOpen.get(since).n),
    setSup: async (...a) => Number(s.setSup.run(...a).changes),
    delSup: async id => { s.delSup.run(id); },
    delOldSups: async before => { s.delOldSups.run(before); },
    delOldSugs: async before => { s.delOldSugs.run(before); },
    recentComments: async limit => s.recentComments.all(limit).map(row),
    putState: async (...a) => { s.putState.run(...a); },
    close: async () => db.close(),
  };
}
