import { buildApp } from "./app.js";
import { attachPresence } from "./lib/presence.js";
import { runSubscriptionWatch } from "./lib/digitalServicesWatch.js";
import { runEditorialDeadlineWatch } from "./lib/editorialDeadlineWatch.js";
import { runEditorialRelances } from "./lib/editorialRelances.js";
import { runCourrierRelances } from "./lib/courrierRelances.js";
import { runDirectionBrief } from "./lib/sageDirection.js";
import { syncAutoUsage } from "./lib/digitalServicesUsageSync.js";

const port = Number(process.env.PORT ?? 3000);

buildApp()
  .then(async (app) => {
    await app.listen({ port, host: "0.0.0.0" });
    // Socket.IO s'attache au serveur HTTP de Fastify (même port), une fois
    // l'écoute démarrée — présence temps réel (Ch. 5).
    attachPresence(app.server);

    // Veille AUTOMATIQUE des abonnements numériques, INDÉPENDANTE de toute
    // connexion : au démarrage puis toutes les 12 h. L'anti-doublon évite les
    // alertes répétées ; une panne ne doit jamais faire tomber le serveur.
    const WATCH_INTERVAL_MS = 12 * 60 * 60 * 1000;
    const tick = () => {
      // 1) Rafraîchir la consommation lue automatiquement (API Anthropic) si une
      //    clé est configurée, PUIS 2) vérifier les échéances et seuils. Les deux
      //    sont best-effort : une panne ne doit jamais faire tomber le serveur.
      void syncAutoUsage()
        .catch((e) => console.error("[usage-sync] erreur:", e))
        .finally(() => {
          void runSubscriptionWatch().catch((e) => console.error("[subscription-watch] erreur:", e));
          // Surveillance proactive des échéances éditoriales (SAGE) : alerte le
          // DG et le responsable des tâches dont l'échéance approche/est dépassée.
          void runEditorialDeadlineWatch().catch((e) => console.error("[editorial-deadline-watch] erreur:", e));
          // SAGE écrit de lui-même au DG un point de situation (au plus 1/jour).
          void runDirectionBrief().catch((e) => console.error("[sage-direction-brief] erreur:", e));
        });
    };
    tick();
    setInterval(tick, WATCH_INTERVAL_MS).unref();

    // RELANCES AUTOMATIQUES du circuit éditorial par la MESSAGERIE (étapes en
    // retard, relais de correction « à vous », point quotidien du DG) : toutes
    // les heures, pour qu'un livrable déposé soit signalé au suivant sans
    // attendre. Anti-doublon intégré (une relance par fenêtre). Premier passage
    // 2 minutes après le démarrage (le temps que le seed/les migrations passent).
    const RELANCE_INTERVAL_MS = 60 * 60 * 1000;
    const relanceTick = () => {
      void runEditorialRelances().catch((e) => console.error("[editorial-relances] erreur:", e));
      // Relances/escalades du Service de courrier (échéances d'affectation,
      // escalade DG, décharges attendues) — même cadence horaire, anti-doublon.
      void runCourrierRelances().catch((e) => console.error("[courrier-relances] erreur:", e));
    };
    setTimeout(relanceTick, 2 * 60 * 1000).unref();
    setInterval(relanceTick, RELANCE_INTERVAL_MS).unref();
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
