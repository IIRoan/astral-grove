import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createEmptyDeck } from '@/lib/deck-card';
import { deckQueryKeys } from '@/src/api/queryKeys';
import { createMemoryAsyncStorage } from '../test/memory-async-storage';

const memoryStorage = createMemoryAsyncStorage();
memoryStorage.install();

const listDecks = mock(async (): Promise<ReturnType<typeof createEmptyDeck>[]> => []);

const getDeck = mock(
  async (): Promise<ReturnType<typeof createEmptyDeck> | null> => null
);
let pendingSave = false;
const flushRemoteDeckSave = mock(async () => null);

mock.module('@/services/deckService', () => ({
  flushRemoteDeckSave,
  getDeck,
  hasPendingDeckSave: () => pendingSave,
  listDecks,
}));

const { clearPersistedOwnedDecks, persistOwnedDecks } =
  await import('./deckCacheService');
const { applySavedDeck, fetchDeckDetail, hydrateOwnedDecksCache, prefetchOwnedDecks } =
  await import('./ownedDecksCache');

beforeEach(async () => {
  memoryStorage.clear();
  await clearPersistedOwnedDecks();
  listDecks.mockClear();
  listDecks.mockImplementation(async () => []);
  pendingSave = false;
  flushRemoteDeckSave.mockImplementation(async () => null);
});

describe('ownedDecksCache', () => {
  test('hydrate seeds a stale list so prefetch still hits the network', async () => {
    const staleDeck = createEmptyDeck('Stale on device');
    await persistOwnedDecks([staleDeck]);

    const client = new QueryClient();
    await hydrateOwnedDecksCache(client);

    expect(client.getQueryData(deckQueryKeys.list('owned'))).toHaveLength(1);
    expect(client.getQueryState(deckQueryKeys.list('owned'))?.dataUpdatedAt).toBe(0);

    const remoteDeck = createEmptyDeck('From server');
    listDecks.mockImplementation(async () => [remoteDeck]);

    await prefetchOwnedDecks(client);

    expect(listDecks).toHaveBeenCalled();
    const next = client.getQueryData(deckQueryKeys.list('owned'));
    expect(next).toHaveLength(1);
    expect(next?.[0]?.name).toBe('From server');
  });

  test('prefetch replaces disk hydrate when a deck was deleted elsewhere', async () => {
    const kept = createEmptyDeck('Kept');
    const deletedElsewhere = createEmptyDeck('Deleted elsewhere');
    await persistOwnedDecks([kept, deletedElsewhere]);

    const client = new QueryClient();
    await hydrateOwnedDecksCache(client);
    client.setQueryData(deckQueryKeys.detail(deletedElsewhere.id), deletedElsewhere);

    listDecks.mockImplementation(async () => [kept]);
    await prefetchOwnedDecks(client);

    const list = client.getQueryData(deckQueryKeys.list('owned'));
    expect(list?.map((deck) => deck.id)).toEqual([kept.id]);
    expect(
      client.getQueryData(deckQueryKeys.detail(deletedElsewhere.id))
    ).toBeUndefined();
  });

  test('prefetch leaves a community deck alone while it loads and once it is open', async () => {
    const community = {
      ...createEmptyDeck('Community'),
      id: 'community-deck',
      readOnly: true,
    };
    const client = new QueryClient();
    let finishLoading: (deck: typeof community) => void = () => undefined;
    const observer = new QueryObserver(client, {
      queryKey: deckQueryKeys.detail(community.id),
      queryFn: () => new Promise<typeof community>((done) => (finishLoading = done)),
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await prefetchOwnedDecks(client);
    finishLoading(community);
    await Bun.sleep(0);
    expect(observer.getCurrentResult().data?.name).toBe('Community');

    await prefetchOwnedDecks(client);
    expect(client.getQueryData(deckQueryKeys.detail(community.id))).toBe(community);
    unsubscribe();
  });

  test('prefetchOwnedDecks fetches even when an in-memory list looks fresh', async () => {
    const client = new QueryClient();
    const localOnly = createEmptyDeck('Local only');
    client.setQueryData(deckQueryKeys.list('owned'), [localOnly]);

    listDecks.mockImplementation(async () => []);
    await prefetchOwnedDecks(client);

    expect(listDecks).toHaveBeenCalled();
    expect(client.getQueryData(deckQueryKeys.list('owned'))).toEqual([]);
  });

  test('prefetch does not strip version lists from an open deck detail', async () => {
    const client = new QueryClient();
    const detailed = {
      ...createEmptyDeck('Editor'),
      versions: [
        {
          id: 'dver_a',
          name: 'Current',
          createdAt: 1,
          updatedAt: 1,
          isActive: false,
        },
        {
          id: 'dver_b',
          name: 'versie2',
          createdAt: 2,
          updatedAt: 2,
          isActive: true,
        },
      ],
    };
    client.setQueryData(deckQueryKeys.detail(detailed.id), detailed);

    const summary = createEmptyDeck('Editor');
    summary.id = detailed.id;
    summary.updatedAt = detailed.updatedAt + 10_000;
    listDecks.mockImplementation(async () => [summary]);
    await prefetchOwnedDecks(client);

    expect(
      client.getQueryData(deckQueryKeys.detail(detailed.id))?.versions
    ).toHaveLength(2);
  });
});

describe('unsaved deck edits', () => {
  function setup() {
    const client = new QueryClient();
    const server = { ...createEmptyDeck('Server'), versionId: 'dver_a' };
    const key = deckQueryKeys.detail(server.id);
    client.setQueryData(key, server);
    const edited = { ...server, name: 'Edited' };
    const cachedName = () => client.getQueryData<typeof server>(key)?.name;
    return { client, server, key, edited, cachedName };
  }

  test('a refetch returns the server deck when nothing was edited', async () => {
    const { client, server } = setup();
    getDeck.mockImplementation(async () => ({ ...server, name: 'Newer' }));
    expect((await fetchDeckDetail(client, server.id))?.name).toBe('Newer');
  });

  test('an edit made during a refetch survives, even once it is saved', async () => {
    const { client, server, key, edited } = setup();
    getDeck.mockImplementation(async () => {
      client.setQueryData(key, edited);
      return server;
    });
    expect((await fetchDeckDetail(client, server.id))?.name).toBe('Edited');
  });

  test('an unsaved edit is sent before the load, so its save cannot finish unnoticed', async () => {
    const { client, server, key, edited } = setup();
    client.setQueryData(key, edited);
    pendingSave = true;
    let stored = server;
    const save = async () => {
      stored = edited;
      pendingSave = false;
      return null;
    };
    flushRemoteDeckSave.mockImplementation(save);
    getDeck.mockImplementation(async () => {
      const read = stored;
      await save();
      return read;
    });
    expect((await fetchDeckDetail(client, server.id))?.name).toBe('Edited');
  });

  test('a copy seeded from the deck list during the first load gets its versions', async () => {
    const { client, server, key, edited } = setup();
    client.removeQueries({ queryKey: key });
    const versions = [
      { id: 'dver_a', name: 'Current', createdAt: 1, updatedAt: 1, isActive: true },
    ];
    getDeck.mockImplementation(async () => {
      client.setQueryData(key, edited);
      return { ...server, versions };
    });
    expect(await fetchDeckDetail(client, server.id)).toMatchObject({
      name: 'Edited',
      versions,
    });
  });

  test('a refetch keeps an edit that is still waiting to be saved', async () => {
    const { client, server, key, edited } = setup();
    client.setQueryData(key, edited);
    pendingSave = true;
    getDeck.mockImplementation(async () => server);
    expect((await fetchDeckDetail(client, server.id))?.name).toBe('Edited');
  });

  test('a finished save does not undo a newer edit', () => {
    const { client, server, key, edited, cachedName } = setup();
    client.setQueryData(key, edited);
    pendingSave = true;
    applySavedDeck(client, edited, server);
    expect(cachedName()).toBe('Edited');

    pendingSave = false;
    applySavedDeck(client, { ...edited, versionId: 'dver_b' }, server);
    applySavedDeck(client, edited, { ...server, versionId: 'dver_b' });
    expect(cachedName()).toBe('Edited');

    applySavedDeck(client, edited, server);
    expect(cachedName()).toBe('Server');
  });
});
