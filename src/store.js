import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(
      DB_FILE,
      JSON.stringify({ users: [], sessions: {}, licenses: [], analyses: [], jobs: [] }, null, 2)
    );
  }
}

function readDb() {
  ensureDb();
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

function writeDb(db) {
  ensureDb();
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

export function createUser(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.endsWith('@gmail.com')) {
    throw new Error('Only @gmail.com email addresses are allowed.');
  }
  if (String(password || '').length < 6) throw new Error('Password must be at least 6 characters.');
  const db = readDb();
  if (db.users.some((u) => u.email === cleanEmail)) {
    throw new Error('An account with this email already exists.');
  }
  const user = {
    id: crypto.randomBytes(6).toString('hex'),
    email: cleanEmail,
    passwordHash: hashPassword(password),
    plan: 'free',
    scansUsed: 0,
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = user.id;
  writeDb(db);
  return { user: sanitizeUser(user), token };
}

export function loginUser(email, password) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const db = readDb();
  const user = db.users.find((u) => u.email === cleanEmail);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new Error('Invalid email or password.');
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = user.id;
  writeDb(db);
  return { user: sanitizeUser(user), token };
}

export function getUserByToken(token) {
  if (!token) return null;
  const db = readDb();
  const userId = db.sessions[token];
  if (!userId) return null;
  const user = db.users.find((u) => u.id === userId);
  return user ? sanitizeUser(user) : null;
}

export function incrementUserScans(userId) {
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return null;
  user.scansUsed += 1;
  writeDb(db);
  return sanitizeUser(user);
}

export function generateLicenseKey(planType = 'pro') {
  const db = readDb();
  const key = `RR-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  db.licenses.push({ key, planType, usedBy: null, createdAt: new Date().toISOString() });
  writeDb(db);
  return key;
}

export function activateLicenseForUser(userId, licenseKey) {
  const cleanKey = String(licenseKey || '').trim().toUpperCase();
  const db = readDb();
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
  writeDb(db);
  return sanitizeUser(user);
}

export function saveAnalysis(userId, record) {
  const db = readDb();
  const entry = {
    id: crypto.randomBytes(5).toString('hex'),
    userId: userId || 'guest',
    createdAt: new Date().toISOString(),
    ...record
  };
  db.analyses.unshift(entry);
  db.analyses = db.analyses.slice(0, 100);
  writeDb(db);
  return entry;
}

export function listUserAnalyses(userId) {
  if (!userId) return [];
  return readDb().analyses.filter((a) => a.userId === userId).slice(0, 20);
}

export function listJobs(userId) {
  return readDb().jobs.filter((j) => j.userId === userId);
}

export function addJob(userId, job) {
  const db = readDb();
  const entry = {
    id: crypto.randomBytes(5).toString('hex'),
    userId,
    company: String(job.company || '').trim(),
    role: String(job.role || '').trim(),
    salary: String(job.salary || '').trim(),
    status: job.status || 'Wishlist',
    matchScore: job.matchScore ?? null,
    createdAt: new Date().toISOString()
  };
  if (!entry.company || !entry.role) throw new Error('Company and Role are required.');
  db.jobs.unshift(entry);
  writeDb(db);
  return entry;
}

export function updateJobStatus(userId, jobId, status) {
  const db = readDb();
  const job = db.jobs.find((j) => j.id === jobId && j.userId === userId);
  if (!job) throw new Error('Tracked job not found.');
  job.status = status;
  writeDb(db);
  return job;
}

export function deleteJob(userId, jobId) {
  const db = readDb();
  db.jobs = db.jobs.filter((j) => !(j.id === jobId && j.userId === userId));
  writeDb(db);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    plan: user.plan,
    scansUsed: user.scansUsed,
    createdAt: user.createdAt
  };
}

export function listAllUsers() {
  return readDb().users.map(sanitizeUser);
}

export function listLicenses() {
  return readDb().licenses;
}

export function setUserPlan(userId, plan) {
  if (!['free', 'pro'].includes(plan)) throw new Error('Plan must be free or pro.');
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error('User not found.');
  user.plan = plan;
  writeDb(db);
  return sanitizeUser(user);
}

export function resetUserScans(userId) {
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw new Error('User not found.');
  user.scansUsed = 0;
  writeDb(db);
  return sanitizeUser(user);
}
