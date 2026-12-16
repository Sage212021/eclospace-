-- Module Courrier — Lot 2 « Pilotage & validation » (D-124).
-- Ajout PUR : colonnes de prolongation d'échéance (critère de recette n°8) +
-- table d'anti-doublon des relances/escalades. Aucune autre table modifiée.

-- AlterTable
ALTER TABLE "courrier_affectations"
  ADD COLUMN "echeance_initiale" TIMESTAMP(3),
  ADD COLUMN "prolongee_le" TIMESTAMP(3),
  ADD COLUMN "prolongee_par" TEXT,
  ADD COLUMN "prolongation_motif" TEXT,
  ADD COLUMN "prolongation_count" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "courrier_alerts" (
    "id" TEXT NOT NULL,
    "courrier_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "threshold" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courrier_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "courrier_alerts_dedupe_key_key" ON "courrier_alerts"("dedupe_key");

-- CreateIndex
CREATE INDEX "courrier_alerts_courrier_id_idx" ON "courrier_alerts"("courrier_id");
