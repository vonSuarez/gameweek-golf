const { neon } = require('@neondatabase/serverless');

// The client is created on first use rather than at import time, and can be
// swapped out. That lets the end-to-end test run every handler against a real
// Postgres in-process instead of mocking the database away.
let client = null;

function setSql(fn) {
  client = fn;
}

function sql(strings, ...values) {
  if (!client) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    client = neon(process.env.DATABASE_URL);
  }
  return client(strings, ...values);
}

const FPL = 'https://fantasy.premierleague.com/api';

// The FPL API rejects requests without a browser-ish user agent.
async function fpl(path) {
  const res = await fetch(`${FPL}${path}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; gameweek-golf/1.0)',
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`FPL ${path} responded ${res.status}`);
  return res.json();
}

function json(res, status, body) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(status).send(JSON.stringify(body));
}

const ok = (res, body) => json(res, 200, body);
const bad = (res, message, status = 400) => json(res, status, { error: message });

// Managers are identified by a random token kept in the browser. No passwords,
// no email — the barrier to joining a mates' league should be one tap.
async function manager(req) {
  const token = req.headers['x-manager-token'] || (req.query && req.query.token);
  if (!token) return null;
  const rows = await sql`select * from managers where token = ${token}`;
  return rows[0] || null;
}

function requireSecret(req) {
  const given = req.headers['x-sync-secret'] || (req.query && req.query.secret);
  return given && given === process.env.SYNC_SECRET;
}

function newToken(bytes = 24) {
  return require('crypto').randomBytes(bytes).toString('base64url');
}

// Join codes people have to read aloud, so no 0/O or 1/I.
function newCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = require('crypto').randomBytes(len);
  return [...buf].map((b) => alphabet[b % alphabet.length]).join('');
}

async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

module.exports = { sql, setSql, fpl, json, ok, bad, manager, requireSecret, newToken, newCode, body };
