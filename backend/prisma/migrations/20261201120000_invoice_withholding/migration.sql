-- Retenue à la source I.R. (précompte, Cameroun) sur les factures (D-083) :
-- taux en % appliqué au Total TTC quand le client est collecteur (0 = aucune).
-- Net à payer (N.A.P) = total_ttc − retenue, calculé/affiché à l'impression.
ALTER TABLE "invoices" ADD COLUMN "withholding_rate_pct" DECIMAL(5,2) NOT NULL DEFAULT 0;
