/**
 * Polish Multi-Ingredient Natural Language Meal Description Parser.
 *
 * Turns free-form Polish meal descriptions like:
 *   "Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska"
 *   "Jajecznica z 3 jajek na łyżeczce masła i 2 kromki chleba"
 *   "Owsianka z 60g płatków owsianych, 200ml mleka i bananem"
 * into structured ingredients with Polish inflection lemmatization and realistic
 * Polish IŻŻ/USDA portion weights — 100% client-side, zero backend.
 */
import { foldPolish } from '../search/text';

export interface ParsedMealIngredient {
  rawFragment: string;
  searchQuery: string;
  quantity: number;
  unit: string;
  inferredGrams: number;
  portionLabel: string;
  autoAddedNote?: string;
}

export interface ParsedMealDescription {
  mealName: string;
  originalText: string;
  ingredients: ParsedMealIngredient[];
}

/** Generic dish wrapper prefixes that name the meal rather than being an ingredient itself. */
const GENERIC_DISH_WRAPPERS = new Set([
  'kanapka',
  'kanapki',
  'kanapek',
  'kanapeczka',
  'kanapeczki',
  'salatka',
  'sałatka',
  'miska',
  'bowl',
  'talerz',
  'posilek',
  'posiłek',
  'danie',
  'zestaw',
  'jajecznica',
  'omlet',
  'owsianka',
  'koktajl',
  'shake',
  'szejk',
  'wrap',
  'tortilla',
  'tost',
  'tosty',
  'grzanka',
  'grzanki',
  'makaron',
  'burger',
]);

/** Wrapper words that ALSO imply an ingredient if the user didn't mention one explicitly. */
const WRAPPER_IMPLIED_INGREDIENT: Record<string, { checkWords: string[]; fallbackQuery: string; gramsPerUnit: number; unitLabel: string }> = {
  kanapka: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromka' },
  kanapki: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromki' },
  kanapeczka: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromka' },
  kanapeczki: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromki' },
  jajecznica: { checkWords: ['jajk', 'jaje', 'jajo'], fallbackQuery: 'jajko', gramsPerUnit: 168, unitLabel: '3 jajka' },
  omlet: { checkWords: ['jajk', 'jaje', 'jajo'], fallbackQuery: 'jajko', gramsPerUnit: 168, unitLabel: '3 jajka' },
  owsianka: { checkWords: ['platk', 'owsian'], fallbackQuery: 'płatki owsiane', gramsPerUnit: 60, unitLabel: 'porcja' },
};

/** Polish number words -> numeric quantity */
const PL_NUMBERS: Record<string, number> = {
  pol: 0.5,
  polowa: 0.5,
  polowka: 0.5,
  cwierc: 0.25,
  jeden: 1,
  jedna: 1,
  jedno: 1,
  jednym: 1,
  jednaa: 1,
  dwa: 2,
  dwie: 2,
  dwoma: 2,
  dwoch: 2,
  trzy: 3,
  trzema: 3,
  trzech: 3,
  cztery: 4,
  czterema: 4,
  czterech: 4,
  piec: 5,
  piecioma: 5,
  pieciu: 5,
  szesc: 6,
  szesciu: 6,
  siedem: 7,
  osiem: 8,
  dziewiec: 9,
  dziesiec: 10,
  kilka: 3,
  pare: 2,
};

/**
 * Polish oblique/genitive/instrumental case normalization to nominative search queries.
 * Covers everyday Polish grocery, sandwich, breakfast, and dinner words.
 */
const POLISH_LEMMA_PHRASES: [RegExp, string][] = [
  [/\bszynk[aieąęo]\s+sopock\w*\b/g, 'szynka sopocka'],
  [/\bpoledwic[aieąęy]\s+sopock\w*\b/g, 'szynka sopocka'],
  [/\bszynk[aieąęo]\s+(?:z\s+)?kurczak\w*\b/g, 'szynka z kurczaka'],
  [/\bszynk[aieąęo]\s+(?:z\s+)?indyk\w*\b/g, 'szynka z indyka'],
  [/\bszynk[aieąęo]\s+drobiow\w*\b/g, 'szynka drobiowa'],
  [/\bbulk[aieąęi]\s+poznansk\w*\b/g, 'bułka poznańska'],
  [/\bbulek\s+poznansk\w*\b/g, 'bułka poznańska'],
  [/\bser[aemou]*\s+zolt\w*\b/g, 'ser żółty'],
  [/\bserk[aieuo]*\s+smietankow\w*\b/g, 'serek śmietankowy'],
  [/\bserk[aieuo]*\s+wiejsk\w*\b/g, 'serek wiejski'],
  [/\bplatk[aieouwy]+\s+owsian\w*\b/g, 'płatki owsiane'],
  [/\bmasl[aemou]*\s+orzechow\w*\b/g, 'masło orzechowe'],
  [/\boliwa\s+z\s+oliwek\b|\boliw[aiey]\s+z\s+oliwek\b/g, 'oliwa z oliwek'],
  [/\bogork[aieouwy]+\s+kiszon\w*\b/g, 'ogórek kiszony'],
  [/\bchleb[aemu]*\s+zytn\w*\b/g, 'chleb żytni'],
  [/\bchleb[aemu]*\s+razow\w*\b/g, 'chleb żytni'],
  [/\bjogurt[aemu]*\s+greck\w*\b/g, 'jogurt grecki'],
  [/\bpiers[iaąę]*\s+(?:z\s+)?kurczak\w*\b/g, 'pierś z kurczaka'],
  [/\btwarog[aieuo]*\s+poltlust\w*\b/g, 'twaróg półtłusty'],
  [/\btwarog[aieuo]*\s+chud\w*\b/g, 'twaróg chudy'],
  [/\borzech[aieouwy]+\s+wlosk\w*\b/g, 'orzechy włoskie'],
  [/\bkapust[aiey]\s+kiszon\w*\b/g, 'kapusta kiszona'],
];

const POLISH_WORD_LEMMAS: Record<string, string> = {
  szynki: 'szynka',
  szynka: 'szynka',
  szynke: 'szynka',
  sopockiej: 'sopocka',
  sopocka: 'sopocka',
  masla: 'masło',
  maslem: 'masło',
  maslo: 'masło',
  maselkiem: 'masło',
  maselka: 'masło',
  maselko: 'masło',
  bulka: 'bułka',
  bulki: 'bułka',
  bulke: 'bułka',
  bulek: 'bułka',
  poznanska: 'poznańska',
  poznanskiej: 'poznańska',
  kajzerki: 'kajzerka',
  kajzerka: 'kajzerka',
  kajzerke: 'kajzerka',
  grahamki: 'grahamka',
  grahamka: 'grahamka',
  chleba: 'chleb żytni',
  chlebem: 'chleb żytni',
  chleb: 'chleb żytni',
  sera: 'ser żółty',
  serem: 'ser żółty',
  ser: 'ser żółty',
  goudy: 'ser gouda',
  gouda: 'ser gouda',
  mozzarelli: 'mozzarella',
  mozzarella: 'mozzarella',
  fety: 'ser feta',
  feta: 'ser feta',
  twarogu: 'twaróg półtłusty',
  twarogiem: 'twaróg półtłusty',
  pomidora: 'pomidor',
  pomidorem: 'pomidor',
  pomidorow: 'pomidor',
  pomidory: 'pomidor',
  pomidorkami: 'pomidor',
  ogorka: 'ogórek',
  ogorkiem: 'ogórek',
  ogorkow: 'ogórek',
  ogorki: 'ogórek',
  salaty: 'sałata',
  salata: 'sałata',
  rukoli: 'rukola',
  rukola: 'rukola',
  rzodkiewki: 'rzodkiewka',
  rzodkiewka: 'rzodkiewka',
  cebuli: 'cebula',
  cebula: 'cebula',
  papryki: 'papryka',
  papryka: 'papryka',
  jajka: 'jajko',
  jajek: 'jajko',
  jajkiem: 'jajko',
  jajkami: 'jajko',
  jaja: 'jajko',
  boczku: 'boczek',
  boczkiem: 'boczek',
  majonezu: 'majonez',
  majonezem: 'majonez',
  ketchupu: 'ketchup',
  ketchupem: 'ketchup',
  keczupu: 'ketchup',
  keczupem: 'ketchup',
  musztardy: 'musztarda',
  musztarda: 'musztarda',
  oliwy: 'oliwa',
  oliwa: 'oliwa',
  oleju: 'olej',
  olejem: 'olej',
  miodu: 'miód',
  miodem: 'miód',
  mleka: 'mleko',
  mlekiem: 'mleko',
  kefiru: 'kefir',
  kefirem: 'kefir',
  skyru: 'skyr',
  skyrem: 'skyr',
  banana: 'banan',
  bananem: 'banan',
  banany: 'banan',
  jablka: 'jabłko',
  jablkiem: 'jabłko',
  truskawek: 'truskawki',
  truskawkami: 'truskawki',
  malin: 'maliny',
  malinami: 'maliny',
  borowek: 'borówki',
  borowkami: 'borówki',
  jezyn: 'jeżyny',
  jezynami: 'jeżyny',
  awokado: 'awokado',
  migdalow: 'migdały',
  migdalami: 'migdały',
  nerkowcow: 'nerkowce',
  nerkowcami: 'nerkowce',
  pieczarek: 'pieczarki',
  pieczarkami: 'pieczarki',
};

/** Normalized unit tokens and regex matching all Polish inflections */
const UNIT_PATTERNS: { key: string; labelPl: (qty: number) => string; re: RegExp }[] = [
  { key: 'g', labelPl: (q) => `${Math.round(q)}g`, re: /^(?:g|gr|gram|gramy|gramow|gramami)$/ },
  { key: 'ml', labelPl: (q) => `${Math.round(q)}ml`, re: /^(?:ml|mililitr|mililitry|mililitrow)$/ },
  { key: 'plaster', labelPl: (q) => (q === 1 ? '1 plaster' : `${q} plastry`), re: /^(?:plaster|plastry|plastrow|plastrami|plasterek|plasterki|plasterkow|plasterkiem|plasterkami)$/ },
  { key: 'kawalek', labelPl: (q) => (q === 1 ? 'kawałek' : `${q} kawałki`), re: /^(?:kawalek|kawalkiem|kawalki|kawalkow|kawalkami|kostka|kostki|kostke|kostek|odrobina|odrobine|odrobinka|troche|troszke|cienka|cienko|porcja|porcje|porcji)$/ },
  { key: 'lyzeczka', labelPl: (q) => (q === 1 ? '1 łyżeczka' : `${q} łyżeczki`), re: /^(?:lyzeczka|lyzeczki|lyzeczke|lyzeczce|lyzeczek|lyzeczkami)$/ },
  { key: 'lyzka', labelPl: (q) => (q === 1 ? '1 łyżka' : `${q} łyżki`), re: /^(?:lyzka|lyzki|lyzke|lyzce|lyzek|lyzkami)$/ },
  { key: 'kromka', labelPl: (q) => (q === 1 ? '1 kromka' : `${q} kromki`), re: /^(?:kromka|kromki|kromke|kromek|kromkami|pajda|pajdy)$/ },
  { key: 'szklanka', labelPl: (q) => (q === 1 ? '1 szklanka' : `${q} szklanki`), re: /^(?:szklanka|szklanki|szklanke|szklanek|kubek|kubki|kubka)$/ },
  { key: 'garsc', labelPl: (q) => (q === 1 ? '1 garść' : `${q} garście`), re: /^(?:garsc|garsci|garscie|garscia)$/ },
  { key: 'opakowanie', labelPl: (q) => (q === 1 ? '1 opakowanie' : `${q} opakowania`), re: /^(?:opakowanie|opakowania|opakowan|paczka|paczki|puszka|puszki|butelka|butelki|sloik|sloiki)$/ },
  { key: 'szt', labelPl: (q) => (q === 1 ? '1 szt.' : `${q} szt.`), re: /^(?:szt|sztuka|sztuki|sztuk|sztuka)$/ },
];

function matchUnit(foldedWord: string): (typeof UNIT_PATTERNS)[number] | null {
  for (const u of UNIT_PATTERNS) {
    if (u.re.test(foldedWord)) return u;
  }
  return null;
}

/**
 * Context-aware Polish gram weight lookup for (unit, ingredientQuery).
 * Uses real Polish IŻŻ / retail portion sizes.
 */
export function inferGramsForIngredient(unit: string, quantity: number, searchQuery: string): number {
  const f = foldPolish(searchQuery);

  if (unit === 'g' || unit === 'ml') return Math.max(1, Math.round(quantity));

  if (unit === 'plaster') {
    if (/\b(?:ser|gouda|cheddar|edam|mozza)/.test(f)) return Math.round(quantity * 22);
    if (/\b(?:pomidor)/.test(f)) return Math.round(quantity * 15);
    if (/\b(?:ogorek)/.test(f)) return Math.round(quantity * 10);
    if (/\b(?:boczek|bekon)/.test(f)) return Math.round(quantity * 20);
    if (/\b(?:szynk|poledwic|wedlin|kielbas|salami|kabanos)/.test(f)) return Math.round(quantity * 20);
    return Math.round(quantity * 20);
  }

  if (unit === 'kawalek') {
    if (/\b(?:masl|smalec|margaryn)/.test(f)) return Math.round(quantity * 10);
    if (/\b(?:ser|gouda|feta|twarog)/.test(f)) return Math.round(quantity * 30);
    if (/\b(?:szynk|boczek|kurczak|mies|kielbas)/.test(f)) return Math.round(quantity * 40);
    if (/\b(?:chleb|bulk)/.test(f)) return Math.round(quantity * 40);
    if (/\b(?:pomidor|ogorek|papryk)/.test(f)) return Math.round(quantity * 45);
    return Math.round(quantity * 25);
  }

  if (unit === 'lyzeczka') {
    if (/\b(?:masl|oliw|olej|smalec)/.test(f)) return Math.round(quantity * 5);
    if (/\b(?:majonez|serek|maslo orzechow|ketchup|musztard)/.test(f)) return Math.round(quantity * 8);
    if (/\b(?:miod|dzem|cukier)/.test(f)) return Math.round(quantity * 10);
    return Math.round(quantity * 6);
  }

  if (unit === 'lyzka') {
    if (/\b(?:oliw|olej)/.test(f)) return Math.round(quantity * 10);
    if (/\b(?:masl|majonez|ketchup|musztard|jogurt|smietan|serek)/.test(f)) return Math.round(quantity * 15);
    if (/\b(?:maslo orzechow|miod|dzem)/.test(f)) return Math.round(quantity * 20);
    if (/\b(?:platk|kasz|ryz|mak)/.test(f)) return Math.round(quantity * 10);
    return Math.round(quantity * 15);
  }

  if (unit === 'kromka') return Math.round(quantity * 35);

  if (unit === 'szklanka') {
    if (/\b(?:mlek|kefir|jogurt|sok|wod)/.test(f)) return Math.round(quantity * 250);
    if (/\b(?:platk|ryz|kasz)/.test(f)) return Math.round(quantity * 120);
    return Math.round(quantity * 200);
  }

  if (unit === 'garsc') {
    if (/\b(?:orzech|migdal|nerkowc|pestk)/.test(f)) return Math.round(quantity * 30);
    if (/\b(?:rukol|szpinak|salat)/.test(f)) return Math.round(quantity * 25);
    return Math.round(quantity * 60);
  }

  if (unit === 'opakowanie') {
    if (/\b(?:jezyn|malin|borowk)/.test(f)) return Math.round(quantity * 125);
    if (/\b(?:skyr|jogurt)/.test(f)) return Math.round(quantity * 150);
    if (/\b(?:serek wiejski)/.test(f)) return Math.round(quantity * 200);
    return Math.round(quantity * 150);
  }

  // Default item / piece ('szt' or implicit unit)
  if (/\b(?:poznansk)/.test(f)) return Math.round(quantity * 75);
  if (/\b(?:kajzerk)/.test(f)) return Math.round(quantity * 55);
  if (/\b(?:grahamk)/.test(f)) return Math.round(quantity * 70);
  if (/\b(?:bulk)/.test(f)) return Math.round(quantity * 65);
  if (/\b(?:chleb)/.test(f)) return Math.round(quantity * 35);
  if (/\b(?:jajk|jajo)/.test(f)) return Math.round(quantity * 56);
  if (/\b(?:masl)/.test(f)) return Math.round(quantity * 10);
  if (/\b(?:oliw|olej)/.test(f)) return Math.round(quantity * 10);
  if (/\b(?:majonez|ketchup)/.test(f)) return Math.round(quantity * 15);
  if (/\b(?:musztard|serek smietankow|almette)/.test(f)) return Math.round(quantity * 15);
  if (/\b(?:szynk|poledwic|boczek|wedlin)/.test(f)) return Math.round(quantity * 20);
  if (/\b(?:ser zolt|gouda|cheddar)/.test(f)) return Math.round(quantity * 22);
  if (/\b(?:pomidor)/.test(f)) return Math.round(quantity * 45);
  if (/\b(?:ogorek kiszony)/.test(f)) return Math.round(quantity * 60);
  if (/\b(?:ogorek)/.test(f)) return Math.round(quantity * 30);
  if (/\b(?:salat|rukol)/.test(f)) return Math.round(quantity * 20);
  if (/\b(?:banan)/.test(f)) return Math.round(quantity * 120);
  if (/\b(?:jablk)/.test(f)) return Math.round(quantity * 180);
  if (/\b(?:awokado)/.test(f)) return Math.round(quantity * 70);
  if (/\b(?:platk)/.test(f)) return Math.round(quantity * 60);
  if (/\b(?:mlek)/.test(f)) return Math.round(quantity * 200);
  return Math.round(quantity * 100);
}

/** Lemmatize a Polish ingredient phrase to clean nominative search terms. */
function lemmatizePolishPhrase(raw: string): string {
  let f = foldPolish(raw)
    .replace(/\b(?:na|z|ze|do|tego|od|dla|troche|troszke|cienka|warstwa|warstwe|cienkim|grubym|grubo|cienko|smarowana|posmarowana|swiezy|swieza|swieze|swiezej|swiezym|duzy|duza|maly|mala|sredni|srednia)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [re, replacement] of POLISH_LEMMA_PHRASES) {
    f = f.replace(re, replacement);
  }

  const words = f.split(' ').filter(Boolean);
  const mapped = words.map((w) => POLISH_WORD_LEMMAS[w] ?? w);

  // Deduplicate adjacent identical tokens (e.g., "ser żółty żółty")
  const dedup: string[] = [];
  for (const part of mapped.join(' ').split(' ')) {
    if (part && dedup[dedup.length - 1] !== part) dedup.push(part);
  }
  return dedup.join(' ').trim();
}

/**
 * Split a Polish clause that may lack commas by detecting new quantity/unit boundaries
 * inside a run-on phrase, e.g.:
 *   "2 plastrami szynki sopockiej kawałkiem masła"
 *   -> ["2 plastrami szynki sopockiej", "kawałkiem masła"]
 */
function splitRunOnIngredients(clause: string): string[] {
  const tokens = clause.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 2) return [clause.trim()];

  const parts: string[] = [];
  let cur: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const f = foldPolish(tok);
    const isNum = /^\d+(?:[.,]\d+)?(?:g|gr|ml|kg|l)?$/.test(f) || f in PL_NUMBERS;
    const isStandaloneUnitStart =
      matchUnit(f) !== null &&
      i > 0 &&
      !/^\d/.test(foldPolish(tokens[i - 1])) &&
      !(foldPolish(tokens[i - 1]) in PL_NUMBERS);

    // Start a new ingredient if we already accumulated at least 1 real food word
    // and we encounter a new number or standalone unit (like "kawałkiem", "łyżeczką", "2 plastrami")
    const curHasFoodWord = cur.some((c) => {
      const cf = foldPolish(c);
      return !/^\d+(?:[.,]\d+)?(?:g|gr|ml)?$/.test(cf) && !(cf in PL_NUMBERS) && !matchUnit(cf);
    });

    if (curHasFoodWord && (isNum || isStandaloneUnitStart)) {
      parts.push(cur.join(' '));
      cur = [tok];
    } else {
      cur.push(tok);
    }
  }
  if (cur.length) parts.push(cur.join(' '));
  return parts.filter(Boolean);
}

/** Parse a single ingredient fragment like "2 plastrami szynki sopockiej" or "60g płatków owsianych". */
function parseIngredientFragment(fragment: string): ParsedMealIngredient | null {
  const cleaned = fragment
    .replace(/^[\s,;+\-•]+|[\s,;+\-•]+$/g, '')
    .replace(/^(?:z|ze|i|oraz|a\s+takze|do\s+tego|plus|na)\s+/i, '')
    .trim();
  if (!cleaned || cleaned.length < 2) return null;

  const tokens = cleaned.split(/\s+/);
  let quantity = 1;
  let unit = 'szt';
  let unitObj: (typeof UNIT_PATTERNS)[number] | null = null;
  let idx = 0;

  // 1. Check inline weight+unit like "60g", "200ml", "1.5kg"
  const inlineWeight = foldPolish(tokens[0]).match(/^(\d+(?:[.,]\d+)?)(g|gr|ml|kg|l)$/);
  if (inlineWeight) {
    let val = parseFloat(inlineWeight[1].replace(',', '.'));
    const u = inlineWeight[2];
    if (u === 'kg' || u === 'l') val *= 1000;
    quantity = val;
    unit = u === 'ml' || u === 'l' ? 'ml' : 'g';
    unitObj = UNIT_PATTERNS.find((p) => p.key === unit) ?? null;
    idx = 1;
  } else {
    // 2. Check leading number (digit or Polish word)
    const f0 = foldPolish(tokens[0]);
    if (/^\d+(?:[.,]\d+)?$/.test(f0)) {
      quantity = parseFloat(f0.replace(',', '.'));
      idx = 1;
    } else if (f0 in PL_NUMBERS) {
      quantity = PL_NUMBERS[f0];
      idx = 1;
    }

    // 3. Check following unit word (e.g. "plastrami", "kawałkiem", "łyżeczką", "kromki", "g", "ml")
    if (idx < tokens.length) {
      const maybeUnit = matchUnit(foldPolish(tokens[idx]));
      if (maybeUnit) {
        unit = maybeUnit.key;
        unitObj = maybeUnit;
        idx++;
      }
    }
  }

  // 4. Also check trailing weight like "szynki sopockiej 40g"
  let foodTokens = tokens.slice(idx);
  if (foodTokens.length >= 2 && unit === 'szt' && quantity === 1) {
    const lastF = foldPolish(foodTokens[foodTokens.length - 1]);
    const tailInline = lastF.match(/^(\d+(?:[.,]\d+)?)(g|gr|ml)$/);
    if (tailInline) {
      quantity = parseFloat(tailInline[1].replace(',', '.'));
      unit = tailInline[2] === 'ml' ? 'ml' : 'g';
      unitObj = UNIT_PATTERNS.find((p) => p.key === unit) ?? null;
      foodTokens = foodTokens.slice(0, -1);
    }
  }

  const foodRaw = foodTokens.join(' ').trim();
  if (!foodRaw) return null;

  const searchQuery = lemmatizePolishPhrase(foodRaw);
  if (!searchQuery || searchQuery.length < 2) return null;

  const inferredGrams = inferGramsForIngredient(unit, quantity, searchQuery);
  const portionLabel = unitObj
    ? unit === 'g' || unit === 'ml'
      ? `${inferredGrams}${unit}`
      : `${unitObj.labelPl(quantity)} (${inferredGrams}g)`
    : `${quantity === 1 ? '1 porcja' : `${quantity}×`} (${inferredGrams}g)`;

  return {
    rawFragment: cleaned,
    searchQuery,
    quantity,
    unit,
    inferredGrams,
    portionLabel,
  };
}

/**
 * Detect whether a search bar query looks like a multi-ingredient meal description
 * (so we can highlight the 1-tap "Opisz i rozbij posiłek" button right at the top!).
 */
export function isMultiIngredientDescription(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 10) return false;
  const f = foldPolish(trimmed);
  const words = f.split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;

  // Starts with classic Polish composite meal word + "z/ze/na"
  if (/^(?:\d+\s+)?(?:kanapk\w*|jajecznic\w*|omlet\w*|owsiank\w*|salatk\w*|tost\w*|wrap\w*|grzank\w*|koktajl\w*|misk\w*)\s+(?:z|ze|na)\b/.test(f)) {
    return true;
  }
  // Contains comma or '+' or ' i ' / ' oraz ' with at least 4 words
  if (words.length >= 4 && (/[+,]/.test(trimmed) || /\s+(?:i|oraz|plus)\s+/.test(f))) {
    return true;
  }
  // Contains 2+ unit/portion words
  const unitHits = words.filter((w) => matchUnit(w) !== null).length;
  return unitHits >= 2;
}

/**
 * Parse a full Polish meal description into a meal title + list of structured ingredients.
 */
export function parsePolishMealDescription(input: string): ParsedMealDescription {
  const originalText = input.trim();
  if (!originalText) {
    return { mealName: 'Mój posiłek', originalText: '', ingredients: [] };
  }

  let mealName = 'Mój posiłek';
  let body = originalText;
  let wrapperKey: string | null = null;
  let wrapperQty = 1;

  // Check for "Kanapka z ..." / "2 kanapki z ..." / "Jajecznica z ..." / "Obiad: ..."
  const colonMatch = originalText.match(/^([^:]{2,35}):\s*(.+)$/);
  if (colonMatch) {
    mealName = colonMatch[1].trim();
    body = colonMatch[2].trim();
  } else {
    const withMatch = originalText.match(/^((?:\d+\s+|dwie\s+|dwa\s+|trzy\s+)?[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]+(?:\s+[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]+)?)\s+(?:z|ze)\s+(.+)$/i);
    if (withMatch) {
      const headRaw = withMatch[1].trim();
      const headFolded = foldPolish(headRaw);
      const headTokens = headFolded.split(/\s+/);
      let candidateWord = headTokens[0];
      if (headTokens.length === 2 && (/^\d+$/.test(headTokens[0]) || headTokens[0] in PL_NUMBERS)) {
        wrapperQty = /^\d+$/.test(headTokens[0]) ? parseInt(headTokens[0], 10) : (PL_NUMBERS[headTokens[0]] ?? 1);
        candidateWord = headTokens[1];
      }
      if (GENERIC_DISH_WRAPPERS.has(candidateWord) && headTokens.length <= 2) {
        mealName = headRaw.charAt(0).toUpperCase() + headRaw.slice(1);
        wrapperKey = candidateWord;
        body = withMatch[2].trim();
      } else {
        // Head itself is an ingredient (e.g. "Bułka poznańska z szynką i masłem")
        mealName = headRaw.charAt(0).toUpperCase() + headRaw.slice(1);
        body = `${headRaw}, ${withMatch[2].trim()}`;
      }
    } else {
      const firstWords = originalText.split(/[,+]/)[0].trim();
      mealName = firstWords.length <= 36 ? firstWords : `${firstWords.slice(0, 34)}…`;
    }
  }

  // Split by explicit conjunctions & punctuation: comma, semicolon, '+', ' i ', ' oraz ', ' na ', ' z ' (when preceded by ingredient)
  const rawClauses = body
    .replace(/\s+(?:oraz|plus|a\s+takze|do\s+tego)\s+/gi, ' , ')
    .replace(/\s+i\s+/gi, ' , ')
    .replace(/\s+(?:na)\s+(?=(?:\d+|pol|pół|jedna|jedną|lyzeczk|łyżeczk|lyzk|łyżk|kawalk|kawałk|masl|masł|oliw|olej|smalc))/gi, ' , ')
    .replace(/\s+(?:z|ze)\s+(?=(?:\d+|pol|pół|plastr|kromk|kawalk|kawałk|lyzeczk|łyżeczk|lyzk|łyżk|szklank|garsc|garśc|pomidor|ogork|ogórk|ser|szynk|masl|masł|chleb|bulk|bułk|banan|mlek|bocz|cebul|papryk|majonez|ketchup|musztard|rukol|salat|sałat|awokado|miod|miód))/gi, ' , ')
    .split(/[,;+]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Split any run-on clauses lacking commas (e.g. "2 plastrami szynki sopockiej kawałkiem masła")
  const atomicFragments = rawClauses.flatMap(splitRunOnIngredients);

  const ingredients: ParsedMealIngredient[] = [];
  for (const frag of atomicFragments) {
    const parsed = parseIngredientFragment(frag);
    if (parsed) ingredients.push(parsed);
  }

  // If the user wrote a generic wrapper like "Kanapka z szynką i masłem" WITHOUT mentioning
  // bread/roll, automatically append the base staple so calories aren't underestimated!
  if (wrapperKey && wrapperKey in WRAPPER_IMPLIED_INGREDIENT) {
    const rule = WRAPPER_IMPLIED_INGREDIENT[wrapperKey];
    const allFolded = foldPolish(ingredients.map((i) => `${i.rawFragment} ${i.searchQuery}`).join(' '));
    const alreadyHasBase = rule.checkWords.some((w) => allFolded.includes(w));
    if (!alreadyHasBase && ingredients.length > 0) {
      const grams = Math.round(rule.gramsPerUnit * wrapperQty);
      ingredients.unshift({
        rawFragment: rule.fallbackQuery,
        searchQuery: rule.fallbackQuery,
        quantity: wrapperQty,
        unit: rule.unitLabel,
        inferredGrams: grams,
        portionLabel: `${wrapperQty} ${rule.unitLabel} (${grams}g)`,
        autoAddedNote: 'Dodano automatycznie bazę dania (możesz zmienić lub usunąć)',
      });
    }
  }

  return {
    mealName: mealName.charAt(0).toUpperCase() + mealName.slice(1),
    originalText,
    ingredients,
  };
}
