-- Module Courrier (Bureau d'ordre / Service de courrier) — Lot 1 « Socle » (D-123).
-- Spéc docs/07_Module_Courrier.md. Ajout PUR : enums + tables Courrier + compteurs.
-- Aucune modification des autres tables (consigne V2 §21).

-- CreateEnum
CREATE TYPE "CourrierSens" AS ENUM ('arrivee', 'depart', 'interne');

-- CreateEnum
CREATE TYPE "CourrierConfidentialite" AS ENUM ('normal', 'confidentiel', 'secret');

-- CreateEnum
CREATE TYPE "CourrierPriorite" AS ENUM ('normale', 'haute', 'urgente');

-- CreateEnum
CREATE TYPE "CourrierStatut" AS ENUM ('recu', 'enregistre', 'affecte', 'en_traitement', 'en_attente_contribution', 'reponse_a_preparer', 'traite', 'brouillon', 'soumis', 'a_corriger', 'en_validation', 'a_signer', 'pret_a_expedier', 'expedie', 'decharge', 'clos', 'suspendu', 'annule');

-- CreateEnum
CREATE TYPE "AffectationRole" AS ENUM ('principal', 'consulte', 'informe');

-- CreateEnum
CREATE TYPE "MouvementType" AS ENUM ('reception', 'depot', 'envoi', 'embranchement', 'decharge_remise', 'transfert_interne');

-- CreateEnum
CREATE TYPE "PreuveType" AS ENUM ('accuse_arrivee', 'decharge_depart', 'recepisse', 'suivi_transporteur', 'confirmation_documentee', 'transfert_interne');

-- CreateEnum
CREATE TYPE "ContributionStatut" AS ENUM ('en_attente', 'fournie', 'sans_objet');

-- CreateEnum
CREATE TYPE "CourrierValidationDecision" AS ENUM ('approuve', 'retourne', 'refuse');

-- DropForeignKey
-- CreateTable
CREATE TABLE "courrier_number_counters" (
    "serie" TEXT NOT NULL,
    "annee" INTEGER NOT NULL,
    "last_value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "courrier_number_counters_pkey" PRIMARY KEY ("serie","annee")
);

-- CreateTable
CREATE TABLE "correspondance_dossiers" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "intitule" TEXT NOT NULL,
    "affaire" TEXT,
    "statut_global" TEXT NOT NULL DEFAULT 'ouvert',
    "ouvert_le" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clos_le" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMP(3),
    "deleted_by" TEXT,

    CONSTRAINT "correspondance_dossiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courriers" (
    "id" TEXT NOT NULL,
    "numero" TEXT,
    "ref_provisoire" TEXT,
    "sens" "CourrierSens" NOT NULL,
    "objet" TEXT NOT NULL,
    "confidentialite" "CourrierConfidentialite" NOT NULL DEFAULT 'normal',
    "priorite" "CourrierPriorite" NOT NULL DEFAULT 'normale',
    "statut" "CourrierStatut" NOT NULL,
    "correspondant_partner_id" TEXT,
    "correspondant_nom" TEXT,
    "correspondant_structure" TEXT,
    "correspondant_type" TEXT,
    "correspondant_contact" TEXT,
    "service_emetteur_id" TEXT,
    "dossier_id" TEXT,
    "canal" TEXT,
    "recu_le" TIMESTAMP(3),
    "depose_le" TIMESTAMP(3),
    "envoye_le" TIMESTAMP(3),
    "cloture_le" TIMESTAMP(3),
    "resultat_cloture" TEXT,
    "motif" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMP(3),
    "deleted_by" TEXT,

    CONSTRAINT "courriers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courrier_affectations" (
    "id" TEXT NOT NULL,
    "courrier_id" TEXT NOT NULL,
    "direction_id" TEXT,
    "user_id" TEXT,
    "role" "AffectationRole" NOT NULL,
    "consigne" TEXT,
    "echeance" TIMESTAMP(3),
    "contribution_statut" "ContributionStatut" NOT NULL DEFAULT 'en_attente',
    "affecte_le" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "affecte_par" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "deleted_by" TEXT,

    CONSTRAINT "courrier_affectations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courrier_mouvements" (
    "id" TEXT NOT NULL,
    "courrier_id" TEXT NOT NULL,
    "type" "MouvementType" NOT NULL,
    "survenu_le" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auteur_user_id" TEXT,
    "deposant_nom" TEXT,
    "deposant_qualite" TEXT,
    "deposant_structure" TEXT,
    "deposant_contact" TEXT,
    "destinataire" TEXT,
    "mode_remise" TEXT,
    "preuve_id" TEXT,
    "reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "courrier_mouvements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courrier_preuves" (
    "id" TEXT NOT NULL,
    "courrier_id" TEXT NOT NULL,
    "type" "PreuveType" NOT NULL,
    "document_id" TEXT,
    "enregistree_sans_scan" BOOLEAN NOT NULL DEFAULT false,
    "recue_le" TIMESTAMP(3),
    "agent_user_id" TEXT,
    "deposant_nom" TEXT,
    "reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "courrier_preuves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courrier_validations" (
    "id" TEXT NOT NULL,
    "courrier_id" TEXT NOT NULL,
    "etape" TEXT NOT NULL,
    "validateur_user_id" TEXT,
    "decision" "CourrierValidationDecision" NOT NULL,
    "commentaire" TEXT,
    "decide_le" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version_validee_id" TEXT,
    "signataire_user_id" TEXT,
    "invalidee_le" TIMESTAMP(3),
    "invalidee_motif" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courrier_validations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courrier_delegations" (
    "id" TEXT NOT NULL,
    "titulaire_user_id" TEXT NOT NULL,
    "suppleant_user_id" TEXT NOT NULL,
    "perimetre" TEXT,
    "debut" TIMESTAMP(3) NOT NULL,
    "fin" TIMESTAMP(3) NOT NULL,
    "motif" TEXT,
    "revoque_le" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "courrier_delegations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "correspondance_dossiers_numero_key" ON "correspondance_dossiers"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "courriers_numero_key" ON "courriers"("numero");

-- CreateIndex
CREATE INDEX "courriers_sens_idx" ON "courriers"("sens");

-- CreateIndex
CREATE INDEX "courriers_statut_idx" ON "courriers"("statut");

-- CreateIndex
CREATE INDEX "courriers_dossier_id_idx" ON "courriers"("dossier_id");

-- CreateIndex
CREATE INDEX "courriers_confidentialite_idx" ON "courriers"("confidentialite");

-- CreateIndex
CREATE INDEX "courriers_correspondant_partner_id_idx" ON "courriers"("correspondant_partner_id");

-- CreateIndex
CREATE INDEX "courrier_affectations_courrier_id_idx" ON "courrier_affectations"("courrier_id");

-- CreateIndex
CREATE INDEX "courrier_affectations_user_id_idx" ON "courrier_affectations"("user_id");

-- CreateIndex
CREATE INDEX "courrier_affectations_direction_id_idx" ON "courrier_affectations"("direction_id");

-- CreateIndex
CREATE INDEX "courrier_mouvements_courrier_id_idx" ON "courrier_mouvements"("courrier_id");

-- CreateIndex
CREATE INDEX "courrier_preuves_courrier_id_idx" ON "courrier_preuves"("courrier_id");

-- CreateIndex
CREATE INDEX "courrier_validations_courrier_id_idx" ON "courrier_validations"("courrier_id");

-- CreateIndex
CREATE INDEX "courrier_delegations_titulaire_user_id_idx" ON "courrier_delegations"("titulaire_user_id");

-- CreateIndex
CREATE INDEX "courrier_delegations_suppleant_user_id_idx" ON "courrier_delegations"("suppleant_user_id");
-- AddForeignKey
ALTER TABLE "courriers" ADD CONSTRAINT "courriers_dossier_id_fkey" FOREIGN KEY ("dossier_id") REFERENCES "correspondance_dossiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courrier_affectations" ADD CONSTRAINT "courrier_affectations_courrier_id_fkey" FOREIGN KEY ("courrier_id") REFERENCES "courriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courrier_mouvements" ADD CONSTRAINT "courrier_mouvements_courrier_id_fkey" FOREIGN KEY ("courrier_id") REFERENCES "courriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courrier_preuves" ADD CONSTRAINT "courrier_preuves_courrier_id_fkey" FOREIGN KEY ("courrier_id") REFERENCES "courriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courrier_validations" ADD CONSTRAINT "courrier_validations_courrier_id_fkey" FOREIGN KEY ("courrier_id") REFERENCES "courriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
