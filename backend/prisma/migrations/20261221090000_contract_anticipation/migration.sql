-- Contrat d'auteur établi par anticipation (D-142) : étape du manuscrit au moment
-- de l'établissement du contrat + motif de l'exception. Colonnes additives.
ALTER TABLE "contracts" ADD COLUMN "creation_step_code" TEXT;
ALTER TABLE "contracts" ADD COLUMN "creation_step_label" TEXT;
ALTER TABLE "contracts" ADD COLUMN "anticipated" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "contracts" ADD COLUMN "anticipation_reason" TEXT;
