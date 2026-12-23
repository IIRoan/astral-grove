import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { CardListItem } from '@riftbound/contracts';
import { cardQueryKeys, catalogQueryKeys } from '@/src/api/queryKeys';
import {
  getInMemoryCatalogIndex,
  readPersistedCatalogIndex,
  syncCatalogIndex,
} from '@/services/catalogIndexService';
import { resolveCatalogIndexCacheKey } from '@/services/catalogMetaService';

function catalogIndexQuery(queryClient: QueryClient) {
  return {
    queryKey: catalogQueryKeys.index,
    queryFn: async () => {
      const previous = await readPersistedCatalogIndex();
      const index = await syncCatalogIndex(() =>
        resolveCatalogIndexCacheKey(queryClient)
      );
      // Cached card details still hold the previous prices.
      if (previous && previous.pricesCatalogHash !== index.pricesCatalogHash) {
        void queryClient.resetQueries({ queryKey: cardQueryKeys.detailRoot });
      }
      return index;
    },
    staleTime: 10 * 60 * 1000,
  };
}

export function useCatalogIndex() {
  const queryClient = useQueryClient();

  return useQuery({
    ...catalogIndexQuery(queryClient),
    gcTime: 24 * 60 * 60 * 1000,
    placeholderData: () => {
      const inMemory = getInMemoryCatalogIndex();
      if (inMemory) return inMemory;
      return queryClient.getQueryData(catalogQueryKeys.index);
    },
    initialData: () => getInMemoryCatalogIndex() ?? undefined,
    initialDataUpdatedAt: 0,
  });
}

export async function hydrateCatalogIndex(queryClient: QueryClient) {
  const persisted = await readPersistedCatalogIndex();
  if (persisted) {
    // Stale on arrival, so the next fetch checks the saved prices against the server.
    queryClient.setQueryData(catalogQueryKeys.index, persisted, { updatedAt: 0 });
  }
}

export async function prefetchCatalogIndex(queryClient: QueryClient) {
  await hydrateCatalogIndex(queryClient);
  void queryClient.prefetchQuery(catalogIndexQuery(queryClient));
}

export function getCatalogIndexItems(
  index: { items: CardListItem[] } | null | undefined
): CardListItem[] {
  return index?.items ?? getInMemoryCatalogIndex()?.items ?? [];
}
