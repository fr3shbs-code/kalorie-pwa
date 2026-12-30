/**
 * Polish natural-language entry parser (deterministic, multi-pass).
 *
 * Examples handled:
 *   "stek rostbef 250g usmażony na maśle"
 *   "ćwiartka z kurczaka z air fryera 300g"
 *   "drożdżówka z serem Lidl"
 *   "2 jajka sadzone na oliwie", "pół opakowania skyru", "ryż 80 g na sucho",
 *   "pierś z kurczaka 1,5 kg pieczona", "kotlet schabowy panierowany 180g po usmażeniu"
 */
import type { CookingFatType, CookingMethod, MeatDoneness, WeightMode } from '../../contracts/types';
import { foldPolish } from '../search/text';
import { STORE_ALIASES } from '../search/search';

export interface ParsedNLEntry {
  rawInput: string;
  searchQuery: string;
  normalizedQuery: string;
  storeHint?: string;
  weightG?: number;
  unit?: 'g' | 'ml';
  portionMultiplier?: number;
  portionUnit?: 'szt' | 'opak' | 'porcja' | 'kromka' | 'lyzka' | 'lyzeczka' | 'szklanka' | 'puszka' | 'butelka';
  weightMode?: WeightMode;
  method: CookingMethod;
  fatType: CookingFatType;
  doneness?: MeatDoneness;
  breaded: boolean;
  boneIn?: boolean;
  confidence: number;
}

interface Rule<T> {
  re: RegExp;
  value: T;
}

// All patterns operate on folded text (ł->l, no diacritics, lowercase, single spaces).
const METHOD_RULES: Rule<CookingMethod>[] = [
  { re: /\b(air ?fryer\w*|airfryer\w*|frytkownic\w* beztluszczow\w*|frytkownic\w* powietrzn\w*|z af)\b/, value: 'air_fryer' },
  { re: /\b(grill\w*|grilowan\w*|z grilla|z rusztu|opiekan\w*)\b/, value: 'grill' },
  { re: /\b(na parze|parowan\w*|z parowaru)\b/, value: 'steam' },
  { re: /\b(pieczon\w*|upieczon\w*|z piekarnika|w piekarniku|piekarnik\w*|zapiekan\w*|pieczen)\b/, value: 'oven_bake' },
  { re: /\b(smazon\w*|usmazon\w*|podsmazon\w*|smazyc|smazone|z patelni|na patelni|patelni\w*|sadzon\w*|jajecznic\w*|frytowan\w*)\b/, value: 'pan_fry' },
  { re: /\b(gotowan\w*|ugotowan\w*|duszon\w*|z wody|w wodzie|blanszowan\w*|na twardo|na miekko|wywar\w*)\b/, value: 'boil' },
];

const FAT_RULES: Rule<CookingFatType>[] = [
  { re: /\b(spray\w*|sprayu|w sprayu|olej\w* w sprayu|psik\w*)\b/, value: 'spray' },
  { re: /\b(masl\w*|na masle|klarowan\w*|ghee)\b/, value: 'butter' },
  { re: /\b(oliw\w*)\b/, value: 'olive_oil' },
  { re: /\b(smalc\w*|smalec|na smalcu|slonin\w*)\b/, value: 'lard' },
  { re: /\b(olej\w*|na oleju|rzepakow\w*|slonecznikow\w*|kokosow\w* tluszcz)\b/, value: 'oil' },
  { re: /\b(bez tluszczu|na sucho bez|bez oleju|bez masla|beztluszczow\w*|na suchej patelni)\b/, value: 'none' },
];

const DONENESS_RULES: Rule<MeatDoneness>[] = [
  { re: /\b(medium ?rare|srednio krwist\w*|lekko krwist\w*)\b/, value: 'medium_rare' },
  { re: /\b(srednio wysmazon\w*)\b/, value: 'medium' },
  { re: /\b(well ?done|wysmazon\w*|dobrze wysmazon\w*|mocno wysmazon\w*)\b/, value: 'well_done' },
  { re: /\b(rare|krwist\w*)\b/, value: 'rare' },
  { re: /\b(medium)\b/, value: 'medium' },
];

const BREADED_RE = /\b(panierowan\w*|w panierce|panierk\w*|w bulce tartej|kotlet schabowy|schabowy|nuggets\w*|nuggetsy|strips\w*|kotlet panierowany)\b/;
const COOKED_WEIGHT_RE = /\b(po (usmazeniu|ugotowaniu|upieczeniu|obrobce|przygotowaniu|grillowaniu|zrobieniu)|gotow\w* waga|na talerzu|po obrobce termicznej|ugotowan\w* waga)\b/;
const RAW_WEIGHT_RE = /\b(na surowo|surow\w*|przed (smazeniem|gotowaniem|pieczeniem|obrobka)|na sucho)\b/;
const BONE_RE = /\b(z koscia|z kosci|cwiartk\w*|udk\w*|podudzi\w*|skrzydel\w*|skrzydelk\w*|nogi z kurczaka|noga z kurczaka)\b/;
const BONELESS_RE = /\b(bez kosci|filet\w*)\b/;

const NUM = '(\\d+(?:[.,]\\d+)?|pol|poltora|pol\\.)';
const WEIGHT_RE = new RegExp(`(?:^|\\s)${NUM}\\s?(kg|dag|dkg|g|gr|gram\\w*|ml|l|litr\\w*)\\b`);
const PORTION_RE = new RegExp(
  `(?:^|\\s)${NUM}\\s?(szt\\w*|sztuk\\w*|x|opak\\w*|opakowan\\w*|porcj\\w*|krom\\w*|lyzk\\w*|lyzek|lyzecz\\w*|szklan\\w*|puszk\\w*|puszek|butel\\w*)?(?=\\s|$)`,
);

const WORD_NUMBERS: Record<string, number> = {
  jeden: 1, jedna: 1, jedno: 1, jednym: 1,
  dwa: 2, dwie: 2, dwoch: 2, dwoma: 2,
  trzy: 3, trzech: 3, trzema: 3,
  cztery: 4, czterech: 4, czterema: 4,
  piec: 5, pieciu: 5, szesc: 6, szesciu: 6,
  siedem: 7, osiem: 8, dziewiec: 9, dziesiec: 10,
  pol: 0.5, polowa: 0.5, polowka: 0.5, poltora: 1.5, cwierc: 0.25,
};

function parseNum(s: string): number {
  if (s === 'pol' || s === 'pol.') return 0.5;
  if (s === 'poltora') return 1.5;
  return parseFloat(s.replace(',', '.'));
}

function portionUnitOf(u: string | undefined): ParsedNLEntry['portionUnit'] {
  if (!u) return 'szt';
  if (u.startsWith('opak')) return 'opak';
  if (u.startsWith('porcj')) return 'porcja';
  if (u.startsWith('krom')) return 'kromka';
  if (u.startsWith('lyzecz')) return 'lyzeczka';
  if (u.startsWith('lyz')) return 'lyzka';
  if (u.startsWith('szklan')) return 'szklanka';
  if (u.startsWith('pusz')) return 'puszka';
  if (u.startsWith('butel')) return 'butelka';
  return 'szt';
}

/** Words that describe preparation and must not pollute the product search query. */
const PREP_STOPWORDS = new Set([
  'usmazony', 'usmazona', 'usmazone', 'smazony', 'smazona', 'smazone', 'podsmazany', 'podsmazana',
  'na', 'z', 'ze', 'w', 'po', 'przed', 'i', 'oraz', 'do',
  'masle', 'maslem', 'oleju', 'olejem', 'oliwie', 'oliwa', 'oliwy', 'smalcu', 'sprayu', 'spray',
  'patelni', 'patelnia', 'air', 'fryer', 'fryera', 'airfryer', 'airfryera', 'frytkownicy', 'piekarnika', 'piekarniku',
  'grilla', 'grillowany', 'grillowana', 'grillowane', 'pieczony', 'pieczona', 'pieczone', 'upieczony', 'upieczona',
  'gotowany', 'gotowana', 'gotowane', 'ugotowany', 'ugotowana', 'ugotowane', 'duszony', 'duszona', 'duszone',
  'parze', 'parowany', 'parowana', 'surowo', 'surowy', 'surowa', 'surowe', 'sucho',
  'panierowany', 'panierowana', 'panierowane', 'panierce', 'medium', 'rare', 'krwisty', 'krwista',
  'wysmazony', 'wysmazona', 'well', 'done', 'usmazeniu', 'ugotowaniu', 'upieczeniu', 'obrobce', 'talerzu',
  'bez', 'tluszczu', 'koscia', 'kosci', 'mniej', 'wiecej', 'okolo', 'ok', 'jakies', 'zjadlem', 'zjadlam', 'zjedzone',
  'wypilem', 'wypilam', 'beztluszczowej', 'sadzone', 'sadzony', 'termicznej', 'gotowa', 'waga', 'gram', 'gramow',
]);

export function parsePolishNaturalLanguage(input: string): ParsedNLEntry {
  const rawInput = input ?? '';
  let text = ` ${foldPolish(rawInput)} `.replace(/\s+/g, ' ');
  // Keep commas/dots while folding Polish diacritics & ł so "1,5 łyżki" matches accurately
  const rawDiacriticFolded = rawInput
    .replace(/[łŁ]/g, 'l')
    .normalize('NFKD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase();
  // Re-attach decimal commas/dots with OR without spaces before Polish units
  // ("1,5kg" -> "1.5kg", "0,5  litra" -> "0.5 litra", "1,5  opakowania" -> "1.5 opakowania")
  text = text.replace(
    /(\d+)\s+(\d+)(\s*(?:kg|dag|dkg|g|gr|gram\w*|ml|l|litr\w*|opak\w*|szklan\w*|lyzk\w*|lyzek|lyzecz\w*|szt\w*)\b)/gi,
    (_m, a: string, b: string, u: string) => {
      const unitTrim = u.trim();
      const re = new RegExp(`(?:^|[^\\d])${a}[,.]${b}\\s*${unitTrim}\\b`, 'i');
      return re.test(rawDiacriticFolded) ? `${a}.${b}${u}` : `${a} ${b}${u}`;
    },
  );
  text = text.trim();
  let confidence = 0.4;

  // 1. Store
  let storeHint: string | undefined;
  for (const tok of text.split(' ')) {
    if (STORE_ALIASES[tok]) {
      storeHint = STORE_ALIASES[tok];
      break;
    }
  }

  // 2. Weight / volume
  let weightG: number | undefined;
  let unit: 'g' | 'ml' | undefined;
  let consumed = text;
  const wm = consumed.match(WEIGHT_RE);
  if (wm) {
    const n = parseNum(wm[1]);
    const u = wm[2];
    if (Number.isFinite(n) && n > 0) {
      if (u === 'kg') { weightG = n * 1000; unit = 'g'; }
      else if (u === 'dag' || u === 'dkg') { weightG = n * 10; unit = 'g'; }
      else if (u === 'ml') { weightG = n; unit = 'ml'; }
      else if (u === 'l' || u.startsWith('litr')) { weightG = n * 1000; unit = 'ml'; }
      else { weightG = n; unit = 'g'; }
      consumed = consumed.replace(wm[0], ' ');
      confidence += 0.2;
    }
  }

  // 3. Portion count (only when no explicit weight)
  let portionMultiplier: number | undefined;
  let portionUnit: ParsedNLEntry['portionUnit'];
  if (weightG === undefined) {
    const pm = consumed.match(PORTION_RE);
    if (pm) {
      const n = parseNum(pm[1]);
      if (Number.isFinite(n) && n > 0 && n < 100) {
        portionMultiplier = n;
        portionUnit = portionUnitOf(pm[2]);
        consumed = consumed.replace(pm[0], ' ');
        confidence += 0.1;
      }
    } else {
      const words = consumed.split(' ');
      const idx = words.findIndex((w) => WORD_NUMBERS[w] !== undefined);
      if (idx >= 0) {
        portionMultiplier = WORD_NUMBERS[words[idx]];
        const next = words[idx + 1];
        if (next && /^(szt|sztuk|opak|porcj|krom|lyz|szklan|pusz|butel)/.test(next)) {
          portionUnit = portionUnitOf(next);
          words.splice(idx, 2);
        } else {
          portionUnit = 'szt';
          words.splice(idx, 1);
        }
        consumed = words.join(' ');
      }
    }
  }

  // 4. Cooking attributes — NOTE: only 'na'/'w'/'bez' indicate cooking fat; 'z masłem' / 'z oliwą' can be cold ("kanapka z masłem", "sałatka z oliwą")!
  let method: CookingMethod = 'none';
  for (const r of METHOD_RULES) if (r.re.test(text)) { method = r.value; break; }
  let fatType: CookingFatType = 'none';
  let fatExplicit = false;
  const fatContext = /\b(na|w|bez)\s+(masl|oliw|olej|smalc|spray|tluszcz|suchej)\w*/.test(text) || /\bsprayu?\b/.test(text);
  let methodPre: CookingMethod = 'none';
  for (const r of METHOD_RULES) if (r.re.test(text)) { methodPre = r.value; break; }
  if (fatContext || methodPre !== 'none') {
    for (const r of FAT_RULES) if (r.re.test(text)) { fatType = r.value; fatExplicit = true; break; }
  }
  let doneness: MeatDoneness | undefined;
  for (const r of DONENESS_RULES) if (r.re.test(text)) { doneness = r.value; break; }
  const breaded = BREADED_RE.test(text);
  // "na maśle" alone implies pan-frying (cold "z masłem" already excluded above)
  if (method === 'none' && fatExplicit && fatType !== 'none') method = 'pan_fry';
  if (method === 'none' && breaded) method = 'pan_fry';
  if (method === 'none' && doneness) method = 'pan_fry';
  // pan frying breaded food without stated fat -> typical oil
  if (method === 'pan_fry' && !fatExplicit && breaded) fatType = 'oil';
  if (method !== 'none') confidence += 0.15;

  // 5. Weight mode
  let weightMode: WeightMode | undefined;
  if (COOKED_WEIGHT_RE.test(text)) weightMode = 'cooked';
  else if (RAW_WEIGHT_RE.test(text)) weightMode = 'raw';
  else if (method !== 'none' && /\b(usmazon\w*|ugotowan\w*|upieczon\w*|z air ?fryer\w*|z piekarnika|z grilla|z patelni)\b/.test(text)) {
    // "stek usmażony 250g" -> the user describes the finished dish -> cooked weight
    weightMode = 'cooked';
  }

  // 6. Bone
  let boneIn: boolean | undefined;
  if (BONELESS_RE.test(text)) boneIn = false;
  else if (BONE_RE.test(text)) boneIn = true;

  // 7. Search query = remaining meaningful tokens
  const storeTokens = new Set(Object.keys(STORE_ALIASES));
  const DISH_WORDS = new Set(['kotlet', 'schabowy', 'pieczen', 'jajecznica', 'nuggetsy', 'nuggets', 'frytki', 'zapiekanka', 'grillowe']);
  // A lone fat word ("masło 10g") is the product itself, not a cooking fat.
  const fatIsProduct = method === 'none' && !breaded;
  const isMethodWord = (t: string) => METHOD_RULES.some((r) => r.re.test(` ${t} `));
  const isFatWord = (t: string) => FAT_RULES.some((r) => r.re.test(` ${t} `));
  const queryTokens = consumed
    .split(' ')
    .filter(Boolean)
    .filter((t) => !storeTokens.has(t))
    .filter((t) => !/^\d+$/.test(t))
    .filter((t) => DISH_WORDS.has(t) || !PREP_STOPWORDS.has(t) || (fatIsProduct && isFatWord(t)))
    .filter((t) => DISH_WORDS.has(t) || !isMethodWord(t))
    .filter((t) => fatIsProduct || !isFatWord(t));
  if (fatIsProduct && fatExplicit) {
    // "masło 10 g" — product is the fat itself, no cooking
    fatType = 'none';
  }
  // Keep bone/cut descriptors like "cwiartka" in the query (they identify the product)
  const searchTokens = queryTokens.length ? queryTokens : consumed.split(' ').filter(Boolean);
  const normalizedQuery = searchTokens.join(' ').trim();

  // Build a human-ish search query out of original words when possible
  const searchQuery = normalizedQuery;
  if (normalizedQuery.length >= 3) confidence += 0.1;
  if (storeHint) confidence += 0.05;

  return {
    rawInput,
    searchQuery,
    normalizedQuery,
    storeHint,
    weightG: weightG !== undefined ? Math.round(weightG * 10) / 10 : undefined,
    unit,
    portionMultiplier,
    portionUnit,
    weightMode,
    method,
    fatType,
    doneness,
    breaded,
    boneIn,
    confidence: Math.min(1, Math.round(confidence * 100) / 100),
  };
}
