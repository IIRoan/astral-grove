import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CardListItem } from '@riftbound/contracts';
import { cardQueryKeys, catalogQueryKeys } from '@/src/api/queryKeys';
import { createMemoryAsyncStorage } from '../test/memory-async-storage';

const memoryStorage = createMemoryAsyncStorage();
memoryStorage.install();

function card(market: number): CardListItem {
  const priceEur = {
    currency: 'EUR' as const,
    low: 5,
    market,
    avg7d: 10,
    isFoil: true,
  };
  return {
    cardId: '00000000-0000-0000-0000-000000000001',
    variantNumber: 'RAD-150',
    name: 'Blade of the Exile',
    type: 'Gear',
    energy: 3,
    might: 0,
    power: 1,
    rarity: 'Epic',
    setCode: 'RAD',
    colors: ['Calm', 'Chaos'],
    imageUrl: 'https://example.com/blade.jpg',
    cardmarketId: 1,
    priceEur,
    printings: [
      { variantNumber: 'RAD-150', variantLabel: 'Foil', isFoil: true, priceEur },
    ],
    isBanned: false,
  };
}

const STALE_META = {
  cachedAt: '2026-01-01T00:00:00.000Z',
  catalogHash: 'catalog',
  pricesCatalogHash: 'old:1',
  variantCount: 1,
};
const getFilters = mock(async () => ({
  data: {},
  meta: { ...STALE_META, pricesCatalogHash: 'new:1' },
}));
const getCatalogIndex = mock(async () => ({
  data: [card(8.39)],
  meta: { catalogHash: 'catalog', pricesCatalogHash: 'new:1', total: 1 },
}));
mock.module('@/src/api/client', () => ({ api: { getFilters, getCatalogIndex } }));

const { hydrateCatalogIndex, prefetchCatalogIndex } = await import('./useCatalogIndex');
const { clearPersistedCatalogIndex, persistCatalogIndex } =
  await import('@/services/catalogIndexService');

function listPrice(client: QueryClient) {
  const index = client.getQueryData<{ items: CardListItem[] }>(catalogQueryKeys.index);
  return index?.items[0]?.priceEur?.market;
}

async function startApp(client: QueryClient) {
  await hydrateCatalogIndex(client);
  await prefetchCatalogIndex(client);
  while (client.isFetching() > 0) await Bun.sleep(1);
}

beforeEach(async () => {
  memoryStorage.clear();
  await clearPersistedCatalogIndex();
  getFilters.mockClear();
  getCatalogIndex.mockClear();
});

describe('catalog index startup', () => {
  test('replaces saved prices once the server has newer ones', async () => {
    await persistCatalogIndex('catalog', 'old:1', [card(19.2)]);
    const client = new QueryClient();
    client.setQueryData(cardQueryKeys.detail('RAD-150'), { data: 'old detail' });

    await startApp(client);

    expect(listPrice(client)).toBe(8.39);
    expect(client.getQueryData(cardQueryKeys.detail('RAD-150'))).toBeUndefined();
  });

  test('does not trust restored metadata that has gone stale', async () => {
    await persistCatalogIndex('catalog', 'old:1', [card(19.2)]);
    const client = new QueryClient();
    client.setQueryData(catalogQueryKeys.meta, STALE_META, {
      updatedAt: Date.now() - 60 * 60_000,
    });

    await startApp(client);

    expect(listPrice(client)).toBe(8.39);
  });

  test('keeps the saved index without downloading when prices are current', async () => {
    await persistCatalogIndex('catalog', 'new:1', [card(8.39)]);
    const client = new QueryClient();
    client.setQueryData(cardQueryKeys.detail('RAD-150'), { data: 'detail' });

    await startApp(client);

    expect(getFilters).toHaveBeenCalledTimes(1);
    expect(getCatalogIndex).not.toHaveBeenCalled();
    expect(client.getQueryData(cardQueryKeys.detail('RAD-150'))).toBeDefined();
  });
});
