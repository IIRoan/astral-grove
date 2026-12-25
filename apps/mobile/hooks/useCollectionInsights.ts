import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { CollectionEntry } from '@/services/collectionService';
import { fetchCardDetailsByVariant } from '@/lib/batchCardsIndex';
import { pickVariantDisplayPrice } from '@/utils/variants';
import { collectionQueryKeys } from '@/src/api/queryKeys';

const PRICES_STALE_MS = 5 * 60 * 1000;

/** Unit prices in euros per printing; quantities are applied when the total is shown. */
export type CollectionPrices = Record<string, { standard: number; foil: number }>;

export const collectionPricesQueryKey = ['collection', 'prices'] as const;

function collectionVariantNumbers(collection: readonly CollectionEntry[]): string[] {
  return [...new Set(collection.map((entry) => entry.variantNumber))];
}

/** Fetch the printings without a price yet, or all of them when none are missing. */
export async function fetchCollectionPrices(
  queryClient: QueryClient,
  variantNumbers: readonly string[]
): Promise<CollectionPrices> {
  const known = queryClient.getQueryData<CollectionPrices>(collectionPricesQueryKey);
  const missing = variantNumbers.filter((number) => !known?.[number]);
  const wanted = missing.length > 0 ? missing : [...variantNumbers];
  const details = await fetchCardDetailsByVariant(wanted);

  const prices: CollectionPrices = missing.length > 0 ? { ...known } : {};
  for (const number of wanted) {
    const variant = details
      .get(number)
      ?.variants.find((candidate) => candidate.variantNumber === number);
    const unitPrice = (foilMode: string | undefined) =>
      variant
        ? (pickVariantDisplayPrice(variant.prices, { ...variant, foilMode })?.market ??
          0)
        : 0;
    prices[number] = {
      standard: unitPrice(variant?.foilMode),
      foil: unitPrice('foil_only'),
    };
  }
  return prices;
}

export function estimateCollectionValue(
  collection: readonly CollectionEntry[],
  prices: CollectionPrices
): number {
  return collection.reduce((sum, entry) => {
    const unit = prices[entry.variantNumber];
    if (!unit) return sum;
    return sum + (entry.isFoil ? unit.foil : unit.standard) * entry.quantity;
  }, 0);
}

/** Warm collection dashboard prices from the already-cached collection list. */
export function prefetchCollectionInsights(queryClient: QueryClient): Promise<void> {
  const variantNumbers = collectionVariantNumbers(
    queryClient.getQueryData<CollectionEntry[]>(collectionQueryKeys.all) ?? []
  );
  if (variantNumbers.length === 0) return Promise.resolve();

  return queryClient.prefetchQuery({
    queryKey: collectionPricesQueryKey,
    queryFn: () => fetchCollectionPrices(queryClient, variantNumbers),
    staleTime: PRICES_STALE_MS,
  });
}

export function useCollectionInsights(collection: CollectionEntry[]): {
  /** Null while loading and when prices could not be loaded. */
  estimatedValue: number | null;
  isLoading: boolean;
} {
  const queryClient = useQueryClient();
  const variantNumbers = useMemo(
    () => collectionVariantNumbers(collection),
    [collection]
  );
  const {
    data: prices,
    isError,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: collectionPricesQueryKey,
    queryFn: () => fetchCollectionPrices(queryClient, variantNumbers),
    enabled: variantNumbers.length > 0,
    staleTime: PRICES_STALE_MS,
  });

  const missing = prices
    ? variantNumbers.filter((number) => !prices[number]).join(',')
    : '';
  useEffect(() => {
    if (missing) void refetch();
  }, [missing, refetch]);

  const incomplete = !prices || (isError && missing !== '');
  return {
    estimatedValue:
      incomplete && collection.length > 0
        ? null
        : estimateCollectionValue(collection, prices ?? {}),
    isLoading,
  };
}
