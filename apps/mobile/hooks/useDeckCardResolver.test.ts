import { describe, expect, mock, test } from 'bun:test';
import type { CardDetail } from '@riftbound/contracts';

const getCard = mock(async (variantNumber: string) => {
  // The catalog only knows the base printing; the signature SKU 404s.
  if (variantNumber === 'OGN-305') {
    return { data: legendDetail };
  }
  if (variantNumber === 'RAD-169*') return { data: signedDetail };
  // The API fails on a code it can only look up at Piltover Archive while that site is down.
  throw new ApiError(/503|b$/.test(variantNumber) ? 503 : 404);
});

class ApiError extends Error {
  constructor(readonly status: number) {
    super(`Request failed (${String(status)})`);
  }
}

mock.module('@/src/api/client', () => ({ api: { getCard }, ApiError }));

const { resolveDeckCardByVariant } = await import('@/hooks/useDeckCardResolver');

const legendDetail = {
  id: 'legend-id',
  name: 'Yasuo, Unforgiven',
  type: 'Legend',
  super: null,
  tags: [],
  colors: [],
  energy: 0,
  power: 0,
  banEffectiveDate: null,
  variants: [
    {
      variantNumber: 'OGN-259',
      rarity: 'Rare',
      variantType: 'Standard',
      imageUrl: null,
    },
    {
      variantNumber: 'OGN-305',
      rarity: 'Showcase',
      variantType: 'Overnumbered',
      imageUrl: null,
    },
  ],
} as unknown as CardDetail;

const signedDetail = {
  ...legendDetail,
  id: 'signed-id',
  name: 'Ziggs, Hexplosives Expert',
  variants: [{ ...legendDetail.variants[0], variantNumber: 'RAD-169*' }],
} as unknown as CardDetail;

describe('resolveDeckCardByVariant', () => {
  test('falls back to the base card code when the exact variant 404s', async () => {
    const card = await resolveDeckCardByVariant('OGN-305s');
    expect(card).not.toBeNull();
    expect(card?.name).toBe('Yasuo, Unforgiven');
    expect(card?.type).toBe('Legend');
    // Resolved against the base printing, not the missing signature SKU.
    expect(card?.variantNumber).toBe('OGN-305');
    expect(getCard).toHaveBeenCalledWith('OGN-305s');
    expect(getCard).toHaveBeenCalledWith('OGN-305');
  });

  test('falls back to the base card code when looking up the exact variant fails', async () => {
    expect((await resolveDeckCardByVariant('OGN-305b'))?.variantNumber).toBe('OGN-305');
  });

  test('a failed lookup rejects instead of looking like an unknown card', async () => {
    await expect(resolveDeckCardByVariant('OGN-503')).rejects.toThrow('503');
    await expect(resolveDeckCardByVariant('ZZZ-999b')).rejects.toThrow('503');
  });

  test('a signed printing in a deck code resolves to that printing', async () => {
    // Deck codes write `RAD-169*` as `RAD-169s`; this card has no unsigned printing.
    const card = await resolveDeckCardByVariant('RAD-169s');
    expect(card?.name).toBe('Ziggs, Hexplosives Expert');
    expect(card?.variantNumber).toBe('RAD-169*');
  });

  test('returns null when neither the variant nor the base resolve', async () => {
    const card = await resolveDeckCardByVariant('ZZZ-999x');
    expect(card).toBeNull();
  });
});
