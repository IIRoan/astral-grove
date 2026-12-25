import { describe, expect, mock, test } from 'bun:test';
import { createEmptyDeck } from '@/lib/deck-card';
import type { DeckListItem } from '@riftbound/contracts';

const upsertCalls: string[] = [];
const savedNames: string[] = [];
let onSave: (name: string) => Promise<void> = async () => undefined;

mock.module('@/services/remoteDeckService', () => ({
  fetchRemoteDeck: async () => null,
  fetchRemoteDecks: async () => ({ data: [] }),
  remoteDeleteDeck: async () => undefined,
  remoteImportDeck: async () => {
    throw new Error('unused');
  },
  remoteUpsertDeck: async (deck: { id: string }) => {
    upsertCalls.push(`deck:${deck.id}`);
    return deck as DeckListItem;
  },
  remoteUpsertDeckVersion: async (
    deckId: string,
    versionId: string,
    deck: { id: string; name: string }
  ) => {
    upsertCalls.push(`${deckId}:${versionId}`);
    await onSave(deck.name);
    savedNames.push(deck.name);
    // The server stamps its own clock, which can run ahead of the phone's.
    return {
      ...deck,
      updatedAt: Date.now() + 60_000,
      versionId,
      source: 'owned',
      readOnly: false,
    } as DeckListItem;
  },
  isRemoteDeckReadOnlyError: () => false,
  isRemoteDeckGoneError: (error: Error) => error.message === 'gone',
}));

const {
  flushRemoteDeckSave,
  getDeckSaveStatus,
  hasPendingDeckSave,
  queueRemoteDeckSave,
} = await import('./deckService');

describe('version-scoped deck save queue', () => {
  test('flushes sibling versions to distinct PUT paths', async () => {
    upsertCalls.length = 0;
    const base = createEmptyDeck('Queue');
    const versionA = { ...base, versionId: 'dver_a', updatedAt: 1 };
    const versionB = { ...base, versionId: 'dver_b', updatedAt: 2 };

    queueRemoteDeckSave(versionA);
    queueRemoteDeckSave(versionB);

    await flushRemoteDeckSave(base.id, 'dver_a');
    await flushRemoteDeckSave(base.id, 'dver_b');

    expect(upsertCalls).toEqual([`${base.id}:dver_a`, `${base.id}:dver_b`]);
  });
});

describe('edits made while a save is running', () => {
  function setup() {
    savedNames.length = 0;
    const base = { ...createEmptyDeck('Queue'), versionId: 'dver_a' };
    const edit = (name: string) =>
      queueRemoteDeckSave({ ...base, name, updatedAt: Date.now() });
    const flush = () => flushRemoteDeckSave(base.id, base.versionId);
    return { base, edit, flush };
  }

  test('are sent next even when the server clock is ahead', async () => {
    const { base, edit, flush } = setup();
    onSave = async (name) => {
      if (name === 'first') edit('second');
    };
    edit('first');
    expect((await flush())?.name).toBe('second');
    expect(savedNames).toEqual(['first', 'second']);
    expect(hasPendingDeckSave(base.id)).toBe(false);
  });

  test('replace the failed deck instead of being replaced by it', async () => {
    const { edit, flush } = setup();
    onSave = async (name) => {
      if (name !== 'first') return;
      edit('second');
      throw new Error('offline');
    };
    edit('first');
    const failing = flush();
    const next = flush();
    await expect(failing).rejects.toThrow('offline');
    await next;
    expect(savedNames).toEqual(['second']);
  });

  test('the newest edit stays queued when its save fails', async () => {
    const { base, edit, flush } = setup();
    onSave = async (name) => {
      if (name === 'first') edit('second');
      else throw new Error('offline');
    };
    edit('first');
    await expect(flush()).rejects.toThrow('offline');
    expect(hasPendingDeckSave(base.id)).toBe(true);
    onSave = async () => undefined;
    await flush();
    expect(savedNames).toEqual(['first', 'second']);
  });

  test('a version deleted elsewhere is given up without blocking the other versions', async () => {
    const { base, edit } = setup();
    onSave = async (name) => {
      if (name === 'deleted') throw new Error('gone');
    };
    edit('deleted');
    queueRemoteDeckSave({ ...base, versionId: 'dver_b', name: 'other' });
    await flushRemoteDeckSave(base.id);
    expect(getDeckSaveStatus(base.id, 'dver_a').state).toBe('gone');
    expect(savedNames).toEqual(['other']);
    expect(hasPendingDeckSave(base.id)).toBe(false);
  });
});
