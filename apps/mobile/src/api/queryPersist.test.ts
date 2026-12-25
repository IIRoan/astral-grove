import { describe, expect, mock, test } from 'bun:test';

mock.module('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: mock(async () => null),
    setItem: mock(async () => undefined),
    removeItem: mock(async () => undefined),
  },
}));

const { shouldPersistQuery, QUERY_PERSIST_KEY } =
  await import('@/src/api/queryPersist');

describe('queryPersist', () => {
  test('persists filters and catalog meta', () => {
    expect(
      shouldPersistQuery({
        queryKey: ['filters'],
        state: { status: 'success' },
      })
    ).toBe(true);
    expect(
      shouldPersistQuery({
        queryKey: ['catalog', 'meta'],
        state: { status: 'success' },
      })
    ).toBe(true);
  });

  test('skips catalog index, decks, and wishlist prices', () => {
    expect(
      shouldPersistQuery({
        queryKey: ['catalog', 'index'],
        state: { status: 'success' },
      })
    ).toBe(false);
    expect(
      shouldPersistQuery({
        queryKey: ['decks', 'list', 'owned', ''],
        state: { status: 'success' },
      })
    ).toBe(false);
    expect(
      shouldPersistQuery({
        queryKey: ['wishlist', 'prices', '30d'],
        state: { status: 'success' },
      })
    ).toBe(false);
    expect(
      shouldPersistQuery({
        queryKey: ['collection', 'recent-adds', 'OGN-001'],
        state: { status: 'success' },
      })
    ).toBe(false);
  });

  test('leaves the lists to their own disk copy, which is written with every change', () => {
    const saved = (queryKey: string[]) =>
      shouldPersistQuery({ queryKey, state: { status: 'success' } });
    expect(saved(['collection', 'share'])).toBe(true);
    expect(saved(['collection'])).toBe(false);
    expect(saved(['wishlist'])).toBe(false);
    expect(saved(['collection', 'ownership'])).toBe(false);
    expect(saved(['collection', 'ownership', 'OGN-001,OGN-002'])).toBe(false);
    expect(saved(['collection', 'prices'])).toBe(false);
    // Left behind on disk by earlier versions.
    expect(saved(['collection', 'insights', 'OGN-001:1'])).toBe(false);
  });

  test('skips unsuccessful queries', () => {
    expect(
      shouldPersistQuery({
        queryKey: ['filters'],
        state: { status: 'pending' },
      })
    ).toBe(false);
  });

  test('uses a versioned storage key', () => {
    expect(QUERY_PERSIST_KEY).toContain('astral-grove-react-query');
  });
});
