/**
 * Polish Multi-Ingredient Natural Language Meal Description Parser (v8).
 *
 * Handles free-form Polish descriptions without commas or diacritics:
 *   "Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska"
 *   "tosty z szynka i ketchupem"
 *   "makaron z sosem pomidorowym i parmezanem"
 *   "jajecznica z 4 jajek na boczku z cebula"
 *   "kawa z mlekiem i lyzeczka miodu"
 *   "1 kostka twarogu i banan"
 *
 * 100% client-side, zero backend.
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
  'kanapka', 'kanapki', 'kanapek', 'kanapeczka', 'kanapeczki',
  'salatka', 'sałatka', 'miska', 'bowl', 'talerz', 'posilek', 'posiłek', 'danie', 'zestaw',
  'jajecznica', 'omlet', 'owsianka', 'koktajl', 'shake', 'szejk',
  'wrap', 'tortilla', 'tost', 'tosty', 'grzanka', 'grzanki', 'makaron', 'burger',
]);

/** Wrapper words that imply a base staple if the user didn't mention one explicitly. */
const WRAPPER_IMPLIED_INGREDIENT: Record<string, { checkWords: string[]; fallbackQuery: string; gramsPerUnit: number; unitLabel: string }> = {
  kanapka: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromka' },
  kanapki: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromki' },
  kanapeczka: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromka' },
  kanapeczki: { checkWords: ['chleb', 'bulka', 'kajzerka', 'grahamka', 'bagietka', 'tost', 'pieczyw', 'poznansk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromki' },
  tost: { checkWords: ['tost', 'chleb', 'bulka', 'pieczyw'], fallbackQuery: 'chleb tostowy', gramsPerUnit: 28, unitLabel: 'kromka' },
  tosty: { checkWords: ['tost', 'chleb', 'bulka', 'pieczyw'], fallbackQuery: 'chleb tostowy', gramsPerUnit: 56, unitLabel: '2 kromki' },
  grzanka: { checkWords: ['grzank', 'chleb', 'tost', 'bagietk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 35, unitLabel: 'kromka' },
  grzanki: { checkWords: ['grzank', 'chleb', 'tost', 'bagietk'], fallbackQuery: 'chleb żytni', gramsPerUnit: 70, unitLabel: '2 kromki' },
  makaron: { checkWords: ['makaron', 'spaghetti', 'penne', 'swiderk', 'tagliatelle'], fallbackQuery: 'makaron pszenny', gramsPerUnit: 80, unitLabel: 'porcja (suchy)' },
  wrap: { checkWords: ['wrap', 'tortill', 'placek'], fallbackQuery: 'tortilla pszenna', gramsPerUnit: 62, unitLabel: 'placek' },
  tortilla: { checkWords: ['wrap', 'tortill', 'placek'], fallbackQuery: 'tortilla pszenna', gramsPerUnit: 62, unitLabel: 'placek' },
  salatka: { checkWords: ['salat', 'rukol', 'szpinak', 'roszponk'], fallbackQuery: 'sałata lodowa', gramsPerUnit: 50, unitLabel: 'porcja' },
  jajecznica: { checkWords: ['jajk', 'jaje', 'jajo'], fallbackQuery: 'jajko', gramsPerUnit: 168, unitLabel: '3 jajka' },
  omlet: { checkWords: ['jajk', 'jaje', 'jajo'], fallbackQuery: 'jajko', gramsPerUnit: 168, unitLabel: '3 jajka' },
  owsianka: { checkWords: ['platk', 'owsian'], fallbackQuery: 'płatki owsiane', gramsPerUnit: 60, unitLabel: 'porcja' },
};

const PL_NUMBERS: Record<string, number> = {
  pol: 0.5, polowa: 0.5, polowka: 0.5, cwierc: 0.25,
  jeden: 1, jedna: 1, jedno: 1, jednym: 1,
  dwa: 2, dwie: 2, dwoma: 2, dwoch: 2,
  trzy: 3, trzema: 3, trzech: 3,
  cztery: 4, czterema: 4, czterech: 4,
  piec: 5, piecioma: 5, pieciu: 5,
  szesc: 6, szesciu: 6, siedem: 7, osiem: 8, dziewiec: 9, dziesiec: 10,
  kilka: 3, pare: 2,
};

const POLISH_LEMMA_PHRASES: [RegExp, string][] = [
  [/\bszynk[aieąęo]\s+sopock\w*\b/g, 'szynka sopocka'],
  [/\bpoledwic[aieąęy]\s+sopock\w*\b/g, 'szynka sopocka'],
  [/\bszynk[aieąęo]\s+(?:z\s+)?kurczak\w*\b/g, 'szynka z kurczaka'],
  [/\bszynk[aieąęo]\s+(?:z\s+)?indyk\w*\b/g, 'szynka z indyka'],
  [/\bszynk[aieąęo]\s+drobiow\w*\b/g, 'szynka drobiowa'],
  [/\bbulk[aieąęi]\s+poznansk\w*\b/g, 'bułka poznańska'],
  [/\bbulek\s+poznansk\w*\b/g, 'bułka poznańska'],
  [/\bbulk[aieąęi]\s+wieloziarnist\w*\b/g, 'bułka wieloziarnista'],
  [/\bbulek\s+wieloziarnist\w*\b/g, 'bułka wieloziarnista'],
  [/\bbulk[aieąęi]\s+pelnoziarnist\w*\b/g, 'bułka wieloziarnista'],
  [/\bbulk[aieąęi]\s+z\s+ziarn\w*\b/g, 'bułka wieloziarnista'],
  [/\bchleb[aemu]*\s+tostow\w*\b/g, 'chleb tostowy'],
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
  [/\bjogurt[aemu]*\s+naturaln\w*\b/g, 'jogurt naturalny'],
  [/\bpiers[iaąę]*\s+(?:z\s+)?kurczak\w*\b/g, 'pierś z kurczaka'],
  [/\bsos[aemu]*\s+pomidorow\w*\b/g, 'sos pomidorowy'],
  [/\btwarog[aieuo]*\s+poltlust\w*\b/g, 'twaróg półtłusty'],
  [/\btwarog[aieuo]*\s+chud\w*\b/g, 'twaróg chudy'],
  [/\borzech[aieouwy]+\s+wlosk\w*\b/g, 'orzechy włoskie'],
  [/\bkapust[aiey]\s+kiszon\w*\b/g, 'kapusta kiszona'],
  [/\bkurczak[aieouwy]*\b/g, 'pierś z kurczaka'],
];

const POLISH_WORD_LEMMAS: Record<string, string> = {
  szynki: 'szynka', szynka: 'szynka', szynke: 'szynka',
  sopockiej: 'sopocka', sopocka: 'sopocka',
  masla: 'masło', maslem: 'masło', maslo: 'masło', maselkiem: 'masło', maselka: 'masło', maselko: 'masło',
  bulka: 'bułka', bulki: 'bułka', bulke: 'bułka', bulek: 'bułka',
  poznanska: 'poznańska', poznanskiej: 'poznańska',
  kajzerki: 'kajzerka', kajzerka: 'kajzerka', kajzerke: 'kajzerka',
  grahamki: 'grahamka', grahamka: 'grahamka',
  chleba: 'chleb żytni', chlebem: 'chleb żytni', chleb: 'chleb żytni',
  sera: 'ser żółty', serem: 'ser żółty', ser: 'ser żółty',
  goudy: 'ser gouda', gouda: 'ser gouda',
  parmezanem: 'parmezan', parmezanu: 'parmezan', parmezan: 'parmezan',
  mozzarelli: 'mozzarella', mozzarella: 'mozzarella',
  fety: 'ser feta', feta: 'ser feta',
  twarogu: 'twaróg półtłusty', twarogiem: 'twaróg półtłusty', twarog: 'twaróg półtłusty',
  pomidora: 'pomidor', pomidorem: 'pomidor', pomidorow: 'pomidor', pomidory: 'pomidor', pomidorkami: 'pomidor',
  ogorka: 'ogórek', ogorkiem: 'ogórek', ogorkow: 'ogórek', ogorki: 'ogórek',
  salaty: 'sałata', salata: 'sałata', rukoli: 'rukola', rukola: 'rukola',
  rzodkiewki: 'rzodkiewka', rzodkiewka: 'rzodkiewka',
  cebuli: 'cebula', cebula: 'cebula', papryki: 'papryka', papryka: 'papryka',
  jajka: 'jajko', jajek: 'jajko', jajkiem: 'jajko', jajkami: 'jajko', jaja: 'jajko',
  boczku: 'boczek', boczkiem: 'boczek', boczek: 'boczek',
  kurczakiem: 'pierś z kurczaka', kurczaka: 'pierś z kurczaka', kurczak: 'pierś z kurczaka',
  ryzem: 'ryż biały', ryzu: 'ryż biały', ryz: 'ryż biały',
  makaronem: 'makaron pszenny', makaronu: 'makaron pszenny',
  majonezu: 'majonez', majonezem: 'majonez',
  ketchupu: 'ketchup', ketchupem: 'ketchup', keczupu: 'ketchup', keczupem: 'ketchup',
  musztardy: 'musztarda', musztarda: 'musztarda',
  oliwy: 'oliwa', oliwa: 'oliwa', oleju: 'olej', olejem: 'olej',
  miodu: 'miód', miodem: 'miód',
  cukru: 'cukier', cukrem: 'cukier', cukier: 'cukier',
  mleka: 'mleko', mlekiem: 'mleko', mleku: 'mleko',
  kefiru: 'kefir', kefirem: 'kefir',
  skyru: 'skyr', skyrem: 'skyr', skyr: 'skyr',
  kawa: 'kawa czarna', kawy: 'kawa czarna', kawe: 'kawa czarna',
  herbata: 'herbata czarna', herbaty: 'herbata czarna',
  banana: 'banan', bananem: 'banan', banany: 'banan',
  jablka: 'jabłko', jablkiem: 'jabłko',
  truskawek: 'truskawki', truskawkami: 'truskawki',
  malin: 'maliny', malinami: 'maliny',
  borowek: 'borówki', borowkami: 'borówki',
  jezyn: 'jeżyny', jezynami: 'jeżyny',
  awokado: 'awokado',
  orzechow: 'orzechy włoskie', orzechami: 'orzechy włoskie',
  migdalow: 'migdały', migdalami: 'migdały',
  nerkowcow: 'nerkowce', nerkowcami: 'nerkowce',
  pieczarek: 'pieczarki', pieczarkami: 'pieczarki',
  hummusu: 'hummus', hummusem: 'hummus',
  tunczyka: 'tuńczyk', tunczykiem: 'tuńczyk',
  kabanosa: 'kabanosy', kabanosow: 'kabanosy',
  parowki: 'parówki', parowek: 'parówki',
};

const UNIT_PATTERNS: { key: string; labelPl: (qty: number) => string; re: RegExp }[] = [
  { key: 'g', labelPl: (q) => `${Math.round(q)}g`, re: /^(?:g|gr|gram|gramy|gramow|gramami)$/ },
  { key: 'ml', labelPl: (q) => `${Math.round(q)}ml`, re: /^(?:ml|mililitr|mililitry|mililitrow)$/ },
  { key: 'plaster', labelPl: (q) => (q === 1 ? '1 plaster' : `${q} plastry`), re: /^(?:plaster|plastrem|plastry|plastrow|plastrami|plastrze|plasterek|plasterka|plasterki|plasterkow|plasterkiem|plasterkami)$/ },
  { key: 'kostka', labelPl: (q) => (q === 1 ? '1 kostka' : `${q} kostki`), re: /^(?:kostka|kostki|kostke|kostek|kostka)$/ },
  { key: 'porcja', labelPl: (q) => (q === 1 ? '1 porcja' : `${q} porcje`), re: /^(?:porcja|porcje|porcji)$/ },
  { key: 'kawalek', labelPl: (q) => (q === 1 ? 'kawałek' : `${q} kawałki`), re: /^(?:kawalek|kawalkiem|kawalki|kawalkow|kawalkami|odrobina|odrobine|odrobinka|troche|troszke|cienko)$/ },
  { key: 'lyzeczka', labelPl: (q) => (q === 1 ? '1 łyżeczka' : `${q} łyżeczki`), re: /^(?:lyzeczka|lyzeczki|lyzeczke|lyzeczce|lyzeczek|lyzeczkami)$/ },
  { key: 'lyzka', labelPl: (q) => (q === 1 ? '1 łyżka' : `${q} łyżki`), re: /^(?:lyzka|lyzki|lyzke|lyzce|lyzek|lyzkami)$/ },
  { key: 'kromka', labelPl: (q) => (q === 1 ? '1 kromka' : `${q} kromki`), re: /^(?:kromka|kromki|kromke|kromek|kromkami|pajda|pajdy)$/ },
  { key: 'szklanka', labelPl: (q) => (q === 1 ? '1 szklanka' : `${q} szklanki`), re: /^(?:szklanka|szklanki|szklanke|szklanek|kubek|kubki|kubka)$/ },
  { key: 'garsc', labelPl: (q) => (q === 1 ? '1 garść' : `${q} garście`), re: /^(?:garsc|garsci|garscie|garscia)$/ },
  { key: 'opakowanie', labelPl: (q) => (q === 1 ? '1 opakowanie' : `${q} opakowania`), re: /^(?:opakowanie|opakowania|opakowan|paczka|paczki|puszka|puszki|butelka|butelki|sloik|sloiki)$/ },
  { key: 'szt', labelPl: (q) => (q === 1 ? '1 szt.' : `${q} szt.`), re: /^(?:szt|sztuka|sztuki|sztuk)$/ },
];

function matchUnit(foldedWord: string): (typeof UNIT_PATTERNS)[number] | null {
  for (const u of UNIT_PATTERNS) {
    if (u.re.test(foldedWord)) return u;
  }
  return null;
}

export function inferGramsForIngredient(unit: string, quantity: number, searchQuery: string, contextFolded = ''): number {
  const f = foldPolish(searchQuery);

  if (unit === 'g' || unit === 'ml') return Math.max(1, Math.round(quantity));

  if (unit === 'kostka') {
    if (/\b(?:twarog)/.test(f)) return Math.round(quantity * 250);
    if (/\b(?:masl)/.test(f)) return Math.round(quantity * 200);
    if (/\b(?:tofu)/.test(f)) return Math.round(quantity * 180);
    return Math.round(quantity * 100);
  }

  if (unit === 'porcja') {
    if (/\b(?:skyr|jogurt)/.test(f)) return Math.round(quantity * 150);
    if (/\b(?:serek wiejski)/.test(f)) return Math.round(quantity * 200);
    if (/\b(?:platk)/.test(f)) return Math.round(quantity * 60);
    if (/\b(?:ryz|makaron|kasz)/.test(f)) return Math.round(quantity * 80);
    if (/\b(?:parmezan)/.test(f)) return Math.round(quantity * 20);
    if (/\b(?:masl)/.test(f)) return Math.round(quantity * 10);
    return Math.round(quantity * 100);
  }

  if (unit === 'plaster') {
    if (/\b(?:ser|gouda|cheddar|edam|mozza)/.test(f)) return Math.round(quantity * 22);
    if (/\b(?:pomidor)/.test(f)) return Math.round(quantity * 15);
    if (/\b(?:ogorek)/.test(f)) return Math.round(quantity * 10);
    if (/\b(?:boczek|bekon)/.test(f)) return Math.round(quantity * 20);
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
    if (/\b(?:masl|oliw|olej|smalec|cukier)/.test(f)) return Math.round(quantity * 5);
    if (/\b(?:majonez|serek|maslo orzechow|ketchup|musztard)/.test(f)) return Math.round(quantity * 8);
    if (/\b(?:miod|dzem)/.test(f)) return Math.round(quantity * 12);
    return Math.round(quantity * 6);
  }

  if (unit === 'lyzka') {
    if (/\b(?:oliw|olej)/.test(f)) return Math.round(quantity * 10);
    if (/\b(?:masl|majonez|ketchup|musztard|jogurt|smietan|serek)/.test(f)) return Math.round(quantity * 15);
    if (/\b(?:maslo orzechow|miod|dzem)/.test(f)) return Math.round(quantity * 20);
    if (/\b(?:platk|kasz|ryz|mak|parmezan)/.test(f)) return Math.round(quantity * 10);
    return Math.round(quantity * 15);
  }

  if (unit === 'kromka') {
    if (/\b(?:tost)/.test(f)) return Math.round(quantity * 28);
    return Math.round(quantity * 35);
  }

  if (unit === 'szklanka') {
    if (/\b(?:mlek|kefir|jogurt|sok|wod|maslank|herbat)/.test(f)) return Math.round(quantity * 250);
    if (/\b(?:kaw)/.test(f)) return Math.round(quantity * 200);
    if (/\b(?:platk|ryz|kasz)/.test(f)) return Math.round(quantity * 120);
    return Math.round(quantity * 200);
  }

  if (unit === 'garsc') {
    if (/\b(?:orzech|migdal|nerkowc|pestk)/.test(f)) return Math.round(quantity * 30);
    if (/\b(?:rukol|szpinak|salat)/.test(f)) return Math.round(quantity * 25);
    if (/\b(?:borowk)/.test(f)) return Math.round(quantity * 50);
    return Math.round(quantity * 60);
  }

  if (unit === 'opakowanie') {
    if (/\b(?:jezyn|malin|borowk)/.test(f)) return Math.round(quantity * 125);
    if (/\b(?:skyr)/.test(f)) return Math.round(quantity * 150);
    if (/\b(?:jogurt)/.test(f)) return Math.round(quantity * 180);
    if (/\b(?:serek wiejski)/.test(f)) return Math.round(quantity * 200);
    if (/\b(?:tunczyk)/.test(f)) return Math.round(quantity * 120);
    return Math.round(quantity * 150);
  }

  // Context-aware implicit quantities
  if (/\b(?:mlek)/.test(f) && /\b(?:kaw|espresso|americano|herbat)/.test(contextFolded)) {
    return Math.round(quantity * 50);
  }
  if (/\b(?:cebul)/.test(f) && /\b(?:jajecznic|omlet)/.test(contextFolded)) {
    return Math.round(quantity * 40);
  }
  if (unit === 'szt' && /\b(?:wieloziarnist|pelnoziarnist)/.test(f)) return Math.round(quantity * 70);
  if (/\b(?:poznansk)/.test(f)) return Math.round(quantity * 75);
  if (/\b(?:kajzerk)/.test(f)) return Math.round(quantity * 55);
  if (/\b(?:grahamk)/.test(f)) return Math.round(quantity * 70);
  if (/\b(?:wieloziarnist|pelnoziarnist)/.test(f)) return Math.round(quantity * 70);
  if (/\b(?:tost)/.test(f)) return Math.round(quantity * 56);
  if (/\b(?:bulk)/.test(f)) return Math.round(quantity * 65);
  if (/\b(?:chleb)/.test(f)) return Math.round(quantity * 35);
  if (/\b(?:jajk|jajo)/.test(f)) return Math.round(quantity * 56);
  if (/\b(?:maslo orzechow)/.test(f)) return Math.round(quantity * 20);
  if (/\b(?:masl)/.test(f)) return Math.round(quantity * 10);
  if (/\b(?:oliw|olej)/.test(f)) return Math.round(quantity * 10);
  if (/\b(?:majonez|ketchup)/.test(f)) return Math.round(quantity * 15);
  if (/\b(?:musztard|serek smietankow|almette)/.test(f)) return Math.round(quantity * 15);
  if (/\b(?:cukier)/.test(f)) return Math.round(quantity * 5);
  if (/\b(?:miod)/.test(f)) return Math.round(quantity * 12);
  if (/\b(?:parmezan)/.test(f)) return Math.round(quantity * 20);
  if (/\b(?:migdal|orzech|nerkowc)/.test(f)) return Math.round(quantity * 30);
  if (/\b(?:borowk|malin|jezyn)/.test(f)) return Math.round(quantity * 60);
  if (/\b(?:skyr)/.test(f)) return Math.round(quantity * 150);
  if (/\b(?:jogurt)/.test(f)) return Math.round(quantity * 180);
  if (/\b(?:kurczak)/.test(f)) return Math.round(quantity * 150);
  if (/\b(?:ryz|makaron)/.test(f)) return Math.round(quantity * 80);
  if (/\b(?:szynk|poledwic|boczek|wedlin)/.test(f)) return Math.round(quantity * 20);
  if (/\b(?:ser zolt|gouda|cheddar)/.test(f)) return Math.round(quantity * 22);
  if (/\b(?:pomidor)/.test(f)) return Math.round(quantity * 45);
  if (/\b(?:ogorek kiszony)/.test(f)) return Math.round(quantity * 60);
  if (/\b(?:ogorek)/.test(f)) return Math.round(quantity * 30);
  if (/\b(?:cebul)/.test(f)) return Math.round(quantity * 50);
  if (/\b(?:salat|rukol)/.test(f)) return Math.round(quantity * 25);
  if (/\b(?:banan)/.test(f)) return Math.round(quantity * 120);
  if (/\b(?:jablk)/.test(f)) return Math.round(quantity * 180);
  if (/\b(?:awokado)/.test(f)) return Math.round(quantity * 70);
  if (/\b(?:platk)/.test(f)) return Math.round(quantity * 60);
  if (/\b(?:mlek|kaw)/.test(f)) return Math.round(quantity * 200);
  if (/\b(?:herbat)/.test(f)) return Math.round(quantity * 250);
  if (/\b(?:zup)/.test(f)) return Math.round(quantity * 350);
  return Math.round(quantity * 100);
}

function detectSizeModifier(raw: string): { multiplier: number; label?: string } {
  const f = foldPolish(raw);
  if (/\b(?:duzy|duza|duze|duzym|duzego|duzej|duzych|duzymi|gruby|gruba|grube|grubym|grubego|grubej|grubych|wielki|wielka|wielkie|wielkim|wielkiego|spory|spora|spore|sporym)\b/.test(f)) {
    return { multiplier: 1.4, label: 'duży' };
  }
  if (/\b(?:maly|mala|male|malym|malego|malej|malych|malymi|malutki|malutka|malutkim|cienki|cienka|cienkie|cienkim|cienkiego|cienkich|drobny|drobna|drobne|drobnym)\b/.test(f)) {
    return { multiplier: 0.7, label: 'mały' };
  }
  return { multiplier: 1 };
}

function lemmatizePolishPhrase(raw: string): string {
  let f = foldPolish(raw)
    .replace(/\b(?:na|z|ze|do|tego|od|dla|troche|troszke|warstwa|warstwe|cienkim|cienka|cienkie|cienki|cienkiego|cienkich|grubym|gruba|grube|gruby|grubego|grubych|grubo|cienko|smarowana|posmarowana|swiezy|swieza|swieze|swiezej|swiezym|duzy|duza|duze|duzym|duzego|duzej|duzych|duzymi|wielki|wielka|wielkie|wielkim|wielkiego|spory|spora|spore|sporym|maly|mala|male|malym|malego|malej|malych|malymi|malutki|malutka|malutkim|sredni|srednia|srednie|srednim|sredniego|sredniej|srednich|drobny|drobna|drobne|drobnym)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [re, replacement] of POLISH_LEMMA_PHRASES) {
    f = f.replace(re, replacement);
  }

  const words = f.split(' ').filter(Boolean);
  const mapped = words.map((w) => POLISH_WORD_LEMMAS[w] ?? w);

  const dedup: string[] = [];
  for (const part of mapped.join(' ').split(' ')) {
    if (part && dedup[dedup.length - 1] !== part) dedup.push(part);
  }
  return dedup.join(' ').trim();
}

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

function parseIngredientFragment(fragment: string, contextFolded: string): ParsedMealIngredient | null {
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
    const f0 = foldPolish(tokens[0]);
    if (/^\d+(?:[.,]\d+)?$/.test(f0)) {
      quantity = parseFloat(f0.replace(',', '.'));
      idx = 1;
    } else if (f0 in PL_NUMBERS) {
      quantity = PL_NUMBERS[f0];
      idx = 1;
    }

    if (idx < tokens.length) {
      const maybeUnit = matchUnit(foldPolish(tokens[idx]));
      if (maybeUnit) {
        unit = maybeUnit.key;
        unitObj = maybeUnit;
        idx++;
      }
    }
  }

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

  const sizeMod = unit === 'g' || unit === 'ml' ? { multiplier: 1 } : detectSizeModifier(fragment);
  const baseGrams = inferGramsForIngredient(unit, quantity, searchQuery, contextFolded);
  const inferredGrams = Math.max(1, Math.round(baseGrams * sizeMod.multiplier));
  const unitLabel = unitObj ? unitObj.labelPl(quantity) : (quantity === 1 ? '1 porcja' : `${quantity}×`);
  const portionLabel =
    unit === 'g' || unit === 'ml'
      ? `${inferredGrams}${unit}`
      : sizeMod.label
        ? `${unitLabel}, ${sizeMod.label} (${inferredGrams}g)`
        : `${unitLabel} (${inferredGrams}g)`;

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
 * (avoiding hijacking single cooked items like "stek rostbef 250g usmazony na masle").
 */
export function isMultiIngredientDescription(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 10) return false;
  const f = foldPolish(trimmed);
  const words = f.split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;

  // Single cooked meat/fish query ("stek rostbef 250g usmazony na masle") belongs to ProductLogSheet!
  if (/\b(?:usmazon\w*|ugotowan\w*|upieczon\w*|grillowan\w*|air ?fryer\w*|po obrobce|na surowo|medium|rare|well done)\b/.test(f) && !/[+,]|\s+i\s+/.test(f)) {
    return false;
  }

  if (/^(?:\d+\s+)?(?:kanapk\w*|jajecznic\w*|omlet\w*|owsiank\w*|salatk\w*|tost\w*|wrap\w*|tortill\w*|grzank\w*|makaron\w*|koktajl\w*|misk\w*|kaw\w*)\s+(?:z|ze|na)\b/.test(f)) {
    return true;
  }
  if (words.length >= 4 && (/[+,]/.test(trimmed) || /\s+(?:i|oraz|plus)\s+/.test(f))) {
    return true;
  }
  const unitHits = words.filter((w) => matchUnit(w) !== null).length;
  return unitHits >= 2;
}

export function parsePolishMealDescription(input: string): ParsedMealDescription {
  const originalText = input.trim();
  if (!originalText) {
    return { mealName: 'Mój posiłek', originalText: '', ingredients: [] };
  }
  const contextFolded = foldPolish(originalText);

  let mealName = 'Mój posiłek';
  let body = originalText;
  let wrapperKey: string | null = null;
  let wrapperQty = 1;

  const colonMatch = originalText.match(/^([^:]{2,35}):\s*(.+)$/);
  if (colonMatch) {
    mealName = colonMatch[1].trim();
    body = colonMatch[2].trim();
  } else {
    const withMatch = originalText.match(/^((?:\d+\s+|dwie\s+|dwa\s+|trzy\s+)?[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]+(?:\s+[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]+){0,2})\s+(?:z|ze)\s+(.+)$/i);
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
        const isShortPair = originalText.length <= 48 && !/[,+]|\s+(?:i|oraz|plus)\s+/i.test(originalText);
        mealName = isShortPair
          ? originalText.charAt(0).toUpperCase() + originalText.slice(1)
          : headRaw.charAt(0).toUpperCase() + headRaw.slice(1);
        body = `${headRaw}, ${withMatch[2].trim()}`;
      }
    } else {
      const firstWords = originalText.split(/[,+]/)[0].trim();
      mealName = firstWords.length <= 36 ? firstWords : `${firstWords.slice(0, 34)}…`;
    }
  }

  // Handle "owsianka na mleku z bananem" -> split "na mleku"
  const rawClauses = body
    .replace(/\s+(?:oraz|plus|a\s+takze|do\s+tego)\s+/gi, ' , ')
    .replace(/\s+i\s+/gi, ' , ')
    .replace(
      /\s+(?:na)\s+(?=(?:\d+|pol|pół|jedna|jedną|lyzeczk|łyżeczk|lyzk|łyżk|kawalk|kawałk|masl|masł|oliw|olej|smalc|bocz|mlek|wod))/gi,
      ' , ',
    )
    .replace(
      /\s+(?:z|ze)\s+(?=(?:\d+|pol|pół|plastr|kromk|kawalk|kawałk|lyzeczk|łyżeczk|lyzk|łyżk|szklank|garsc|garśc|pomidor|ogork|ogórk|ser|szynk|masl|masł|chleb|bulk|bułk|banan|mlek|bocz|cebul|papryk|majonez|ketchup|keczup|musztard|rukol|salat|sałat|awokado|miod|miód|jajk|kurczak|ryz|ryż|makaron|skyr|borowk|borówk|malin|orzech|cukier|cukr|sos|parmezan|mozzarell|oliw))/gi,
      ' , ',
    )
    .split(/[,;+]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const atomicFragments = rawClauses.flatMap(splitRunOnIngredients);

  const ingredients: ParsedMealIngredient[] = [];
  for (const frag of atomicFragments) {
    const parsed = parseIngredientFragment(frag, contextFolded);
    if (parsed) ingredients.push(parsed);
  }

  // Auto-prepend implied base ingredient for wrappers like kanapka/tosty/makaron/owsianka/jajecznica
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
