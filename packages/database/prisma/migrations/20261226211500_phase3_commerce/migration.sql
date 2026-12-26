ALTER TABLE "Dish" ADD COLUMN "allergenInfoKnown" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Cart" ADD COLUMN "requestBudgetPaise" INTEGER;
ALTER TABLE "Cart" ADD COLUMN "requestDiets" "Diet"[] NOT NULL DEFAULT ARRAY[]::"Diet"[];
ALTER TABLE "Cart" ADD COLUMN "requestAllergens" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "OrderConfirmation" ADD COLUMN "budgetLimitPaise" INTEGER;
ALTER TABLE "OrderConfirmation" ADD COLUMN "policyFingerprint" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "estimatedDeliveryMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "deliveryAddressSnapshot" TEXT;

CREATE TABLE "BudgetAuthorization" (
  "id" TEXT NOT NULL,
  "authorizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "cartId" TEXT NOT NULL,
  "maxBudgetPaise" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BudgetAuthorization_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BudgetAuthorization_authorizationId_key" ON "BudgetAuthorization"("authorizationId");
CREATE UNIQUE INDEX "BudgetAuthorization_cartId_key" ON "BudgetAuthorization"("cartId");
CREATE INDEX "BudgetAuthorization_userId_expiresAt_revokedAt_idx" ON "BudgetAuthorization"("userId","expiresAt","revokedAt");
ALTER TABLE "BudgetAuthorization" ADD CONSTRAINT "BudgetAuthorization_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BudgetAuthorization" ADD CONSTRAINT "BudgetAuthorization_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "HighValueApproval" (
  "id" TEXT NOT NULL,
  "approvalId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "orderConfirmationId" TEXT NOT NULL,
  "totalPaise" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HighValueApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "HighValueApproval_approvalId_key" ON "HighValueApproval"("approvalId");
CREATE INDEX "HighValueApproval_userId_expiresAt_consumedAt_idx" ON "HighValueApproval"("userId","expiresAt","consumedAt");
CREATE INDEX "HighValueApproval_orderConfirmationId_idx" ON "HighValueApproval"("orderConfirmationId");
ALTER TABLE "HighValueApproval" ADD CONSTRAINT "HighValueApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "HighValueApproval" ADD CONSTRAINT "HighValueApproval_orderConfirmationId_fkey" FOREIGN KEY ("orderConfirmationId") REFERENCES "OrderConfirmation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

UPDATE "Dish" SET "allergenInfoKnown" = true;

CREATE UNIQUE INDEX "Cart_one_active_cart_per_user_key"
  ON "Cart"("userId")
  WHERE "status" = 'ACTIVE';
ALTER TABLE "BudgetAuthorization"
  ADD CONSTRAINT "BudgetAuthorization_maxBudgetPaise_check" CHECK ("maxBudgetPaise" > 0);
