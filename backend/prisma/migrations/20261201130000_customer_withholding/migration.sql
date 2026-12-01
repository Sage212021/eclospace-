-- Taux de retenue à la source I.R. mémorisé par client (D-084) : pré-remplit le
-- sélecteur à l'établissement d'une facture ; mis à jour au dernier choix.
ALTER TABLE "customers" ADD COLUMN "withholding_rate_pct" DECIMAL(5,2) NOT NULL DEFAULT 0;
