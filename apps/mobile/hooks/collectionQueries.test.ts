import { beforeEach, expect, mock, test } from 'bun:test';
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { CardListItem } from '@riftbound/contracts';
import type { CollectionEntry } from '@/services/collectionService';
import { collectionQueryKeys } from '@/src/api/queryKeys';
import { bumpCollectionMutationGeneration } from '@/hooks/collectionMutationGeneration';

const getCollection = mock(async (): Promise<CollectionEntry[]> => []);
const persistCollection = mock(async (): Promise<void> => undefined);
const addToCollection = mock(async (): Promise<void> => undefined);
const readPersistedCollection = mock(
  async (): Promise<CollectionEntry[] | null> => null
);
const fetchQuantities = mock(async () => []);
let user: { id: string } | null = null;
mock.module('@/services/collectionService', () => ({
  getCollection,
  addDetailToCollection: mock(),
  addToCollection,
  adjustCollectionQuantity: mock(),
  removeManyFromCollection: mock(),
}));
mock.module('@/services/collectionCacheService', () => ({
  persistCollection,
  readPersistedCollection,
}));
mock.module('@/services/remoteCollectionService', () => ({
  fetchRemoteCollectionQuantities: fetchQuantities,
}));
mock.module('@/hooks/useCollectionShare', () => ({
  useCollectionShareStatus: () => ({ data: { shared: false } }),
}));
mock.module('@/src/lib/auth-client', () => ({
  authClient: { useSession: () => ({ data: user && { user } }) },
}));

const {
  hydrateCollectionCache,
  prefetchCollection,
  useCollection,
  useCollectionMutations,
  useCollectionOwnership,
} = await import('@/hooks/useCollection');
const entry = (variantNumber: string, quantity = 1) =>
  ({ variantNumber, quantity, isFoil: false, updatedAt: 1 }) as CollectionEntry;
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 5));
const inClient = (client: QueryClient, Probe: () => null) =>
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));

/** Mounts the query the hook asked for, since effects do not run in a server render. */
function mountCollection(client: QueryClient): () => void {
  inClient(client, () => {
    useCollection();
    return null;
  });
  const query = client.getQueryCache().find({ queryKey: collectionQueryKeys.all });
  return new QueryObserver(client, {
    ...(query?.options as object),
    queryKey: collectionQueryKeys.all,
  }).subscribe(() => undefined);
}
beforeEach(() => {
  user = null;
  getCollection.mockReset();
  persistCollection.mockReset();
  addToCollection.mockClear();
});

test.each([false, true])(
  'adding while paginated history is loaded preserves its pages (failure: %s)',
  async (fails) => {
    const client = new QueryClient();
    const historyKey = collectionQueryKeys.activityHistory(['OGN-001']);
    const history = {
      pages: [{ data: [], meta: { hasMore: false, nextCursor: null } }],
      pageParams: [undefined],
    };
    client.setQueryData(historyKey, history);
    client.setQueryData(collectionQueryKeys.recentAdds(['OGN-001']), []);
    let add!: ReturnType<typeof useCollectionMutations>['addCard']['mutateAsync'];
    function Probe() {
      add = useCollectionMutations().addCard.mutateAsync;
      return null;
    }
    renderToString(
      createElement(QueryClientProvider, { client }, createElement(Probe))
    );
    const card: CardListItem = {
      cardId: '00000000-0000-4000-8000-000000000001',
      variantNumber: 'OGN-001',
      name: 'Ahri',
      type: 'Legend',
      energy: 0,
      might: 0,
      power: 0,
      rarity: 'Rare',
      setCode: 'OGN',
      colors: ['Calm'],
      imageUrl: '',
      cardmarketId: null,
      priceEur: null,
      printings: [
        {
          variantNumber: 'OGN-001',
          variantLabel: 'Standard',
          isFoil: false,
          priceEur: null,
        },
      ],
      isBanned: false,
    };
    addToCollection.mockImplementation(async () => {
      if (fails) throw new Error('Add failed');
    });
    if (fails) await expect(add({ card })).rejects.toThrow('Add failed');
    else await add({ card });
    expect(addToCollection).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(historyKey)).toEqual(history);
    expect(
      client.getQueryData(collectionQueryKeys.recentAdds(['OGN-001']))
    ).toHaveLength(fails ? 0 : 1);
  }
);

test('publishes fetched collection data without waiting for native disk persistence', async () => {
  const client = new QueryClient();
  getCollection.mockResolvedValue([]);
  let finishPersistence!: () => void;
  persistCollection.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishPersistence = resolve;
      })
  );
  const fetch = prefetchCollection(client);
  try {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(client.getQueryData(collectionQueryKeys.all)).toEqual([]);
  } finally {
    finishPersistence();
    await fetch;
  }
});

test('a stale refresh preserves optimistic collection and ownership data', async () => {
  const client = new QueryClient();
  const optimistic = [
    { variantNumber: 'OGN-001', quantity: 1, isFoil: false },
  ] as CollectionEntry[];
  let finishRefresh!: (entries: CollectionEntry[]) => void;
  getCollection.mockImplementation(
    () =>
      new Promise<CollectionEntry[]>((resolve) => {
        finishRefresh = resolve;
      })
  );
  const fetch = prefetchCollection(client);
  bumpCollectionMutationGeneration(client);
  client.setQueryData(collectionQueryKeys.all, optimistic);
  client.setQueryData(collectionQueryKeys.ownershipRoot, {
    'OGN-001': 1,
    'OGN-001::std': 1,
  });
  finishRefresh([]);
  await fetch;
  expect(client.getQueryData(collectionQueryKeys.all)).toEqual(optimistic);
  expect(client.getQueryData(collectionQueryKeys.ownershipRoot)).toEqual({
    'OGN-001': 1,
    'OGN-001::std': 1,
  });
  expect(persistCollection).not.toHaveBeenCalled();
});

test('an old list is fetched again on mount and on focus without sharing', async () => {
  user = { id: 'u1' };
  const client = new QueryClient();
  client.mount();
  const old = { updatedAt: Date.now() - 6 * 60_000 };
  client.setQueryData(collectionQueryKeys.all, [entry('OGN-001')], old);
  getCollection.mockResolvedValue([entry('OGN-002')]);
  const unmount = mountCollection(client);
  try {
    await nextTick();
    expect(getCollection).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(collectionQueryKeys.all)).toEqual([entry('OGN-002')]);

    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await nextTick();
    expect(getCollection).toHaveBeenCalledTimes(1);

    client.setQueryData(collectionQueryKeys.all, [entry('OGN-001')], old);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await nextTick();
    expect(getCollection).toHaveBeenCalledTimes(2);
  } finally {
    focusManager.setFocused(undefined);
    unmount();
    client.unmount();
  }
});

test('the copy from disk is shown but still checked with the server', async () => {
  const client = new QueryClient();
  readPersistedCollection.mockResolvedValueOnce([entry('OGN-001')]);
  getCollection.mockResolvedValue([entry('OGN-002')]);
  await hydrateCollectionCache(client);
  expect(client.getQueryData(collectionQueryKeys.all)).toEqual([entry('OGN-001')]);
  await prefetchCollection(client);
  expect(client.getQueryData(collectionQueryKeys.all)).toEqual([entry('OGN-002')]);
});

test('a refresh during an edit keeps the edit and runs again once it is saved', async () => {
  user = { id: 'u1' };
  const client = new QueryClient();
  client.setQueryData(collectionQueryKeys.all, [entry('OGN-001')]);
  let add!: ReturnType<typeof useCollectionMutations>['addCard']['mutateAsync'];
  inClient(client, () => {
    add = useCollectionMutations().addCard.mutateAsync;
    return null;
  });
  let save!: () => void;
  addToCollection.mockImplementationOnce(
    () => new Promise<void>((resolve) => (save = resolve))
  );
  getCollection.mockResolvedValue([entry('OGN-001')]);
  const unmount = mountCollection(client);
  try {
    const card = { variantNumber: 'OGN-001', name: 'Ahri', printings: [] };
    const saving = add({ card: card as unknown as CardListItem });
    await nextTick();
    await client.refetchQueries({ queryKey: collectionQueryKeys.all, exact: true });
    await nextTick();
    const shown = () =>
      client.getQueryData<CollectionEntry[]>(collectionQueryKeys.all)?.[0]?.quantity;
    expect(getCollection).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(2);

    getCollection.mockResolvedValue([entry('OGN-001', 2), entry('OGN-002')]);
    save();
    await saving;
    await nextTick();
    expect(getCollection).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(collectionQueryKeys.all)).toHaveLength(2);
  } finally {
    unmount();
  }
});

test('owned counts of a closed card are dropped within seconds', () => {
  user = { id: 'u1' };
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 86_400_000 } },
  });
  inClient(client, () => {
    useCollectionOwnership(['OGN-001']);
    return null;
  });
  const query = client
    .getQueryCache()
    .find({ queryKey: collectionQueryKeys.ownership(['OGN-001']) });
  expect(query?.gcTime).toBeLessThanOrEqual(10_000);
});
