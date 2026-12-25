import { beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { addCardToDeck, createEmptyDeck, serializeDeck } from '@/lib/deck-card';
import type { DeckCard, DeckState } from '@/lib/deck-types';
import { deckQueryKeys } from '@/src/api/queryKeys';

const DECK = 'deck_1';
type Stored = ReturnType<typeof serializeDeck>;

/** Like the API: every reply holds the active version, whichever version was saved. */
const server = {
  active: 'A',
  versions: {} as Record<string, Stored>,
  onPut: async (_version: string): Promise<void> => undefined,
  onReply: async (_version: string): Promise<void> => undefined,
};
const activeDeck = () => ({
  ...structuredClone(server.versions[server.active]!),
  versionId: server.active,
  versions: Object.keys(server.versions).map((id) => ({
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    isActive: id === server.active,
  })),
  source: 'owned',
  readOnly: false,
  updatedAt: Date.now(),
});
const gone = new Error('Deck version not found');

mock.module('@/services/remoteDeckService', () => ({
  fetchRemoteDeck: async () => activeDeck(),
  fetchRemoteDecks: async () => ({ data: [] }),
  remoteDeleteDeck: async () => undefined,
  remoteImportDeck: async () => undefined,
  remoteUpsertDeck: async () => undefined,
  remoteUpsertDeckVersion: async (_id: string, version: string, deck: Stored) => {
    await server.onPut(version);
    if (!server.versions[version]) throw gone;
    server.versions[version] = structuredClone(deck);
    const reply = activeDeck();
    await server.onReply(version);
    return reply;
  },
  remoteActivateDeckVersion: async (_id: string, version: string) => {
    server.active = version;
    return activeDeck();
  },
  remoteRenameDeckVersion: async () => activeDeck(),
  remoteDeleteDeckVersion: async (_id: string, version: string) => {
    delete server.versions[version];
    return activeDeck();
  },
  remoteCreateDeckVersion: async () => activeDeck(),
  isRemoteDeckReadOnlyError: () => false,
  isRemoteDeckGoneError: (error: unknown) => error === gone,
}));
mock.module('@/lib/logger', () => ({ logActionFailure: () => undefined }));
mock.module('@/lib/enrich-deck-ban-dates', () => ({
  refreshDeckLegality: async (deck: DeckState) => deck,
}));
mock.module('@/hooks/useBanDatesByVariant', () => ({
  useDeckLiveLegality: (deck: DeckState) => ({ deck, isRefreshing: false }),
}));
mock.module('@/services/deckCacheService', () => ({
  persistOwnedDecks: async () => undefined,
  readPersistedOwnedDecks: async () => null,
}));
mock.module('expo-router', () => ({ useFocusEffect: () => undefined }));
const toastError = mock();
mock.module('@/components/ui/toast.api', () => ({
  toast: { error: toastError, success: () => undefined },
}));

// The hooks run outside a component: callbacks are used as they are and effects are collected.
let effects: (() => void)[] = [];
const React = await import('react');
mock.module('react', () => ({
  ...React,
  useCallback: <T>(callback: T) => callback,
  useEffect: (effect: () => void) => effects.push(effect),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
const client = new QueryClient();
const ReactQuery = await import('@tanstack/react-query');
mock.module('@tanstack/react-query', () => ({
  ...ReactQuery,
  useQueryClient: () => client,
  useQuery: (options: { queryKey: string[]; queryFn: () => Promise<unknown> }) => ({
    data: client.getQueryData(options.queryKey),
    fetchStatus: 'idle',
    refetch: () => client.fetchQuery({ ...options, staleTime: 0 }),
  }),
  useMutation: (options: {
    mutationFn: (input: unknown) => Promise<unknown>;
    onSuccess?: (data: unknown) => void;
  }) => ({
    mutateAsync: async (input: unknown) => {
      const data = await options.mutationFn(input);
      options.onSuccess?.(data);
      return data;
    },
  }),
}));

const { flushRemoteDeckSave, hasPendingDeckSave } =
  await import('@/services/deckService');
const { useDeckDetail } = await import('./useDeckDetail');
const { useDeckVersions } = await import('./useDeckVersions');

const card = (name: string) =>
  ({
    cardId: name,
    variantNumber: name,
    name,
    type: 'Unit',
    super: null,
    tags: [],
    colors: [],
    energy: 1,
    setCode: 'OGN',
    rarity: 'Common',
    variantType: 'Standard',
    isSignature: false,
  }) satisfies DeckCard;
const deckWith = (name: string) =>
  serializeDeck(addCardToDeck({ ...createEmptyDeck('Deck'), id: DECK }, card(name)));
const add = (name: string) =>
  useDeckDetail(DECK).persist((deck) => addCardToDeck(deck, card(name)));
const onServer = (version: string) =>
  server.versions[version]?.mainDeck.map((entry) => entry.card.name);
const onScreen = () => [
  ...client.getQueryData<DeckState>(deckQueryKeys.detail(DECK))!.mainDeck.keys(),
];
const activate = (versionId: string) =>
  useDeckVersions().activateVersion.mutateAsync({ deckId: DECK, versionId });
const offline = async () => {
  throw new Error('offline');
};

beforeEach(async () => {
  server.active = 'A';
  server.versions = { A: deckWith('a0'), B: deckWith('b0') };
  server.onPut = server.onReply = async () => undefined;
  toastError.mockClear();
  effects = [];
  client.clear();
  await useDeckDetail(DECK).refetch();
});

test('a late reply for another version does not replace the one on screen', async () => {
  let reply = () => {};
  server.onReply = (version) =>
    version === 'A' ? new Promise((resolve) => (reply = resolve)) : Promise.resolve();
  add('a1');
  await activate('B');
  // The server already answers this save of A with B, as B was before the next edit.
  const saveOfA = flushRemoteDeckSave(DECK, 'A');
  await Bun.sleep(1);
  add('b1');
  const back = useDeckDetail(DECK).flushSave();
  await flushRemoteDeckSave(DECK, 'B');
  reply();
  await Promise.all([saveOfA, back]);
  expect(onScreen()).toEqual(['b0', 'b1']);
  add('b2');
  await flushRemoteDeckSave(DECK);
  expect(onServer('A')).toEqual(['a0', 'a1']);
  expect(onServer('B')).toEqual(['b0', 'b1', 'b2']);
});

test('everyone waiting for a failing save learns that it failed', async () => {
  let attempts = 0;
  server.onPut = async () => {
    attempts++;
    await offline();
  };
  add('a1');
  const waiting = Array.from({ length: 4 }, () => flushRemoteDeckSave(DECK, 'A'));
  const results = await Promise.allSettled(waiting);
  expect(results.map((result) => result.status)).toEqual(Array(4).fill('rejected'));
  expect(attempts).toBe(2);
  expect(hasPendingDeckSave(DECK)).toBe(true);
  server.onPut = async () => undefined;
  await flushRemoteDeckSave(DECK);
});

test('renaming or deleting a version keeps edits that were not saved yet', async () => {
  add('a1');
  await useDeckVersions().renameVersion.mutateAsync({
    deckId: DECK,
    versionId: 'A',
    name: 'New name',
  });
  expect(onScreen()).toEqual(['a0', 'a1']);
  add('a2');
  await useDeckVersions().deleteVersion.mutateAsync({ deckId: DECK, versionId: 'B' });
  expect(onScreen()).toEqual(['a0', 'a1', 'a2']);
});

test('a version left with unsent edits gets them back when it is opened again', async () => {
  server.onPut = offline;
  add('a1');
  await expect(flushRemoteDeckSave(DECK)).rejects.toThrow('offline');
  await activate('B');
  server.onPut = async () => undefined;
  await flushRemoteDeckSave(DECK);
  await activate('A');
  expect(onScreen()).toEqual(['a0', 'a1']);
});

test('a version deleted on another device is reported and replaced', async () => {
  add('a1');
  delete server.versions.A;
  server.active = 'B';
  await flushRemoteDeckSave(DECK);
  expect(hasPendingDeckSave(DECK)).toBe(false);
  effects = [];
  useDeckDetail(DECK);
  for (const effect of effects) effect();
  await Bun.sleep(1);
  expect(toastError).toHaveBeenCalledTimes(1);
  expect(onScreen()).toEqual(['b0']);
});
