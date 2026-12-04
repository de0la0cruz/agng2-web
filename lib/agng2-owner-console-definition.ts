import { z } from "zod";

export const AGNG2_OWNER_CONSOLE_KEY = "owner-console.agng2.who-am-i.v1";
export const AGNG2_OWNER_CONSOLE_QUERY = "Who am I?";

export const agng2EssayTopics = [
  { id: "01", title: "The self begins in relation", focus: "identity, address, and dependency" },
  {
    id: "02",
    title: "Eros and the education of desire",
    focus: "love as ascent, lack, and attention",
  },
  { id: "03", title: "Friendship and the common good", focus: "philia, virtue, and shared life" },
  { id: "04", title: "Marriage without possession", focus: "mutuality, law, and non-ownership" },
  {
    id: "05",
    title: "Wives, voice, and historical asymmetry",
    focus: "gendered roles and critical reading",
  },
  {
    id: "06",
    title: "Husbandry as care rather than rule",
    focus: "stewardship, cultivation, and corrigibility",
  },
  {
    id: "07",
    title: "The household is already economic",
    focus: "oikos, labor, provisioning, and value",
  },
  { id: "08", title: "Property enters intimacy", focus: "ownership, inheritance, and affection" },
  {
    id: "09",
    title: "Labor, alienation, and recognition",
    focus: "work, self-making, and estrangement",
  },
  { id: "10", title: "From household to polity", focus: "family analogies and political limits" },
  {
    id: "11",
    title: "Freedom is more than release",
    focus: "autonomy, capability, and participation",
  },
  {
    id: "12",
    title: "Responsibility before certainty",
    focus: "answerability under incomplete knowledge",
  },
  { id: "13", title: "Love and law", focus: "promise, obligation, and institutional form" },
  {
    id: "14",
    title: "Desire and the freedom to refuse",
    focus: "consent, boundaries, and non-coercion",
  },
  {
    id: "15",
    title: "Justice between intimates",
    focus: "fairness, reciprocity, and unequal burdens",
  },
  {
    id: "16",
    title: "Dependency without indignity",
    focus: "care, vulnerability, and social support",
  },
  {
    id: "17",
    title: "Responsibility for consequences",
    focus: "intention, action, repair, and accountability",
  },
  {
    id: "18",
    title: "The Other is not my evidence",
    focus: "alterity, projection, and epistemic restraint",
  },
  {
    id: "19",
    title: "The politics of affection",
    focus: "solidarity, partiality, and public life",
  },
  {
    id: "20",
    title: "Who am I in public and private?",
    focus: "persona, conscience, and institutional identity",
  },
  { id: "21", title: "The unfinished common", focus: "love as revisable shared practice" },
] as const;

export type OwnerConsoleTradition = "CERG" | "Greek" | "French" | "German";

export interface OwnerConsoleSource {
  id: string;
  tradition: OwnerConsoleTradition;
  author: string;
  title: string;
  url: string;
  locator: string;
  focus: string;
  sourcePosture: "local_owner_review_derivative" | "primary_text" | "catalog_record";
  verifiedAt: string;
}

const perseusCatalog = (urn: string): string =>
  `https://catalog.perseus.tufts.edu/catalog/${encodeURIComponent(urn)}`;

export const agng2OwnerConsoleSources: readonly OwnerConsoleSource[] = [
  {
    id: "CERG-01",
    tradition: "CERG",
    author: "• AntiGod_:_NotGod • / owner-review generation",
    title: "The Unfinished Common",
    url: "/api/owner-console/agng2/artifact",
    locator: "GENERATION.txt, movements 1–27",
    focus: "grief, custody, relation, witness, refusal, common life, and unfinishedness",
    sourcePosture: "local_owner_review_derivative",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLATO-CATALOG",
    tradition: "Greek",
    author: "Plato",
    title: "Perseus author catalog",
    url: "https://catalog.perseus.tufts.edu/catalog/urn:cite:perseus:author.1137",
    locator: "Works Currently Cataloged",
    focus: "dialogue, justice, desire, knowledge, education, and political order",
    sourcePosture: "catalog_record",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLATO-SYMPOSIUM",
    tradition: "Greek",
    author: "Plato",
    title: "Symposium",
    url: perseusCatalog("urn:cts:greekLit:tlg0059.tlg011"),
    locator: "URN urn:cts:greekLit:tlg0059.tlg011",
    focus: "eros, speech, beauty, education, and desire",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLATO-REPUBLIC",
    tradition: "Greek",
    author: "Plato",
    title: "Republic",
    url: perseusCatalog("urn:cts:greekLit:tlg0059.tlg030"),
    locator: "URN urn:cts:greekLit:tlg0059.tlg030",
    focus: "justice, education, desire, civic order, and the divided self",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLATO-PHAEDRUS",
    tradition: "Greek",
    author: "Plato",
    title: "Phaedrus",
    url: perseusCatalog("urn:cts:greekLit:tlg0059.tlg012"),
    locator: "URN urn:cts:greekLit:tlg0059.tlg012",
    focus: "love, rhetoric, soul, memory, and reciprocal attention",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLATO-APOLOGY",
    tradition: "Greek",
    author: "Plato",
    title: "Apology",
    url: perseusCatalog("urn:cts:greekLit:tlg0059.tlg002"),
    locator: "URN urn:cts:greekLit:tlg0059.tlg002",
    focus: "self-examination, responsibility, public judgment, and integrity",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLATO-STATESMAN",
    tradition: "Greek",
    author: "Plato",
    title: "Statesman",
    url: perseusCatalog("urn:cts:greekLit:tlg0059.tlg008"),
    locator: "URN urn:cts:greekLit:tlg0059.tlg008",
    focus: "rule, measure, weaving, and political responsibility",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-ARISTOTLE-CATALOG",
    tradition: "Greek",
    author: "Aristotle",
    title: "Perseus author catalog",
    url: "https://catalog.perseus.tufts.edu/catalog/urn:cts:greekLit:tlg0086",
    locator: "Works Currently Cataloged",
    focus: "ethics, politics, household economy, rhetoric, soul, and action",
    sourcePosture: "catalog_record",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-ARISTOTLE-ETHICS",
    tradition: "Greek",
    author: "Aristotle",
    title: "Nicomachean Ethics",
    url: perseusCatalog("urn:cts:greekLit:tlg0086.tlg010"),
    locator: "URN urn:cts:greekLit:tlg0086.tlg010",
    focus: "flourishing, virtue, friendship, justice, responsibility, and choice",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-ARISTOTLE-POLITICS",
    tradition: "Greek",
    author: "Aristotle",
    title: "Politics",
    url: perseusCatalog("urn:cts:greekLit:tlg0086.tlg035"),
    locator: "URN urn:cts:greekLit:tlg0086.tlg035",
    focus: "household and city, citizenship, freedom, rule, and the good life",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-ARISTOTLE-ECONOMICS",
    tradition: "Greek",
    author: "Aristotle / Aristotelian corpus",
    title: "Economics",
    url: perseusCatalog("urn:cts:greekLit:tlg0086.tlg029"),
    locator: "URN urn:cts:greekLit:tlg0086.tlg029",
    focus: "household management, labor, property, and historical hierarchy",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-ARISTOTLE-EUDEMIAN",
    tradition: "Greek",
    author: "Aristotle",
    title: "Eudemian Ethics",
    url: perseusCatalog("urn:cts:greekLit:tlg0086.tlg009"),
    locator: "URN urn:cts:greekLit:tlg0086.tlg009",
    focus: "virtue, friendship, choice, and human good",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-XENOPHON-MEMORABILIA",
    tradition: "Greek",
    author: "Xenophon",
    title: "Memorabilia",
    url: perseusCatalog("urn:cts:greekLit:tlg0032.tlg002"),
    locator: "URN urn:cts:greekLit:tlg0032.tlg002",
    focus: "Socratic responsibility, usefulness, friendship, and self-command",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-XENOPHON-OECONOMICUS",
    tradition: "Greek",
    author: "Xenophon",
    title: "Oeconomicus",
    url: perseusCatalog("urn:cts:greekLit:tlg0032.tlg003"),
    locator: "URN urn:cts:greekLit:tlg0032.tlg003",
    focus: "household economy, marriage, labor, husbandry, and gendered authority",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-XENOPHON-SYMPOSIUM",
    tradition: "Greek",
    author: "Xenophon",
    title: "Symposium",
    url: perseusCatalog("urn:cts:greekLit:tlg0032.tlg004"),
    locator: "URN urn:cts:greekLit:tlg0032.tlg004",
    focus: "love, companionship, beauty, performance, and education",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-XENOPHON-WAYS",
    tradition: "Greek",
    author: "Xenophon",
    title: "Ways and Means",
    url: perseusCatalog("urn:cts:greekLit:tlg0032.tlg011"),
    locator: "URN urn:cts:greekLit:tlg0032.tlg011",
    focus: "public revenue, labor, political economy, and civic responsibility",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-EPICTETUS-DISCOURSES",
    tradition: "Greek",
    author: "Epictetus / Arrian",
    title: "Discourses",
    url: perseusCatalog("urn:cts:greekLit:tlg0557.tlg001"),
    locator: "URN urn:cts:greekLit:tlg0557.tlg001",
    focus: "freedom, responsibility, judgment, roles, and relations",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-EPICTETUS-ENCHIRIDION",
    tradition: "Greek",
    author: "Epictetus / Arrian",
    title: "Enchiridion",
    url: perseusCatalog("urn:cts:greekLit:tlg0557.tlg002"),
    locator: "URN urn:cts:greekLit:tlg0557.tlg002",
    focus: "agency, limits, responsibility, and practical freedom",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-MARCUS-MEDITATIONS",
    tradition: "Greek",
    author: "Marcus Aurelius",
    title: "M. Antonius Imperator Ad Se Ipsum",
    url: perseusCatalog("urn:cts:greekLit:tlg0562.tlg001"),
    locator: "URN urn:cts:greekLit:tlg0562.tlg001",
    focus: "self-address, duty, interdependence, mortality, and public office",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLUTARCH-AMATORIUS",
    tradition: "Greek",
    author: "Plutarch",
    title: "Amatorius",
    url: perseusCatalog("urn:cts:greekLit:tlg0007.tlg113"),
    locator: "URN urn:cts:greekLit:tlg0007.tlg113",
    focus: "love, marriage, eros, and philosophical argument",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLUTARCH-POLITICAL",
    tradition: "Greek",
    author: "Plutarch",
    title: "Praecepta gerendae reipublicae",
    url: perseusCatalog("urn:cts:greekLit:tlg0007.tlg118"),
    locator: "URN urn:cts:greekLit:tlg0007.tlg118",
    focus: "political responsibility, character, counsel, and public life",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-EPICURUS-MENOECEUS",
    tradition: "Greek",
    author: "Epicurus",
    title: "Epistula ad Menoeceum",
    url: perseusCatalog("urn:cts:greekLit:tlg0537.tlg012.opp-grc1"),
    locator: "URN urn:cts:greekLit:tlg0537.tlg012.opp-grc1",
    focus: "happiness, fear, desire, prudence, and friendship",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-DIOGENES-EPICURUS",
    tradition: "Greek",
    author: "Diogenes Laertius",
    title: "Lives of Eminent Philosophers, Book X",
    url: "https://www.perseus.tufts.edu/hopper/text?doc=Perseus%3Atext%3A1999.01.0258%3Abook%3D10%3Achapter%3D1",
    locator: "Book X, Epicurus",
    focus: "Epicurean letters, doctrines, friendship, pleasure, and philosophical life",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-PLOTINUS-ENNEADS",
    tradition: "Greek",
    author: "Plotinus",
    title: "Enneads",
    url: perseusCatalog("urn:cts:greekLit:tlg2000.tlg001"),
    locator: "URN urn:cts:greekLit:tlg2000.tlg001",
    focus: "selfhood, unity, soul, contemplation, and otherness",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "GRC-ISOCRATES-ANTIDOSIS",
    tradition: "Greek",
    author: "Isocrates",
    title: "Antidosis",
    url: perseusCatalog("urn:cts:greekLit:tlg0010.tlg019"),
    locator: "URN urn:cts:greekLit:tlg0010.tlg019",
    focus: "self-account, education, civic speech, reputation, and responsibility",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "FR-MONTAIGNE-ESSAIS",
    tradition: "French",
    author: "Michel de Montaigne",
    title: "Essais",
    url: "https://www.gutenberg.org/ebooks/author/1230",
    locator: "French editions and complete English edition",
    focus: "self-inquiry, friendship, custom, judgment, and responsibility",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "FR-ROUSSEAU-CONTRACT",
    tradition: "French",
    author: "Jean-Jacques Rousseau",
    title: "Du contrat social / The Social Contract",
    url: "https://www.gutenberg.org/ebooks/author/1286",
    locator: "Rousseau author catalog",
    focus: "freedom, political obligation, equality, family analogy, and sovereignty",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "FR-ROUSSEAU-EMILE",
    tradition: "French",
    author: "Jean-Jacques Rousseau",
    title: "Émile",
    url: "https://www.gutenberg.org/ebooks/author/1286",
    locator: "Rousseau author catalog",
    focus: "education, dependency, freedom, gender, and social formation",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "FR-ROUSSEAU-JULIE",
    tradition: "French",
    author: "Jean-Jacques Rousseau",
    title: "Julie, ou la Nouvelle Héloïse",
    url: "https://www.gutenberg.org/ebooks/author/1286",
    locator: "Eloisa / Rousseau author catalog",
    focus: "love, marriage, virtue, social rank, and domestic order",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "FR-STENDHAL-AMOUR",
    tradition: "French",
    author: "Stendhal",
    title: "De l'amour",
    url: "https://www.gutenberg.org/files/60882/60882-h/60882-h.htm",
    locator: "Complete French text",
    focus: "love, crystallization, happiness, gendered convention, and self-deception",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "FR-BALZAC-MARIAGE",
    tradition: "French",
    author: "Honoré de Balzac",
    title: "Physiologie du Mariage",
    url: "https://fr.wikisource.org/wiki/Physiologie_du_Mariage",
    locator: "Wikisource complete-work index",
    focus: "marriage, property, gendered satire, social law, and historical prejudice",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-GOETHE-WERTHER",
    tradition: "German",
    author: "Johann Wolfgang von Goethe",
    title: "Die Leiden des jungen Werther",
    url: "https://www.gutenberg.org/ebooks/2407",
    locator: "German text, volume 1",
    focus: "unrequited love, inwardness, social constraint, and responsibility",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-GOETHE-AFFINITIES",
    tradition: "German",
    author: "Johann Wolfgang von Goethe",
    title: "Die Wahlverwandtschaften",
    url: "https://www.gutenberg.org/ebooks/2403",
    locator: "Complete German text",
    focus: "marriage, attraction, duty, renunciation, and destructive analogy",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-KANT-GROUNDWORK",
    tradition: "German",
    author: "Immanuel Kant",
    title: "Grundlegung zur Metaphysik der Sitten",
    url: "https://de.wikisource.org/wiki/Datei:Grundlegung_zur_metaphysik_der_sitten.djvu",
    locator: "1870 public-domain edition scan",
    focus: "autonomy, duty, dignity, ends, and responsibility",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-HEGEL-RIGHT",
    tradition: "German",
    author: "G. W. F. Hegel",
    title: "Grundlinien der Philosophie des Rechts",
    url: "http://www.zeno.org/Philosophie/M/Hegel,+Georg+Wilhelm+Friedrich/Grundlinien+der+Philosophie+des+Rechts",
    locator: "German full-text index",
    focus: "freedom, recognition, family, civil society, property, and state",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-NIETZSCHE-BGE",
    tradition: "German",
    author: "Friedrich Nietzsche",
    title: "Jenseits von Gut und Böse",
    url: "https://www.gutenberg.org/ebooks/7204",
    locator: "Complete German text",
    focus: "self-formation, value, freedom, responsibility, and critique",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-MARX-1844",
    tradition: "German",
    author: "Karl Marx",
    title: "Ökonomisch-philosophische Manuskripte aus dem Jahre 1844",
    url: "https://www.marxists.org/deutsch/archiv/marx-engels/1844/oek-phil/index.htm",
    locator: "German manuscript index",
    focus: "labor, alienation, private property, money, need, and human relation",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
  {
    id: "DE-ENGELS-FAMILY",
    tradition: "German",
    author: "Friedrich Engels",
    title: "Der Ursprung der Familie, des Privateigenthums und des Staats",
    url: "https://marx.works/me21/me21_025.htm",
    locator: "German full text",
    focus: "family forms, property, political economy, gender, and state formation",
    sourcePosture: "primary_text",
    verifiedAt: "2026-10-13",
  },
] as const;

export const ownerConsoleEssaySchema = z.object({
  id: z.string().regex(/^\d{2}$/u),
  title: z.string().min(3).max(180),
  thesis: z.string().min(40).max(800),
  body: z.string().min(1_200).max(8_000),
  sourceIds: z.array(z.string().min(3)).min(2).max(8),
  tensions: z.array(z.string().min(10).max(500)).min(1).max(4),
});

export const ownerConsoleProviderDraftSchema = z.object({
  title: z.string().min(3).max(240),
  subtitle: z.string().min(3).max(400),
  opening: z.string().min(300).max(3_000),
  essays: z.array(ownerConsoleEssaySchema).length(21),
  closing: z.string().min(300).max(3_000),
  methodologicalNote: z.string().min(300).max(3_000),
});

export const ownerConsoleGenerationSchema = ownerConsoleProviderDraftSchema.extend({
  schema: z.literal("agng2-owner-console-generation-v1"),
  consoleKey: z.literal(AGNG2_OWNER_CONSOLE_KEY),
  runId: z.string().min(8),
  generatedAt: z.string().datetime(),
  query: z.string().min(1).max(500),
  provider: z.enum(["openai", "claude", "xai"]),
  model: z.string().min(1),
  responseId: z.string().min(1),
  sourceCatalogSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  status: z.literal("NON_CANONICAL_OWNER_REVIEW_GENERATION"),
  green: z.literal(false),
  live: z.literal(false),
});

export type OwnerConsoleGeneration = z.infer<typeof ownerConsoleGenerationSchema>;

export function sourceCatalogPayload(): string {
  return JSON.stringify(agng2OwnerConsoleSources);
}

export function validateOwnerConsoleGeneration(
  value: unknown,
  expectedQuery = AGNG2_OWNER_CONSOLE_QUERY,
): OwnerConsoleGeneration {
  const parsed = ownerConsoleGenerationSchema.parse(value);
  if (parsed.query !== expectedQuery) throw new Error("Owner-console query binding mismatch.");
  const allowedSources = new Set(agng2OwnerConsoleSources.map((source) => source.id));
  const sourceTraditions = new Map(
    agng2OwnerConsoleSources.map((source) => [source.id, source.tradition] as const),
  );
  const essayCoverage: Record<OwnerConsoleTradition, number> = {
    CERG: 0,
    Greek: 0,
    French: 0,
    German: 0,
  };
  for (const [index, essay] of parsed.essays.entries()) {
    const topic = agng2EssayTopics[index];
    if (!topic || essay.id !== topic.id)
      throw new Error(`Essay sequence mismatch at ${index + 1}.`);
    if (new Set(essay.sourceIds).size !== essay.sourceIds.length) {
      throw new Error(`Essay ${essay.id} repeats a source id.`);
    }
    for (const sourceId of essay.sourceIds) {
      if (!allowedSources.has(sourceId)) throw new Error(`Essay ${essay.id} cites unknown source.`);
    }
    for (const tradition of new Set(
      essay.sourceIds.map((sourceId) => sourceTraditions.get(sourceId)),
    )) {
      if (tradition) essayCoverage[tradition] += 1;
    }
  }
  if (essayCoverage.Greek < 15) throw new Error("Greek source coverage is below fifteen essays.");
  if (essayCoverage.French < 6) throw new Error("French source coverage is below six essays.");
  if (essayCoverage.German < 6) throw new Error("German source coverage is below six essays.");
  if (essayCoverage.CERG < 7) throw new Error("CERG source coverage is below seven essays.");
  return parsed;
}

export function generationToMarkdown(generation: OwnerConsoleGeneration): string {
  const sourceById = new Map(agng2OwnerConsoleSources.map((source) => [source.id, source]));
  const sections = generation.essays.map((essay) => {
    const citations = essay.sourceIds
      .map((id) => {
        const source = sourceById.get(id);
        return source ? `- [${id}] ${source.author}, *${source.title}*: ${source.url}` : `- ${id}`;
      })
      .join("\n");
    return [
      `## ${essay.id}. ${essay.title}`,
      "",
      `**Thesis.** ${essay.thesis}`,
      "",
      essay.body,
      "",
      "**Tensions retained**",
      "",
      ...essay.tensions.map((tension) => `- ${tension}`),
      "",
      "**Source links**",
      "",
      citations,
    ].join("\n");
  });
  return [
    `# ${generation.title}`,
    "",
    generation.subtitle,
    "",
    `Query: **${generation.query}**`,
    "",
    generation.opening,
    "",
    ...sections,
    "",
    "## Closing",
    "",
    generation.closing,
    "",
    "## Methodological note",
    "",
    generation.methodologicalNote,
    "",
    "## Run status",
    "",
    `- Run: ${generation.runId}`,
    `- Provider/model: ${generation.provider}/${generation.model}`,
    `- Source catalog SHA-256: ${generation.sourceCatalogSha256}`,
    `- Status: ${generation.status}`,
    "- NOT_GREEN / NOT_LIVE",
  ].join("\n");
}
