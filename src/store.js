import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL || '';
const usePg = Boolean(DATABASE_URL);

let pool = null;
if (usePg) {
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false }
  });
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

export async function initStore() {
  if (!usePg) {
    ensureFileDb();
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free',
      scans_used INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS licenses (
      key TEXT PRIMARY KEY,
      plan_type TEXT NOT NULL DEFAULT 'pro',
      used_by TEXT,
      activated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS analyses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      company TEXT NOT NULL,
      role TEXT NOT NULL,
      salary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Wishlist',
      match_score INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function ensureFileDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(
      DB_FILE,
      JSON.stringify({ users: [], sessions: {}, licenses: [], analyses: [], jobs: [] }, null, 2)
    );
  }
}

function readFileDb() {
  ensureFileDb();
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return {
      users: parsed.users || [],
      sessions: parsed.sessions || {},
      licenses: parsed.licenses || [],
      analyses: parsed.analyses || [],
      jobs: parsed.jobs || []
    };
  } catch {
    return { users: [], sessions: {}, licenses: [], analyses: [], jobs: [] };
  }
}

function writeFileDb(db) {
  ensureFileDb();
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, original] = String(stored).split(':');
  if (!salt || !original) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const originalBuf = Buffer.from(original, 'hex');
  return candidate.length === originalBuf.length && crypto.timingSafeEqual(candidate, originalBuf);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    plan: user.plan,
    scansUsed: user.scansUsed ?? user.scans_used ?? 0,
    createdAt: user.createdAt ?? user.created_at
  };
}

export async function createUser(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.endsWith('@gmail.com')) {
    throw new Error('Only @gmail.com email addresses are allowed.');
  }
  if (String(password || '').length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }

  const id = crypto.randomBytes(6).toString('hex');
  const passwordHash = hashPassword(password);
  const token = crypto.randomBytes(24).toString('hex');
  const createdAt = new Date().toISOString();

  if (usePg) {
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
    if (existing.rows.length > 0) throw new Error('An account with this email already exists.');
    await pool.query(
      'INSERT INTO users (id, email, password_hash, plan, scans_used, created_at) VALUES ($1, $2, $3, $4, 0, $5)',
      [id, cleanEmail, passwordHash, 'free', createdAt]
    );
    await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, id]);
    return { user: { id, email: cleanEmail, plan: 'free', scansUsed: 0, createdAt }, token };
  }

  const db = readFileDb();
  if (db.users.some((u) => u.email === cleanEmail)) {
    throw new Error('An account with this email already exists.');
  }
  const user = { id, email: cleanEmail, passwordHash, plan: 'free', scansUsed: 0, createdAt };
  db.users.push(user);
  db.sessions[token] = id;
  writeFileDb(db);
  return { user: sanitizeUser(user), token };
}

export async function loginUser(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const token = crypto.randomBytes(24).toString('hex');

  if (usePg) {
    const res = await pool.query('SELECT * FROM users WHERE email = $1', [cleanEmail]);
    const user = res.rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new Error('Invalid email or password.');
    }
    await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, user.id]);
    return { user: sanitizeUser(user), token };
  }

  const db = readFileDb();
  const user = db.users.find((u) => u.email === cleanEmail);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new Error('Invalid email or password.');
  }
  db.sessions[token] = user.id;
  writeFileDb(db);
  return { user: sanitizeUser(user), token };
}

export async function getUserByToken(token) {
  if (!token) return null;
  if (usePg) {
    const res = await pool.query(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1',
      [token]
    );
    return res.rows[0] ? sanitizeUser(res.rows[0]) : null;
  }
  const db = readFileDb();
  const userId = db.sessions[token];
  if (!userId) return null;
  const user = db.users.find((u) => u.id === userId);
  return user ? sanitizeUser(user) : null;
}

export async function incrementUserScans(userId) {
  if (usePg) {
    const res = await pool.query(
      'UPDATE users SET scans_used = scans_used + 1 WHERE id = $1 RETURNING *',
      [userId]
    );
    return res.rows[0] ? sanitizeUser(res.rows[0]) : null;
  }
  const db = readFileDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return null;
  user.scansUsed += 1;
  writeFileDb(db);
  return sanitizeUser(user);
}

export async function generateLicenseKey(planType = 'pro') {
  const key = `RR-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  if (usePg) {
    await pool.query('INSERT INTO licenses (key, plan_type) VALUES ($1, $2)', [key, planType]);
    return key;
  }
  const db = readFileDb();
  db.licenses.push({ key, planType, usedBy: null, createdAt: new Date().toISOString() });
  writeFileDb(db);
  return key;
}

export async function activateLicenseForUser(userId, licenseKey) {
  const cleanKey = String(licenseKey || '').trim().toUpperCase();
  if (usePg) {
    const licRes = await pool.query('SELECT * FROM licenses WHERE key = $1', [cleanKey]);
    const license = licRes.rows[0];
    if (!license) throw new Error('Invalid license key.');
    if (license.used_by && license.used_by !== userId) {
      throw new Error('This license key has already been redeemed.');
    }
    await pool.query('UPDATE licenses SET used_by = $1, activated_at = NOW() WHERE key = $2', [userId, cleanKey]);
    const userRes = await pool.query('UPDATE users SET plan = $1 WHERE id = $2 RETURNING *', ['pro', userId]);
    if (!userRes.rows[0]) throw new Error('Please sign in first to activate Pro.');
    return sanitizeUser(userRes.rows[0]);
  }

  const db = readFileDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error('Please sign in first to activate Pro.');
  const license = db.licenses.find((l) => l.key === cleanKey);
  if (!license) throw new Error('Invalid license key.');
  if (license.usedBy && license.usedBy !== userId) {
    throw new Error('This license key has already been redeemed.');
  }
  license.usedBy = userId;
  license.activatedAt = new Date().toISOString();
  user.plan = 'pro';
  writeFileDb(db);
  return sanitizeUser(user);
}

export async function saveAnalysis(userId, record) {
  const id = crypto.randomBytes(5).toString('hex');
  const createdAt = new Date().toISOString();
  const entry = { id, userId: userId || 'guest', createdAt, ...record };

  if (usePg) {
    await pool.query('INSERT INTO analyses (id, user_id, payload, created_at) VALUES ($1, $2, $3, $4)', [
      id,
      entry.userId,
      JSON.stringify(entry),
      createdAt
    ]);
    return entry;
  }

  const db = readFileDb();
  db.analyses.unshift(entry);
  db.analyses = db.analyses.slice(0, 100);
  writeFileDb(db);
  return entry;
}

export async function listUserAnalyses(userId) {
  if (!userId) return [];
  if (usePg) {
    const res = await pool.query(
      'SELECT payload FROM analyses WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20',
      [userId]
    );
    return res.rows.map((r) => r.payload);
  }
  return readFileDb().analyses.filter((a) => a.userId === userId).slice(0, 20);
}

export async function listJobs(userId) {
  if (usePg) {
    const res = await pool.query('SELECT * FROM jobs WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
    return res.rows.map((j) => ({
      id: j.id,
      userId: j.user_id,
      company: j.company,
      role: j.role,
      salary: j.salary,
      status: j.status,
      matchScore: j.match_score,
      createdAt: j.created_at
    }));
  }
  return readFileDb().jobs.filter((j) => j.userId === userId);
}

export async function addJob(userId, job) {
  const company = String(job.company || '').trim();
  const role = String(job.role || '').trim();
  if (!company || !role) throw new Error('Company and Role are required.');

  const entry = {
    id: crypto.randomBytes(5).toString('hex'),
    userId,
    company,
    role,
    salary: String(job.salary || '').trim(),
    status: job.status || 'Wishlist',
    matchScore: job.matchScore ?? null,
    createdAt: new Date().toISOString()
  };

  if (usePg) {
    await pool.query(
      'INSERT INTO jobs (id, user_id, company, role, salary, status, match_score, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [entry.id, entry.userId, entry.company, entry.role, entry.salary, entry.status, entry.matchScore, entry.createdAt]
    );
    return entry;
  }

  const db = readFileDb();
  db.jobs.unshift(entry);
  writeFileDb(db);
  return entry;
}

export async function updateJobStatus(userId, jobId, status) {
  if (usePg) {
    const res = await pool.query(
      'UPDATE jobs SET status = $1 WHERE id = $2 AND user_id = $3 RETURNING *',
      [status, jobId, userId]
    );
    if (!res.rows[0]) throw new Error('Tracked job not found.');
    const j = res.rows[0];
    return { id: j.id, userId: j.user_id, company: j.company, role: j.role, salary: j.salary, status: j.status, matchScore: j.match_score };
  }
  const db = readFileDb();
  const job = db.jobs.find((j) => j.id === jobId && j.userId === userId);
  if (!job) throw new Error('Tracked job not found.');
  job.status = status;
  writeFileDb(db);
  return job;
}

export async function deleteJob(userId, jobId) {
  if (usePg) {
    await pool.query('DELETE FROM jobs WHERE id = $1 AND user_id = $2', [jobId, userId]);
    return;
  }
  const db = readFileDb();
  db.jobs = db.jobs.filter((j) => !(j.id === jobId && j.userId === userId));
  writeFileDb(db);
}

export async function listAllUsers() {
  if (usePg) {
    const res = await pool.query('SELECT * FROM users ORDER BY created_at DESC');
    return res.rows.map(sanitizeUser);
  }
  return readFileDb().users.map(sanitizeUser);
}

export async function listLicenses() {
  if (usePg) {
    const res = await pool.query('SELECT * FROM licenses ORDER BY created_at ASC');
    return res.rows.map((l) => ({
      key: l.key,
      planType: l.plan_type,
      usedBy: l.used_by,
      activatedAt: l.activated_at,
      createdAt: l.created_at
    }));
  }
  return readFileDb().licenses;
}

export async function setUserPlan(userId, plan) {
  if (!['free', 'pro'].includes(plan)) throw new Error('Plan must be free or pro.');
  if (usePg) {
    const res = await pool.query('UPDATE users SET plan = $1 WHERE id = $2 RETURNING *', [plan, userId]);
    if (!res.rows[0]) throw new Error('User not found.');
    return sanitizeUser(res.rows[0]);
  }
  const db = readFileDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error('User not found.');
  user.plan = plan;
  writeFileDb(db);
  return sanitizeUser(user);
}

export async function resetUserScans(userId) {
  if (usePg) {
    const res = await pool.query('UPDATE users SET scans_used = 0 WHERE id = $1 RETURNING *', [userId]);
    if (!res.rows[0]) throw new Error('User not found.');
    return sanitizeUser(res.rows[0]);
  }
  const db = readFileDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error('User not found.');
  user.scansUsed = 0;
  writeFileDb(db);
  return sanitizeUser(user);
}
