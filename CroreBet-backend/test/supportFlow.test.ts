import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const isolated =
  process.env.NODE_ENV === 'test' &&
  !!process.env.DATABASE_URL &&
  /^cb_support_test_\w+$/.test(new URL(process.env.DATABASE_URL).searchParams.get('schema') ?? '');
test('private ticket lifecycle, status, files and admin handoff', { skip: !isolated }, async (t) => {
  process.env.JWT_SECRET = randomUUID();
  process.env.JWT_REFRESH_SECRET = randomUUID();
  const { default: db } = await import('../src/config/db');
  const { signUserAccess } = await import('../src/utils/jwt');
  const { default: router } = await import('../src/routes/support.routes');
  const app = express()
    .use(cookieParser())
    .use(express.json({ limit: '48kb' }))
    .use('/api/support', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/support/';
  const ids = [randomUUID(), randomUUID()];
  const cookies = [randomUUID(), randomUUID()];
  t.after(async () => {
    server.close();
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.admin.deleteMany({ where: { id: { in: ids } } });
    await db.setting.deleteMany({
      where: { key: { in: ['support_auto_questions', 'support_topics_edited'] } },
    });
    await db.$disconnect();
  });
  for (const [i, id] of ids.entries()) {
    await db.user.create({ data: { id, name: 'Test', mobile: id, passwordHash: 'disabled' } });
    await db.admin.create({
      data: {
        id,
        email: id + '@example.invalid',
        name: 'Agent ' + i,
        passwordHash: 'disabled',
        sessions: { create: { refreshToken: cookies[i], expiresAt: new Date(Date.now() + 60000) } },
      },
    });
  }
  const request = async (path: string, method = 'GET', body?: any, who = 0, code = 200) => {
    const admin = path.startsWith('admin/');
    const auth: Record<string, string> =
      who === -1
        ? {}
        : admin
          ? { Cookie: 'mhx_admin_session=' + cookies[who] }
          : {
              Authorization: 'Bearer ' + signUserAccess({ sub: ids[who], role: 'user', mobile: 'test' }),
            };
    const file = body instanceof FormData;
    const response = await fetch(base + path, {
      method,
      headers: { ...auth, ...(file ? {} : { 'Content-Type': 'application/json' }) },
      body: file ? body : JSON.stringify(body),
    });
    assert.equal(response.status, code, method + ' ' + path + ' returned ' + response.status);
    return response.headers.get('content-type')?.startsWith('image/')
      ? response.arrayBuffer()
      : (response.json() as Promise<any>);
  };
  await request('user/tickets', 'GET', undefined, -1, 401);
  await request('admin/conversations', 'GET', undefined, -1, 401);
  const topics = (await request('user/questions')).data;
  assert.equal(topics.length, 6);
  await db.setting.create({
    data: { key: 'support_auto_questions', value: JSON.stringify(topics.slice(0, 2)) },
  });
  assert.equal((await request('user/questions')).data.length, 6);
  await request('admin/questions', 'PUT', { questions: topics.slice(0, 2) });
  assert.equal((await request('user/questions')).data.length, 2);
  await request('admin/questions', 'PUT', { questions: [...topics, topics[0]] }, 0, 400);
  await request('admin/questions', 'PUT', { questions: topics });
  await db.upiVerification.create({ data: { userId: ids[0], amount: 500 } });
  await db.upiVerification.create({ data: { userId: ids[1], amount: 750 } });
  const ask = async (question: string) => (await request('user/ask', 'POST', { question })).data;
  const self = await ask('Where is my referral code?');
  assert.match(self.answer, /Share Now/);
  await request('user/resolve', 'POST', { draftId: self.id });
  assert.equal(
    (await ask('My wallet balance did not increase after adding money')).topic,
    'Missing deposit',
  );
  assert.equal((await ask('I cannot sign in')).topic, 'Account access');
  assert.equal((await ask('My account theme is wrong')).topic, 'Other problem');
  assert.equal((await ask('I need a human agent')).topic, 'Other problem');
  assert.match((await ask('I paid 2 days ago, ₹500')).answer, /₹500 · pending/);
  const draft = await ask('I paid ₹500 but it did not arrive');
  assert.match(draft.answer, /₹500 · pending/);
  assert.doesNotMatch(draft.answer, /750/);
  assert.equal((await request('admin/conversations')).data.length, 0);
  await request('user/messages', 'POST', { draftId: draft.id }, 1, 409);
  const body = new FormData();
  body.append('draftId', draft.id);
  body.append('attachment', new Blob(['invalid']), 'test.jpg');
  await request('user/messages', 'POST', body, 0, 400);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  body.set('attachment', new Blob([png]), 'test.png');
  const ticket = (await request('user/messages', 'POST', body, 0, 201)).data;
  const id = ticket.ticketId;
  await request('user/ask', 'POST', { question: 'Withdraw' }, 0, 409);
  await request('user/tickets?id=' + id, 'GET', undefined, 1, 404);
  await request('user/attachments/' + ticket.id, 'GET', undefined, 1, 404);
  assert.deepEqual(Buffer.from(await request('admin/attachments/' + ticket.id)), png);
  const path = 'admin/conversations/' + id;
  const inbox = await request('admin/conversations?open=' + id);
  assert.equal(inbox.current.status, 'pending');
  assert.deepEqual(
    inbox.current.messages.map((m: any) => m.sender),
    ['user', 'assistant', 'user'],
  );
  assert.equal(inbox.current.messages[1].message, draft.answer);
  assert.equal(inbox.current.messages[2].attachment, undefined);
  await request(path, 'POST', { message: 'Not yet' }, 0, 409);
  const status = (status: string, who = 0, code = 200) =>
    request(path + '/status', 'PUT', { status }, who, code);
  await status('in_progress');
  await status('in_progress', 1, 409);
  await request(path, 'POST', { message: 'Other agent' }, 1, 409);
  const waiting = request('user/tickets?wait=1');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await request(path, 'POST', { message: 'Reviewing your payment' }, 0, 201);
  assert.equal((await waiting).data.current.messages.at(-1).message, 'Reviewing your payment');
  await status('solved', 0, 409);
  await db.upiVerification.updateMany({ where: { userId: ids[0] }, data: { status: 'approved' } });
  assert.match((await request('admin/conversations?open=' + id)).current.payment, /approved/);
  await request(path, 'POST', { message: 'Your deposit was approved.' }, 0, 201);
  await request('user/tickets/' + id + '/confirm', 'POST', {});
  await status('solved');
  assert.equal((await request('user/tickets')).data.current.status, 'solved');
  assert.equal(Number((await db.user.findUniqueOrThrow({ where: { id: ids[0] } })).wallet), 0);
  await db.withdrawal.create({ data: { userId: ids[0], amount: 200 } });
  const other = await ask('Withdrawal status');
  assert.match(other.answer, /₹200 · pending/);
  const next = await request('user/messages', 'POST', { draftId: other.id }, 0, 201);
  assert.notEqual(next.data.ticketId, id);
  const video = new FormData();
  video.set('ticketId', String(next.data.ticketId));
  video.set(
    'attachment',
    new Blob([Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex')]),
    'clip.mp4',
  );
  const uploaded = await request('user/messages', 'POST', video, 0, 201);
  assert.equal(uploaded.data.attachmentType, 'video/mp4');
  await status('pending', 0, 409);
  assert.equal((await request('user/tickets')).data.tickets.length, 2);
});
