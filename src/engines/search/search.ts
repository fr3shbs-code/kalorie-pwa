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
  buła: 'bulka',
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
  const maxTypos = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  for (const t of entryTokens) {
    if (t === q) return 10;
    if (t.startsWith(q)) {
      best = Math.max(best, q.length >= 3 ? 7 : 4);
      continue;
    }
    // Polish inflection: "kurczaka" vs "kurczak", "ziemniakow" vs "ziemniaki"
    if (q.length >= 5 && t.length >= 4) {
      let common = 0;
      const lim = Math.min(q.length, t.length);
      while (common < lim && q.charCodeAt(common) === t.charCodeAt(common)) common++;
      if (common >= 4 && common >= Math.min(q.length, t.length) - 3) {
        best = Math.max(best, 6);
        continue;
      }
    }
    if (maxTypos > 0 && best < 5 && Math.abs(t.length - q.length) <= maxTypos) {
      const d = editDistance(q, t, maxTypos);
      if (d <= maxTypos) best = Math.max(best, d === 1 ? 5 : 3);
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

export function isCuratedStaple(e: SearchIndexEntry): boolean {
  if (!e.id.startsWith('usda_')) return false;
  const head = e.n.split('(')[0];
  return !head.includes(',');
}

export function rankEntries(
  tokens: string[],
  entries: Iterable<SearchIndexEntry>,
  opts: SearchOptions = {},
): SearchResult[] {
  const limit = opts.limit ?? 30;
  const minMatched = tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length * 0.6);
  const seen = new Set<string>();
  const results: SearchResult[] = [];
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
    // name-start bonus (query's first token matches the first word of the display name)
    const nameFirst = toks[0];
    if (nameFirst && tokens[0] && nameFirst.startsWith(tokens[0])) score += 3;
    if (isCuratedStaple(e)) {
      score += opts.preferCookable ? 10 : 5;
    } else if (e.id.startsWith('usda_')) {
      score -= 2;
    }
    if (opts.storeHint) {
      if (e.s.includes(opts.storeHint)) score += 8;
      else score -= 3;
    }
    const boost = opts.personalBoost?.get(e.id);
    if (boost) score += Math.min(12, boost);
    // Prefer concise names
    score -= Math.min(4, toks.length / 6);
    results.push({ entry: e, score, matchedTokens: matched });
  }
  results.sort((a, b) => b.matchedTokens - a.matchedTokens || b.score - a.score || a.entry.n.length - b.entry.n.length);
  return results.slice(0, limit);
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
