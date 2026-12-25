import { useFocusEffect } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { DeckState } from '@/lib/deck-types';
import { deckQueryKeys } from '@/src/api/queryKeys';
import { useDeckLiveLegality } from '@/hooks/useBanDatesByVariant';
import { setDeckDetailCache } from '@/lib/deck-state';
import {
  flushRemoteDeckSave,
  getDeck,
  hasPendingDeckSave,
  queueRemoteDeckSave,
  scheduleRemoteDeckSave,
} from '@/services/deckService';
import { applySavedDeck, fetchDeckDetail } from '@/services/ownedDecksCache';

type PersistInput = DeckState | ((previous: DeckState) => DeckState);

type PersistOptions = {
  /** Save to the account immediately instead of waiting for debounce. */
  immediate?: boolean;
};

/** Shared deck detail — single source of truth for editor and add screens. */
export function useDeckDetail(deckId: string | undefined, shared = false) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: shared ? ['shared-deck', deckId] : deckQueryKeys.detail(deckId ?? ''),
    queryFn: () =>
      shared ? getDeck(deckId!, true) : fetchDeckDetail(queryClient, deckId!),
    enabled: Boolean(deckId),
    staleTime: shared ? 0 : 5_000,
    ...(shared ? { gcTime: 0 } : {}),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    initialData: () => {
      if (shared || !deckId) return undefined;
      return (
        queryClient.getQueryData<DeckState | null>(deckQueryKeys.detail(deckId)) ??
        undefined
      );
    },
  });

  const { deck: deckWithLegality, isRefreshing: isRefreshingLegality } =
    useDeckLiveLegality(query.data ?? null);

  useFocusEffect(
    useCallback(() => {
      if (!shared && (!deckId || hasPendingDeckSave(deckId))) return;
      void query.refetch({ cancelRefetch: false });
    }, [deckId, shared, query.refetch])
  );

  const persist = useCallback(
    (input: PersistInput, options?: PersistOptions) => {
      if (shared || !deckId) return;
      const previous =
        queryClient.getQueryData<DeckState | null>(deckQueryKeys.detail(deckId)) ??
        null;
      if (!previous || previous.readOnly) return;
      const edited = typeof input === 'function' ? input(previous) : input;
      // Always later than its base, so a phone clock running behind cannot make an edit look old.
      const next = {
        ...edited,
        updatedAt: Math.max(edited.updatedAt, previous.updatedAt + 1),
      };
      setDeckDetailCache(queryClient, next);
      if (!options?.immediate) {
        scheduleRemoteDeckSave(next);
        return;
      }
      queueRemoteDeckSave(next);
      void flushRemoteDeckSave(next.id, next.versionId)
        .then((saved) => {
          if (saved) applySavedDeck(queryClient, saved);
        })
        .catch(() => undefined);
    },
    [deckId, queryClient, shared]
  );

  /** Send unsaved edits now; a deck nobody edited is never written back. */
  const flushSave = useCallback(async () => {
    if (shared || !deckId) return;
    const saved = await flushRemoteDeckSave(deckId).catch(() => null);
    if (saved) applySavedDeck(queryClient, saved);
  }, [deckId, queryClient, shared]);

  return {
    deck: deckWithLegality ?? query.data ?? null,
    error: query.error,
    isLoading: query.isLoading,
    /** False while showing a saved copy that the server has not confirmed yet. */
    isConfirmed: query.isFetchedAfterMount && !query.isError,
    isRefreshingLegality,
    persist,
    flushSave,
    refetch: query.refetch,
  };
}
