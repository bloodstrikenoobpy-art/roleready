import {
  analyzeApplication,
  buildOutreachPack,
  rewriteSingleBullet
} from './analyzer.js';

const FREE_SCAN_LIMIT = 3;
const FREE_TRACKER_LIMIT = 5;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, salt = randomHex(16)) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  const hashHex = [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${salt}:${hashHex}`;
}

async function verifyPassword(password, stored) {
  const [salt, expected] = String(stored).split(':');
  if (!salt || !expected) return false;
  const candidate = await hashPassword(password, salt);
  return candidate === stored;
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    plan: u.plan,
    scansUsed: u.scans_used ?? 0,
    createdAt: u.created_at
  };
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

async function getUserFromRequest(request, env) {
  const auth = request.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;
  const row = await env.DB.prepare(
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
  )
    .bind(token)
    .first();
  return sanitizeUser(row);
}

function isAdmin(request, env, body) {
  const secret = request.headers.get('x-admin-secret') || body?.adminSecret || '';
  const expected = env.ADMIN_SECRET || 'change-me-founder-secret';
  return Boolean(secret) && secret === expected;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/admin') {
      const adminUrl = new URL('/admin.html', url.origin);
      return env.ASSETS.fetch(new Request(adminUrl, request));
    }

    if (!pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    try {
      if (pathname === '/api/health' && request.method === 'GET') {
        return json({ ok: true, service: 'roleready', database: 'cloudflare-d1' });
      }

      if (pathname === '/api/config' && request.method === 'GET') {
        return json({
          checkoutUrl: env.CHECKOUT_URL || '',
          discordContact: env.DISCORD_CONTACT || 'DM the founder on Discord',
          freeScanLimit: FREE_SCAN_LIMIT,
          freeTrackerLimit: FREE_TRACKER_LIMIT
        });
      }

      const body =
        request.method === 'POST' || request.method === 'PATCH'
          ? await request.json().catch(() => ({}))
          : {};

      if (pathname === '/api/parse-resume' && request.method === 'POST') {
        const { fileName, fileBase64 } = body;
        if (!fileBase64) return json({ error: 'No file provided.' }, 400);
        if (String(fileName || '').toLowerCase().endsWith('.pdf')) {
          return json({ error: 'Please upload a .txt/.md file or paste your PDF text.' }, 400);
        }
        const bytes = Uint8Array.from(atob(fileBase64), (c) => c.charCodeAt(0));
        return json({ text: new TextDecoder().decode(bytes).trim() });
      }

      if (pathname === '/api/auth/signup' && request.method === 'POST') {
        const cleanEmail = String(body.email || '').trim().toLowerCase();
        if (!cleanEmail || !cleanEmail.endsWith('@gmail.com')) {
          return json({ error: 'Only @gmail.com email addresses are allowed.' }, 400);
        }
        if (String(body.password || '').length < 6) {
          return json({ error: 'Password must be at least 6 characters.' }, 400);
        }
        const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(cleanEmail).first();
        if (existing) return json({ error: 'An account with this email already exists.' }, 400);

        const id = randomHex(6);
        const passwordHash = await hashPassword(body.password);
        const token = randomHex(24);
        const createdAt = new Date().toISOString();

        await env.DB.prepare(
          'INSERT INTO users (id, email, password_hash, plan, scans_used, created_at) VALUES (?, ?, ?, ?, 0, ?)'
        )
          .bind(id, cleanEmail, passwordHash, 'free', createdAt)
          .run();
        await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)')
          .bind(token, id, createdAt)
          .run();

        return json({ user: { id, email: cleanEmail, plan: 'free', scansUsed: 0, createdAt }, token });
      }

      if (pathname === '/api/auth/login' && request.method === 'POST') {
        const cleanEmail = String(body.email || '').trim().toLowerCase();
        const userRow = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(cleanEmail).first();
        if (!userRow || !(await verifyPassword(body.password || '', userRow.password_hash))) {
          return json({ error: 'Invalid email or password.' }, 400);
        }
        const token = randomHex(24);
        await env.DB.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)')
          .bind(token, userRow.id, new Date().toISOString())
          .run();
        return json({ user: sanitizeUser(userRow), token });
      }

      if (pathname === '/api/auth/me' && request.method === 'GET') {
        return json({ user: await getUserFromRequest(request, env) });
      }

      if (pathname === '/api/activate' && request.method === 'POST') {
        const user = await getUserFromRequest(request, env);
        if (!user) return json({ error: 'Please sign in first.' }, 401);
        const cleanKey = String(body.licenseKey || '').trim().toUpperCase();
        const lic = await env.DB.prepare('SELECT * FROM licenses WHERE key = ?').bind(cleanKey).first();
        if (!lic) return json({ error: 'Invalid license key.' }, 400);
        if (lic.used_by && lic.used_by !== user.id) {
          return json({ error: 'This license key has already been redeemed.' }, 400);
        }
        await env.DB.prepare('UPDATE licenses SET used_by = ?, activated_at = ? WHERE key = ?')
          .bind(user.id, new Date().toISOString(), cleanKey)
          .run();
        await env.DB.prepare('UPDATE users SET plan = ? WHERE id = ?').bind('pro', user.id).run();
        const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
        return json({ user: sanitizeUser(updated) });
      }

      if (pathname === '/api/admin/generate-key' && request.method === 'POST') {
        if (!isAdmin(request, env, body)) return json({ error: 'Invalid admin secret' }, 403);
        const key = `RR-${randomHex(3).toUpperCase()}-${randomHex(3).toUpperCase()}`;
        await env.DB.prepare('INSERT INTO licenses (key, plan_type, created_at) VALUES (?, ?, ?)')
          .bind(key, body.planType || 'pro', new Date().toISOString())
          .run();
        return json({ licenseKey: key });
      }

      if (pathname === '/api/admin/overview' && request.method === 'GET') {
        if (!isAdmin(request, env)) return json({ error: 'Invalid admin secret' }, 403);
        const usersRes = await env.DB.prepare('SELECT * FROM users ORDER BY created_at DESC').all();
        const licRes = await env.DB.prepare('SELECT * FROM licenses ORDER BY created_at ASC').all();
        const users = (usersRes.results || []).map(sanitizeUser);
        const licenses = (licRes.results || []).map((l) => ({
          key: l.key,
          planType: l.plan_type,
          usedBy: l.used_by,
          activatedAt: l.activated_at,
          createdAt: l.created_at
        }));
        return json({
          stats: {
            totalUsers: users.length,
            proUsers: users.filter((u) => u.plan === 'pro').length,
            freeUsers: users.filter((u) => u.plan === 'free').length,
            totalLicenses: licenses.length
          },
          users,
          licenses
        });
      }

      if (pathname.startsWith('/api/admin/users/') && request.method === 'POST') {
        if (!isAdmin(request, env, body)) return json({ error: 'Invalid admin secret' }, 403);
        const parts = pathname.split('/');
        const targetId = parts[4];
        const action = parts[5];
        if (action === 'plan') {
          if (!['free', 'pro'].includes(body.plan)) return json({ error: 'Invalid plan' }, 400);
          await env.DB.prepare('UPDATE users SET plan = ? WHERE id = ?').bind(body.plan, targetId).run();
        } else if (action === 'reset-scans') {
          await env.DB.prepare('UPDATE users SET scans_used = 0 WHERE id = ?').bind(targetId).run();
        }
        const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first();
        if (!updated) return json({ error: 'User not found.' }, 400);
        return json({ user: sanitizeUser(updated) });
      }

      if (pathname === '/api/analyses' && request.method === 'GET') {
        const user = await getUserFromRequest(request, env);
        if (!user) return json({ analyses: [] });
        const rows = await env.DB.prepare(
          'SELECT payload FROM analyses WHERE user_id = ? ORDER BY created_at DESC LIMIT 20'
        )
          .bind(user.id)
          .all();
        const items = (rows.results || []).map((r) => {
          const parsed = JSON.parse(r.payload);
          return user.plan === 'pro' ? { ...parsed, proLocked: false } : redactForFreeTier(parsed);
        });
        return json({ analyses: items });
      }

      if (pathname === '/api/analyze' && request.method === 'POST') {
        const user = await getUserFromRequest(request, env);
        if (user && user.plan !== 'pro' && user.scansUsed >= FREE_SCAN_LIMIT) {
          return json(
            {
              error: `You've used all ${FREE_SCAN_LIMIT} free scans. Upgrade to Pro for unlimited scans.`,
              paywall: true
            },
            402
          );
        }
        const result = analyzeApplication(body.resumeText, body.jobText, body.roleTitle);
        const id = randomHex(5);
        const createdAt = new Date().toISOString();
        const entry = { id, userId: user?.id || 'guest', createdAt, ...result };

        await env.DB.prepare('INSERT INTO analyses (id, user_id, payload, created_at) VALUES (?, ?, ?, ?)')
          .bind(id, entry.userId, JSON.stringify(entry), createdAt)
          .run();

        let updatedUser = user;
        if (user) {
          await env.DB.prepare('UPDATE users SET scans_used = scans_used + 1 WHERE id = ?')
            .bind(user.id)
            .run();
          const uRow = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
          updatedUser = sanitizeUser(uRow);
        }

        const isPro = updatedUser?.plan === 'pro';
        return json({
          analysis: isPro ? { ...entry, proLocked: false } : redactForFreeTier(entry),
          user: updatedUser
        });
      }

      if (pathname === '/api/tools/rewrite-bullet' && request.method === 'POST') {
        const user = await getUserFromRequest(request, env);
        const isPro = user?.plan === 'pro';
        const all = rewriteSingleBullet(body.bullet, body.focus);
        return json({ bullets: isPro ? all : [all[0]], proLocked: !isPro });
      }

      if (pathname === '/api/tools/outreach' && request.method === 'POST') {
        const user = await getUserFromRequest(request, env);
        const isPro = user?.plan === 'pro';
        const pack = buildOutreachPack(body.company, body.role, body.skill);
        if (isPro) return json({ pack, proLocked: false });
        return json({
          pack: {
            linkedinConnect: pack.linkedinConnect,
            hiringManagerEmail: null,
            followUp5Days: null,
            thankYouEmail: null
          },
          proLocked: true
        });
      }

      if (pathname === '/api/tracker' && request.method === 'GET') {
        const user = await getUserFromRequest(request, env);
        if (!user) return json({ jobs: [] });
        const rows = await env.DB.prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC')
          .bind(user.id)
          .all();
        return json({
          jobs: (rows.results || []).map((j) => ({
            id: j.id,
            userId: j.user_id,
            company: j.company,
            role: j.role,
            salary: j.salary,
            status: j.status,
            matchScore: j.match_score,
            createdAt: j.created_at
          }))
        });
      }

      if (pathname === '/api/tracker' && request.method === 'POST') {
        const user = await getUserFromRequest(request, env);
        if (!user) return json({ error: 'Please sign in to save jobs to your tracker.' }, 401);
        const existing = await env.DB.prepare('SELECT COUNT(*) as cnt FROM jobs WHERE user_id = ?')
          .bind(user.id)
          .first();
        if (user.plan !== 'pro' && (existing?.cnt || 0) >= FREE_TRACKER_LIMIT) {
          return json(
            {
              error: `Free accounts can track up to ${FREE_TRACKER_LIMIT} jobs. Upgrade to Pro for unlimited tracking.`,
              paywall: true
            },
            402
          );
        }
        const company = String(body.company || '').trim();
        const role = String(body.role || '').trim();
        if (!company || !role) return json({ error: 'Company and Role are required.' }, 400);
        const id = randomHex(5);
        const createdAt = new Date().toISOString();
        const salary = String(body.salary || '').trim();
        const status = body.status || 'Wishlist';
        const matchScore = body.matchScore ?? null;

        await env.DB.prepare(
          'INSERT INTO jobs (id, user_id, company, role, salary, status, match_score, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
          .bind(id, user.id, company, role, salary, status, matchScore, createdAt)
          .run();
        return json({ job: { id, userId: user.id, company, role, salary, status, matchScore, createdAt } });
      }

      if (pathname.startsWith('/api/tracker/') && request.method === 'PATCH') {
        const user = await getUserFromRequest(request, env);
        if (!user) return json({ error: 'Sign in required.' }, 401);
        const jobId = pathname.split('/')[3];
        await env.DB.prepare('UPDATE jobs SET status = ? WHERE id = ? AND user_id = ?')
          .bind(body.status || 'Wishlist', jobId, user.id)
          .run();
        const updated = await env.DB.prepare('SELECT * FROM jobs WHERE id = ? AND user_id = ?')
          .bind(jobId, user.id)
          .first();
        if (!updated) return json({ error: 'Tracked job not found.' }, 400);
        return json({ job: { id: updated.id, company: updated.company, role: updated.role, status: updated.status } });
      }

      if (pathname.startsWith('/api/tracker/') && request.method === 'DELETE') {
        const user = await getUserFromRequest(request, env);
        if (!user) return json({ error: 'Sign in required.' }, 401);
        const jobId = pathname.split('/')[3];
        await env.DB.prepare('DELETE FROM jobs WHERE id = ? AND user_id = ?').bind(jobId, user.id).run();
        return json({ ok: true });
      }

      return json({ error: 'Not found' }, 404);
    } catch (err) {
      return json({ error: err?.message || 'Server error' }, 400);
    }
  }
};
