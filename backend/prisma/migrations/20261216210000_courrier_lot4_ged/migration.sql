-- Module Courrier — Lot 4 « GED avancée » (D-126).
-- Ajout PUR : archivage + indexation plein texte (recherche native PostgreSQL)
-- + texte extrait des pièces. Aucune autre table modifiée.

-- AlterTable : archivage + texte indexé sur le courrier.
ALTER TABLE "courriers"
  ADD COLUMN "archive_le" TIMESTAMP(3),
  ADD COLUMN "archive_par" TEXT,
  ADD COLUMN "search_text" TEXT;

-- Index plein texte français : colonne tsvector GÉNÉRÉE (maintenue par Postgres
-- à partir de search_text) + index GIN. Même patron que ai_editorial_passages.
ALTER TABLE "courriers"
  ADD COLUMN "search_tsv" tsvector GENERATED ALWAYS AS (to_tsvector('french', coalesce("search_text", ''))) STORED;
CREATE INDEX "courriers_search_tsv_idx" ON "courriers" USING GIN ("search_tsv");

-- CreateTable : texte indexé des pièces (une entrée par Document).
CREATE TABLE "courrier_piece_texts" (
    "id" TEXT NOT NULL,
    "courrier_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "extrait" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manuel',
    "extracted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courrier_piece_texts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "courrier_piece_texts_document_id_key" ON "courrier_piece_texts"("document_id");
CREATE INDEX "courrier_piece_texts_courrier_id_idx" ON "courrier_piece_texts"("courrier_id");

-- AddForeignKey
ALTER TABLE "courrier_piece_texts" ADD CONSTRAINT "courrier_piece_texts_courrier_id_fkey" FOREIGN KEY ("courrier_id") REFERENCES "courriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
