import prisma from '../config/db';
import { validateSupportQuestions, SupportQuestion } from './supportQuestions';

export const questionsKey = 'support_auto_questions';
const defaults = [
  {
    question: 'Missing deposit',
    answer: 'Check your Passbook and attach a receipt if you need us to investigate.',
  },
  { question: 'Withdrawal status', answer: 'Check your withdrawal history under Funds.' },
  { question: 'Bid history', answer: 'Open My Bids on the home screen to see your bids and results.' },
  {
    question: 'Referral code',
    answer: 'Open the home menu and choose Share Now to find your referral code.',
  },
  {
    question: 'Account access',
    answer: 'Select Forgot password on the login page. Never share your password, PIN or OTP in chat.',
  },
  {
    question: 'Other problem',
    answer: 'I can connect you to a support agent. Choose Contact support to share this conversation.',
  },
];

export async function getQuestions() {
  const setting = await prisma.setting.findUnique({ where: { key: questionsKey } });
  if (!setting) return defaults;
  const saved = validateSupportQuestions(JSON.parse(setting.value)) ?? [];
  // Older installations stored the two payment FAQs only. Keep both answers
  // until the administrator saves a list with the new editor.
  if (
    saved.length === 2 &&
    saved.some((q) => intent(q.question) === 0) &&
    saved.some((q) => intent(q.question) === 1)
  ) {
    const custom = await prisma.setting.findUnique({ where: { key: 'support_topics_edited' } });
    if (!custom)
      return defaults.map((q, i) => ({
        ...q,
        answer: saved.find((item) => intent(item.question) === i)?.answer ?? q.answer,
      }));
  }
  return saved;
}

const topics = [
  /deposit|diposit|deposite|recharge|credited|not credit|add fund|paid|payment|paisa|paise|जमा|पैसे नहीं आए/i,
  /withdraw|cash ?out|निकासी|निकाल/i,
  /\bbids?\b|bet history|बोली/i,
  /refer|invite|रेफर/i,
  /password|otp|log ?in|sign ?in|account access|पासवर्ड/i,
];
function intent(text: string) {
  if (topics[1].test(text)) return 1;
  return topics.findIndex((pattern) => pattern.test(text));
}

// Lightweight local text classifier for paraphrases. Only the selected FAQ
// is returned. The model cannot author a payment status or change a balance.
const examples = [
  [
    'wallet balance did not increase after adding money',
    'funds not showing in wallet',
    'money deducted from bank but missing from balance',
    'sent money not received in wallet',
    'balance update nahi hua',
    'wallet me nahi aaya',
    'जमा राशि नहीं दिख रही',
  ],
  [
    'money not received in my bank account',
    'transfer to my bank is delayed',
    'when will money reach my bank',
    'payout not received',
    'cash out pending',
    'bank me nahi mila',
    'बैंक में नहीं आया',
  ],
  [
    'where are my old entries',
    'past results and history',
    'my previous games are missing',
    'show previous entries',
    'purana record',
    'पुराना रिकॉर्ड',
  ],
  [
    'share my invite code',
    'how to share with friends',
    'friend joining link',
    'share now code',
    'dost ko link bhejna',
    'दोस्त को लिंक भेजना',
  ],
  [
    'I cannot sign in',
    'locked out of my account',
    'trouble signing in',
    'reset my pin',
    'forgot my credentials',
    'account blocked',
    'cannot access my account',
    'खाता बंद है',
  ],
];
const stop = new Set([
  'can',
  'the',
  'how',
  'for',
  'what',
  'where',
  'and',
  'you',
  'why',
  'with',
  'this',
  'your',
  'problem',
  'are',
  'from',
  'my',
  'in',
  'to',
  'a',
  'i',
  'is',
  'me',
  'not',
  'nahi',
]);
function tokens(text: string) {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{M}]+/u)
        .filter((w) => w.length > 1 && !stop.has(w)),
    ),
  ];
}
const training = examples.map((sentences) => sentences.map(tokens));
function classify(text: string) {
  const words = tokens(text);
  const scores = training
    .map((phrases, key) => {
      let best = 0;
      for (const phrase of phrases) {
        const common = phrase.filter((w) => words.includes(w)).length;
        if (common >= 2) best = Math.max(best, (2 * common) / (phrase.length + words.length));
      }
      return { key, best };
    })
    .sort((a, b) => b.best - a.best);
  return scores[0].best >= 0.5 && scores[0].best - scores[1].best > 0.09 ? scores[0].key : -1;
}

export function matchQuestion(input: string, questions: SupportQuestion[]) {
  const text = input.trim().toLowerCase();
  const exact = questions.find((q) => q.question.toLowerCase() === text);
  if (exact) return exact;
  if (/\b(agent|human|representative|person|support team)\b/i.test(text)) return defaults[5];
  const direct = intent(text);
  const key = direct >= 0 ? direct : classify(text);
  const words = tokens(text);
  const scored = questions
    .map((q) => {
      const qt = tokens(q.question);
      const matches = qt.filter((w) => words.includes(w));
      const specific =
        matches.length >= 2 ||
        (matches.length === 1 &&
          !['status', 'missing', 'account', 'history', 'code', 'other', 'help'].includes(matches[0]));
      return {
        q,
        score: (specific ? matches.length : 0) + (key >= 0 && intent(q.question) === key ? 3 : 0),
      };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0]?.score ? scored[0].q : key >= 0 ? defaults[key] : defaults[5];
}

export async function paymentStatus(userId: string, topic: string, question: string) {
  const kind = intent(topic);
  if (kind !== 0 && kind !== 1) return null;
  const normalized = question.replace(/,/g, '');
  const value =
    normalized.match(/(?:₹|rs\.?\s*|inr\s*)\s*(\d{1,12}(?:\.\d{1,2})?)(?!\d)/i) ??
    normalized.match(/\b(\d{1,8}(?:\.\d{1,2})?)\b(?!\s*(?:days?|hours?|minutes?|hrs?|mins?|times?))/i);
  const amount = value?.[1] ?? value?.[2];
  const where = { userId, ...(amount ? { amount } : {}) };
  const args = {
    where,
    orderBy: { createdAt: 'desc' as const },
    select: { amount: true, status: true, createdAt: true },
  };
  const label = kind === 0 ? 'deposit' : 'withdrawal';
  const items =
    kind === 1
      ? [await prisma.withdrawal.findFirst(args)]
      : await Promise.all([
          prisma.upiVerification.findFirst(args),
          prisma.autoDeposit.findFirst({ ...args, select: { ...args.select, creditedAt: true } }),
        ]);
  const latest = items.sort((a, b) => (b?.createdAt.getTime() ?? 0) - (a?.createdAt.getTime() ?? 0))[0];
  if (!latest)
    return (
      'I couldn’t find a matching ' + label + ' request on this account. Support can check it for you.'
    );
  const date = latest.createdAt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
  const status = 'creditedAt' in latest && latest.creditedAt ? 'credited' : latest.status.toLowerCase();
  const safe = [
    'pending',
    'approved',
    'rejected',
    'failed',
    'credited',
    'cancelled',
    'processing',
    'success',
    'completed',
  ].includes(status)
    ? status
    : 'unconfirmed';
  return (
    'Latest matching ' + label + ' on ' + date + ' · ₹' + latest.amount.toString() + ' · ' + safe + '.'
  );
}

export async function answerFor(userId: string, question: string) {
  const selected = matchQuestion(question, await getQuestions());
  const status = await paymentStatus(userId, selected.question, question);
  return {
    topic: selected.question,
    question,
    answer: [status, selected.answer].filter(Boolean).join('\n\n'),
  };
}
