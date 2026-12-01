-- CreateEnum
CREATE TYPE "ConversionStatus" AS ENUM ('PLACED', 'CANCELLED', 'REFUNDED');

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "attributionWindowDays" INTEGER NOT NULL DEFAULT 5;

-- CreateTable
CREATE TABLE "conversions" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "contactId" TEXT,
    "total" DECIMAL(14,2) NOT NULL,
    "currency" TEXT,
    "orderedAt" TIMESTAMP(3) NOT NULL,
    "status" "ConversionStatus" NOT NULL DEFAULT 'PLACED',
    "statusAt" TIMESTAMP(3),
    "emailId" TEXT,
    "campaignId" TEXT,
    "workflowId" TEXT,
    "clickedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "conversions_projectId_orderId_key" ON "conversions"("projectId", "orderId");

-- CreateIndex
CREATE INDEX "conversions_projectId_orderedAt_idx" ON "conversions"("projectId", "orderedAt");

-- CreateIndex
CREATE INDEX "conversions_campaignId_idx" ON "conversions"("campaignId");

-- CreateIndex
CREATE INDEX "conversions_workflowId_orderedAt_idx" ON "conversions"("workflowId", "orderedAt");

-- AddForeignKey
ALTER TABLE "conversions" ADD CONSTRAINT "conversions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
