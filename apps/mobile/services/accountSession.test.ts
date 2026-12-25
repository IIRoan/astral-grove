import { beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createEmptyDeck } from '@/lib/deck-card';
import { collectionQueryKeys, deckQueryKeys } from '@/src/api/queryKeys';
import { createMemoryAsyncStorage } from '@/test/memory-async-storage';

const storage = createMemoryAsyncStorage();
storage.install();
const LAST_USER = 'riftbound_last_user_id';

const platform = { OS: 'ios' };
mock.module('react-native', () => ({
  Platform: platform,
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => undefined }),
  },
}));
mock.module('@/lib/auth-cookie', () => ({ getAuthCookieHeader: async () => null }));
const toastError = mock();
mock.module('@/components/ui/toast.api', () => ({ toast: { error: toastError } }));

/** `session` is what the device believes, `serverSession` what the server would answer. */
let online = true;
let session: { user: { id: string } } | null = null;
let serverSession: typeof session = null;
const savedDecks: string[] = [];
const refetch = mock(async () => {
  if (online) session = serverSession;
});
const signOut = mock(async () => {
  // The Expo plugin forgets the session before it asks the server.
  if (platform.OS !== 'web') session = null;
  if (!online) throw new TypeError('Failed to fetch');
  serverSession = null;
  return { error: null };
});
mock.module('@/src/lib/auth-client', () => ({
  authClient: {
    signOut,
    $store: { atoms: { session: { get: () => ({ data: session, refetch }) } } },
  },
}));
const remoteDecks = { ...(await import('@/services/remoteDeckService')) };
mock.module('@/services/remoteDeckService', () => ({
  ...remoteDecks,
  remoteUpsertDeck: async (deck: { id: string }) => {
    if (!online || !serverSession) throw new Error('not saved');
    savedDecks.push(deck.id);
    return { ...deck, source: 'owned', readOnly: false, updatedAt: Date.now() };
  },
}));
mock.module('@/lib/logger', () => ({ logActionFailure: () => undefined }));

const { forgetEndedAccount, refreshSession, saveWaitingDeckEdits, signOutOfDevice } =
  await import('./accountSession');
const { hasPendingDeckSave, queueRemoteDeckSave } = await import('./deckService');

let queryClient: QueryClient;
let shown: () => unknown;

beforeEach(() => {
  online = true;
  platform.OS = 'ios';
  session = serverSession = { user: { id: 'user_1' } };
  savedDecks.length = 0;
  for (const spy of [toastError, refetch, signOut]) spy.mockClear();
  storage.clear();
  storage.store.set(LAST_USER, 'user_1');
  queryClient = new QueryClient();
  queryClient.setQueryData(collectionQueryKeys.all, [{ variantNumber: 'OGN-001' }]);
  const screen = new QueryObserver(queryClient, {
    queryKey: collectionQueryKeys.all,
    enabled: false,
  });
  screen.subscribe(() => undefined);
  shown = () => screen.getCurrentResult().data;
});

function openDeckWithUnsavedEdit() {
  const deck = createEmptyDeck('Edited');
  queryClient.setQueryData(deckQueryKeys.detail(deck.id), deck);
  queueRemoteDeckSave(deck);
  return deck;
}

function expectAccountGone() {
  expect(shown()).toBeUndefined();
  expect(queryClient.getQueryData(collectionQueryKeys.all)).toBeUndefined();
  expect(storage.store.has(LAST_USER)).toBe(false);
}

test('signing out saves waiting deck edits first, then clears the device', async () => {
  const deck = openDeckWithUnsavedEdit();
  await signOutOfDevice(queryClient);
  expect(savedDecks).toEqual([deck.id]);
  expectAccountGone();
  expect(toastError).not.toHaveBeenCalled();
});

test('signing out offline clears the device and says so', async () => {
  online = false;
  await signOutOfDevice(queryClient);
  expectAccountGone();
  expect(toastError.mock.calls).toEqual([
    ['Signed out on this device, but the server could not be reached.'],
  ]);
});

test('signing out offline in a browser says that it is still signed in', async () => {
  online = false;
  platform.OS = 'web';
  await signOutOfDevice(queryClient);
  expectAccountGone();
  expect(toastError.mock.calls[0]?.[0]).toContain('this browser is still signed in');
});

test('deck edits that could not be saved are sent when the same user returns', async () => {
  const deck = openDeckWithUnsavedEdit();
  online = false;
  await signOutOfDevice(queryClient);
  expect(hasPendingDeckSave(deck.id)).toBe(true);

  online = true;
  session = serverSession = { user: { id: 'user_2' } };
  queryClient.setQueryData(deckQueryKeys.list('owned'), [createEmptyDeck('Other')]);
  await saveWaitingDeckEdits(queryClient);
  expect(savedDecks).toEqual([]);

  session = serverSession = { user: { id: 'user_1' } };
  queryClient.setQueryData(deckQueryKeys.list('owned'), [deck]);
  await saveWaitingDeckEdits(queryClient);
  expect(savedDecks).toEqual([deck.id]);
  expect(hasPendingDeckSave(deck.id)).toBe(false);
});

test('an ended session clears what the account left, but not the data of a guest', async () => {
  await forgetEndedAccount(queryClient);
  expectAccountGone();

  queryClient.setQueryData(collectionQueryKeys.all, ['guest']);
  await forgetEndedAccount(queryClient);
  expect(queryClient.getQueryData<unknown>(collectionQueryKeys.all)).toEqual(['guest']);
});

test('requests that fail together check the session once, and never after it ended', async () => {
  serverSession = null;
  await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
  expect(refetch).toHaveBeenCalledTimes(1);
  await refreshSession();
  expect(refetch).toHaveBeenCalledTimes(1);
});
