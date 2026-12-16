-- Module Courrier — Lot 3 « Communication interne » (D-125).
-- Ajout PUR : champs de note interne (type, corps, dates) + accusés de
-- consultation/réception sur les affectations. Aucune autre table modifiée.

-- AlterTable
ALTER TABLE "courriers"
  ADD COLUMN "categorie_interne" TEXT,
  ADD COLUMN "corps" TEXT,
  ADD COLUMN "date_effet" TIMESTAMP(3),
  ADD COLUMN "date_limite" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "courrier_affectations"
  ADD COLUMN "accuse_le" TIMESTAMP(3),
  ADD COLUMN "accuse_type" TEXT,
  ADD COLUMN "accuse_par" TEXT;
