CREATE TYPE "ChatOrderApprovalStatus" AS ENUM (
  'AWAITING_ORDER',
  'AWAITING_HIGH_VALUE',
  'PROCESSING',
  'REJECTED',
  'INVALIDATED',
  'EXPIRED',
  'CONSUMED'
);

CREATE TABLE "ChatOrderApproval" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "chatSessionId" TEXT NOT NULL,
  "orderConfirmationId" TEXT NOT NULL,
  "cartId" TEXT NOT NULL,
  "cartVersion" INTEGER NOT NULL,
  "totalPaise" INTEGER NOT NULL,
  "previewSnapshot" JSONB NOT NULL,
  "status" "ChatOrderApprovalStatus" NOT NULL DEFAULT 'AWAITING_ORDER',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "approvedAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChatOrderApproval_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ChatOrderApproval_orderConfirmationId_key"
  ON "ChatOrderApproval"("orderConfirmationId");
CREATE INDEX "ChatOrderApproval_userId_chatSessionId_status_expiresAt_idx"
  ON "ChatOrderApproval"("userId", "chatSessionId", "status", "expiresAt");
CREATE INDEX "ChatOrderApproval_cartId_status_idx"
  ON "ChatOrderApproval"("cartId", "status");

ALTER TABLE "ChatOrderApproval"
  ADD CONSTRAINT "ChatOrderApproval_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatOrderApproval"
  ADD CONSTRAINT "ChatOrderApproval_chatSessionId_fkey"
  FOREIGN KEY ("chatSessionId") REFERENCES "ChatSession"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatOrderApproval"
  ADD CONSTRAINT "ChatOrderApproval_orderConfirmationId_fkey"
  FOREIGN KEY ("orderConfirmationId") REFERENCES "OrderConfirmation"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatOrderApproval"
  ADD CONSTRAINT "ChatOrderApproval_cartId_fkey"
  FOREIGN KEY ("cartId") REFERENCES "Cart"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
