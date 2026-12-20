-- Pôle Marketing — Ebooks Amazon KDP (D-141) : compte KDP de la maison + fiche ebook par ouvrage.
CREATE TYPE "EbookListingStatus" AS ENUM ('a_preparer', 'pret', 'depose', 'en_ligne', 'retire');
CREATE TYPE "KdpRoyaltyOption" AS ENUM ('r35', 'r70');

CREATE TABLE "kdp_account" (
    "id" TEXT NOT NULL,
    "singleton" TEXT NOT NULL DEFAULT 'eclosion',
    "account_email" TEXT,
    "responsable_id" TEXT,
    "amazon_created_at" TIMESTAMP(3),
    "step_account" BOOLEAN NOT NULL DEFAULT false,
    "step_company" BOOLEAN NOT NULL DEFAULT false,
    "step_bank" BOOLEAN NOT NULL DEFAULT false,
    "step_tax" BOOLEAN NOT NULL DEFAULT false,
    "withholding_rate" DECIMAL(5,2),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,
    CONSTRAINT "kdp_account_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "kdp_account_singleton_key" ON "kdp_account"("singleton");

CREATE TABLE "ebook_listings" (
    "id" TEXT NOT NULL,
    "manuscript_id" TEXT NOT NULL,
    "status" "EbookListingStatus" NOT NULL DEFAULT 'a_preparer',
    "description" TEXT,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "price_usd" DECIMAL(8,2),
    "price_eur" DECIMAL(8,2),
    "royalty_option" "KdpRoyaltyOption" NOT NULL DEFAULT 'r70',
    "kdp_select" BOOLEAN NOT NULL DEFAULT false,
    "drm" BOOLEAN NOT NULL DEFAULT false,
    "asin" TEXT,
    "amazon_url" TEXT,
    "submitted_at" TIMESTAMP(3),
    "live_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMP(3),
    CONSTRAINT "ebook_listings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ebook_listings_manuscript_id_key" ON "ebook_listings"("manuscript_id");
CREATE INDEX "ebook_listings_status_idx" ON "ebook_listings"("status");
ALTER TABLE "ebook_listings" ADD CONSTRAINT "ebook_listings_manuscript_id_fkey" FOREIGN KEY ("manuscript_id") REFERENCES "manuscripts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
