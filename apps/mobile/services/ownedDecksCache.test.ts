import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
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

mock.module('@/services/deckService', () => ({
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

  test('a refetch keeps an edit that is still waiting to be saved', async () => {
    const { client, server, key, edited } = setup();
    client.setQueryData(key, edited);
    pendingSave = true;
    getDeck.mockImplementation(async () => server);
    expect((await fetchDeckDetail(client, server.id))?.name).toBe('Edited');
  });

  test('a finished save or list refresh does not undo a newer edit', async () => {
    const { client, server, key, edited, cachedName } = setup();
    client.setQueryData(key, edited);
    pendingSave = true;
    applySavedDeck(client, server);
    expect(cachedName()).toBe('Edited');

    const newer = { ...server, updatedAt: server.updatedAt + 60_000 };
    listDecks.mockImplementation(async () => [
      { ...newer, versions: [{ id: 'dver_a' }] } as unknown as typeof server,
    ]);
    await prefetchOwnedDecks(client);
    expect(cachedName()).toBe('Edited');

    pendingSave = false;
    applySavedDeck(client, server);
    expect(cachedName()).toBe('Server');
  });
});
