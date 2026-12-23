import { Router, Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { Prisma } from '@prisma/client';
import prisma from '../config/db';
import { requireUser } from '../middleware/auth';
import { requireAdmin } from '../middleware/adminAuth';
import { sendToUser } from '../services/fcm.service';
import { validateSupportQuestions } from '../services/supportQuestions';
import { answerFor, getQuestions, paymentStatus, questionsKey } from '../services/supportAssistant';

const router = Router();
// Hold refresh requests until the next change. Periodic timeouts also cover other server processes.
const changes = new EventEmitter();
changes.setMaxListeners(0);
function changed(userId: string) {
  changes.emit('inbox');
  changes.emit('user:' + userId);
}
function waitForChange(req: Request, res: Response, key: string) {
  if (req.query.wait !== '1') return Promise.resolve();
  return new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer);
      changes.off(key, finish);
      res.off('close', finish);
      resolve();
    }
    const timer = setTimeout(finish, 14000);
    changes.once(key, finish);
    res.once('close', finish);
  });
}
const fields = {
  id: true,
  sender: true,
  message: true,
  createdAt: true,
  read: true,
  attachmentType: true,
  ticketId: true,
};
const ordered = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
    fields: 5,
    fieldSize: 16000,
    parts: 7,
  },
}).single('attachment');
const writeLimit = rateLimit({ windowMs: 60_000, limit: 18, keyGenerator: (req) => req.user!.sub });
const clean = (input: unknown) => (typeof input === 'string' ? input.trim() : '');
const validId = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
function fail(res: Response, message: string, code = 400) {
  return res.status(code).json({ success: false, message });
}
function ok(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ success: true, data });
}
function parseFile(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (error) => {
    if (error) return fail(res, 'Use one image or MP4 up to 10 MB.');
    next();
  });
}
function fileType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  if (
    bytes.toString('ascii', 4, 8) === 'ftyp' &&
    /^(isom|iso[2-6]|mp4[12]|avc1|M4V )$/.test(bytes.toString('ascii', 8, 12))
  )
    return 'video/mp4';
  return null;
}
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.get('/user/questions', requireUser, async (_req, res) => ok(res, await getQuestions()));
router.get('/admin/questions', requireAdmin, async (_req, res) => ok(res, await getQuestions()));
router.put('/admin/questions', requireAdmin, async (req, res) => {
  const questions = validateSupportQuestions(req.body?.questions);
  if (!questions || new Set(questions.map((q) => q.question.toLowerCase())).size !== questions.length)
    return fail(res, 'Enter up to six distinct questions with answers.');
  const value = JSON.stringify(questions);
  await prisma.$transaction([
    prisma.setting.upsert({
      where: { key: questionsKey },
      update: { value },
      create: { key: questionsKey, value },
    }),
    prisma.setting.upsert({
      where: { key: 'support_topics_edited' },
      update: { value: 'true' },
      create: { key: 'support_topics_edited', value: 'true' },
    }),
  ]);
  return ok(res, questions);
});

async function active(tx: Prisma.TransactionClient, userId: string) {
  return tx.supportTicket.findFirst({ where: { userId, status: { not: 'solved' } } });
}
async function lockUser(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id=${userId} FOR UPDATE`;
}
router.post('/user/ask', requireUser, writeLimit, async (req, res) => {
  const userId = req.user!.sub;
  const text = clean(req.body?.question);
  if (!text || text.length > 1000) return fail(res, 'Enter a question of up to 1000 characters.');
  if (await active(prisma, userId)) return fail(res, 'You already have an open ticket.', 409);
  const data = { ...(await answerFor(userId, text)), id: randomUUID() };
  const draft = await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (await active(tx, userId)) return null;
    return tx.supportDraft.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  });
  if (!draft) return fail(res, 'Continue your open ticket.', 409);
  return ok(res, draft);
});
router.post('/user/resolve', requireUser, async (req, res) => {
  await prisma.supportDraft.deleteMany({
    where: { userId: req.user!.sub, id: clean(req.body?.draftId) },
  });
  return ok(res, true);
});

async function thread(ticketId: number, admin: boolean) {
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticketId } });
  const messages = await prisma.chatMessage.findMany({
    where: { ticketId },
    select: fields,
    orderBy: ordered,
  });
  const seen = messages
    .filter((m) => !m.read && m.sender === (admin ? 'user' : 'admin'))
    .map((m) => m.id);
  if (seen.length)
    await prisma.chatMessage.updateMany({ where: { ticketId, id: { in: seen } }, data: { read: true } });
  const first = messages.find((m) => m.sender === 'user')?.message ?? '';
  const payment =
    admin && ticket.status !== 'solved' ? await paymentStatus(ticket.userId, ticket.topic, first) : null;
  return { ...ticket, messages, payment };
}
router.get('/user/tickets', requireUser, async (req, res) => {
  const userId = req.user!.sub;
  await waitForChange(req, res, 'user:' + userId);
  if (res.destroyed) return;
  const tickets = await prisma.supportTicket.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });
  const opened = tickets.find((t) => t.status !== 'solved');
  const id = Number(req.query.id);
  const selected = id ? tickets.find((t) => t.id === id) : (opened ?? tickets[0]);
  if (id && !selected) return fail(res, 'Ticket not found.', 404);
  return ok(res, { tickets, current: selected ? await thread(selected.id, false) : null });
});
router.get('/user/messages', requireUser, async (req, res) => {
  return ok(
    res,
    await prisma.chatMessage.findMany({
      where: { userId: req.user!.sub },
      select: fields,
      orderBy: ordered,
    }),
  );
});
router.post('/user/messages', requireUser, writeLimit, parseFile, async (req, res) => {
  const userId = req.user!.sub;
  const message = clean(req.body?.message);
  const draftId = clean(req.body?.draftId);
  const ticketId = Number(req.body?.ticketId);
  const bytes = req.file?.buffer;
  const attachmentType = bytes ? fileType(bytes) : null;
  if (bytes && !attachmentType) return fail(res, 'Choose a JPEG, PNG, WebP or MP4 file.');
  if ((!message && !bytes && !draftId) || message.length > 4000)
    return fail(res, 'Add a message or an attachment.');
  if (req.body?.ticketId !== undefined && !validId(ticketId)) return fail(res, 'Invalid ticket.');
  const result = await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    let ticket = await active(tx, userId);
    if (ticketId && ticket?.id !== ticketId) return null;
    if (draftId && ticket) return null;
    const draft = draftId ? await tx.supportDraft.findFirst({ where: { userId, id: draftId } }) : null;
    if (draftId && !draft) return null;
    if (!ticket) {
      ticket = await tx.supportTicket.create({
        data: { userId, topic: draft?.topic ?? 'Other problem' },
      });
      await tx.supportDraft.deleteMany({ where: { userId } });
    }
    const base = { userId, ticketId: ticket.id };
    const now = Date.now();
    if (draft) {
      await tx.chatMessage.createMany({
        data: [
          { ...base, sender: 'user', message: draft.question, createdAt: new Date(now - 2) },
          {
            ...base,
            sender: 'assistant',
            message: draft.answer,
            read: true,
            createdAt: new Date(now - 1),
          },
        ],
      });
    }
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: { confirmed: false, updatedAt: new Date(now) },
    });
    return tx.chatMessage.create({
      data: {
        ...base,
        sender: 'user',
        message: message || (draft ? 'Please connect me to support.' : 'Attachment'),
        attachmentType,
        attachment: bytes ? new Uint8Array(bytes) : undefined,
        createdAt: new Date(now),
      },
      select: fields,
    });
  });
  if (result) changed(userId);
  return result
    ? ok(res, result, 201)
    : fail(res, 'The conversation changed. Refresh your ticket.', 409);
});
router.post('/user/tickets/:id/confirm', requireUser, async (req, res) => {
  const id = Number(req.params.id),
    userId = req.user!.sub;
  if (!validId(id)) return fail(res, 'Invalid ticket.');
  const confirmed = await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const result = await tx.supportTicket.updateMany({
      where: {
        id,
        userId,
        status: 'in_progress',
        confirmed: false,
        messages: { some: { sender: 'admin' } },
      },
      data: { confirmed: true },
    });
    if (!result.count) return false;
    await tx.chatMessage.create({
      data: { userId, ticketId: id, sender: 'user', message: 'Yes, my issue is resolved.' },
    });
    return true;
  });
  if (confirmed) changed(userId);
  return confirmed ? ok(res, true) : fail(res, 'Confirmation unavailable.', 409);
});

router.get('/admin/conversations', requireAdmin, async (req, res) => {
  await waitForChange(req, res, 'inbox');
  if (res.destroyed) return;
  const tickets = await prisma.supportTicket.findMany({
    orderBy: { updatedAt: 'desc' },
    include: {
      user: { select: { name: true, mobile: true } },
      messages: { orderBy: { createdAt: 'desc' }, take: 1, select: fields },
      _count: { select: { messages: { where: { sender: 'user', read: false } } } },
    },
  });
  const id = Number(req.query.open);
  const selected = tickets.find((ticket) => ticket.id === id);
  const current = selected ? await thread(selected.id, true) : null;
  const data = tickets.map(({ user, messages, _count, ...ticket }) => ({
    ...ticket,
    ...user,
    chatMessages: messages,
    _count: { chatMessages: ticket.id === current?.id ? 0 : _count.messages },
  }));
  return res.json({ success: true, data, current, agentId: req.admin!.sub });
});
router.get('/admin/conversations/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!validId(id) || !(await prisma.supportTicket.findUnique({ where: { id } })))
    return fail(res, 'Ticket not found.', 404);
  const ticket = await thread(id, true);
  return res.json({ success: true, data: ticket.messages, ticket });
});
async function notify(userId: string, ticketId: number, body: string) {
  try {
    await sendToUser(userId, 'Crorebet Support', body, { type: 'support', ticketId: String(ticketId) });
  } catch {
    console.warn('[support] Push unavailable for ticket', ticketId);
  }
}
router.put('/admin/conversations/:id/status', requireAdmin, async (req, res) => {
  const id = Number(req.params.id),
    status = req.body?.status;
  if (!validId(id) || !['in_progress', 'solved', 'pending'].includes(status))
    return fail(res, 'Invalid request.');
  const agentId = req.admin!.sub;
  const agent = await prisma.admin.findUniqueOrThrow({ where: { id: agentId }, select: { name: true } });
  const existing = await prisma.supportTicket.findUnique({ where: { id } });
  if (!existing) return fail(res, 'Ticket not found.', 404);
  const ticket = await prisma.$transaction(async (tx) => {
    await lockUser(tx, existing.userId);
    const t = await tx.supportTicket.findUniqueOrThrow({ where: { id } });
    if (status === 'in_progress' && t.status !== 'pending') return null;
    if (status === 'solved' && (t.status !== 'in_progress' || t.agentId !== agentId || !t.confirmed))
      return null;
    if (
      status === 'pending' &&
      (t.status === 'pending' ||
        (t.status === 'in_progress'
          ? t.agentId !== agentId && req.admin!.role !== 'superadmin'
          : !!(await active(tx, t.userId))))
    )
      return null;
    return tx.supportTicket.update({
      where: { id },
      data: {
        status,
        ...(status === 'in_progress'
          ? { agentId, agentName: agent.name }
          : status === 'pending'
            ? { agentId: null, agentName: null, confirmed: false }
            : {}),
      },
    });
  });
  if (!ticket)
    return fail(res, 'Check the agent, open ticket and user confirmation before changing status.', 409);
  changed(ticket.userId);
  if (status === 'solved') void notify(ticket.userId, id, 'Your support ticket was marked solved.');
  return ok(res, ticket);
});
router.post('/admin/conversations/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id),
    message = clean(req.body?.message);
  if (!validId(id) || !message || message.length > 4000)
    return fail(res, 'Enter a reply of up to 4000 characters.');
  const existing = await prisma.supportTicket.findUnique({ where: { id } });
  if (!existing) return fail(res, 'Ticket not found.', 404);
  const saved = await prisma.$transaction(async (tx) => {
    await lockUser(tx, existing.userId);
    const ticket = await tx.supportTicket.findFirst({
      where: { id, status: 'in_progress', agentId: req.admin!.sub },
    });
    if (!ticket) return null;
    await tx.supportTicket.update({ where: { id }, data: { confirmed: false, updatedAt: new Date() } });
    return tx.chatMessage.create({
      data: { userId: ticket.userId, ticketId: id, sender: 'admin', message },
      select: fields,
    });
  });
  if (!saved) return fail(res, 'Take over this ticket before replying.', 409);
  changed(existing.userId);
  void notify(existing.userId, id, 'You have a new support reply.');
  return ok(res, saved, 201);
});
async function attachment(req: Request, res: Response) {
  const file = await prisma.chatMessage.findFirst({
    where: { id: String(req.params.id), ...(req.user ? { userId: req.user.sub } : {}) },
    select: { attachment: true, attachmentType: true },
  });
  if (!file?.attachment || !file.attachmentType) return fail(res, 'Attachment not found.', 404);
  res
    .set('X-Content-Type-Options', 'nosniff')
    .set('Content-Disposition', 'inline')
    .type(file.attachmentType);
  return res.send(Buffer.from(file.attachment));
}
router.get('/admin/attachments/:id', requireAdmin, attachment);
router.get('/user/attachments/:id', requireUser, attachment);
export default router;
