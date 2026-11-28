const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'will', 'have',
  'are', 'our', 'you', 'work', 'team', 'role', 'years', 'experience', 'ability',
  'skills', 'including', 'such', 'other', 'all', 'not', 'can', 'who', 'their',
  'about', 'more', 'into', 'than', 'also', 'well', 'must', 'should', 'using',
  'working', 'strong', 'good', 'great', 'high', 'new', 'help', 'make', 'across',
  'within', 'ensure', 'support', 'required', 'preferred', 'responsibilities',
  'qualifications', 'requirements', 'company', 'looking', 'join', 'position',
  'based', 'remote', 'full', 'time', 'part', 'apply', 'candidate', 'fast',
  'hiring', 'build', 'able', 'environment', 'ideal'
]);

const MULTI_WORD_SKILLS = [
  'design systems', 'tailwind css', 'rest apis', 'project management',
  'data analysis', 'machine learning', 'customer success', 'product management',
  'user research', 'usability testing', 'search engine optimization',
  'social media', 'digital marketing', 'supply chain', 'financial modeling',
  'unit testing', 'automated testing', 'performance optimization', 'ci/cd',
  'next.js', 'node.js', 'react native', 'sql server', 'power bi', 'google analytics'
];

const ACTION_VERBS = [
  'led', 'built', 'created', 'designed', 'developed', 'launched', 'improved',
  'increased', 'reduced', 'managed', 'automated', 'delivered', 'scaled',
  'optimized', 'implemented', 'coordinated', 'analyzed', 'generated', 'saved'
];

const CLICHE_PHRASES = [
  'hardworking', 'team player', 'go-getter', 'detail-oriented',
  'think outside the box', 'self-starter', 'synergy', 'passionate about'
];

/**
 * Compares a resume against a job description and generates free + pro solutions.
 */
export function analyzeApplication(resumeText, jobText, roleTitle = 'Target Role') {
  const resume = String(resumeText || '').trim();
  const job = String(jobText || '').trim();

  if (resume.length < 50) {
    throw new Error('Please paste or upload your resume (at least 50 characters).');
  }
  if (job.length < 50) {
    throw new Error('Please paste the job description (at least 50 characters).');
  }

  const jobKeywords = extractTopKeywords(job, 20);
  const resumeLower = resume.toLowerCase();

  const matchedKeywords = [];
  const missingKeywords = [];

  for (const kw of jobKeywords) {
    if (resumeLower.includes(kw)) matchedKeywords.push(kw);
    else missingKeywords.push(kw);
  }

  const keywordRatio = jobKeywords.length > 0 ? matchedKeywords.length / jobKeywords.length : 0;
  const hasMetrics = /\b\d+(%|\+|x|k|m)?\b|\$\d+/i.test(resume);
  const usedVerbs = ACTION_VERBS.filter((v) => new RegExp(`\\b${v}\\b`, 'i').test(resume));
  const hasEmail = /[\w.-]+@[\w.-]+\.\w+/.test(resume);
  const hasLinkedInOrLink = /linkedin\.com|github\.com|https?:\/\//i.test(resume);
  const foundCliches = CLICHE_PHRASES.filter((c) => resumeLower.includes(c));
  const wordCount = resume.split(/\s+/).filter(Boolean).length;
  const goodLength = wordCount >= 180 && wordCount <= 900;

  const checks = [
    {
      label: 'Keyword Alignment',
      passed: keywordRatio >= 0.5,
      detail: `Matched ${matchedKeywords.length} of ${jobKeywords.length} key terms from the job post.`
    },
    {
      label: 'Quantified Impact (Numbers / %)',
      passed: hasMetrics,
      detail: hasMetrics
        ? 'Your resume includes measurable numbers or outcomes.'
        : 'Add measurable results (e.g., "increased sales by 22%", "managed 15 projects").'
    },
    {
      label: 'Strong Action Verbs',
      passed: usedVerbs.length >= 3,
      detail:
        usedVerbs.length >= 3
          ? `Found strong action verbs: ${usedVerbs.slice(0, 5).join(', ')}.`
          : 'Start bullet points with strong verbs like Built, Led, Improved, Reduced, or Automated.'
    },
    {
      label: 'Contact & Portfolio Links',
      passed: hasEmail && hasLinkedInOrLink,
      detail:
        hasEmail && hasLinkedInOrLink
          ? 'Email and profile/portfolio link detected.'
          : 'Include both an email address and a LinkedIn or portfolio URL.'
    },
    {
      label: 'ATS Cliché & Length Check',
      passed: goodLength && foundCliches.length === 0,
      detail:
        foundCliches.length > 0
          ? `Replace vague clichés (${foundCliches.join(', ')}) with concrete achievements.`
          : goodLength
            ? `Clean length (${wordCount} words) with zero fluff clichés.`
            : `Current length is ${wordCount} words — aim for 250–750 words.`
    }
  ];

  let score = Math.round(keywordRatio * 60);
  if (hasMetrics) score += 15;
  if (usedVerbs.length >= 3) score += 10;
  if (hasEmail && goodLength) score += 10;
  if (foundCliches.length === 0) score += 5;
  score = Math.min(100, Math.max(10, score));

  const cleanRole = roleTitle.trim() || 'Target Role';
  const topMissing = missingKeywords.slice(0, 6);

  return {
    roleTitle: cleanRole,
    score,
    grade: score >= 80 ? 'Strong Match' : score >= 60 ? 'Good Match' : 'Needs Tailoring',
    wordCount,
    matchedKeywords,
    missingKeywords,
    checks,
    interviewQuestions: buildInterviewQuestions(cleanRole, matchedKeywords, topMissing),
    bulletRewrites: buildBulletSuggestions(topMissing, cleanRole),
    coverLetter: buildCoverLetter(cleanRole, matchedKeywords.slice(0, 4), topMissing.slice(0, 2)),
    recruiterOutreach: buildRecruiterOutreach(cleanRole, matchedKeywords.slice(0, 3)),
    salaryScript: buildSalaryScript(cleanRole),
    plan306090: build306090Plan(cleanRole, matchedKeywords.slice(0, 3)),
    tailoredResume: buildTailoredResume(resume, cleanRole, matchedKeywords, topMissing)
  };
}

function buildTailoredResume(originalResume, roleTitle, matched, missing) {
  const lines = originalResume.split('\n').map((l) => l.trim()).filter(Boolean);
  const headerLine = lines[0] || '[Your Name] | [Email] | [LinkedIn URL]';
  const experienceLines = lines
    .slice(1)
    .filter((l) => !/^(summary|skills|experience|education)$/i.test(l))
    .map((l) => (l.startsWith('-') || l.startsWith('•') ? l : `• ${l}`));

  const coreSkills = [...new Set([...matched.slice(0, 8), ...missing.slice(0, 4)])];
  const skillsLine =
    coreSkills.length > 0
      ? coreSkills.join(' • ')
      : `${roleTitle} • Project Execution • Cross-Functional Collaboration`;

  return `${headerLine}
Target Role: ${roleTitle}

PROFESSIONAL SUMMARY
Results-driven ${roleTitle} with hands-on experience in ${matched.slice(0, 4).join(', ') || 'delivering measurable outcomes'}. Proven track record of improving workflows, collaborating across teams, and turning business goals into shipped results.

CORE SKILLS (ATS-ALIGNED)
${skillsLine}
${missing.length > 0 ? `(Note: Remove any skill above that you do not have real experience with: ${missing.slice(0, 4).join(', ')})` : ''}

TAILORED EXPERIENCE
${experienceLines.length > 0 ? experienceLines.join('\n') : `• Delivered measurable results in ${roleTitle} projects, improving efficiency by [X]%.`}
• Applied ${matched[0] || roleTitle} best practices to streamline delivery and reduce bottlenecks by [X]%.

EDUCATION & CERTIFICATIONS
[Degree / Certification — Institution, Year]`;
}

/**
 * Transforms a plain resume bullet into 3 quantified impact variations.
 */
export function rewriteSingleBullet(rawBullet, focus = 'impact') {
  const clean = String(rawBullet || '').trim().replace(/^[-•*]\s*/, '');
  if (clean.length < 8) {
    throw new Error('Please enter a sentence describing what you did (at least 8 characters).');
  }
  const core = clean.charAt(0).toLowerCase() + clean.slice(1).replace(/\.$/, '');

  const variations = {
    efficiency: [
      `Streamlined workflows when I ${core}, cutting manual turnaround time by [25]% across weekly deliverables.`,
      `Automated key steps to ${core}, saving the team [5]+ hours per week and reducing errors by [30]%.`,
      `Standardized processes while I ${core}, improving on-time delivery rate to [98]%.`
    ],
    growth: [
      `Drove measurable growth as I ${core}, contributing to a [18]% increase in customer conversion/retention.`,
      `Scaled execution when I ${core}, supporting [2x] volume without increasing team overhead.`,
      `Delivered high-impact outcomes while I ${core}, directly influencing $[X]k in pipeline/revenue.`
    ],
    leadership: [
      `Led cross-functional execution to ${core}, aligning [4] stakeholders around clear weekly milestones.`,
      `Owned end-to-end delivery as I ${core}, mentoring [2] junior teammates and raising quality standards.`,
      `Coordinated priorities to ${core}, shipping the initiative [1 week] ahead of schedule.`
    ]
  };

  return variations[focus] || [
    `Delivered measurable results as I ${core}, improving key performance metrics by [20]%.`,
    `Owned and optimized efforts to ${core}, reducing bottlenecks by [30]% for [X] users/clients.`,
    `Partnered with stakeholders to ${core}, achieving [95]%+ satisfaction and faster delivery.`
  ];
}

/**
 * Generates a full 4-template outreach pack for a target company and role.
 */
export function buildOutreachPack(companyName, roleTitle, keySkill = 'execution') {
  const company = String(companyName || '').trim() || '[Company]';
  const role = String(roleTitle || '').trim() || '[Role]';
  const skill = String(keySkill || '').trim() || 'core delivery';

  return {
    linkedinConnect: `Hi [Name], I just applied for the ${role} role at ${company}. With strong hands-on experience in ${skill}, I'd love to connect and follow your team's work!`,
    hiringManagerEmail: `Subject: ${role} at ${company} — quick note from [Your Name]\n\nHi [Name],\n\nI noticed ${company} is hiring a ${role}. In my recent work with ${skill}, I helped my team [insert 1 metric/result].\n\nI submitted my application today and would love 10 minutes to share how I can help ${company} hit its goals this quarter.\n\nBest,\n[Your Name]`,
    followUp5Days: `Subject: Re: ${role} application — [Your Name]\n\nHi [Name],\n\nJust floating this to the top of your inbox — I'm still very excited about the ${role} opening at ${company} and happy to send over a quick work sample if helpful.\n\nBest,\n[Your Name]`,
    thankYouEmail: `Subject: Thank you — ${role} interview\n\nHi [Name],\n\nThank you for taking the time to speak with me today about the ${role} role at ${company}. I especially enjoyed discussing [specific topic from call] and am excited about the chance to bring my ${skill} experience to the team.\n\nBest,\n[Your Name]`
  };
}

function extractTopKeywords(text, limit) {
  const lower = text.toLowerCase();
  const found = [];

  for (const phrase of MULTI_WORD_SKILLS) {
    if (lower.includes(phrase)) found.push(phrase);
  }

  const counts = new Map();
  const tokens = lower
    .replace(/[^a-z0-9+#\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));

  for (const token of tokens) {
    if (found.some((phrase) => phrase.includes(token))) continue;
    counts.set(token, (counts.get(token) || 0) + 1);
  }

  const singles = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([word]) => word);
  return [...new Set([...found, ...singles])].slice(0, limit);
}

function buildBulletSuggestions(missing, roleTitle) {
  const base = [
    `Led end-to-end delivery for ${roleTitle} initiatives, improving team turnaround time by [X]% while maintaining high quality.`,
    'Partnered with cross-functional stakeholders to turn ambiguous goals into measurable weekly milestones.'
  ];
  const kwBullets = missing.slice(0, 4).map(
    (kw) =>
      `Applied ${kw} in [Project/Company] to improve [key metric] by [X]% (include only if you have real experience with ${kw}).`
  );
  return [...kwBullets, ...base].slice(0, 5);
}

function buildCoverLetter(roleTitle, strengths, gaps) {
  const strengthText = strengths.length > 0 ? strengths.join(', ') : 'delivering reliable results';
  const focusText = gaps.length > 0 ? ` and expanding my work with ${gaps.join(' & ')}` : '';

  return `Dear Hiring Team,

I am excited to apply for the ${roleTitle} position. My background aligns closely with what you are looking for, particularly in ${strengthText}${focusText}.

In my recent work, I focused on turning complex requirements into measurable outcomes—improving efficiency, communicating clearly with stakeholders, and taking ownership from day one.

I would welcome the chance to discuss how I can contribute to your team as a ${roleTitle}. Thank you for your time and consideration.

Sincerely,
[Your Name]`;
}

function buildRecruiterOutreach(roleTitle, strengths) {
  const top = strengths.length > 0 ? strengths.join(', ') : 'relevant execution';
  return {
    linkedinDm: `Hi [Hiring Manager Name], I just applied for the ${roleTitle} role. With hands-on experience in ${top}, I noticed a few areas where I could contribute immediately. Would love to connect and share a quick 2-minute overview if you're open!`,
    followUpEmail: `Subject: Following up on ${roleTitle} application — [Your Name]\n\nHi [Name],\n\nI recently submitted my application for the ${roleTitle} position and wanted to briefly follow up. My background in ${top} aligns closely with your team's goals.\n\nIf it's helpful, I'd be glad to hop on a quick 15-minute intro call this week.\n\nBest,\n[Your Name]`
  };
}

function buildSalaryScript(roleTitle) {
  return `Thank you so much for the offer for the ${roleTitle} role — I'm genuinely excited about joining the team. Based on my experience and the market range for this scope, I was targeting closer to [Target Amount]. Is there flexibility to move toward that number, or bridge the gap with a sign-on bonus or 6-month review?`;
}

function build306090Plan(roleTitle, strengths) {
  const focus = strengths.length > 0 ? strengths.join(', ') : 'core workflows';
  return {
    day30: `Audit current ${focus} processes, meet key stakeholders, and ship 1–2 quick wins in the ${roleTitle} scope.`,
    day60: `Take full ownership of core ${roleTitle} deliverables, reduce bottlenecks, and establish clear weekly KPIs.`,
    day90: `Scale high-impact initiatives, document playbooks for the team, and deliver measurable quarterly ROI.`
  };
}

function buildInterviewQuestions(roleTitle, matched, missing) {
  const topSkill = matched[0] || roleTitle;
  const gapSkill = missing[0] || 'a new tool or process';

  return [
    {
      question: `Tell me about a time you used ${topSkill} to solve a difficult problem.`,
      tip: 'Use STAR: Situation (1 sentence), Task (1 sentence), Action (what YOU did), Result (a number or concrete outcome).',
      sampleAnswer: `In my previous role, we faced [specific bottleneck] involving ${topSkill}. I took ownership of redesigning the workflow by [specific action], which resulted in [measurable % or time saved].`
    },
    {
      question: `Why are you interested in this ${roleTitle} role specifically?`,
      tip: 'Connect 1 thing you admire about their product/mission to 2 strengths from your background.',
      sampleAnswer: `I've followed your work in [industry/product] and love how your team approaches [specific goal]. With my background in ${topSkill}, I can step in quickly and help drive [key outcome].`
    },
    {
      question: `How would you ramp up quickly on ${gapSkill} if hired?`,
      tip: 'Be honest about your current level, then give a concrete example of how you learned a similar skill fast.',
      sampleAnswer: `While ${gapSkill} isn't my primary daily tool yet, in my last role I picked up [similar tool] in two weeks by building a small pilot project and documenting best practices for the team.`
    },
    {
      question: 'Describe a project where priorities changed suddenly. How did you handle it?',
      tip: 'Show calm communication, clear prioritization, and zero blame.',
      sampleAnswer: `Mid-sprint, leadership shifted our main deadline up by a week. I listed the must-have deliverables, aligned with stakeholders on what to defer, and delivered the core release on time.`
    },
    {
      question: 'What is the single achievement you are most proud of in your career so far?',
      tip: 'Pick an achievement relevant to this role and end with measurable impact.',
      sampleAnswer: `I'm proudest of leading [project name], where I identified [problem], implemented [solution], and delivered [X% improvement / cost savings] for the team.`
    }
  ];
}
