import { beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CollectionEntry } from '@/services/collectionService';

const batchCards = mock(async (variantNumbers: string[]) => ({
  data: variantNumbers.map((variantNumber) => ({
    variants: [
      {
        variantNumber,
        variantLabel: 'Standard',
        variantType: 'Standard',
        foilMode: 'both',
        prices: [
          { currency: 'EUR', low: 1, market: 2, avg7d: 2, isFoil: false },
          { currency: 'EUR', low: 5, market: 10, avg7d: 10, isFoil: true },
        ],
      },
    ],
  })),
}));
mock.module('@/src/api/client', () => ({ api: { batchCards } }));

const { collectionPricesQueryKey, estimateCollectionValue, fetchCollectionPrices } =
  await import('@/hooks/useCollectionInsights');

const entry = (variantNumber: string, quantity: number, isFoil = false) =>
  ({ variantNumber, quantity, isFoil }) as CollectionEntry;

beforeEach(() => {
  batchCards.mockClear();
});

test('the value follows quantities and prices foil copies as foils', async () => {
  const prices = await fetchCollectionPrices(new QueryClient(), ['VEN-001']);

  expect(estimateCollectionValue([entry('VEN-001', 1)], prices)).toBe(2);
  expect(estimateCollectionValue([entry('VEN-001', 3)], prices)).toBe(6);
  expect(
    estimateCollectionValue([entry('VEN-001', 1), entry('VEN-001', 2, true)], prices)
  ).toBe(22);
});

test('adding a printing only downloads that printing', async () => {
  const client = new QueryClient();
  const load = (variantNumbers: string[]) =>
    client.fetchQuery({
      queryKey: collectionPricesQueryKey,
      queryFn: () => fetchCollectionPrices(client, variantNumbers),
    });
  await load(['VEN-001', 'VEN-002']);
  batchCards.mockClear();

  const prices = await load(['VEN-001', 'VEN-002', 'VEN-003']);

  expect(batchCards.mock.calls).toEqual([[['VEN-003']]]);
  expect(Object.keys(prices)).toEqual(['VEN-001', 'VEN-002', 'VEN-003']);
});

test('a refresh with nothing missing downloads every price again', async () => {
  const client = new QueryClient();
  client.setQueryData(collectionPricesQueryKey, {
    'VEN-001': { standard: 1, foil: 1 },
    'VEN-009': { standard: 1, foil: 1 },
  });

  expect(await fetchCollectionPrices(client, ['VEN-001'])).toEqual({
    'VEN-001': { standard: 2, foil: 10 },
  });
});

test('a printing the server does not know counts as zero, not as missing', async () => {
  batchCards.mockImplementationOnce(async () => ({ data: [] }));

  expect(await fetchCollectionPrices(new QueryClient(), ['GONE-001'])).toEqual({
    'GONE-001': { standard: 0, foil: 0 },
  });
});
