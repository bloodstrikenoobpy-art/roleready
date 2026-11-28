import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeApplication,
  buildOutreachPack,
  rewriteSingleBullet
} from './analyzer.js';
import {
  activateLicenseForUser,
  addJob,
  createUser,
  deleteJob,
  generateLicenseKey,
  getUserByToken,
  incrementUserScans,
  listAllUsers,
  listJobs,
  listLicenses,
  listUserAnalyses,
  loginUser,
  resetUserScans,
  saveAnalysis,
  setUserPlan,
  updateJobStatus
} from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'change-me-founder-secret';
const CHECKOUT_URL = process.env.CHECKOUT_URL || '';
const DISCORD_CONTACT = process.env.DISCORD_CONTACT || 'DM the founder on Discord';
const FREE_SCAN_LIMIT = 3;
const FREE_TRACKER_LIMIT = 5;

app.use(express.json({ limit: '5mb' }));
app.use(express.static(PUBLIC_DIR));

function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return null;
}

function redactForFreeTier(analysis) {
  return {
    id: analysis.id,
    createdAt: analysis.createdAt,
    roleTitle: analysis.roleTitle,
    score: analysis.score,
    grade: analysis.grade,
    wordCount: analysis.wordCount,
    matchedKeywords: analysis.matchedKeywords,
    missingKeywords: analysis.missingKeywords,
    checks: analysis.checks,
    interviewQuestions: analysis.interviewQuestions.map((q, idx) => ({
      question: q.question,
      tip: q.tip,
      sampleAnswer: idx === 0 ? q.sampleAnswer : null,
      locked: idx > 0
    })),
    proLocked: true,
    bulletRewrites: [],
    coverLetter: null,
    recruiterOutreach: null,
    salaryScript: null,
    plan306090: null,
    tailoredResume: null
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'roleready' });
});

app.get('/api/config', (_req, res) => {
  res.json({
    checkoutUrl: CHECKOUT_URL,
    discordContact: DISCORD_CONTACT,
    freeScanLimit: FREE_SCAN_LIMIT,
    freeTrackerLimit: FREE_TRACKER_LIMIT
  });
});

app.post('/api/parse-resume', async (req, res) => {
  try {
    const { fileName, fileBase64 } = req.body || {};
    if (!fileBase64) return res.status(400).json({ error: 'No file provided.' });
    const buffer = Buffer.from(fileBase64, 'base64');
    if (String(fileName || '').toLowerCase().endsWith('.pdf')) {
      return res.status(400).json({ error: 'Please upload a .txt/.md file or paste your PDF text.' });
    }
    return res.json({ text: buffer.toString('utf8').trim() });
  } catch (err) {
    return res.status(400).json({ error: err?.message || 'Failed to read resume file.' });
  }
});

app.post('/api/auth/signup', (req, res) => {
  try {
    const { email, password } = req.body || {};
    return res.json(createUser(email, password));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { email, password } = req.body || {};
    return res.json(loginUser(email, password));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: getUserByToken(extractToken(req)) });
});

app.post('/api/activate', (req, res) => {
  try {
    const user = getUserByToken(extractToken(req));
    if (!user) return res.status(401).json({ error: 'Please sign in first.' });
    return res.json({ user: activateLicenseForUser(user.id, req.body?.licenseKey) });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

function requireAdmin(req, res) {
  const secret = req.headers['x-admin-secret'] || req.body?.adminSecret;
  if (secret !== ADMIN_SECRET) {
    res.status(403).json({ error: 'Invalid admin secret' });
    return false;
  }
  return true;
}

app.post('/api/admin/generate-key', (req, res) => {
  if (!requireAdmin(req, res)) return;
  return res.json({ licenseKey: generateLicenseKey(req.body?.planType || 'pro') });
});

app.get('/api/admin/overview', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const users = listAllUsers();
  const licenses = listLicenses();
  return res.json({
    stats: {
      totalUsers: users.length,
      proUsers: users.filter((u) => u.plan === 'pro').length,
      freeUsers: users.filter((u) => u.plan === 'free').length,
      totalLicenses: licenses.length
    },
    users,
    licenses
  });
});

app.post('/api/admin/users/:id/plan', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    return res.json({ user: setUserPlan(req.params.id, req.body?.plan) });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/users/:id/reset-scans', (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    return res.json({ user: resetUserScans(req.params.id) });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

app.get('/api/analyses', (req, res) => {
  const user = getUserByToken(extractToken(req));
  if (!user) return res.json({ analyses: [] });
  const items = listUserAnalyses(user.id).map((a) =>
    user.plan === 'pro' ? { ...a, proLocked: false } : redactForFreeTier(a)
  );
  return res.json({ analyses: items });
});

app.post('/api/analyze', (req, res) => {
  try {
    const user = getUserByToken(extractToken(req));
    if (user && user.plan !== 'pro' && user.scansUsed >= FREE_SCAN_LIMIT) {
      return res.status(402).json({
        error: `You've used all ${FREE_SCAN_LIMIT} free scans. Upgrade to Pro for unlimited scans.`,
        paywall: true
      });
    }
    const { resumeText, jobText, roleTitle } = req.body || {};
    const result = analyzeApplication(resumeText, jobText, roleTitle);
    const saved = saveAnalysis(user?.id || 'guest', result);
    const updatedUser = user ? incrementUserScans(user.id) : null;
    const isPro = updatedUser?.plan === 'pro';
    return res.json({
      analysis: isPro ? { ...saved, proLocked: false } : redactForFreeTier(saved),
      user: updatedUser
    });
  } catch (err) {
    return res.status(400).json({ error: err?.message || 'Analysis failed' });
  }
});

// Tool: Bullet Rewriter (Pro gets all 3, Free gets 1 preview)
app.post('/api/tools/rewrite-bullet', (req, res) => {
  try {
    const user = getUserByToken(extractToken(req));
    const isPro = user?.plan === 'pro';
    const all = rewriteSingleBullet(req.body?.bullet, req.body?.focus);
    return res.json({
      bullets: isPro ? all : [all[0]],
      proLocked: !isPro
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// Tool: Outreach Pack Generator (Pro gets all 4 templates, Free gets LinkedIn Connect only)
app.post('/api/tools/outreach', (req, res) => {
  const user = getUserByToken(extractToken(req));
  const isPro = user?.plan === 'pro';
  const pack = buildOutreachPack(req.body?.company, req.body?.role, req.body?.skill);
  if (isPro) return res.json({ pack, proLocked: false });
  return res.json({
    pack: {
      linkedinConnect: pack.linkedinConnect,
      hiringManagerEmail: null,
      followUp5Days: null,
      thankYouEmail: null
    },
    proLocked: true
  });
});

// Job Tracker API (Free up to 5 jobs, Pro unlimited)
app.get('/api/tracker', (req, res) => {
  const user = getUserByToken(extractToken(req));
  if (!user) return res.json({ jobs: [] });
  return res.json({ jobs: listJobs(user.id) });
});

app.post('/api/tracker', (req, res) => {
  try {
    const user = getUserByToken(extractToken(req));
    if (!user) return res.status(401).json({ error: 'Please sign in to save jobs to your tracker.' });
    const existing = listJobs(user.id);
    if (user.plan !== 'pro' && existing.length >= FREE_TRACKER_LIMIT) {
      return res.status(402).json({
        error: `Free accounts can track up to ${FREE_TRACKER_LIMIT} jobs. Upgrade to Pro for unlimited tracking.`,
        paywall: true
      });
    }
    const job = addJob(user.id, req.body || {});
    return res.json({ job });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/tracker/:id', (req, res) => {
  try {
    const user = getUserByToken(extractToken(req));
    if (!user) return res.status(401).json({ error: 'Sign in required.' });
    return res.json({ job: updateJobStatus(user.id, req.params.id, req.body?.status) });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/tracker/:id', (req, res) => {
  const user = getUserByToken(extractToken(req));
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  deleteJob(user.id, req.params.id);
  return res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`RoleReady SaaS running at http://localhost:${PORT}`);
});
