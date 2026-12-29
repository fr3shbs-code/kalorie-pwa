/**
 * Sharded fuzzy search over the 4-layer catalog.
 *
 *  - routeQueryShards(): exact TypeScript mirror of etl/common.py::route_query_shards
 *    (guarantees <= 3 search shards per query, never loads the whole catalog).
 *  - searchCatalog(): loads only the routed shards through an injected loader
 *    (IndexedDB/LRU-backed in the app, fs-backed in tests) and ranks entries with
 *    typo tolerance, Polish inflection stemming, colloquial synonyms and store hints.
 */
import type { SearchIndexEntry, ShardMeta } from '../../contracts/types';
import { editDistance, foldPolish, POLISH_SEARCH_STOPWORDS, tokenize } from './text';

export const MAX_SHARDS_PER_QUERY = 3;

/** depth-limited prefix key (mirror of prefix_at in ETL). */
export function prefixAt(tok: string, depth: number): string {
  if (!tok || !(tok[0] >= 'a' && tok[0] <= 'z')) {
    if (depth === 1) return '09';
    if (tok && tok[0] >= '0' && tok[0] <= '9') return tok[0];
    return '09_';
  }
  if (depth === 1) return tok[0];
  let out = tok[0];
  for (let i = 1; i < depth; i++) {
    const ch = tok[i];
    out += ch !== undefined && ch >= 'a' && ch <= 'z' ? ch : '_';
  }
  return out;
}

export interface RoutingTable {
  prefixToShard: Map<string, string>;
  topToShards: Map<string, ShardMeta[]>;
  maxPrefixLen: number;
}

export function buildRoutingTable(searchShards: ShardMeta[]): RoutingTable {
  const prefixToShard = new Map<string, string>();
  const topToShards = new Map<string, ShardMeta[]>();
  let maxPrefixLen = 3;
  for (const meta of searchShards) {
    const top = meta.prefix ?? '';
    if (!topToShards.has(top)) topToShards.set(top, []);
    topToShards.get(top)!.push(meta);
    for (const p of meta.prefixes ?? [top]) {
      prefixToShard.set(p, meta.id);
      if (p.length > maxPrefixLen && p !== '09_') maxPrefixLen = p.length;
    }
  }
  return { prefixToShard, topToShards, maxPrefixLen };
}

export function queryTokens(query: string): string[] {
  const raw = tokenize(foldPolish(query));
  const filtered = raw.filter((t) => !POLISH_SEARCH_STOPWORDS.has(t));
  const tokens = filtered.length ? filtered : raw;
  return [...new Set(tokens)];
}

export function routeQueryShards(
  query: string,
  table: RoutingTable,
  maxShards = MAX_SHARDS_PER_QUERY,
): string[] {
  const uniq = queryTokens(query);
  if (!uniq.length) return [];
  // stable sort by descending length (Python sort is stable as well)
  const selected = uniq
    .map((t, i) => ({ t, i }))
    .sort((a, b) => b.t.length - a.t.length || a.i - b.i)
    .map((x) => x.t)
    .slice(0, maxShards);

  const { prefixToShard, topToShards, maxPrefixLen } = table;
  const routed: string[] = [];
  const add = (sid: string | undefined | null) => {
    if (sid && !routed.includes(sid) && routed.length < maxShards) routed.push(sid);
  };
  const rangeFallback = (tok: string, top: string): string | null => {
    for (const meta of topToShards.get(top) ?? []) {
      if (meta.minPrefix !== undefined && meta.maxPrefix !== undefined && meta.minPrefix <= tok && tok <= meta.maxPrefix) {
        return meta.id;
      }
    }
    return null;
  };

  for (const tok of selected) {
    if (routed.length >= maxShards) break;
    if (!(tok[0] >= 'a' && tok[0] <= 'z')) {
      add(prefixToShard.get(tok[0]) ?? prefixToShard.get('09_') ?? prefixToShard.get('09') ?? rangeFallback(tok, '09'));
      continue;
    }
    const p1 = tok[0];
    if (tok.length >= 3) {
      let sid: string | undefined | null;
      for (let d = maxPrefixLen; d > 0; d--) {
        sid = prefixToShard.get(prefixAt(tok, d));
        if (sid) break;
      }
      if (!sid) sid = rangeFallback(tok, p1);
      add(sid);
    } else if (tok.length === 2) {
      const p2 = prefixAt(tok, 2);
      const sid = prefixToShard.get(p2) ?? prefixToShard.get(p1);
      if (sid) add(sid);
      else {
        const hi = tok + 'zzzz';
        let matched = false;
        for (const meta of topToShards.get(p1) ?? []) {
          if (meta.minPrefix !== undefined && meta.maxPrefix !== undefined && meta.minPrefix <= hi && meta.maxPrefix >= tok) {
            add(meta.id);
            matched = true;
            if (routed.length >= maxShards) break;
          }
        }
        if (!matched) {
          for (const [p, s] of [...prefixToShard.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (p.startsWith(p2)) {
              add(s);
              if (routed.length >= maxShards) break;
            }
          }
        }
      }
    } else {
      const sid = prefixToShard.get(p1);
      if (sid) add(sid);
      else {
        for (const meta of topToShards.get(p1) ?? []) {
          add(meta.id);
          if (routed.length >= maxShards) break;
        }
      }
    }
  }
  return routed;
}

/* ------------------------------------------------------------------ */
/* Colloquial synonyms (applied before routing)                        */
/* ------------------------------------------------------------------ */

/** Folded colloquial token → folded canonical replacement (may be multi-token). */
export const COLLOQUIAL_SYNONYMS: Record<string, string> = {
  ziemniory: 'ziemniaki',
  kartofle: 'ziemniaki',
  kartofel: 'ziemniak',
  pyry: 'ziemniaki',
  grule: 'ziemniaki',
  cycek: 'piers kurczaka',
  cycki: 'piers kurczaka',
  kurak: 'kurczak',
  kurczok: 'kurczak',
  parowa: 'parowki',
  parowy: 'parowki',
  jajo: 'jajko',
  jaja: 'jajka',
  jajca: 'jajka',
  kola: 'cola',
  koka: 'coca cola',
  piwko: 'piwo',
  browar: 'piwo',
  kawka: 'kawa',
  herbatka: 'herbata',
  bulka: 'bulka',
  bula: 'bulka',
  schabowy: 'schab',
  mielony: 'mielone',
  frytasy: 'frytki',
  makaronik: 'makaron',
  ryzyk: 'ryz',
  serek: 'serek',
  jogurcik: 'jogurt',
  czekolada: 'czekolada',
  czeko: 'czekolada',
  monster: 'monster energy',
  redbul: 'red bull',
  kebs: 'kebab',
  kebsik: 'kebab',
  hotdog: 'hot dog',
  rostbefik: 'rostbef',
  stek: 'stek',
  skyrek: 'skyr',
  owsianka: 'platki owsiane',
  ketchupik: 'ketchup',
  // Short Polish genitive/plural inflections that prefix matching misses
  kawy: 'kawa',
  kawe: 'kawa',
  wody: 'woda',
  wode: 'woda',
  piwa: 'piwo',
  mleka: 'mleko',
  masla: 'maslo',
  maslem: 'maslo',
  maki: 'maka',
  jajek: 'jajko',
  jajkiem: 'jajko',
  ryby: 'ryba',
  rybe: 'ryba',
  ogorka: 'ogorek',
  ogorkiem: 'ogorek',
  pomidora: 'pomidor',
  banana: 'banan',
  chleba: 'chleb',
  sera: 'ser',
  serem: 'ser',
  szynki: 'szynka',
  kurczaka: 'kurczak',
  ryzu: 'ryz',
};

/** Store aliases (folded) → canonical chain name. */
export const STORE_ALIASES: Record<string, string> = {
  biedronka: 'Biedronka',
  biedra: 'Biedronka',
  biedronki: 'Biedronka',
  biedronce: 'Biedronka',
  lidl: 'Lidl',
  lidla: 'Lidl',
  lidlu: 'Lidl',
  zabka: 'Żabka',
  zabki: 'Żabka',
  zabce: 'Żabka',
  kaufland: 'Kaufland',
  kauflandu: 'Kaufland',
  kaufa: 'Kaufland',
  intermarche: 'Intermarché',
  intermarszu: 'Intermarché',
  inter: 'Intermarché',
  auchan: 'Auchan',
  auchanu: 'Auchan',
  oszon: 'Auchan',
  dino: 'Dino',
  carrefour: 'Carrefour',
  carrefoura: 'Carrefour',
  karfur: 'Carrefour',
};

export function expandSynonyms(foldedTokens: string[]): string[] {
  const out: string[] = [];
  for (const t of foldedTokens) {
    const rep = COLLOQUIAL_SYNONYMS[t];
    if (rep) out.push(...rep.split(' '));
    else out.push(t);
  }
  return [...new Set(out)];
}

/** Extracts store hints from a folded query, returning remaining tokens. */
export function extractStoreHint(foldedTokens: string[]): { store?: string; rest: string[] } {
  let store: string | undefined;
  const rest: string[] = [];
  for (const t of foldedTokens) {
    const s = STORE_ALIASES[t];
    if (s && !store) store = s;
    else if (!s) rest.push(t);
  }
  return { store, rest };
}

/* ------------------------------------------------------------------ */
/* Ranking                                                             */
/* ------------------------------------------------------------------ */

export interface SearchResult {
  entry: SearchIndexEntry;
  score: number;
  matchedTokens: number;
}

export interface SearchOptions {
  limit?: number;
  storeHint?: string;
  /** True when NL input specifies a cooking method (prefers raw cookable staples). */
  preferCookable?: boolean;
  /** Product IDs the user logs often -> boosted (habit-aware ranking). */
  personalBoost?: Map<string, number>;
}

export type ShardLoader = (shardId: string) => Promise<SearchIndexEntry[]>;

function tokenMatchScore(q: string, entryTokens: string[]): number {
  let best = 0;
  // Allow 1 typo even for 4–5 letter Polish words ("wdoa", "mleok", "chlb", "buka", "twarg")
  const maxTypos = q.length >= 9 ? 2 : q.length >= 4 ? 1 : 0;
  for (const t of entryTokens) {
    if (t === q) return 10;
    if (t.startsWith(q)) {
      // Guard against misleading short prefix matches (e.g. "piwo" -> "piwoszki", "maslo" -> "maslanka")
      if (q === 'piwo' && t.startsWith('piwosz')) continue;
      if ((q === 'maslo' || q === 'masla') && t.startsWith('maslank')) continue;
      best = Math.max(best, q.length >= 3 ? 7 : 4);
      continue;
    }
    // Tight Polish inflection match (e.g. "jeżyna" <-> "jeżyny", "drożdżówka" <-> "drożdżówki")
    if (q.length >= 5 && t.length >= 5) {
      let common = 0;
      const lim = Math.min(q.length, t.length);
      while (common < lim && q.charCodeAt(common) === t.charCodeAt(common)) common++;
      const minLen = Math.min(q.length, t.length);
      if (common >= 5 && minLen - common <= 1 && Math.max(q.length, t.length) - common <= 3) {
        best = Math.max(best, 6.5);
        continue;
      }
    }
    if (maxTypos > 0 && best < 4 && Math.abs(t.length - q.length) <= maxTypos) {
      const d = editDistance(q, t, maxTypos);
      if (d <= maxTypos) best = Math.max(best, d === 1 ? (q.length <= 5 ? 3.5 : 4) : 2.5);
    }
  }
  return best;
}

const ENTRY_TOKENS = new WeakMap<SearchIndexEntry, string[]>();
function entryTokens(e: SearchIndexEntry): string[] {
  let toks = ENTRY_TOKENS.get(e);
  if (!toks) {
    toks = tokenize(e.nf);
    if (e.b) toks.push(...tokenize(foldPolish(e.b)));
    ENTRY_TOKENS.set(e, toks);
  }
  return toks;
}

/** Curated Polish USDA raw staples from etl/config/usda_category_map.json (deduped against polishStaples.ts). */
export const CURATED_POLISH_USDA_IDS: ReadonlySet<string> = new Set([
  'usda_174002', 'usda_171767', 'usda_173057', 'usda_174030', 'usda_171077',
  'usda_172378', 'usda_172385', 'usda_172373', 'usda_174515', 'usda_168263',
  'usda_168249', 'usda_167849', 'usda_175167', 'usda_171955', 'usda_170026',
  'usda_169703', 'usda_168927', 'usda_169738', 'usda_170685', 'usda_170284',
  'usda_169702', 'usda_173904', 'usda_171413', 'usda_172336', 'usda_171401',
  'usda_169761', 'usda_174928', 'usda_172754', 'usda_170379', 'usda_168462',
  'usda_170393', 'usda_168409', 'usda_170108', 'usda_168114', 'usda_171267',
  'usda_171241', 'usda_172684', 'usda_171890', 'usda_173647',
]);

const NON_LATIN_SCRIPT_RE = /[А-Яа-яЁёІіЇїЄєΑ-Ωα-ω\u0600-\u06FF\u4E00-\u9FFF]/;
const POLISH_DIACRITICS_RE = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
const FOREIGN_WORD_RE =
  /\b(poulet|fromage|beurre|oignon|jambon|yaourt|sucre|lait|sans|avec|aux|nature|boisson|biscuits|chocolat|pain|viande|poisson|légumes|hähnchen|käse|milch|schinken|zucker|vollkorn|fleisch|wurst|kartoffel|joghurt|brot|sahne|gemüse|leche|queso|pollo|azúcar|harina|galletas|chicken|beef|pork|turkey|cheese|butter|bread|milk|sugar|flour|roasted|boiled|cooked|drained|canned|frozen|sliced|fresh|organic|unsweetened|sweetened|flavoured|flavored|flavour|flavor|powder|spread|sausage|salad|stew|sauce|soup|beans|seeds|mature|raw|with|without|and|the|for|from)\b/i;

/** Derivative/flavored product markers demoted unless the user explicitly searched for them. */
const FLAVORED_DERIVATIVE_RE =
  /\b(o smaku|w sosie|oblane|w czekoladzie|w syropie|w zelu|piwo|zelki|ciastka|ciasteczka|lody|kisiel|budyn|galaretka|syrop|nektar|sok|smoothie|musli|pancakes|wafle|konfitura|dzem|herbata|tarta)\b/;

export function isCuratedStaple(e: SearchIndexEntry): boolean {
  return e.d === '__staple__' || CURATED_POLISH_USDA_IDS.has(e.id);
}

/** Returns true for non-Polish USDA entries, non-Latin scripts, or clearly foreign non-590 OFF titles. */
export function isForeignEntry(e: SearchIndexEntry, queryTokenSet?: ReadonlySet<string>): boolean {
  if (e.d === '__custom__' || e.d === '__staple__') return false;
  if (e.id.startsWith('usda_')) return !CURATED_POLISH_USDA_IDS.has(e.id);
  if (NON_LATIN_SCRIPT_RE.test(e.n)) return true;
  if (POLISH_DIACRITICS_RE.test(e.n)) return false;
  // Polish EAN 590* products often include English marketing words ("No Sugar", "With Caramel") — keep them!
  if (e.e?.startsWith('590')) return false;
  const m = e.n.match(FOREIGN_WORD_RE);
  if (m && !(queryTokenSet && queryTokenSet.has(foldPolish(m[0])))) {
    return true;
  }
  return false;
}

export function rankEntries(
  tokens: string[],
  entries: Iterable<SearchIndexEntry>,
  opts: SearchOptions = {},
): SearchResult[] {
  const limit = opts.limit ?? 30;
  const minMatched = tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length * 0.6);
  const queryTokenSet = new Set(tokens);
  const foldedQuery = tokens.join(' ');
  const seen = new Set<string>();
  const polishResults: SearchResult[] = [];
  const foreignFallback: SearchResult[] = [];

  for (const e of entries) {
    if (seen.has(e.id)) continue;
    const toks = entryTokens(e);
    let score = 0;
    let matched = 0;
    for (const q of tokens) {
      const s = tokenMatchScore(q, toks);
      if (s > 0) {
        matched++;
        score += s;
      }
    }
    if (matched < Math.max(1, minMatched)) continue;
    seen.add(e.id);

    const foreign = isForeignEntry(e, queryTokenSet);
    const displayHead = foldPolish(e.n.split('(')[0]);
    const headTokens = tokenize(displayHead);
    const nameFirst = headTokens[0] ?? toks[0];
    if (nameFirst && tokens[0] && tokenMatchScore(tokens[0], [nameFirst]) >= 6.5) score += 3;

    // Strong boost when the primary display name IS the searched food (including inflections!)
    if (displayHead === foldedQuery) {
      score += 12;
    } else if (
      headTokens.length <= tokens.length + 1 &&
      tokens.every((q) => tokenMatchScore(q, headTokens) >= 6.5)
    ) {
      score += 7;
    }

    // Demote flavored/candy/beer/juice/breadcrumbs derivatives if the user didn't ask for them
    const derivMatch = displayHead.match(FLAVORED_DERIVATIVE_RE);
    if (derivMatch && !foldedQuery.includes(derivMatch[0]) && !(derivMatch[0] === 'ciasteczka' && foldedQuery.includes('ciastk'))) {
      score -= 5;
    }

    if (e.d === '__custom__') {
      score += 10;
    } else if (isCuratedStaple(e)) {
      // When user explicitly asked for a store (e.g. "drożdżówka lidl"), let actual store items win!
      score += opts.storeHint ? 2 : opts.preferCookable ? 11 : 7;
    } else if (foreign) {
      score -= 8;
    } else {
      if (e.s.length > 0) score += 2.5;
      if (e.e?.startsWith('590')) score += 1.5;
      if (POLISH_DIACRITICS_RE.test(e.n)) score += 1;
    }

    if (opts.storeHint) {
      if (e.s.includes(opts.storeHint)) score += 10;
      else if (isCuratedStaple(e)) score += 0.5;
      else score -= 3;
    }
    const boost = opts.personalBoost?.get(e.id);
    if (boost) score += Math.min(8, boost);
    score -= Math.min(4, headTokens.length / 3);

    const item = { entry: e, score, matchedTokens: matched };
    if (foreign) foreignFallback.push(item);
    else polishResults.push(item);
  }

  const cmp = (a: SearchResult, b: SearchResult) =>
    b.matchedTokens - a.matchedTokens || b.score - a.score || a.entry.n.length - b.entry.n.length;
  polishResults.sort(cmp);
  if (polishResults.length > 0) return polishResults.slice(0, limit);
  foreignFallback.sort(cmp);
  return foreignFallback.slice(0, limit);
}

export interface PreparedQuery {
  tokens: string[];
  storeHint?: string;
  routingQuery: string;
}

export function prepareQuery(query: string): PreparedQuery {
  const folded = tokenize(foldPolish(query));
  const { store, rest } = extractStoreHint(folded);
  const expanded = expandSynonyms(rest);
  const filtered = expanded.filter((t) => !POLISH_SEARCH_STOPWORDS.has(t));
  const tokens = filtered.length ? filtered : expanded;
  return { tokens, storeHint: store, routingQuery: tokens.join(' ') };
}

export async function searchCatalog(
  query: string,
  table: RoutingTable,
  loader: ShardLoader,
  opts: SearchOptions = {},
): Promise<{ results: SearchResult[]; shardsLoaded: string[]; storeHint?: string }> {
  const prepared = prepareQuery(query);
  const storeHint = opts.storeHint ?? prepared.storeHint;
  if (!prepared.tokens.length) {
    // store-only query, e.g. "biedronka": route on the store word itself
    if (storeHint) {
      const t = foldPolish(storeHint);
      const shardIds = routeQueryShards(t, table);
      const entries = (await Promise.all(shardIds.map(loader))).flat();
      const res = rankEntries([t], entries, { ...opts, storeHint });
      return { results: res, shardsLoaded: shardIds, storeHint };
    }
    return { results: [], shardsLoaded: [] };
  }
  const shardIds = routeQueryShards(prepared.routingQuery, table);
  const shards = await Promise.all(shardIds.map(loader));
  const results = rankEntries(prepared.tokens, shards.flat(), { ...opts, storeHint });
  return { results, shardsLoaded: shardIds, storeHint };
}
