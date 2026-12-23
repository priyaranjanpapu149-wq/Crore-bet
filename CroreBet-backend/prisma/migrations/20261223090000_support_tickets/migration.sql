BEGIN;
CREATE TABLE "support_drafts" (
  "userId" TEXT PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "id" TEXT NOT NULL UNIQUE, "question" TEXT NOT NULL, "answer" TEXT NOT NULL, "topic" TEXT NOT NULL
);
CREATE TABLE "support_tickets" (
  "id" SERIAL PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "topic" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending','in_progress','solved')),
  "agentId" TEXT, "agentName" TEXT, "confirmed" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "support_tickets_userId_updatedAt_idx" ON "support_tickets"("userId","updatedAt");
CREATE UNIQUE INDEX "support_one_active" ON "support_tickets"("userId") WHERE "status" <> 'solved';
ALTER TABLE "chat_messages" ADD COLUMN "ticketId" INTEGER REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 ADD COLUMN "attachmentType" TEXT, ADD COLUMN "attachment" BYTEA;
CREATE INDEX "chat_messages_ticketId_createdAt_idx" ON "chat_messages"("ticketId","createdAt");
INSERT INTO "support_tickets" ("userId","topic","status","createdAt","updatedAt")
SELECT m."userId",'Support conversation',COALESCE(c."status",'pending'),MIN(m."createdAt"),MAX(m."createdAt")
FROM "chat_messages" m LEFT JOIN "support_conversations" c ON c."userId" = m."userId"
GROUP BY m."userId", c."status";
UPDATE "chat_messages" m SET "ticketId"=t."id" FROM "support_tickets" t WHERE t."userId"=m."userId";
COMMIT;
