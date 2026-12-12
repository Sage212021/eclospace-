// Rédaction LONGUE jusqu'au bout (correctif du 12/12/2026).
//
// Problème constaté : une conférence, un exposé, une note de lecture ou une
// traduction de plusieurs pages « tournait » puis sortait vide ou coupée.
// Cause : quand la réponse atteint la limite de longueur d'un appel
// (stop_reason « max_tokens »), on la poursuivait en « préfixant » la réponse de
// l'assistant avec son propre texte. Or :
//   • les modèles récents (Sonnet 5 / Opus 5) REFUSENT ce préfixe ;
//   • l'API refuse aussi un préfixe qui se termine par un espace/retour à la ligne.
// Dans les deux cas l'appel échouait, l'erreur était avalée → texte coupé net
// (ou vide si rien n'avait encore été écrit).
//
// Ici : on tente le préfixe (modèles qui l'acceptent) et, s'il est refusé, on
// bascule DÉFINITIVEMENT sur une relance explicite (« poursuis exactement là où
// tu t'es arrêté »), en retirant les éventuelles répétitions au raccord. Chaque
// morceau est remis à l'appelant (onProgress) pour être enregistré au fil de
// l'eau : un redémarrage du serveur ne fait plus perdre ce qui est déjà rédigé.

export type ContinueClient = {
  messages: { create: (params: never, options?: never) => Promise<{ content: unknown[]; stop_reason?: string | null; usage?: { input_tokens: number; output_tokens: number } }> };
};

export function textOfBlocks(content: unknown): string {
  return ((content as Array<{ type: string; text?: string }> | undefined) ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("\n");
}

const END_MARK = "[FIN]";

export function continueInstruction(previous: string, maybeComplete = false): string {
  const tail = previous.slice(-240).replace(/\s+/g, " ").trim();
  return (
    "Ta réponse précédente a été interrompue par la limite de longueur. Poursuis-la EXACTEMENT à partir de l'endroit où elle s'arrête " +
    "(même au milieu d'une phrase ou d'un mot), dans la même langue, le même ton et la même mise en forme. " +
    "Ne répète RIEN de ce qui est déjà écrit, ne résume pas, n'ajoute aucune phrase d'introduction ni aucun commentaire sur cette consigne. " +
    `Les derniers mots déjà rédigés sont : « …${tail} »` +
    (maybeComplete ? ` Si le document est en réalité déjà complet, réponds uniquement : ${END_MARK}` : "")
  );
}

// Retire au début de `next` la partie qui répète la fin de `prev` (raccord).
export function stripOverlap(prev: string, next: string, maxOverlap = 600, minOverlap = 12): string {
  const tail = prev.slice(-maxOverlap);
  const head = next.replace(/^\s+/, "");
  for (let len = Math.min(tail.length, head.length); len >= minOverlap; len--) {
    if (tail.endsWith(head.slice(0, len))) return head.slice(len);
  }
  return next;
}

// Assemble le texte déjà rédigé et la suite produite sur relance explicite.
export function joinContinuation(prev: string, more: string): string {
  const base = prev.replace(/\s+$/, "");
  let rest = stripOverlap(base, more);
  if (!rest.trim()) return base;
  const prevEnd = base.slice(-1);
  const restStart = rest.replace(/^[ \t]+/, "");
  // Reprise après une fin de phrase/ligne : on garde le retour à la ligne s'il y
  // en a un, sinon une espace. Reprise au milieu d'un mot : collage direct.
  if (/^\n/.test(rest)) return base + rest;
  if (/[.!?:;»)\]]/.test(prevEnd) && /^[A-ZÀ-ÖØ-Þ«#*\-0-9]/.test(restStart)) {
    rest = (/^#|^\*\*|^-\s|^\d+[.)]\s/.test(restStart) ? "\n\n" : " ") + restStart;
    return base + rest;
  }
  if (/[\wÀ-ſ,]/.test(prevEnd) && /^[\wÀ-ſ]/.test(restStart) && !/^\s/.test(rest)) {
    // Coupure en plein mot (ou après une virgule) : la suite s'accroche telle quelle.
    return base + (prevEnd === "," ? " " : "") + restStart;
  }
  return base + (/^\s/.test(rest) ? rest : " " + rest);
}

export interface ContinueOptions {
  model: string;
  system?: string;
  messages: unknown[]; // conversation SANS la réponse en cours ; se termine par un tour « user »
  text: string; // texte déjà rédigé
  stop: string | null; // stop_reason du dernier appel
  maxTokens: number;
  limit: number; // nombre maximal de relances
  // Reprise après interruption : on ne sait pas si le texte était complet.
  maybeComplete?: boolean;
  onProgress?: (text: string) => Promise<void> | void;
  beforeCall?: () => Promise<void>; // ex. arrêt coopératif (lève pour stopper)
  onUsage?: (input: number, output: number) => void;
  timeoutMs?: number;
}

// Poursuit la rédaction tant qu'elle est coupée par la limite de longueur.
// Ne lève jamais pour une relance qui échoue (le texte déjà produit est gardé),
// SAUF si beforeCall lève (arrêt demandé).
export async function continueUntilComplete(client: ContinueClient, opts: ContinueOptions): Promise<{ text: string; stop: string | null; calls: number }> {
  let text = opts.text;
  let stop = opts.maybeComplete ? "max_tokens" : opts.stop;
  let calls = 0;
  let mode: "prefill" | "instruction" = opts.maybeComplete ? "instruction" : "prefill";
  for (let i = 0; i < opts.limit && stop === "max_tokens" && text.trim(); i++) {
    if (opts.beforeCall) await opts.beforeCall();
    const base = text.replace(/\s+$/, "");
    const messages =
      mode === "prefill"
        ? [...opts.messages, { role: "assistant", content: base }]
        : [...opts.messages, { role: "assistant", content: base }, { role: "user", content: continueInstruction(base, opts.maybeComplete && i === 0) }];
    let resp: { content: unknown[]; stop_reason?: string | null; usage?: { input_tokens: number; output_tokens: number } };
    try {
      resp = await client.messages.create(
        { model: opts.model, max_tokens: opts.maxTokens, ...(opts.system ? { system: opts.system } : {}), messages } as never,
        (opts.timeoutMs ? { timeout: opts.timeoutMs } : undefined) as never,
      );
    } catch {
      if (mode === "prefill") { mode = "instruction"; i -= 1; continue; } // modèle sans préfixe : on bascule
      break; // relance impossible : on garde le texte déjà produit
    }
    calls += 1;
    if (resp.usage && opts.onUsage) opts.onUsage(resp.usage.input_tokens, resp.usage.output_tokens);
    stop = resp.stop_reason ?? null;
    let more = textOfBlocks(resp.content);
    if (more.includes(END_MARK)) { more = more.replace(END_MARK, ""); stop = "end_turn"; }
    if (!more.trim()) break;
    text = mode === "prefill" ? base + more : joinContinuation(base, more);
    if (opts.onProgress) await opts.onProgress(text);
  }
  return { text, stop, calls };
}
