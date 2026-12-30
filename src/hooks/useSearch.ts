import { useEffect, useRef, useState } from 'react';
import { parsePolishNaturalLanguage, type ParsedNLEntry } from '../engines/nlp/parser';
import type { SearchResult } from '../engines/search/search';
import type { CatalogRepository } from '../storage/catalogRepo';

export function useSearch(
  catalog: CatalogRepository,
  personalBoost: Map<string, number>,
) {
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchHits, setSearchHits] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [parsedNl, setParsedNl] = useState<ParsedNLEntry | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchReqRef = useRef(0);

  // Debounced sharded fuzzy search + Polish NL parsing (loads <= 3 shards per query!)
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      searchReqRef.current++;
      setSearchHits([]);
      setParsedNl(null);
      setSearching(false);
      return;
    }
    const nl = parsePolishNaturalLanguage(q);
    const hasNlAttrs =
      nl.weightG !== undefined ||
      nl.portionMultiplier !== undefined ||
      nl.weightMode !== undefined ||
      nl.boneIn !== undefined ||
      nl.method !== 'none' ||
      nl.fatType !== 'none' ||
      nl.breaded ||
      !!nl.storeHint;
    setParsedNl(hasNlAttrs ? nl : null);

    const reqId = ++searchReqRef.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const searchTerm = nl.normalizedQuery || q;
        const res = await catalog.search(searchTerm, {
          limit: 20,
          storeHint: nl.storeHint,
          preferCookable: nl.method !== 'none',
          personalBoost,
        });
        if (searchReqRef.current === reqId) setSearchHits(res.results);
      } catch {
        if (searchReqRef.current === reqId) setSearchHits([]);
      } finally {
        if (searchReqRef.current === reqId) setSearching(false);
      }
    }, 180);
    return () => {
      clearTimeout(timer);
    };
  }, [query, catalog, personalBoost]);

  return {
    query,
    setQuery,
    searchFocused,
    setSearchFocused,
    searchHits,
    searching,
    parsedNl,
    searchInputRef,
  };
}
