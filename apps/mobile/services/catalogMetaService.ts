import type { QueryClient } from '@tanstack/react-query';
import { catalogQueryKeys } from '@/src/api/queryKeys';
import { api } from '@/src/api/client';
import type { CatalogIndexCacheKey } from '@/services/catalogIndexService';
import {
  getInMemoryCatalogIndex,
  readPersistedCatalogIndex,
} from '@/services/catalogIndexService';

type CatalogMeta = {
  cachedAt: string;
  catalogHash: string;
  pricesCatalogHash: string;
  variantCount: number;
};

const CATALOG_META_STALE_MS = 5 * 60_000;

async function fetchCatalogMeta(): Promise<CatalogMeta> {
  const res = await api.getFilters();
  return res.meta;
}

export async function resolveCatalogIndexCacheKey(
  queryClient: QueryClient
): Promise<CatalogIndexCacheKey> {
  try {
    // Meta is restored from disk, so its age must be checked before trusting the hashes.
    const meta = await queryClient.fetchQuery({
      queryKey: catalogQueryKeys.meta,
      queryFn: fetchCatalogMeta,
      staleTime: CATALOG_META_STALE_MS,
    });
    return {
      catalogHash: meta.catalogHash,
      pricesCatalogHash: meta.pricesCatalogHash,
      variantCount: meta.variantCount,
    };
  } catch {
    const inMemory = getInMemoryCatalogIndex();
    if (inMemory) {
      return {
        catalogHash: inMemory.catalogHash,
        pricesCatalogHash: inMemory.pricesCatalogHash,
        variantCount: inMemory.items.length,
      };
    }

    const persisted = await readPersistedCatalogIndex();
    return {
      catalogHash: persisted?.catalogHash ?? '',
      pricesCatalogHash: persisted?.pricesCatalogHash ?? '',
      variantCount: persisted?.items.length,
    };
  }
}
