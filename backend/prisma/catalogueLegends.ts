import type { PrismaClient } from "@prisma/client";

// ─────────────────────────────────────────────────────────────────────────────
// LÉGENDES BILINGUES du catalogue (fiche partageable) — demande opérateur
// 19/11/2026. Chaque ouvrage peut porter une légende FR/EN : synopsis + libellés
// d'affichage EXACTS voulus par la maison (collection, genre, pages, ISBN, auteur
// de couverture) + prix public.
//
// Ce module est APPELÉ par deux chemins :
//   • le seed complet (prisma/seed.ts) — pour une base neuve / les tests ;
//   • un petit script dédié (prisma/seedLegends.ts) exécuté SÉPARÉMENT au
//     déploiement, pour que les légendes s'installent même si le seed complet
//     échoue ou dépasse le temps/mémoire du hook (le bloc légendes se trouvait
//     tout à la fin du seed et ne s'exécutait jamais en production).
//
// Idempotent. Rattachement ROBUSTE : on vise TOUTE fiche de l'ouvrage, repérée
// par son ISBN (officiel + ancien provisoire) OU par le numéro du seed, car en
// production la fiche affichée au catalogue (celle qui porte l'ISBN) peut
// différer de la fiche « fonds » du seed. Les synopsis sont posés en
// « fill-if-empty » (on ne recouvre jamais une saisie faite depuis l'écran).
// ─────────────────────────────────────────────────────────────────────────────

export type CatalogueLegend = {
  num: string;           // numéro d'ouvrage du seed
  title?: string;        // titre canonique (corrige casse/accents/pluriel)
  author?: string;       // auteur d'AFFICHAGE (nom de couverture / de plume) — n'efface pas l'auteur réel
  isbn?: string;         // ISBN officiel (corrige un ISBN provisoire)
  isbnText?: string;     // ISBN hyphéné affiché sur la fiche
  matchIsbns?: string[]; // ISBN (chiffres) supplémentaires pour RETROUVER la fiche (ex. ancien provisoire)
  matchNums?: string[];  // références (manuscriptNumber) supplémentaires pour RETROUVER la fiche
                         // de PRODUCTION (ex. un ouvrage du fonds « MS-2026-0093 » dont l'ISBN
                         // provisoire « PROV-… » n'est pas un ISBN à 13 chiffres, donc non
                         // rattachable par ISBN).
  matchTitle?: boolean;  // RETROUVE la fiche par le TITRE (normalisé : sans accents, sans casse)
                         // quand ni le num ni l'ISBN ne correspondent (ex. ouvrage du fonds à
                         // référence MS-… et ISBN provisoire). À réserver aux titres distinctifs.
  year?: number;         // année de parution (corrige une date de parution erronée)
  priceFcfa?: number;    // prix public en FCFA (XAF) ; l'euro est calculé à l'affichage (parité fixe)
  // Collection d'affichage (FR/EN). OPTIONNELLE : certains ouvrages (ex. un ouvrage
  // collectif) n'appartiennent à aucune collection — on omet alors ces champs et la
  // fiche garde la collection existante (pas d'écrasement).
  collectionFr?: string; collectionEn?: string;
  genreFr: string; genreEn: string; genreCode?: string;
  pages?: number;
  summaryFr?: string; summaryEn?: string;
  // Remplacement CIBLÉ du résumé FR existant : si le résumé actuellement stocké
  // CONTIENT ce fragment (signature d'un ancien texte connu), il est remplacé par
  // `summaryFr`. Sinon on garde la règle « fill-if-empty » (on ne touche pas à une
  // saisie écran différente). Idempotent si `summaryFr` ne contient pas le fragment.
  replaceSummaryFrFrom?: string;
};

export const catalogueLegends: CatalogueLegend[] = [
  {
    num: "LG-CAT-0045",
    title: "L'enfant bâtard",
    author: "Tchebal Dafrik", // nom de couverture (nom de plume)
    isbnText: "978-9956-0-7767-0",
    priceFcfa: 2500,
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    summaryFr:
      "Un enfant doit-il porter toute sa vie le poids des circonstances de sa naissance ?\n\n" +
      "Dans cet ouvrage engagé, Tchebal Dafrik s'attaque aux préjugés sociaux et aux discriminations dont sont victimes les enfants nés hors mariage, trop souvent désignés par le terme stigmatisant d'« enfants bâtards ». À travers une réflexion personnelle et sociale, l'auteur dénonce une réalité profondément injuste : des enfants innocents qui subissent le rejet, les humiliations et les jugements d'une société qui les tient responsables de circonstances indépendantes de leur volonté.\n\n" +
      "L'auteur interpelle également les parents, particulièrement les hommes, sur leur responsabilité dans les situations de monoparentalité et leurs conséquences sur l'épanouissement des enfants. Il invite les mères célibataires et leurs enfants à dépasser la stigmatisation, à préserver leur dignité et à revendiquer pleinement leur place dans la société.\n\n" +
      "Un ouvrage de sensibilisation qui appelle à déconstruire les préjugés, à promouvoir l'égalité de traitement et à rappeler une vérité fondamentale : aucun enfant ne devrait être condamné pour les conditions de sa naissance.",
    summaryEn:
      "Should a child have to carry the burden of the circumstances of their birth throughout their entire life?\n\n" +
      "In this thought-provoking and socially engaged work, Tchebal Dafrik challenges the social prejudices and discrimination faced by children born out of wedlock, who are often subjected to the derogatory label of illegitimacy. Through personal reflection and social commentary, the author exposes a deeply unjust reality: innocent children endure rejection, humiliation and judgment from a society that holds them responsible for circumstances beyond their control.\n\n" +
      "The author also calls upon parents, particularly fathers, to acknowledge their responsibilities in situations of single parenthood and their impact on children's well-being. He encourages single mothers and their children to rise above social stigma, preserve their dignity and confidently claim their rightful place in society.\n\n" +
      "A powerful work of social awareness that challenges prejudice, promotes equal treatment and upholds a fundamental truth: no child should ever be judged or condemned because of the circumstances of their birth.",
  },
  {
    num: "LG-CAT-0072",
    title: "Ces vies que j'aurais vécues",
    author: "Irène Maben",
    isbnText: "978-9956-36-285-1",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    pages: 185,
    summaryFr:
      "Et si nos rêves nous révélaient des fragments d'autres vies ?\n\n" +
      "Sous une apparence ordinaire, certaines existences cachent des mystères qui défient toute logique. Dans ce roman fascinant, Irène Maben nous entraîne dans l'univers d'une héroïne qui, au fil de ses rêves, voyage à travers différentes époques et se retrouve dans la peau de personnages inconnus, sans lien apparent avec sa vie actuelle.\n\n" +
      "Troublée par ces expériences mystérieuses, elle entreprend une véritable enquête aux frontières du paranormal pour comprendre ce passé énigmatique dont elle ne garde aucun souvenir et tenter de réparer le présent. Ses investigations la conduisent au cœur de l'histoire profonde de sa famille, où les événements d'hier semblent étrangement faire écho à ceux d'aujourd'hui.\n\n" +
      "Entre rêves troublants, révélations familiales et coïncidences inexplicables, l'héroïne découvre progressivement l'existence de forces invisibles qui pourraient influencer le monde réel.\n\n" +
      "Un roman captivant aux accents mystérieux qui explore les liens entre passé et présent, mémoire et destinée, tout en interrogeant les frontières entre le visible et l'invisible.",
    summaryEn:
      "What if our dreams revealed fragments of other lives?\n\n" +
      "Behind an ordinary appearance, some lives conceal mysteries that defy all logic. In this fascinating novel, Irène Maben takes readers into the world of a heroine who, through her dreams, travels across different eras and finds herself inhabiting the lives of unfamiliar characters with no apparent connection to her present existence.\n\n" +
      "Disturbed by these mysterious experiences, she embarks on an extraordinary investigation into the paranormal in an attempt to uncover a forgotten past and make sense of the present. Her search leads her deep into her family's history, where events from yesterday seem strangely intertwined with those of today.\n\n" +
      "Between unsettling dreams, family revelations and inexplicable coincidences, the heroine gradually discovers the existence of invisible forces that may be shaping the world around her.\n\n" +
      "A captivating novel filled with mystery and intrigue, exploring the connections between past and present, memory and destiny, while challenging the boundaries between the visible and the invisible.",
  },
  {
    num: "LG-CAT-0051",
    title: "Victimes",
    author: "Irène Maben",
    isbnText: "978-9956-36-278-3",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    pages: 134,
    // Résumé FRANÇAIS : texte ORIGINAL de 4e de couverture transmis par l'éditeur
    // (demande opérateur 02/12/2026, remplace la traduction de l'anglais posée en
    // attendant l'original). Coquilles mécaniques corrigées (espaces, « un tant soit
    // peu »), prose conservée. `replaceSummaryFrFrom` déclenche le remplacement du
    // texte connu en production SANS écraser une éventuelle saisie écran différente.
    replaceSummaryFrFrom: "bourreaux de demain",
    summaryFr:
      "Des victimes, la société en récolte par milliers, dans tous les secteurs de la vie. Leur vulnérabilité peut devenir très handicapante. Le mal-être qu'elles intériorisent généralement développe en elles des fragilités de divers ordres : psychologique, émotionnel, relationnel… Elles sont si fragilisées par les coups de la vie qu'elles peuvent se retrouver à la dérive.\n\n" +
      "La victime est un être dévasté qui a besoin d'aide. L'abandonner à son sort, c'est le préparer à devenir, lui aussi, un bourreau qui fera certainement d'autres victimes.\n\n" +
      "En suivant les héros de ce recueil, nous nous sentons interpellés. Arrêtons-nous, un tant soit peu, pour tendre la main à toutes ces personnes écrasées par les situations injustes de la vie, pour œuvrer à leur réhabilitation, à la guérison de toutes leurs blessures.",
    summaryEn:
      "What if today's victims became tomorrow's perpetrators?\n\n" +
      "In this moving collection of short stories, Irène Maben explores the many faces of human suffering and the sometimes devastating consequences of life's injustices. Through characters facing difficult circumstances, the author highlights the psychological, emotional and relational wounds that can result from hardship, violence and abandonment.\n\n" +
      "Weakened by their circumstances, some victims fall into despair and risk repeating the very behaviours that once caused them pain.\n\n" +
      "With sensitivity and depth, the author challenges readers to reflect on their collective responsibility towards those who suffer. She encourages us to overcome indifference, extend a helping hand to those wounded by life's hardships and contribute to their healing and recovery.\n\n" +
      "A thought-provoking and deeply moving collection that reminds us that behind every victim lies a story, a wound and a profound need for humanity.",
  },
  {
    num: "LG-CAT-0075",
    matchTitle: true, // retrouve aussi la fiche du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "Félonica, la femme de chez nous",
    author: "Solange Nsomo",
    isbn: "9789956078561", // ISBN officiel (remplace l'ISBN provisoire)
    isbnText: "978-9956-0-7856-1",
    matchIsbns: ["9782001900176"], // ancien ISBN provisoire (pour retrouver la fiche)
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    pages: 164,
    summaryFr:
      "Que signifie véritablement être une femme au sein d'une famille et d'une communauté ?\n\n" +
      "À travers le personnage de Félonica, Solange Nsomo dresse le portrait d'une femme au caractère exceptionnel, à la fois forte, maternelle et résiliente. Mariée à Ndjouby, elle apprend à s'adapter à un environnement socioculturel qui lui impose de nombreux défis : les responsabilités familiales, l'éducation des enfants, les travaux communautaires, les traditions et les réalités du quotidien.\n\n" +
      "Par sa détermination, son travail et sa capacité à surmonter les épreuves, Félonica parvient à s'imposer et à gagner la reconnaissance de son entourage. Belle, travailleuse, parfois soumise, mais aussi capable de colère, elle incarne toute la complexité de la condition féminine dans son environnement social.\n\n" +
      "Un roman authentique et profondément humain qui explore la place de la femme dans la famille et la société, tout en mettant en lumière sa force, son courage et sa contribution à l'équilibre familial.",
    summaryEn:
      "What does it truly mean to be a woman within a family and a community?\n\n" +
      "Through the character of Felonica, Solange Nsomo portrays an extraordinary woman who is strong, nurturing and resilient. Married to Ndjouby, she learns to adapt to a sociocultural environment that presents her with numerous challenges: family responsibilities, raising children, community work, traditions and the realities of everyday life.\n\n" +
      "Through determination, hard work and her ability to overcome adversity, Felonica gradually earns her place and the respect of those around her. Beautiful and hardworking, sometimes submissive, yet occasionally outspoken and temperamental, she embodies the many complexities of womanhood within her social environment.\n\n" +
      "An authentic and deeply human novel that explores the role of women in family and society, while highlighting their strength, courage and invaluable contribution to family life.",
  },
  {
    num: "LG-CAT-0048",
    title: "J'étais une femme riche",
    author: "Irène Maben",
    isbnText: "978-9956-0-7836-3",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    pages: 181,
    summaryFr:
      "La richesse fait-elle nécessairement le bonheur ?\n\n" +
      "Dans ce roman profondément humain, Irène Maben nous plonge dans l'univers d'une femme ambitieuse qui, partie de rêves modestes, gravit progressivement les échelons de la réussite jusqu'à atteindre la richesse et la célébrité. Pourtant, derrière cette réussite sociale se cache une réalité bien plus complexe : la solitude.\n\n" +
      "Entre pouvoir, ambition, réussite matérielle et quête d'épanouissement personnel, l'héroïne découvre que posséder beaucoup ne signifie pas forcément être heureuse. Privée de véritables amitiés et de relations sincères, elle réalise que l'argent ne peut acheter ni l'affection, ni la confiance, ni la présence humaine.\n\n" +
      "Un roman captivant qui interroge notre rapport à la richesse, au pouvoir et au bonheur, tout en invitant à réfléchir sur le véritable sens de la réussite.",
    summaryEn:
      "Does wealth necessarily bring happiness?\n\n" +
      "In this deeply human novel, Irène Maben takes readers into the world of an ambitious woman who rises from modest dreams to achieve wealth, success and fame. Yet behind this remarkable social ascent lies a far more complex reality: loneliness.\n\n" +
      "Caught between power, ambition, material success and the pursuit of personal fulfilment, the protagonist discovers that having everything does not necessarily mean being happy. Deprived of genuine friendships and meaningful relationships, she comes to realise that money cannot buy affection, trust or human companionship.\n\n" +
      "A compelling novel that explores our relationship with wealth, power and happiness, while inviting readers to reconsider the true meaning of success.",
  },
  {
    // Fiche au seed : LG-CAT-0111. En PRODUCTION, l'ouvrage du fonds porte une
    // référence MS-… + ISBN provisoire : on le retrouve par le TITRE (matchTitle).
    // La légende corrige alors l'ISBN provisoire vers l'officiel et pose le reste.
    num: "LG-CAT-0111",
    matchTitle: true,
    title: "Paternité charnelle",
    author: "Zang Zang Elie Denis",
    isbn: "9789956078615",
    isbnText: "978-9956-0-7861-5",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    summaryFr:
      "Et si le manque d'amour d'un père pouvait bouleverser toute une vie ?\n\n" +
      "Jade a quinze ans lorsque ses parents, avec qui elle s'entendait si bien, périssent dans un accident de la route. Accusée et accablée d'injustices par sa famille paternelle, elle doit quitter son village. Commence alors une longue errance, hantée par un manque d'amour paternel qu'elle endure en silence.\n\n" +
      "Les années passent, mais le vide demeure. Un désir inédit finit par surgir : celui d'un amour charnel. Refusant de le chercher auprès de plusieurs hommes, Jade se lance dans une quête singulière — trouver un homme qu'elle ne verrait pas comme un mari, mais comme un père capable de lui offrir cet amour.\n\n" +
      "Seule face à ce destin hors du commun, Jade parviendra-t-elle à retrouver son équilibre ?\n\n" +
      "Un roman troublant sur la blessure de l'abandon, la quête d'amour et la reconstruction de soi.",
    summaryEn:
      "What if a father's absent love could upend an entire life?\n\n" +
      "Jade is fifteen when her parents — with whom she shared a deep bond — die in a road accident. Accused and overwhelmed by the injustices of her paternal family, she is forced to leave her village. So begins a long wandering, haunted by a lack of fatherly love she silently endures.\n\n" +
      "The years go by, but the emptiness remains. An unexpected desire finally arises: that of carnal love. Refusing to seek it from one man after another, Jade embarks on a singular quest — to find a man she would see not as a husband, but as a father able to give her that love.\n\n" +
      "Alone before this extraordinary fate, will Jade manage to regain her balance?\n\n" +
      "A haunting novel about the wound of abandonment, the search for love and the rebuilding of the self.",
  },
  {
    // Rattachement : num du seed (LG-CAT-0113) + RÉFÉRENCE DE PRODUCTION (fiche du
    // fonds « MS-2026-0093 », ISBN provisoire PROV-… non rattachable par ISBN) +
    // ISBN officiel. La légende corrige alors l'ISBN provisoire, le genre (Poésie →
    // Ouvrage de sensibilisation sociale), l'auteur, l'année (2026 → 2022), le prix
    // et pose le résumé. Genre et année confirmés par l'opérateur (02-03/12/2026).
    num: "LG-CAT-0113",
    matchNums: ["MS-2026-0093"],
    matchTitle: true,
    title: "Bozayeur",
    author: "Arthur Bilounga",
    isbn: "9789956077830",
    isbnText: "978-9956-0-7783-0",
    year: 2022,
    priceFcfa: 2500,
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    summaryFr:
      "Et si l'exil était moins une délivrance qu'une épreuve ?\n\n" +
      "Bikoé Junior avait tout pour réussir : un père haut cadre de banque et des privilèges qui semblaient le mettre à l'abri des tracas de l'existence. Mais le sort en décide autrement, et le jeune homme découvre brutalement combien la vie devient rude lorsque les ressources et les soutiens viennent à manquer.\n\n" +
      "Incapable d'accepter ce qui lui arrive et désormais lucide sur le monde qui l'entoure, Bikoé Junior voit dans l'exil bien plus qu'une option — malgré les mises en garde d'Eloundou, son meilleur et unique ami.\n\n" +
      "À travers une multitude de voix et de destins, « Bozayeur » interroge les choix qui poussent les uns et les autres à quitter leur terre, et dévoile, sans détour, à quel point cette route peut se révéler pénible.\n\n" +
      "Un roman poignant sur l'exil, l'amitié et la quête d'un avenir meilleur.",
    summaryEn:
      "What if exile were less a deliverance than an ordeal?\n\n" +
      "Bikoé Junior seemed to have everything he needed to succeed: a father who was a senior banking executive, and privileges that appeared to shield him from life's hardships. But fate decides otherwise, and the young man abruptly discovers how harsh life becomes when resources and support suddenly vanish.\n\n" +
      "Unable to accept what is happening to him and now clear-eyed about the world around him, Bikoé Junior comes to see exile as far more than an option — despite the warnings of Eloundou, his best and only friend.\n\n" +
      "Through a multitude of voices and destinies, \"Bozayeur\" examines the choices that drive people to leave their homeland, and lays bare, without concession, just how painful that road can be.\n\n" +
      "A moving novel about exile, friendship and the search for a better future.",
  },
  {
    // Fiche au seed : LG-CAT-0074. Fonds (réf. MS-… / ISBN provisoire) retrouvé par le titre.
    num: "LG-CAT-0074",
    matchTitle: true,
    title: "Dans la tourmente…",
    author: "Aline Fomete",
    isbn: "9789956996216",
    isbnText: "978-9956-9962-1-6",
    priceFcfa: 3500,
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    summaryFr:
      "Derrière chaque silence se cache parfois une souffrance que personne ne prend le temps d'écouter.\n\n" +
      "Dans ce roman poignant, Aline Fomete donne la parole à celles et ceux que la société condamne trop souvent à l'indifférence. À travers des histoires de vie marquées par les difficultés, les injustices et les épreuves du quotidien, l'autrice explore les tourments d'hommes et de femmes dont les aspirations se heurtent aux réalités sociales et familiales.\n\n" +
      "Entre mariage, traditions, responsabilités et rapports humains parfois difficiles, les personnages évoluent dans un univers où les choix personnels peuvent devenir de véritables combats. Leurs souffrances, souvent dissimulées derrière les apparences, révèlent les blessures profondes d'une société où certaines voix peinent encore à se faire entendre.\n\n" +
      "Avec sensibilité et engagement, Aline Fomete met en lumière les réalités de ces personnes oubliées et invite à porter un regard plus attentif sur leurs histoires.\n\n" +
      "Un roman profondément humain qui donne une voix aux sans-voix et rappelle que derrière chaque existence tourmentée se trouve une histoire qui mérite d'être entendue.",
    summaryEn:
      "Behind every silence sometimes lies a suffering that no one takes the time to hear.\n\n" +
      "In this moving novel, Aline Fomete gives a voice to those whom society too often condemns to indifference. Through life stories marked by hardship, injustice and the trials of everyday life, the author explores the torments of men and women whose aspirations collide with social and family realities.\n\n" +
      "Between marriage, traditions, responsibilities and sometimes difficult human relationships, the characters move through a world where personal choices can become genuine battles. Their suffering, often hidden behind appearances, reveals the deep wounds of a society in which some voices still struggle to be heard.\n\n" +
      "With sensitivity and commitment, Aline Fomete sheds light on the realities of these forgotten people and invites us to look more closely at their stories.\n\n" +
      "A deeply human novel that gives a voice to the voiceless and reminds us that behind every tormented life lies a story that deserves to be heard.",
  },
  {
    // Fiche au seed : LG-CAT-0112. Fonds (réf. MS-… / ISBN provisoire) retrouvé par le titre.
    num: "LG-CAT-0112",
    matchTitle: true,
    title: "Le bal des vampires",
    author: "Émile Kwegueng",
    isbn: "9789956078547",
    isbnText: "978-9956-0-7854-7",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Récit / Roman à caractère sociopolitique", genreEn: "Sociopolitical narrative / novel", genreCode: "ROMAN",
    summaryFr:
      "Trente années derrière les barreaux. Trente années d'injustice, de silence imposé et de souffrance. Accusé à tort et emprisonné sans procès, Mu-Yenga voit sa jeunesse, ses rêves et sa dignité engloutis dans l'ombre d'une cellule. Mais derrière ce destin brisé se cache une vérité plus sombre encore : un réseau tentaculaire, tissé par des ennemis puissants, dont les ramifications s'étendent jusqu'aux plus hautes sphères du pouvoir.\n\n" +
      "Bien plus que le récit d'un homme broyé par la machine judiciaire, « Le Bal des vampires » est une plongée au cœur d'un système où la vérité devient une menace et où les véritables vampires ne se cachent pas dans la nuit, mais derrière les dorures du pouvoir.\n\n" +
      "À travers cette histoire bouleversante, Émile Kwegueng dénonce les dérives de l'injustice, l'abus de pouvoir et le silence complice des institutions. Il donne également voix à la révolte d'une jeunesse confrontée à un système aveugle, sourd et muet face aux souffrances humaines.\n\n" +
      "Entre enquête, révélations et quête de vérité, cet ouvrage lève le voile sur les mystères de l'affaire Mu-Yenga et interroge profondément les rapports entre justice, pouvoir et droits humains.\n\n" +
      "Un récit poignant et engagé, qui invite à regarder au-delà des apparences et rappelle que certaines vérités ne demandent qu'à être révélées.",
    summaryEn:
      "Thirty years behind bars. Thirty years of injustice, enforced silence and suffering. Wrongly accused and imprisoned without trial, Mu-Yenga watches his youth, his dreams and his dignity swallowed up in the shadow of a cell. But behind this shattered destiny lies an even darker truth: a sprawling network, woven by powerful enemies, whose ramifications reach into the very highest spheres of power.\n\n" +
      "Far more than the story of a man crushed by the judicial machine, \"The Ball of the Vampires\" is a plunge into the heart of a system where truth becomes a threat, and where the real vampires do not lurk in the night but behind the gilding of power.\n\n" +
      "Through this harrowing story, Émile Kwegueng denounces the excesses of injustice, the abuse of power and the complicit silence of institutions. He also gives voice to the revolt of a younger generation confronted with a system that is blind, deaf and mute in the face of human suffering.\n\n" +
      "Between investigation, revelations and the quest for truth, this work lifts the veil on the mysteries of the Mu-Yenga affair and deeply questions the relationships between justice, power and human rights.\n\n" +
      "A poignant and committed narrative that invites us to look beyond appearances and reminds us that some truths are simply waiting to be revealed.",
  },
  {
    // Fiche au seed : LG-CAT-0076. Ouvrage COLLECTIF (aucune collection) → collection omise.
    // Fonds (réf. MS-… / ISBN provisoire) retrouvé par le titre.
    num: "LG-CAT-0076",
    matchTitle: true,
    title: "L'Antenne de nos 30 ans",
    author: "Sous la direction de Rashel Malongo",
    isbn: "9789956078400",
    isbnText: "978-9956-0-7840-0",
    priceFcfa: 10000,
    genreFr: "Ouvrage collectif — récits et témoignages journalistiques",
    genreEn: "Collective work — journalistic accounts and testimonies",
    summaryFr:
      "Derrière chaque journaliste se cache une histoire, un parcours singulier et une passion qui façonne une vie.\n\n" +
      "À l'occasion de cette aventure littéraire collective, neuf journalistes décident de partager leurs expériences, leurs souvenirs et leurs différences autour d'une passion commune : le journalisme. À travers des récits personnels, ils retracent leurs trajectoires professionnelles, leurs rencontres et les moments marquants qui ont façonné leur engagement dans l'un des métiers les plus passionnants du monde.\n\n" +
      "Loin d'être un essai théorique sur le journalisme, cet ouvrage donne la parole à celles et ceux qui vivent quotidiennement cette profession. Il dévoile les réalités du métier, les expériences acquises sur le terrain, les émotions, les convictions et les enseignements tirés de leurs parcours respectifs.\n\n" +
      "Sous la direction de Rashel Malongo, ces neuf voix proposent un regard pluriel sur le journalisme et explorent d'autres façons de raconter, de voir et de penser l'information.\n\n" +
      "Un ouvrage collectif authentique et captivant qui célèbre les parcours de journalistes, valorise la mémoire professionnelle et invite à découvrir le journalisme à travers ceux qui le vivent et le racontent.",
    summaryEn:
      "Behind every journalist lies a story, a singular journey and a passion that shapes a life.\n\n" +
      "For this collective literary adventure, nine journalists choose to share their experiences, their memories and their differences around a common passion: journalism. Through personal accounts, they retrace their professional paths, their encounters and the defining moments that have shaped their commitment to one of the most exciting professions in the world.\n\n" +
      "Far from being a theoretical essay on journalism, this work gives the floor to those who live this profession every day. It reveals the realities of the job, the experience gained in the field, the emotions, the convictions and the lessons drawn from their respective journeys.\n\n" +
      "Under the direction of Rashel Malongo, these nine voices offer a plural perspective on journalism and explore other ways of telling, seeing and thinking about the news.\n\n" +
      "An authentic and captivating collective work that celebrates the careers of journalists, honours professional memory and invites readers to discover journalism through those who live it and tell it.",
  },
];

// Domaines nécessaires aux légendes (ajoutés au référentiel si absents).
const NEEDED_GENRES = [
  { code: "NOUVELLE", label: "Nouvelle & récit" },
  { code: "SENSIBILISATION", label: "Ouvrage de sensibilisation sociale" },
];

export async function applyCatalogueLegends(prisma: PrismaClient): Promise<{ legends: number; records: number }> {
  for (const g of NEEDED_GENRES) {
    await prisma.genre.upsert({ where: { code: g.code }, update: { label: g.label, deletedAt: null }, create: g });
  }
  const genresByCode = new Map((await prisma.genre.findMany({ select: { id: true, code: true } })).map((g) => [g.code, g.id]));

  // Index des titres NORMALISÉS (sans accents ni casse) → ids, pour rattacher une
  // légende par le TITRE en dernier recours (ouvrage du fonds dont la référence
  // MS-… et l'ISBN provisoire ne correspondent pas aux clés de la légende).
  const normTitle = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const titleIndex = new Map<string, string[]>();
  if (catalogueLegends.some((l) => l.matchTitle)) {
    const all = await prisma.manuscript.findMany({ where: { deletedAt: null }, select: { id: true, title: true } });
    for (const m of all) {
      const k = normTitle(m.title ?? "");
      if (!k) continue;
      const arr = titleIndex.get(k);
      if (arr) arr.push(m.id);
      else titleIndex.set(k, [m.id]);
    }
  }

  let legends = 0;
  let records = 0;
  for (const lg of catalogueLegends) {
    const isbnDigits = Array.from(
      new Set(
        [lg.isbn, lg.isbnText, ...(lg.matchIsbns ?? [])]
          .filter(Boolean)
          .map((s) => String(s).replace(/\D/g, ""))
          .filter((s) => s.length >= 10),
      ),
    );
    const nums = Array.from(new Set([lg.num, ...(lg.matchNums ?? [])].filter(Boolean)));
    const titleIds = lg.matchTitle && lg.title ? titleIndex.get(normTitle(lg.title)) ?? [] : [];
    const targets = await prisma.manuscript.findMany({
      where: {
        deletedAt: null,
        OR: [
          { manuscriptNumber: { in: nums } },
          ...(isbnDigits.length ? [{ isbns: { some: { isbn13: { in: isbnDigits } } } }] : []),
          ...(titleIds.length ? [{ id: { in: titleIds } }] : []),
        ],
      },
      select: { id: true, summary: true, summaryEn: true },
    });
    if (targets.length === 0) continue;
    const genreId = lg.genreCode ? genresByCode.get(lg.genreCode) ?? null : null;
    for (const ms of targets) {
      const data: Record<string, unknown> = {
        legendCollectionFr: lg.collectionFr,
        legendCollectionEn: lg.collectionEn,
        legendGenreFr: lg.genreFr,
        legendGenreEn: lg.genreEn,
        legendPages: lg.pages ?? null,
        legendIsbn: lg.isbnText ?? null,
        legendAuthor: lg.author ?? null,
      };
      if (lg.title) data.title = lg.title;
      if (genreId) data.genreId = genreId;
      // Année de parution : corrige une date erronée (ex. fonds importé à 2026 au
      // lieu de 2022). Posée au 1er janvier de l'année (seule l'année est affichée).
      if (lg.year != null) data.publicationDate = new Date(Date.UTC(lg.year, 0, 1));
      // Synopsis : par défaut, ne jamais recouvrir une saisie existante
      // (fill-if-empty). Exception ciblée : si `replaceSummaryFrFrom` est fourni et
      // que le résumé FR actuel CONTIENT ce fragment (ancien texte connu, ex. une
      // traduction posée en attendant l'original), on le remplace — sans toucher à
      // une saisie écran différente.
      if (lg.summaryFr) {
        const currentFr = ms.summary?.trim();
        if (!currentFr) data.summary = lg.summaryFr;
        else if (lg.replaceSummaryFrFrom && currentFr.includes(lg.replaceSummaryFrFrom)) data.summary = lg.summaryFr;
      }
      if (lg.summaryEn && !(ms.summaryEn && ms.summaryEn.trim())) data.summaryEn = lg.summaryEn;
      await prisma.manuscript.update({ where: { id: ms.id }, data });

      // Prix public (FCFA) — renseigné s'il est fourni dans la légende.
      if (lg.priceFcfa != null) {
        await prisma.workMetadata.upsert({
          where: { manuscriptId: ms.id },
          update: { pricePublic: lg.priceFcfa },
          create: { manuscriptId: ms.id, pricePublic: lg.priceFcfa },
        });
      }

      // ISBN officiel (corrige un provisoire), en respectant « ISBN jamais réutilisé ».
      if (lg.isbn) {
        const clash = await prisma.isbn.findFirst({ where: { isbn13: lg.isbn, manuscriptId: { not: ms.id } } });
        if (!clash) {
          const existing = await prisma.isbn.findFirst({ where: { manuscriptId: ms.id, format: "print" } });
          if (!existing) {
            await prisma.isbn.create({ data: { isbn13: lg.isbn, format: "print", manuscriptId: ms.id, status: "published", assignedAt: new Date() } });
          } else if (existing.isbn13 !== lg.isbn) {
            await prisma.isbn.update({ where: { id: existing.id }, data: { isbn13: lg.isbn } });
          }
        }
      }
      records++;
    }
    legends++;
  }
  return { legends, records };
}
