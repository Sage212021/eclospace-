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
  createIfMissing?: boolean; // CRÉE une fiche catalogue minimale (titre, auteur, collection,
                         // genre, ISBN) si AUCUNE cible n'existe. Pour les ouvrages NEUFS
                         // transmis avec la légende : garantit leur présence au catalogue
                         // même quand le seed complet échoue/dépasse le temps en production
                         // (le script dédié des légendes devient alors autosuffisant). À ne
                         // poser QUE sur un `num` neuf (pas de rattachement par titre/ISBN
                         // vers une fiche existante), sinon risque de doublon.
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
  // ───────────────────────────────────────────────────────────────────────────
  // Lot opérateur du 07/12/2026 : 6 ouvrages transmis avec couverture et résumé
  // officiels. Deux figuraient déjà au fonds (Un sourire… = LG-CAT-0081 ;
  // Itinéraire… = LG-CAT-0021) ; quatre sont de nouveaux ouvrages (LG-CAT-0114 à
  // 0117, ajoutés au catalogue général du seed). Genres conformes au document.
  // ───────────────────────────────────────────────────────────────────────────
  {
    // Fiche au seed : LG-CAT-0081 (déjà au fonds).
    num: "LG-CAT-0081",
    title: "Un sourire apaise les larmes",
    author: "Vincent Siankam Njambou",
    isbn: "9789956078219",
    isbnText: "978-9956-0-7821-9",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    summaryFr:
      "Samuel Siewé nourrit un rêve simple mais profondément ancré dans ses aspirations : installer sa petite famille à Yaoundé, loin de la pauvreté qui gangrène son arrière-pays natal. Convaincu qu'une vie meilleure l'attend dans la capitale camerounaise, il entreprend ce voyage avec l'espoir d'offrir à ses proches un avenir plus prometteur.\n\n" +
      "Mais derrière les lumières et les promesses de la ville se cache une réalité bien plus sombre. Une fois installé, Samuel découvre progressivement les pièges d'un univers urbain parfois impitoyable, où les difficultés économiques, les désillusions et les épreuves humaines mettent à rude contribution les rêves les plus sincères.\n\n" +
      "Déterminé à préserver son unique fils, Antoine, des dérives de cet environnement, il s'efforce de lui transmettre les valeurs de l'éducation, de la discipline et de l'intégrité. Pourtant, malgré ses efforts, le destin frappe durement cette famille : la disparition prématurée d'Émilienne, son épouse, vient bouleverser leur existence et les plonge dans une succession de tribulations.\n\n" +
      "À travers cette histoire familiale, Vincent Siankam Njambou explore les réalités de l'exode rural, les désillusions de la vie urbaine, les fragilités humaines et les drames qui peuvent bouleverser le destin d'une famille.\n\n" +
      "Entre espoir, désenchantement, amour familial et résilience, « Un sourire apaise les larmes » est un roman qui interroge le sens du bonheur et la capacité de l'être humain à continuer d'avancer malgré les blessures de la vie.",
    summaryEn:
      "Samuel Siewé nurtures a simple yet deeply rooted dream: to settle his small family in Yaoundé, far from the poverty eating away at his native hinterland. Convinced that a better life awaits him in the Cameroonian capital, he sets out on this journey hoping to offer his loved ones a more promising future.\n\n" +
      "But behind the city's lights and promises lies a far darker reality. Once settled, Samuel gradually discovers the traps of a sometimes merciless urban world, where economic hardship, disillusionment and human trials sorely test even the most sincere of dreams.\n\n" +
      "Determined to shield his only son, Antoine, from the pitfalls of this environment, he strives to pass on to him the values of education, discipline and integrity. Yet despite his efforts, fate strikes this family hard: the untimely death of his wife, Émilienne, shatters their existence and plunges them into a succession of tribulations.\n\n" +
      "Through this family story, Vincent Siankam Njambou explores the realities of rural exodus, the disillusions of urban life, human frailties and the dramas that can upend a family's destiny.\n\n" +
      "Between hope, disenchantment, family love and resilience, “A Smile Soothes the Tears” is a novel that questions the meaning of happiness and the human capacity to keep moving forward despite the wounds of life.",
  },
  {
    // Fiche au seed : LG-CAT-0021 (déjà au fonds, Collection Source).
    num: "LG-CAT-0021",
    title: "Itinéraire d'une débrouillarde devenue milliardaire",
    author: "Françoise Puene (Mamy Nyanga)",
    isbn: "9789956077939",
    isbnText: "978-9956-0-7793-9",
    collectionFr: "Source", collectionEn: "Source",
    genreFr: "Biographie", genreEn: "Biography", genreCode: "TEMOIGNAGE",
    summaryFr:
      "De ses débuts modestes à son ascension parmi les grandes figures de la réussite entrepreneuriale, « Itinéraire d'une débrouillarde devenue milliardaire » retrace le parcours exceptionnel d'une femme qui a choisi de transformer les obstacles en opportunités et les difficultés en leviers de réussite.\n\n" +
      "À travers ce récit inspirant, Françoise Puene, connue sous le nom de Mamy Nyanga, partage l'histoire d'une femme déterminée à sortir des sentiers battus, convaincue que le travail, l'audace et la persévérance peuvent ouvrir les portes de l'extraordinaire. Son parcours témoigne d'une volonté inébranlable de se construire une place dans un univers où la réussite exige courage, vision et abnégation.\n\n" +
      "Au-delà d'une trajectoire individuelle, cet ouvrage porte un message fort à l'endroit de la jeunesse africaine et des femmes en particulier. Il rappelle que l'émancipation économique, l'entrepreneuriat et la prise d'initiative constituent des leviers essentiels pour sortir de la précarité et participer activement au développement du continent.\n\n" +
      "Entre ambition personnelle, engagement social et vision d'une Afrique prospère, Mamy Nyanga livre un témoignage qui invite chacun à croire en son potentiel et à oser entreprendre.\n\n" +
      "Un parcours de vie qui sonne comme un appel au réveil collectif, à l'audace et au rayonnement de l'Afrique, en général, et du Cameroun, en particulier.",
    summaryEn:
      "From her modest beginnings to her rise among the great figures of entrepreneurial success, “Journey of a Resourceful Woman Who Became a Billionaire” retraces the exceptional path of a woman who chose to turn obstacles into opportunities and hardships into stepping stones to success.\n\n" +
      "Through this inspiring account, Françoise Puene, known as Mamy Nyanga, shares the story of a woman determined to leave the beaten track, convinced that hard work, boldness and perseverance can open the doors to the extraordinary. Her journey bears witness to an unshakeable will to carve out a place for herself in a world where success demands courage, vision and self-sacrifice.\n\n" +
      "Beyond an individual trajectory, this work carries a powerful message for African youth and women in particular. It is a reminder that economic emancipation, entrepreneurship and initiative are essential levers for rising out of precariousness and taking an active part in the continent's development.\n\n" +
      "Between personal ambition, social commitment and a vision of a prosperous Africa, Mamy Nyanga delivers a testimony that invites everyone to believe in their potential and dare to undertake.\n\n" +
      "A life journey that rings out as a call to collective awakening, to boldness and to the shining of Africa in general, and Cameroon in particular.",
  },
  {
    // Fiche au seed : LG-CAT-0114 (nouvel ouvrage). Préface de James Elong Lobe.
    num: "LG-CAT-0114",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "Les amis de l'inhumanité, suivi du clairaudient",
    author: "Christian Mouandjo Ebongue",
    isbn: "9789956079575",
    isbnText: "978-9956-0-7957-5",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    summaryFr:
      "Dans une société où les apparences dissimulent parfois les pires contradictions humaines, la frontière entre humanité et inhumanité devient de plus en plus trouble.\n\n" +
      "À travers une écriture à la fois simple, poétique et incisive, Christian Mouandjo Ebongue explore les réalités sociales multiples qui façonnent la société contemporaine. Son regard plonge dans les profondeurs des comportements humains, interroge les croyances, les rapports de pouvoir, les hypocrisies sociales et les mécanismes de domination qui s'installent jusque dans les espaces les plus inattendus.\n\n" +
      "Entre satire sociale, critique des institutions et observation des contradictions humaines, l'auteur dépeint un univers où la religion peut devenir une prison, où les grandeurs apparentes dissimulent des intérêts clandestins et où les discours de vertu côtoient les pratiques les plus répréhensibles.\n\n" +
      "Avec une plume audacieuse et une remarquable sensibilité littéraire, il donne à voir les fractures d'une société où l'infamie peut se parer des habits de la respectabilité.\n\n" +
      "Un roman profondément ancré dans les réalités camerounaises, préfacé par James Elong Lobe, qui invite à regarder autrement les rapports humains, à questionner les certitudes et à sonder les zones d'ombre de notre conscience collective.",
    summaryEn:
      "In a society where appearances sometimes conceal the worst of human contradictions, the border between humanity and inhumanity grows ever more blurred.\n\n" +
      "Through writing that is at once simple, poetic and incisive, Christian Mouandjo Ebongue explores the manifold social realities that shape contemporary society. His gaze plunges into the depths of human behaviour, questioning beliefs, power relations, social hypocrisies and the mechanisms of domination that take hold even in the most unexpected places.\n\n" +
      "Between social satire, critique of institutions and observation of human contradictions, the author depicts a world where religion can become a prison, where apparent grandeur conceals clandestine interests, and where discourses of virtue sit alongside the most reprehensible practices.\n\n" +
      "With a bold pen and a remarkable literary sensibility, he lays bare the fractures of a society in which infamy can dress itself in the garments of respectability.\n\n" +
      "A novel deeply rooted in Cameroonian realities, with a preface by James Elong Lobe, inviting readers to look at human relationships differently, to question certainties and to probe the shadowy areas of our collective conscience.",
  },
  {
    // Fiche au seed : LG-CAT-0115 (nouvel ouvrage). Pièce théâtrale.
    num: "LG-CAT-0115",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "Les Étrangers",
    author: "Larmahi Zamedjo",
    isbn: "9789956079506",
    isbnText: "978-9956-0-7950-6",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Théâtre (pièce théâtrale)", genreEn: "Theatre (play)", genreCode: "THEATRE",
    summaryFr:
      "L'étranger est-il toujours celui qui vient d'ailleurs ? Et si les véritables étrangers étaient parfois ceux qui, partageant notre histoire, notre terre et notre identité, contribuent pourtant à détruire leur propre société ?\n\n" +
      "À travers une réflexion profonde sur les contradictions humaines et les responsabilités collectives, Larmahi Zamedjo interroge les notions d'identité, d'appartenance, de solidarité et de trahison. L'auteur met en lumière un paradoxe troublant : les atrocités commises par des étrangers suscitent souvent une indignation collective, tandis que celles perpétrées par nos propres compatriotes semblent parfois susciter davantage d'indulgence ou de résignation.\n\n" +
      "De l'esclavage à la colonisation, de l'impérialisme aux génocides et à la ségrégation raciale, l'œuvre rappelle les blessures historiques laissées par les violences humaines. Mais au-delà de ces crimes commis à travers les siècles, elle attire l'attention sur une autre forme de prédation : celle exercée par des individus qui, bien qu'issus de leur propre peuple, participent au pillage et à la destruction de leur pays.\n\n" +
      "Avec une approche critique et une portée profondément humaniste, « Les Étrangers » questionne notre rapport à l'autre, mais surtout notre capacité à reconnaître les responsabilités qui nous incombent collectivement.\n\n" +
      "Une œuvre qui invite à dépasser les préjugés, à interroger les hypocrisies sociales et à comprendre que l'étrangeté ne se mesure pas uniquement à l'origine ou à la nationalité, mais aussi aux actes et aux valeurs de chacun.",
    summaryEn:
      "Is the stranger always the one who comes from elsewhere? And what if the true strangers were sometimes those who, sharing our history, our land and our identity, nonetheless help to destroy their own society?\n\n" +
      "Through a profound reflection on human contradictions and collective responsibilities, Larmahi Zamedjo examines the notions of identity, belonging, solidarity and betrayal. The author brings to light a troubling paradox: atrocities committed by foreigners often arouse collective outrage, while those perpetrated by our own compatriots sometimes seem to meet with greater indulgence or resignation.\n\n" +
      "From slavery to colonisation, from imperialism to genocides and racial segregation, the work recalls the historical wounds left by human violence. But beyond these crimes committed across the centuries, it draws attention to another form of predation: that carried out by individuals who, though born of their own people, take part in the plundering and destruction of their country.\n\n" +
      "With a critical approach and a deeply humanist scope, “The Strangers” questions our relationship to others, and above all our capacity to acknowledge the responsibilities that fall to us collectively.\n\n" +
      "A work that invites us to rise above prejudice, to question social hypocrisies and to understand that strangeness is not measured solely by origin or nationality, but also by each person's actions and values.",
  },
  {
    // Fiche au seed : LG-CAT-0116 (nouvel ouvrage). Récit autobiographique et
    // historique (Association Culturelle Guiziga — A.C.GUI).
    num: "LG-CAT-0116",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "Les Racines",
    author: "Djallo Minima",
    isbn: "9789956363087",
    isbnText: "978-9956-3-6308-7",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Récit autobiographique et historique", genreEn: "Autobiographical and historical narrative", genreCode: "TEMOIGNAGE",
    summaryFr:
      "L'histoire d'une communauté est souvent faite de blessures, de résistances et de prises de conscience qui, au fil du temps, deviennent les fondements de son identité collective.\n\n" +
      "À travers « Les Racines : des faits, de la prise de conscience à la création », Djallo Minima retrace l'histoire de l'Association Culturelle Guiziga (A.C.GUI), depuis ses origines jusqu'à sa création. Il revient sur les événements sociopolitiques et religieux qui ont profondément marqué la communauté Guiziga dans les premières années de l'indépendance du Cameroun, notamment dans le canton de Moutourwa, dans la région de l'Extrême-Nord.\n\n" +
      "Des actes de stigmatisation et de marginalisation vont progressivement éveiller une conscience identitaire chez les jeunes générations. Cette prise de conscience, nourrie par les souvenirs et les expériences de l'adolescence, traversera les décennies avant de trouver un prolongement concret dans les années 1980, avec la naissance d'une association communautaire déterminante dans la création de l'A.C.GUI.\n\n" +
      "Au-delà du récit historique, l'auteur livre un témoignage personnel sur son parcours scolaire, universitaire et professionnel : de ses premières années dans le Nord-Cameroun à sa formation d'ingénieur des mines en Algérie, en passant par sa carrière dans l'industrie pétrolière et la géophysique.\n\n" +
      "Entre mémoire collective, histoire identitaire et témoignage personnel, cet ouvrage constitue une contribution à la préservation du patrimoine culturel Guiziga et à la transmission de son histoire aux générations futures.",
    summaryEn:
      "The history of a community is often made of wounds, resistance and moments of awareness that, over time, become the foundations of its collective identity.\n\n" +
      "In “The Roots: facts, from awareness to creation”, Djallo Minima retraces the history of the Guiziga Cultural Association (A.C.GUI), from its origins to its founding. He revisits the socio-political and religious events that deeply marked the Guiziga community in the early years of Cameroon's independence, notably in the Moutourwa district, in the Far North region.\n\n" +
      "Acts of stigmatisation and marginalisation gradually awakened a sense of identity among the younger generations. This awareness, nourished by the memories and experiences of adolescence, would span the decades before finding a concrete extension in the 1980s, with the birth of a community association decisive in the creation of the A.C.GUI.\n\n" +
      "Beyond the historical account, the author offers a personal testimony on his school, university and professional journey: from his early years in Northern Cameroon to his training as a mining engineer in Algeria, and on to his career in the oil industry and geophysics.\n\n" +
      "Between collective memory, identity history and personal testimony, this work is a contribution to preserving the Guiziga cultural heritage and passing its history on to future generations.",
  },
  {
    // Fiche au seed : LG-CAT-0117 (nouvel ouvrage). Recueil de textes —
    // « Bibliothèque interdite ».
    num: "LG-CAT-0117",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "Le Glas",
    author: "Constance Koah",
    isbn: "9789956079384",
    isbnText: "978-9956-0-7938-4",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Recueil de textes — littérature psychologique", genreEn: "Collection of texts — psychological literature", genreCode: "NOUVELLE",
    summaryFr:
      "Nos comportements les plus inexplicables prennent souvent racine dans les silences les plus profonds. Derrière les apparences, les sourires et les masques sociaux se dissimulent parfois des blessures que l'on préfère taire.\n\n" +
      "Dans ce recueil de textes à la fois incisif et troublant, Constance Koah explore les zones d'ombre de l'âme humaine. Avec une ironie mordante, une lucidité désarmante et une plume sans concession, elle met à nu ces fêlures invisibles qui façonnent nos comportements et nous poussent parfois à jouer la comédie de la dureté.\n\n" +
      "Entre observation psychologique, regard critique sur la société et exploration des contradictions humaines, l'autrice interroge les mécanismes intimes qui gouvernent nos attitudes. Elle dévoile ce qui se cache derrière le cynisme, les faux-semblants et les postures que nous adoptons pour dissimuler nos fragilités.\n\n" +
      "Refusant les illusions réconfortantes, sa plume nous entraîne dans une exploration profonde et parfois dérangeante de notre humanité.\n\n" +
      "Un recueil audacieux, politiquement incorrect et profondément humain, destiné à ceux qui osent regarder la vérité en face et questionner ce qui se cache derrière les apparences.",
    summaryEn:
      "Our most inexplicable behaviours often take root in the deepest silences. Behind appearances, smiles and social masks sometimes lie wounds we would rather keep quiet.\n\n" +
      "In this collection of texts, both incisive and unsettling, Constance Koah explores the shadowy areas of the human soul. With biting irony, disarming lucidity and an uncompromising pen, she lays bare the invisible cracks that shape our behaviour and sometimes push us to play the comedy of hardness.\n\n" +
      "Between psychological observation, a critical look at society and an exploration of human contradictions, the author examines the intimate mechanisms that govern our attitudes. She reveals what hides behind cynicism, pretence and the postures we adopt to conceal our frailties.\n\n" +
      "Refusing comforting illusions, her pen draws us into a deep and at times disturbing exploration of our humanity.\n\n" +
      "A bold, politically incorrect and profoundly human collection, intended for those who dare to look the truth in the face and question what lies behind appearances.",
  },
  {
    // Fiche au seed : LG-CAT-0078 (déjà au fonds — « L'œil du Loup, tome 1 »).
    num: "LG-CAT-0078",
    title: "L'Œil du loup ? — Tome I : L'âme perdue",
    author: "Simon Ahieton",
    isbn: "9789956362912",
    isbnText: "978-9956-3-6291-2",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman / Chronique carcérale", genreEn: "Novel / Prison chronicle", genreCode: "ROMAN",
    summaryFr:
      "À dix-neuf ans, Nkem Grégoire, fils du chef d'un village, voit son existence basculer lorsqu'il se retrouve incarcéré à la prison de Dschang. Accusé de faits particulièrement graves, il attend son jugement dans un univers où règnent la violence, les rivalités, les manipulations et la loi du plus fort.\n\n" +
      "Alors que son procès approche, ses codétenus mettent tout en œuvre pour compromettre sa comparution. Entre espoir de libération, accusations qu'il conteste et abandon progressif de ses proches, Nkem découvre une réalité carcérale où la justice, la vérité et la dignité humaine semblent constamment mises à l'épreuve.\n\n" +
      "Déchu de son statut de fils de notable et confronté à la brutalité du milieu pénitentiaire, il découvre une société parallèle, peuplée d'hommes aux parcours singuliers, où la survie devient une nécessité quotidienne. Dans cet univers de souffrance et de désillusion, certaines rencontres lui permettent néanmoins d'entrevoir une lueur d'espoir.\n\n" +
      "À travers le destin de Nkem, l'auteur explore les contradictions de la nature humaine, les mécanismes de l'exclusion, les dérives du système judiciaire et les réalités souvent méconnues du monde carcéral. Il interroge également les rapports familiaux, les croyances, la responsabilité individuelle et la capacité de l'homme à se reconstruire après sa chute.\n\n" +
      "Entre injustice présumée, désillusion, solidarité inattendue et quête de rédemption, « L'Œil du loup ? — Tome I : L'âme perdue » plonge le lecteur dans les profondeurs d'un univers où la liberté devient le plus précieux des espoirs.\n\n" +
      "Un récit intense et profondément humain qui invite à regarder derrière les barreaux, là où se révèlent parfois les vérités les plus troublantes sur l'homme et la société.",
    summaryEn:
      "At nineteen, Nkem Grégoire, the son of a village chief, sees his life collapse when he is incarcerated at Dschang prison. Accused of especially serious acts, he awaits judgment in a world ruled by violence, rivalry, manipulation and the law of the strongest.\n\n" +
      "As his trial approaches, his fellow inmates do everything they can to jeopardise his court appearance. Between hope of release, accusations he disputes and the gradual desertion of his loved ones, Nkem discovers a prison reality where justice, truth and human dignity are constantly put to the test.\n\n" +
      "Stripped of his status as the son of a notable and confronted with the brutality of the penitentiary world, he discovers a parallel society, peopled with men of singular paths, where survival becomes a daily necessity. In this world of suffering and disillusionment, certain encounters nonetheless allow him to glimpse a flicker of hope.\n\n" +
      "Through Nkem's fate, the author explores the contradictions of human nature, the mechanisms of exclusion, the failings of the judicial system and the often unknown realities of the prison world. He also questions family bonds, beliefs, individual responsibility and the human capacity to rebuild after a fall.\n\n" +
      "Between presumed injustice, disillusionment, unexpected solidarity and a quest for redemption, “The Eye of the Wolf? — Book I: The Lost Soul” plunges the reader into the depths of a world where freedom becomes the most precious of hopes.\n\n" +
      "An intense and profoundly human narrative that invites us to look behind the bars, where the most troubling truths about humankind and society are sometimes revealed.",
  },
  {
    // Fiche au seed : LG-CAT-0079 (déjà au fonds — « L'œil du Loup, tome II »).
    num: "LG-CAT-0079",
    title: "L'Œil du loup ? — Tome II : L'espoir",
    author: "Simon Ahieton",
    isbn: "9789956362929",
    isbnText: "978-9956-3-6292-9",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman / Chronique carcérale", genreEn: "Novel / Prison chronicle", genreCode: "ROMAN",
    summaryFr:
      "Au cœur de l'univers carcéral, là où la violence, l'abandon et le désespoir semblent dicter leur loi, l'espoir demeure parfois la dernière force capable de maintenir un homme debout.\n\n" +
      "Après six mois d'incarcération à la prison de Dschang, Nkem Grégoire, jeune homme de dix-neuf ans, continue de faire face aux épreuves d'un monde où les manipulations, les rivalités et les injustices menacent constamment son avenir. Alors que son procès approche, ses codétenus multiplient les manœuvres pour compromettre sa comparution et anéantir ses dernières chances de retrouver la liberté.\n\n" +
      "Confronté à l'abandon de sa famille, à la perte de son statut social et à la brutalité de la vie carcérale, Nkem découvre progressivement les véritables visages de ceux qui l'entourent. Dans cet univers où se côtoient violence, cupidité, solidarité et humanité, certaines rencontres deviennent des raisons de croire encore en la vie.\n\n" +
      "Entre la menace d'une condamnation irréversible et les possibilités d'une rédemption, son parcours prend une nouvelle dimension. Des hommes et des femmes, animés par des convictions et des valeurs différentes, lui apportent des signes d'espoir dans une existence qui semblait définitivement condamnée.\n\n" +
      "À travers cette chronique du monde pénitentiaire, Simon Ahieton explore les profondeurs de l'âme humaine, les contradictions de la société, les défaillances de la justice et la place de la foi dans les situations les plus désespérées.\n\n" +
      "Entre souffrance, résilience et quête de liberté, « L'Œil du loup ? — Tome II : L'espoir » poursuit le récit d'une existence bouleversée par l'incarcération et interroge la capacité de l'homme à préserver son humanité, même dans les circonstances les plus extrêmes. Un récit poignant qui rappelle que, même derrière les barreaux, l'espoir peut devenir une force de survie.",
    summaryEn:
      "At the heart of the prison world, where violence, abandonment and despair seem to lay down the law, hope sometimes remains the last force capable of keeping a person on their feet.\n\n" +
      "After six months of incarceration at Dschang prison, Nkem Grégoire, a young man of nineteen, continues to face the trials of a world where manipulation, rivalry and injustice constantly threaten his future. As his trial approaches, his fellow inmates multiply their schemes to jeopardise his court appearance and destroy his last chances of regaining his freedom.\n\n" +
      "Confronted with his family's desertion, the loss of his social status and the brutality of prison life, Nkem gradually discovers the true faces of those around him. In this world where violence, greed, solidarity and humanity rub shoulders, certain encounters become reasons to believe in life once more.\n\n" +
      "Between the threat of an irreversible sentence and the possibilities of redemption, his journey takes on a new dimension. Men and women, driven by different convictions and values, bring him signs of hope in an existence that seemed definitively condemned.\n\n" +
      "Through this chronicle of the penitentiary world, Simon Ahieton explores the depths of the human soul, the contradictions of society, the failings of justice and the place of faith in the most desperate situations.\n\n" +
      "Between suffering, resilience and the quest for freedom, “The Eye of the Wolf? — Book II: Hope” continues the story of a life upended by incarceration and questions the human capacity to preserve one's humanity, even in the most extreme circumstances. A poignant narrative, reminding us that even behind bars, hope can become a force for survival.",
  },
  // ───────────────────────────────────────────────────────────────────────────
  // Lot opérateur du 08/12/2026 (docx « COUVERTURES & RESUMES 02 ») : 5 ouvrages
  // transmis avec 1re de couverture et résumé officiels. « Le Roi Mbella » figurait
  // déjà au fonds (LG-CAT-0080) ; les 4 autres sont de nouveaux ouvrages
  // (LG-CAT-0118 à 0121, ajoutés au catalogue général du seed).
  // ───────────────────────────────────────────────────────────────────────────
  {
    // Fiche au seed : LG-CAT-0080 (déjà au fonds). Titre complété.
    num: "LG-CAT-0080",
    title: "Le Roi Mbella ou la déchéance d'un tyran",
    author: "Samuel Eddy Mbog",
    isbn: "9789956077977",
    isbnText: "978-9956-0-7797-7",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    summaryFr:
      "Pour atteindre gloire et considération dans la vie, M. Mbella, polygame et père d'une multitude d'enfants, était prêt à tout — quitte à sacrifier les vies et les destinées de ses nombreux enfants à l'autel des Assombos, une puissante confrérie secrète dont il était un membre influent.\n\n" +
      "Cependant, devenus adultes sans succès réels dans la vie courante mais toujours entretenus par leur père, les enfants commencent à s'interroger sur les causes de leurs échecs respectifs. Après des révélations accablantes, ils décident alors de se battre corps et âme pour conquérir leur liberté.\n\n" +
      "« Le Roi Mbella » est une fiction passionnante de réalisme qui nous plonge dans la société africaine actuelle et profonde, où la richesse de certains hommes est acquise non à la sueur du front, mais au prix de sacrifices et de rituels coupables, faits au détriment de leurs proches, condamnés à mourir ou à errer dans le désert ardent de la souffrance.",
    summaryEn:
      "To reach glory and standing in life, Mr Mbella — a polygamist and father of a multitude of children — was ready for anything, even to sacrifice the lives and destinies of his many children on the altar of the Assombos, a powerful secret brotherhood of which he was an influential member.\n\n" +
      "Yet, having grown into adults with no real success in everyday life while still kept by their father, the children begin to question the causes of their respective failures. After damning revelations, they resolve to fight body and soul to win their freedom.\n\n" +
      "“King Mbella” is a gripping work of realism that plunges us into today's deep African society, where the wealth of some men is acquired not by the sweat of their brow, but at the price of sacrifices and guilty rituals carried out at the expense of their own kin — condemned to die or to wander in the burning desert of suffering.",
  },
  {
    // Fiche au seed : LG-CAT-0118 (nouvel ouvrage).
    num: "LG-CAT-0118",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "L'Autre Maison, l'épreuve silencieuse",
    author: "Hermine Dougwa Ngouoko",
    isbn: "9789956079681",
    isbnText: "978-9956-0-7968-1",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    summaryFr:
      "C'est l'histoire d'une jeune fille qui grandissait heureuse au sein d'une famille aimante, entourée de tendresse et de protection. Mais, après son échec au concours d'entrée en première année du secondaire, son père décide de l'envoyer poursuivre ses études dans une autre ville, où elle devra vivre chez une famille amie.\n\n" +
      "Commence alors pour elle une longue période de huit années, marquée par ce qu'elle décrira plus tard comme une succession d'injustices. Entre humiliations, mépris, insultes, violences et abus, la jeune fille traverse des épreuves douloureuses qui marqueront profondément son âme.\n\n" +
      "Pourtant, au milieu de cette obscurité, une rencontre inattendue vient éclairer son chemin : l'amour. Un amour qui se révèle peu à peu comme une force libératrice, capable de lui redonner espoir et de l'aider à se relever.",
    summaryEn:
      "This is the story of a young girl who grew up happy within a loving family, surrounded by tenderness and protection. But after failing the entrance examination to the first year of secondary school, her father decides to send her to continue her studies in another town, where she must live with a family friend.\n\n" +
      "There begins for her a long period of eight years, marked by what she will later describe as a succession of injustices. Between humiliation, contempt, insults, violence and abuse, the young girl endures painful ordeals that deeply scar her soul.\n\n" +
      "And yet, in the midst of this darkness, an unexpected encounter comes to light her path: love. A love that gradually reveals itself as a liberating force, able to restore her hope and help her rise again.",
  },
  {
    // Fiche au seed : LG-CAT-0119 (nouvel ouvrage). Préface du Pr Hubert Mono
    // Ndjana, postface du Pr Bertrand Begoumenie.
    num: "LG-CAT-0119",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    matchNums: ["MS-2026-0145"], // référence exacte du manuscrit de production signalé par l'opérateur
    title: "Les Mains dans le Cambouis",
    author: "Jean-Marie Mollo Olinga",
    isbn: "9789956078486",
    isbnText: "978-9956-0-7848-6",
    collectionFr: "Source", collectionEn: "Source",
    genreFr: "Essai", genreEn: "Essay", genreCode: "ESSAI",
    summaryFr:
      "« Le peuple raconte la République… » Voici un pays qui exporte des bandits pompeusement baptisés « feymen » ; voici un pays connu et reconnu pour exporter des prostituées ; voici un pays qui se distingue par une corruption tous azimuts.\n\n" +
      "Voici un pays où des gens formés à grands frais par l'État deviennent, une fois une parcelle de responsabilité confiée, des prédateurs de la fortune publique ou des cimetières de dossiers de leurs compatriotes ; voici un pays où le mot « mérite » est sorti du langage au profit du « gombo » ; voici un pays où le laxisme, le népotisme et le favoritisme ont fait leur lit.\n\n" +
      "Voici un pays où l'incivisme et l'anomie ont atteint leur paroxysme ; où des gens font ce qu'ils veulent, où ils veulent, quand ils veulent, comme ils veulent ; où l'argent est devenu roi ; où les décisions ne sont jamais prises que lorsque le degré de pourrissement d'une situation devient dangereux pour le pouvoir en place…\n\n" +
      "Un essai sans concession — préfacé par le Pr Hubert Mono Ndjana et postfacé par le Pr Bertrand Begoumenie — où le peuple raconte sa République.",
    summaryEn:
      "“The people tell the story of the Republic…” Here is a country that exports crooks pompously dubbed “feymen”; here is a country known and recognised for exporting prostitutes; here is a country marked by corruption on every front.\n\n" +
      "Here is a country where people trained at great expense by the State become, once entrusted with a sliver of responsibility, predators of public wealth or graveyards for their compatriots' files; here is a country where the word “merit” has left the language in favour of “gombo”; here is a country where laxity, nepotism and favouritism have made their bed.\n\n" +
      "Here is a country where incivility and anomie have reached their peak; where people do what they want, where they want, when they want, how they want; where money has become king; where decisions are never taken until the degree of rot in a situation becomes dangerous for those in power…\n\n" +
      "An uncompromising essay — with a preface by Prof. Hubert Mono Ndjana and an afterword by Prof. Bertrand Begoumenie — in which the people tell the story of their Republic.",
  },
  {
    // Fiche au seed : LG-CAT-0120 (nouvel ouvrage). Recueil de proverbes Eton.
    num: "LG-CAT-0120",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "Minkana mi Iton",
    author: "Commandant Mvondo Charles",
    isbn: "9789956078325",
    isbnText: "978-9956-0-7832-5",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    summaryFr:
      "« Minkana mi Iton — Recueil de proverbes Eton ». Cet ouvrage entend édifier les jeunes générations à leur source, en les invitant à ne pas courir, pieds et mains liés, vers cet inconnu qu'est le modernisme — au risque de perdre leur identité originelle pour adopter des pratiques venues d'ailleurs.\n\n" +
      "À travers la sagesse des proverbes Eton, l'auteur transmet un héritage culturel et invite au respect des racines. Cet essai n'est que le début d'une saga qu'il tient à faire pérenniser.",
    summaryEn:
      "“Minkana mi Iton — A Collection of Eton Proverbs.” This work seeks to edify the younger generations about their roots, urging them not to rush, bound hand and foot, toward the unknown that is modernism — at the risk of losing their original identity by adopting practices from elsewhere.\n\n" +
      "Through the wisdom of Eton proverbs, the author passes on a cultural heritage and calls for respect of one's roots. This essay is but the beginning of a saga he intends to carry on for generations.",
  },
  {
    // Fiche au seed : LG-CAT-0121 (nouvel ouvrage). Lycée de Meki-Mebodo.
    num: "LG-CAT-0121",
    createIfMissing: true,
    matchTitle: true, // retrouve la fiche existante du fonds (réf. MS-… / ISBN provisoire) par le titre
    title: "L'Élève fatal",
    author: "Rosario Nga",
    isbn: "9789956078516",
    isbnText: "978-9956-0-7851-6",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Roman", genreEn: "Novel", genreCode: "ROMAN",
    summaryFr:
      "Des vies entremêlées, des passions incandescentes et des tragédies poignantes : « L'Élève fatal » est bien plus qu'un simple roman. C'est un miroir tendu vers une société en crise, une fresque bouleversante de destins croisés.\n\n" +
      "Au cœur du récit, Awùa, un élève au parcours atypique, émerge d'une enfance laborieuse. Son père mourut, criblé de balles en plein lycée, alors qu'il était encore dans les entrailles de sa génitrice, Temga Judith. Acculée, cette mère célibataire se résout à s'unir à un vieil homme polygame, espérant y trouver refuge ; mais ce mariage plonge la famille dans un quotidien d'humiliations et de violences.\n\n" +
      "Témoin de cette vie brisée, Awùa grandit dans l'amertume. Quand sa mère rompt enfin les chaînes de cette union toxique, elle s'exile avec ses enfants vers Ongola, en quête d'un avenir meilleur, et leur offre, grâce à son petit commerce, ce qu'il y a de meilleur : l'éducation.\n\n" +
      "Mais dans l'effervescence urbaine, les tentations sont nombreuses. Très vite, Awùa est happé par les mirages de la ville — mauvaises fréquentations, jeux d'argent, convoitise, drogues — jusqu'au drame ultime : il ôte la vie à son surveillant général, sans savoir qu'il s'agissait de son propre oncle. Victime ou coupable ?",
    summaryEn:
      "Intertwined lives, blazing passions and poignant tragedies: “The Fatal Student” is far more than a simple novel. It is a mirror held up to a society in crisis, a deeply moving fresco of crossed destinies.\n\n" +
      "At the heart of the story is Awùa, a student with an atypical path, emerging from a hard childhood. His father was shot dead inside his high school while Awùa was still in the womb of his mother, Temga Judith. Cornered, this single mother resolves to marry an old polygamist, hoping to find refuge; but the marriage plunges the family into a daily life of humiliation and violence.\n\n" +
      "A witness to this broken life, Awùa grows up in bitterness. When his mother finally breaks free of this toxic union, she goes into exile with her children to Ongola in search of a better future, and — thanks to her small business — gives them the very best: an education.\n\n" +
      "But amid the bustle of the city, temptations abound. Awùa is soon caught by the city's illusions — bad company, gambling, greed, drugs — until the ultimate tragedy: he takes the life of his senior supervisor, without knowing it was his own uncle. Victim or culprit?",
  },
  // ─── Lot opérateur du 14/12/2026 (docx « COUVERTURES & RESUMES 02 » — 2e envoi) ───
  {
    // Ouvrage dramatique (pièce). ATTENTION : une fiche de production « ARRH-GENS »
    // (sans « E », saisie à la main, sans légende) peut déjà exister au catalogue —
    // doublon à fusionner le cas échéant (titre officiel du docx : « ARRHE-GENS »).
    num: "LG-CAT-0122",
    createIfMissing: true,
    matchTitle: true,
    title: "ARRHE-GENS",
    author: "Alain Ndouck",
    isbn: "9789956078554",
    isbnText: "978-9956-0-7855-4",
    collectionFr: "Canari", collectionEn: "Canari",
    genreFr: "Ouvrage de sensibilisation sociale", genreEn: "Social Awareness Book", genreCode: "SENSIBILISATION",
    summaryFr:
      "L'ouvrage dramatique « Arrhe-gens » relève d'observations sociales et civilisationnelles, et traite du lien servile de l'humanité avec l'argent et les possessions matérielles. L'argent et son culte ont perverti les rapports sociaux, déshumanisé de moult manières l'Homme, asservi et avili l'Homme. L'argent n'est plus un simple moyen, c'est l'ultime fin qui finit par dépraver et annihiler ce qui reste de notre humanité.\n\n" +
      "Il s'en prend aux valeurs fondamentales et morales de la civilisation humaine sous le regard approbateur de presque tous ; il devient l'ultime « valeur » et critère de valorisation : comment en est-on arrivés à un tel point critique avec autant d'indifférence, de résignation et d'approbation ? L'humanité et ses valeurs intrinsèques se meurent, car l'argent et son culte n'arrêtent pas de gagner en épaisseur. Les hommes se permettent désormais les pires abominations pour de l'argent. L'homme ne vit peut-être plus vraiment : il vit pour l'argent — ou plutôt, l'argent vit pour lui. L'humanité s'efface et l'argent occupe tout l'espace.\n\n" +
      "Doit-on continuer sur cette même trajectoire civilisationnelle, celle du culte de l'argent et des possessions matérielles, du capitalisme outrancier ? Une autre civilisation humaine est-elle possible ? Pourrait-on déloger le roi Argent de son trône, dépouiller le dieu Mammon de son culte ? Pour ce qui est de la société camerounaise, elle est chaque jour de plus en plus détruite par le culte de l'argent.",
    summaryEn:
      "The dramatic work « Arrhe-gens » stems from social and civilisational observations, and examines humanity's servile bond with money and material possessions. Money and its cult have perverted social relations, dehumanised humankind in countless ways, enslaved and debased it. Money is no longer a mere means: it has become the ultimate end that ends up depraving and annihilating whatever remains of our humanity.\n\n" +
      "It attacks the fundamental and moral values of human civilisation under the approving gaze of almost everyone; it becomes the ultimate « value » and measure of worth: how did we reach such a critical point with so much indifference, resignation and approval? Humanity and its intrinsic values are dying, for money and its cult never stop gaining ground. People now allow themselves the worst abominations for money. Man perhaps no longer truly lives: he lives for money — or rather, money lives for him. Humanity fades and money fills every space.\n\n" +
      "Should we continue along this same civilisational path — that of the cult of money and material possessions, of unbridled capitalism? Is another human civilisation possible? Could we drive King Money from his throne, strip the god Mammon of his cult? As for Cameroonian society, it is destroyed a little more each day by the cult of money.",
  },
  {
    // Manuel scolaire DÉJÀ au catalogue (réf. MS-CAT-0002, « LATINISTAS 4ème-3ème ») :
    // on y attache la légende FR/EN (numéro + ISBN) et on corrige le titre officiel.
    num: "MS-CAT-0002",
    matchIsbns: ["9789956362752"],
    matchTitle: true,
    title: "Latinitas — Le latin au sous-cycle d'orientation (4e & 3e)",
    author: "Clovis Élisée Ottou Fouda (coord.)",
    isbn: "9789956362752",
    isbnText: "978-9956-36-275-2",
    collectionFr: "Les héritiers", collectionEn: "Les héritiers",
    genreFr: "Livre scolaire", genreEn: "Textbook", genreCode: "MANUEL",
    priceFcfa: 5000,
    summaryFr:
      "Un outil didactique conforme aux exigences de son temps : la pédagogie de l'intégration. La vision institutionnelle de l'école camerounaise est clairement orientée vers les chemins des savoirs et des compétences ; le choix stratégique de l'Approche Par les Compétences (A.P.C.) en est l'illustration parfaite. « Latinitas » 4ème et 3ème, fruit d'une longue parturition, est adapté à la perspective nouvelle de l'enseignement du latin et aux défis sociaux de l'environnement africain, et camerounais en particulier. Destiné aux apprenants comme aux enseignants, il se veut un support de mise en œuvre des programmes d'études en vigueur.\n\n" +
      "Former des citoyens ouverts au monde et enracinés dans leur culture est rendu possible par la configuration modulaire des programmes : de la vie familiale et socioculturelle à la citoyenneté et la vie économique, en passant par l'environnement, la santé et le bien-être ou les médias et la communication, les jeunes latinisants établissent des ponts historiques entre la Rome antique et leurs milieux de vie. Réparties en chapitres dans chacun des quatre (04) modules, les ressources sont de deux ordres : morphosyntaxique (catégories de mots, déclinaisons, conjugaison, syntaxe, lexicologie) et historico-culturel (récits épiques, héroïques et mythologiques reliés à l'éthos africain).\n\n" +
      "Avec la pédagogie de l'intégration, l'évaluation épouse de nouveaux horizons : les apprenants sont évalués sur leur maîtrise des ressources morphosyntaxiques et sur leur capacité à analyser, traduire et expliquer des extraits de textes latins d'auteurs recommandés. Des activités d'intégration consolident les acquis et familiarisent les élèves aux exigences de l'évaluation ; les index (lexicologique, civilisationnel, rhétorique) et des sujets types examens complètent l'ouvrage. L'enseignant, facilitateur et accompagnateur, y trouve de quoi rendre ses élèves autonomes et porteurs de compétences multidimensionnelles.",
    summaryEn:
      "A teaching tool in keeping with the demands of its time: the pedagogy of integration. The institutional vision of Cameroonian schooling is clearly oriented towards knowledge and skills, and the strategic choice of the Competency-Based Approach (C.B.A.) is its perfect illustration. « Latinitas » for Forms 4 and 3, the fruit of long labour, is adapted to the new perspective of Latin teaching and to the social challenges of the African — and especially Cameroonian — environment. Intended for learners and teachers alike, it serves as a tool for implementing the official syllabuses in force.\n\n" +
      "Shaping citizens open to the world yet rooted in their culture is made possible by the modular design of the programmes: from family and sociocultural life to citizenship and economic life, through the environment, health and well-being or the media and communication, young Latinists build historical bridges between ancient Rome and their own surroundings. Spread across chapters within each of the four (04) modules, the resources are of two kinds: morphosyntactic (word classes, declensions, conjugation, syntax, lexicology) and historico-cultural (epic, heroic and mythological narratives connected to the African ethos).\n\n" +
      "With the pedagogy of integration, assessment too opens onto new horizons: learners are assessed on their command of morphosyntactic resources and on their ability to analyse, translate and explain excerpts from recommended Latin authors. Integration activities consolidate what has been learned and familiarise students with the demands of assessment; indexes (lexical, civilisational, rhetorical) and sample examination topics round out the book. The teacher — facilitator and guide — finds here the means to make students autonomous and equipped with multidimensional skills.",
  },
  {
    // Manuel scolaire DÉJÀ au catalogue (réf. MS-CAT-0001, « LATINISTAS 6ème-5ème ») :
    // on y attache la légende FR/EN (numéro + ISBN) et on corrige le titre officiel.
    num: "MS-CAT-0001",
    matchIsbns: ["9789956362769"],
    matchTitle: true,
    title: "Latinitas — Le latin au sous-cycle d'observation (5e & 6e)",
    author: "Clovis Élisée Ottou Fouda (coord.)",
    isbn: "9789956362769",
    isbnText: "978-9956-36-276-9",
    collectionFr: "Les héritiers", collectionEn: "Les héritiers",
    genreFr: "Livre scolaire", genreEn: "Textbook", genreCode: "MANUEL",
    priceFcfa: 5000,
    summaryFr:
      "Un outil didactique conforme aux exigences de son temps : la pédagogie de l'intégration. La vision institutionnelle de l'école camerounaise est clairement orientée vers les chemins des savoirs et des compétences ; le choix de l'Approche Par les Compétences (A.P.C.) en est l'illustration parfaite. « Latinitas : Le latin au sous-cycle d'observation » (6ème et 5ème), fruit d'une longue parturition, est adapté à la perspective nouvelle de l'enseignement du latin et aux défis sociaux de l'environnement africain, et camerounais en particulier. Ce manuel se veut un support de mise en œuvre des programmes d'études en vigueur.\n\n" +
      "La configuration modulaire permet de contextualiser les apprentissages : des fondamentaux du latin (morphologie, syntaxe, vocabulaire) et d'une méthodologie méticuleuse de la traduction, en passant par l'histoire et la culture antiques, les jeunes latinisants établissent des ponts historiques entre la Rome antique et leurs milieux de vie. Réparties en chapitres dans chacun des deux (02) modules, les ressources sont de deux ordres : morphosyntaxique (catégories de mots, déclinaisons, conjugaison, syntaxe, lexicologie) et historico-culturel (récits épiques, héroïques et mythologiques reliés, dans une perspective interculturelle, à l'éthos africain et camerounais).\n\n" +
      "Avec la pédagogie de l'intégration, l'évaluation épouse de nouveaux horizons : en 6ème et en 5ème, les apprenants sont évalués sur leur maîtrise des ressources morphosyntaxiques et, au terme du module un (01), sur l'analyse, la traduction et de brefs extraits de textes. Des activités d'intégration consolident les acquis et préparent aux exigences de l'évaluation. L'enseignant, facilitateur et accompagnateur, y trouve de quoi rendre ses élèves autonomes et porteurs de compétences multidimensionnelles pour une meilleure insertion socio-professionnelle.",
    summaryEn:
      "A teaching tool in keeping with the demands of its time: the pedagogy of integration. The institutional vision of Cameroonian schooling is clearly oriented towards knowledge and skills, and the choice of the Competency-Based Approach (C.B.A.) is its perfect illustration. « Latinitas: Latin for the observation sub-cycle » (Forms 6 and 5), the fruit of long labour, is adapted to the new perspective of Latin teaching and to the social challenges of the African — and especially Cameroonian — environment. The book serves as a tool for implementing the official syllabuses in force.\n\n" +
      "Its modular design makes it possible to contextualise learning: from the fundamentals of Latin (morphology, syntax, vocabulary) and a meticulous methodology of translation, through ancient history and culture, young Latinists build historical bridges between ancient Rome and their own surroundings. Spread across chapters within each of the two (02) modules, the resources are of two kinds: morphosyntactic (word classes, declensions, conjugation, syntax, lexicology) and historico-cultural (epic, heroic and mythological narratives connected, from an intercultural standpoint, to the African and Cameroonian ethos).\n\n" +
      "With the pedagogy of integration, assessment too opens onto new horizons: in Forms 6 and 5, learners are assessed on their command of morphosyntactic resources and, at the end of module one (01), on analysis, translation and short text excerpts. Integration activities consolidate what has been learned and prepare students for the demands of assessment. The teacher — facilitator and guide — finds here the means to make students autonomous and equipped with multidimensional skills for better socio-professional integration.",
  },
  {
    // Essai DÉJÀ au catalogue (réf. LG-CAT-0005) : on y attache la légende FR/EN
    // (numéro + ISBN) et on complète le titre officiel (ajout « 2018 », « dans la CEMAC »).
    num: "LG-CAT-0005",
    matchIsbns: ["9789956996391"],
    matchTitle: true,
    title: "Comprendre le Règlement n° 02/18/CEMAC/UMAC/CM du 21 décembre 2018 — réglementation des changes dans la CEMAC",
    author: "Batuo John Ndah",
    isbn: "9789956996391",
    isbnText: "978-9956-9963-9-1",
    collectionFr: "Source", collectionEn: "Source",
    genreFr: "Essai", genreEn: "Essay", genreCode: "ESSAI",
    summaryFr:
      "Depuis l'adoption du Règlement n° 02/18/CEMAC/UMAC/CM portant réglementation des changes dans la CEMAC, les débats ne cessent pas au sujet de son applicabilité et des véritables objectifs poursuivis par la Banque Centrale. Les changements méthodologiques et conceptuels, les nouvelles attributions de la Banque Centrale, les ajustements que les agents économiques — au premier rang desquels les établissements de crédit et les entreprises — ont été obligés de faire : toutes ces raisons, et bien d'autres, ont convaincu l'auteur de la nécessité d'écrire un ouvrage permettant de comprendre la philosophie de la politique de change de la CEMAC, le contexte, l'objectif et l'esprit du nouveau Règlement.\n\n" +
      "Les commentaires des articles permettent au lecteur de quitter la théorie pour la pratique sans véritable transition. Cet ouvrage est un véritable livre de chevet pour l'ensemble des agents économiques, qu'ils soient entreprises, banques, importateurs, exportateurs, travailleurs ou simples consommateurs.",
    summaryEn:
      "Since the adoption of Regulation No. 02/18/CEMAC/UMAC/CM governing foreign-exchange operations within CEMAC, debate has never ceased over its applicability and the true objectives pursued by the Central Bank. The methodological and conceptual changes, the Central Bank's new powers, the adjustments that economic actors — first and foremost credit institutions and businesses — have been obliged to make: all these reasons, and many more, convinced the author of the need to write a book that makes it possible to understand the philosophy of CEMAC's exchange policy, as well as the context, aim and spirit of the new Regulation.\n\n" +
      "The article-by-article commentary lets the reader move from theory to practice with no real transition. This book is a true bedside companion for all economic actors — businesses, banks, importers, exporters, workers or ordinary consumers alike.",
  },
  {
    // Manuel scolaire DÉJÀ au catalogue (réf. MS-CAT-0009, « LATINISTAS 2nde-1ère-Tle ») :
    // on y attache la légende FR/EN (numéro + ISBN) et on corrige le titre officiel.
    num: "MS-CAT-0009",
    matchIsbns: ["9789956362745"],
    matchTitle: true,
    title: "Latinitas — Le latin au second cycle (2nde, 1re, Tle)",
    author: "Clovis Élisée Ottou Fouda (coord.)",
    isbn: "9789956362745",
    isbnText: "978-9956-36-274-5",
    collectionFr: "Les héritiers", collectionEn: "Les héritiers",
    genreFr: "Livre scolaire", genreEn: "Textbook", genreCode: "MANUEL",
    priceFcfa: 5000,
    summaryFr:
      "Le projet de ce manuel vient, sans grande prétention, combler un vide : l'absence criarde d'un ouvrage accompagnant l'élève du second cycle de l'enseignement secondaire dans son apprentissage du latin, sous l'égide de l'Approche Par les Compétences (A.P.C.). Sa conception puise dans les nouveaux programmes officiels d'études du latin définis par l'autorité pédagogique ministérielle. Quatre modules essentiels organisent l'enseignement-apprentissage, de la Seconde à la Terminale : Vie sociale et économique ; Citoyenneté, vie politique et interculturalité ; Environnement, santé et bien-être ; Médias et communication.\n\n" +
      "Ces modules donnent à l'apprenant l'occasion de lire des textes authentiques d'auteurs latins et des textes retouchés pour les besoins de l'apprentissage. Deux soucis ont prévalu : d'une part l'accès aux grandes thématiques de la riche culture latine (la Rome antique et la famille romaine, l'organisation sociale et politique, l'histoire, la cosmogonie, la philosophie, certains genres littéraires) ; d'autre part l'enrichissement du vocabulaire et du lexique français nourris par le latin, et l'approfondissement des savoirs linguistiques. Chaque chapitre revisite la morphologie du mot variable et invariable, celle du verbe, ainsi que la syntaxe des phrases simple et complexe.\n\n" +
      "Un texte liminaire, choisi comme corpus selon un double critère thématique et notionnel, ouvre chaque chapitre et organise un double apprentissage : manipulation des éléments linguistiques et découverte des données culturelles, civilisationnelles et historico-philosophiques. La lecture et la traduction rendent l'apprenant apte à s'approprier les valeurs des textes, au-delà de la traduction et des exercices d'explication, de commentaire ou d'interprétation. Des activités d'intégration consolident les acquis ; au moins un texte en annexe offre à l'enseignant une seconde source d'exploitation et la liberté d'évoluer en autonomie. Que ce bout de savoir participe à la résurgence des Lettres classiques et leur redonne la vitalité nécessaire.",
    summaryEn:
      "This textbook sets out, without pretension, to fill a gap: the glaring absence of a work to accompany upper-secondary students in their study of Latin under the Competency-Based Approach (C.B.A.). Its design draws on the new official Latin syllabuses defined by the ministerial pedagogical authority. Four essential modules structure teaching and learning from Form 5 to the final year: Social and economic life; Citizenship, political life and interculturality; Environment, health and well-being; Media and communication.\n\n" +
      "These modules give learners the chance to read authentic texts by Latin authors as well as texts adapted for learning purposes. Two concerns prevailed: on the one hand, access to the great themes of rich Latin culture (ancient Rome and the Roman family, social and political organisation, history, cosmogony, philosophy, certain literary genres); on the other, the enrichment of French vocabulary nourished by Latin, and the deepening of linguistic knowledge. Each chapter revisits the morphology of variable and invariable words, that of the verb, and the syntax of simple and complex sentences.\n\n" +
      "An opening text, chosen as a corpus according to a twofold thematic and notional criterion, begins each chapter and organises a twofold apprenticeship: handling linguistic elements and discovering cultural, civilisational and historico-philosophical material. Reading and translation make the learner able to take ownership of the texts' values, beyond translation and exercises of explanation, commentary or interpretation. Integration activities consolidate what has been learned; at least one appended text gives the teacher a second resource and the freedom to work autonomously. May this piece of knowledge contribute to the revival of Classical Letters and restore their necessary vitality.",
  },
];

// Domaines nécessaires aux légendes (ajoutés au référentiel si absents).
const NEEDED_GENRES = [
  { code: "ROMAN", label: "Roman" },
  { code: "THEATRE", label: "Théâtre" },
  { code: "TEMOIGNAGE", label: "Témoignage & biographie" },
  { code: "NOUVELLE", label: "Nouvelle & récit" },
  { code: "SENSIBILISATION", label: "Ouvrage de sensibilisation sociale" },
  // Ajoutés le 14/12/2026 pour que le script de légendes autonome puisse créer
  // seul l'essai CEMAC et les manuels scolaires « Latinitas » (createIfMissing),
  // même si le seed complet (qui crée aussi ces genres) n'a pas tourné.
  { code: "ESSAI", label: "Essai" },
  { code: "MANUEL", label: "Manuel scolaire ou pratique" },
];

export async function applyCatalogueLegends(prisma: PrismaClient): Promise<{ legends: number; records: number; created: number }> {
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

  // Contexte de CRÉATION (chargé à la demande) pour les légendes `createIfMissing` :
  // statut « catalogue », propriétaire (admin), collections par libellé. Les
  // libellés d'affichage de la légende (« Canari », « Source ») pointent vers les
  // entités réelles « Collection Canarie » / « Collection Sources ».
  const collectionLabelAlias: Record<string, string> = { Canari: "Collection Canarie", Source: "Collection Sources", "Les héritiers": "Collection Héritier" };
  let createCtx: { statusId: string; ownerId: string; collByLabel: Map<string, string> } | null = null;
  const ensureCreateCtx = async () => {
    if (createCtx) return createCtx;
    const status =
      (await prisma.workflowStatus.findUnique({ where: { code: "SUIVI_POST_PUBLICATION" } })) ??
      (await prisma.workflowStatus.findFirst({ orderBy: { stepOrder: "desc" } })) ??
      (await prisma.workflowStatus.findFirst());
    const owner =
      (await prisma.user.findFirst({ where: { username: "admin" } })) ??
      (await prisma.user.findFirst({ orderBy: { createdAt: "asc" } }));
    if (!status || !owner) throw new Error("Contexte de création des fiches catalogue indisponible (statut ou utilisateur manquant).");
    const collByLabel = new Map(
      (await prisma.collection.findMany({ where: { deletedAt: null }, select: { id: true, label: true } })).map((c) => [c.label, c.id]),
    );
    createCtx = { statusId: status.id, ownerId: owner.id, collByLabel };
    return createCtx;
  };
  // Auteur (partner « auteur ») — idempotent par nom de plume. Réplique la logique
  // du seed pour que la fiche créée porte bien son auteur.
  const ensureAuthorId = async (name: string): Promise<string> => {
    const found = await prisma.partner.findFirst({ where: { category: "auteur", penName: name } });
    if (found) return found.id;
    const parts = name.trim().split(/\s+/);
    const lastName = parts.length > 1 ? parts[parts.length - 1] : parts[0];
    const firstName = parts.length > 1 ? parts.slice(0, -1).join(" ") : "";
    const created = await prisma.partner.create({ data: { category: "auteur", firstName, lastName, penName: name } });
    return created.id;
  };

  let legends = 0;
  let records = 0;
  let created = 0;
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
    const genreId = lg.genreCode ? genresByCode.get(lg.genreCode) ?? null : null;
    // Aucune fiche trouvée : pour un ouvrage NEUF transmis avec sa légende
    // (`createIfMissing`), on crée une fiche catalogue minimale afin qu'il soit
    // présent au catalogue marketing (et rapprochable d'une couverture) même si
    // le seed complet n'a pas pu créer l'ouvrage en production. Idempotent :
    // `manuscriptNumber` est unique ; un éventuel seed complet ultérieur se
    // contentera de compléter la même fiche.
    let targetList = targets;
    if (targetList.length === 0) {
      if (!lg.createIfMissing) continue;
      const ctx = await ensureCreateCtx();
      const collectionId = lg.collectionFr ? ctx.collByLabel.get(collectionLabelAlias[lg.collectionFr] ?? lg.collectionFr) ?? null : null;
      const year = lg.year ?? new Date().getUTCFullYear();
      const label = lg.collectionFr ? `Collection ${lg.collectionFr}` : "Catalogue Éclosion";
      const ms = await prisma.manuscript.create({
        data: {
          manuscriptNumber: lg.num,
          title: lg.title ?? lg.num,
          subtitle: label,
          keywords: [label],
          collectionId,
          genreId,
          language: "fr",
          statusId: ctx.statusId,
          ownerId: ctx.ownerId,
          receivedAt: new Date(Date.UTC(year, 0, 1)),
          publicationDate: new Date(Date.UTC(year, 8, 1)),
          isBackCatalogue: true,
          editorialSegment: "general",
        },
        select: { id: true, summary: true, summaryEn: true },
      });
      if (lg.author) {
        const partnerId = await ensureAuthorId(lg.author);
        await prisma.workContributor.upsert({
          where: { manuscriptId_partnerId_role: { manuscriptId: ms.id, partnerId, role: "author" } },
          update: {},
          create: { manuscriptId: ms.id, partnerId, role: "author", displayOrder: 0 },
        });
      }
      created++;
      targetList = [ms];
    }
    for (const ms of targetList) {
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
      // Comme au seed : un ISBN DISPONIBLE en banque (manuscriptId nul) est RATTACHÉ
      // (update) au lieu d'être recréé — sinon doublon sur isbn13 (crash).
      if (lg.isbn) {
        const anyWithIsbn = await prisma.isbn.findFirst({ where: { isbn13: lg.isbn } });
        const existing = await prisma.isbn.findFirst({ where: { manuscriptId: ms.id, format: "print" } });
        if (anyWithIsbn && anyWithIsbn.manuscriptId && anyWithIsbn.manuscriptId !== ms.id) {
          // Déjà attribué à un autre ouvrage : on n'y touche pas.
        } else if (anyWithIsbn && anyWithIsbn.manuscriptId == null) {
          if (!existing) await prisma.isbn.update({ where: { id: anyWithIsbn.id }, data: { manuscriptId: ms.id, format: "print", status: "published", assignedAt: new Date() } });
        } else if (!anyWithIsbn) {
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
  return { legends, records, created };
}
