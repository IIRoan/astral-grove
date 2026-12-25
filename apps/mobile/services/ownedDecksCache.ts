import type { QueryClient } from '@tanstack/react-query';
import type { DeckState } from '@/lib/deck-types';
import { applyDeckStateIfNewerToCache, setDeckDetailCache } from '@/lib/deck-state';
import {
  persistOwnedDecks,
  readPersistedOwnedDecks,
} from '@/services/deckCacheService';
import {
  flushRemoteDeckSave,
  getDeck,
  hasPendingDeckSave,
  listDecks,
} from '@/services/deckService';
import { deckQueryKeys } from '@/src/api/queryKeys';

/** Load a deck without replacing edits made while the request was running. */
export async function fetchDeckDetail(
  queryClient: QueryClient,
  deckId: string
): Promise<DeckState | null> {
  const cached = () =>
    queryClient.getQueryData<DeckState | null>(deckQueryKeys.detail(deckId));
  // Send unsaved edits first: a save finishing during the load would leave no trace of them.
  await flushRemoteDeckSave(deckId).catch(() => null);
  const before = cached();
  const loaded = await getDeck(deckId);
  const current = cached();
  if (!current || (current === before && !hasPendingDeckSave(deckId))) return loaded;
  // A copy taken from the deck list has no versions.
  return !current.versions && loaded?.versions
    ? { ...current, versions: loaded.versions }
    : current;
}

/** Take over the server's copy after a save, unless a newer edit is still on its way. */
export function applySavedDeck(
  queryClient: QueryClient,
  sent: DeckState,
  saved: DeckState
): void {
  if (hasPendingDeckSave(saved.id)) return;
  const current = queryClient.getQueryData<DeckState | null>(
    deckQueryKeys.detail(saved.id)
  );
  // The server answers with its active version, which may not be the one sent or on screen.
  const versions = [sent, saved, current].flatMap((deck) => deck?.versionId ?? []);
  if (new Set(versions).size > 1) return;
  setDeckDetailCache(queryClient, saved);
}

function seedDeckDetailCaches(queryClient: QueryClient, decks: DeckState[]): void {
  for (const deck of decks) {
    const current = queryClient.getQueryData<DeckState | null>(
      deckQueryKeys.detail(deck.id)
    );
    if (current && !deck.versions?.length) continue;
    applyDeckStateIfNewerToCache(queryClient, deck.id, deck);
  }
}

function isDeckDetailQueryKey(
  queryKey: readonly unknown[]
): queryKey is readonly ['decks', string] {
  return (
    queryKey.length === 2 &&
    queryKey[0] === 'decks' &&
    typeof queryKey[1] === 'string' &&
    queryKey[1] !== 'list' &&
    queryKey[1] !== 'browse'
  );
}

/** Drop detail caches for decks removed on another device. */
export function pruneMissingDeckDetailCaches(
  queryClient: QueryClient,
  decks: DeckState[]
): void {
  const keep = new Set(decks.map((deck) => deck.id));
  for (const [queryKey] of queryClient.getQueriesData({
    queryKey: deckQueryKeys.all,
  })) {
    if (!isDeckDetailQueryKey(queryKey)) continue;
    if (keep.has(queryKey[1])) continue;
    queryClient.removeQueries({ queryKey });
  }
}

export async function fetchOwnedDecks(queryClient: QueryClient): Promise<DeckState[]> {
  const decks = await listDecks({ source: 'owned' });
  seedDeckDetailCaches(queryClient, decks);
  pruneMissingDeckDetailCaches(queryClient, decks);
  await persistOwnedDecks(decks);
  return decks;
}

/** Seed owned-deck list (+ detail) caches from AsyncStorage before network. */
export async function hydrateOwnedDecksCache(queryClient: QueryClient): Promise<void> {
  const cached = await readPersistedOwnedDecks();
  if (!cached?.length) return;
  if (!queryClient.getQueryData<DeckState[]>(deckQueryKeys.list('owned'))) {
    // updatedAt: 0 keeps disk seed stale so bootstrap/list always refetch.
    queryClient.setQueryData(deckQueryKeys.list('owned'), cached, {
      updatedAt: 0,
    });
  }
  seedDeckDetailCaches(queryClient, cached);
}

/** Always hit the network so deletes from other devices replace disk hydrate. */
export function prefetchOwnedDecks(queryClient: QueryClient): Promise<void> {
  return queryClient
    .fetchQuery({
      queryKey: deckQueryKeys.list('owned'),
      queryFn: () => fetchOwnedDecks(queryClient),
      staleTime: 0,
    })
    .then(() => undefined);
}
