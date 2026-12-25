import { describe, expect, test } from 'bun:test';
import { cardHasAnyType, cardTypeTokens } from '@riftbound/contracts';
import {
  cardHasType,
  isChampionUnit,
  sectionForCardType,
  cloneDeck,
  createEmptyDeck,
  deckCardFromListItem,
  deserializeDeck,
  replaceDeckLegend,
  serializeDeck,
} from './deck-card';
import type { DeckCard } from './deck-types';

describe('replaceDeckLegend', () => {
  const card = (name: string, tags: string[] = [], isSignature = false) =>
    ({ name, tags, isSignature, type: 'Spell', colors: [] }) as unknown as DeckCard;
  const section = (...cards: DeckCard[]) =>
    new Map(cards.map((entry) => [entry.name, { card: entry, count: 3 }]));
  const teemoDeck = (format: 'constructed' | 'pre-rift') => ({
    ...createEmptyDeck('Spiderlings', '', format),
    legend: card('Teemo, Swift Scout', ['Teemo']),
    champion: card('Teemo, Strategist', ['Teemo']),
    runes: section(card('Mind Rune')),
    mainDeck: section(
      card('Guerilla Warfare', ['Teemo'], true),
      card('Spiderling'),
      card('Last Caress', ['Evelynn'], true)
    ),
    sideboard: section(card('Guerilla Warfare', ['Teemo'], true), card('Spiderling')),
  });
  const evelynn = card("Evelynn, Agony's Embrace", ['Evelynn']);

  test('removes what was built for the old Legend', () => {
    const next = replaceDeckLegend(teemoDeck('constructed'), evelynn);

    expect(next.legend).toBe(evelynn);
    expect(next.champion).toBeNull();
    expect(next.runes.size).toBe(0);
    expect([...next.mainDeck.keys()]).toEqual(['Spiderling', 'Last Caress']);
    expect([...next.sideboard.keys()]).toEqual(['Spiderling']);
  });

  const colored = (name: string, colors: string[], tags: string[] = []) => ({
    ...card(name, tags),
    colors,
  });
  const jinx = colored('Jinx, Loose Cannon', ['Fury', 'Chaos'], ['Jinx']);
  const runes = (...entries: [DeckCard, number][]) =>
    new Map(entries.map(([entry, count]) => [entry.name, { card: entry, count }]));
  const fury = colored('Fury Rune', ['Fury']);
  const chaos = colored('Chaos Rune', ['Chaos']);
  const jinxDeck = {
    ...createEmptyDeck('Rockets'),
    legend: jinx,
    champion: colored('Jinx, Rebel', ['Fury'], ['Jinx']),
    runes: runes([fury, 8], [chaos, 4]),
  };

  test.each([
    ['another printing of the same Legend', jinxDeck],
    ['a Legend the import could not find', { ...jinxDeck, legend: null }],
  ])('keeps the champion and runes for %s', (_label, deck) => {
    const next = replaceDeckLegend(deck, { ...jinx, variantNumber: 'OGN-251a' });

    expect(next.legend?.variantNumber).toBe('OGN-251a');
    expect(next.champion).toBe(jinxDeck.champion);
    expect(next.runes).toBe(jinxDeck.runes);
  });

  test('drops a champion or runes outside the new Legend domains', () => {
    const next = replaceDeckLegend(jinxDeck, { ...jinx, colors: ['Chaos', 'Mind'] });

    expect(next.champion).toBeNull();
    expect(next.runes.size).toBe(0);
  });

  test('an incomplete rune deck is cleared so the automatic split fills it', () => {
    const deck = { ...jinxDeck, runes: runes([fury, 8]) };

    expect(replaceDeckLegend(deck, jinx).runes.size).toBe(0);
  });

  test('Pre-Rift has no Legend-specific cards, so nothing else changes', () => {
    const deck = teemoDeck('pre-rift');
    const next = replaceDeckLegend(deck, evelynn);

    expect(next.legend).toBe(evelynn);
    expect(next.champion).toBe(deck.champion);
    expect(next.runes).toBe(deck.runes);
    expect(next.mainDeck).toBe(deck.mainDeck);
    expect(next.sideboard).toBe(deck.sideboard);
  });
});

describe('card type tokens', () => {
  test('splits dual types like Unit Gear', () => {
    expect(cardTypeTokens('Unit Gear')).toEqual(['unit', 'gear']);
    expect(cardHasAnyType('Unit Gear', ['unit'])).toBe(true);
    expect(cardHasType({ type: 'Unit Gear' }, 'gear')).toBe(true);
    expect(cardHasType({ type: 'Unit Gear' }, 'spell')).toBe(false);
  });

  test('routes Unit Gear to main deck', () => {
    expect(sectionForCardType({ type: 'Unit Gear', super: null })).toBe('mainDeck');
  });

  test('treats Unit Gear with Champion super as champion unit', () => {
    expect(isChampionUnit({ type: 'Unit Gear', super: 'Champion' })).toBe(true);
  });
});

describe('deck version serialize', () => {
  test('roundtrips version metadata and cloneDeck strips it', () => {
    const deck = {
      ...createEmptyDeck('Annie'),
      versionId: 'dver_1',
      versionName: 'Current',
      shareToken: 'dshare_original',
      versions: [
        {
          id: 'dver_1',
          name: 'Current',
          createdAt: 1,
          updatedAt: 2,
          isActive: true,
        },
      ],
    };
    const roundtrip = deserializeDeck(serializeDeck(deck));
    expect(roundtrip.versionId).toBe('dver_1');
    expect(roundtrip.versionName).toBe('Current');
    expect(roundtrip.shareToken).toBe('dshare_original');
    expect(roundtrip.versions).toHaveLength(1);

    const copy = cloneDeck(deck);
    expect(copy.versionId).toBeUndefined();
    expect(copy.versionName).toBeUndefined();
    expect(copy.shareToken).toBeUndefined();
    expect(copy.versions).toBeUndefined();
    expect(copy.id).not.toBe(deck.id);
  });
});

describe('deserializeDeck', () => {
  test('adds up copies of one card listed under two printings', () => {
    const serialized = serializeDeck(createEmptyDeck('Imported'));
    const entry = (variantNumber: string, count: number) => ({
      card: { name: 'Defy', variantNumber } as unknown as DeckCard,
      count,
    });
    const deck = deserializeDeck({
      ...serialized,
      mainDeck: [entry('OGN-010', 2), entry('OGN-010a', 1)],
    });
    expect(serializeDeck(deck).mainDeck).toEqual([entry('OGN-010', 3)]);
  });
});

describe('deckCardFromListItem', () => {
  test('keeps super and detects Signature cards from it', () => {
    const card = deckCardFromListItem({
      cardId: '00000000-0000-4000-8000-000000000252',
      variantNumber: 'OGN-252',
      name: 'Super Mega Death Rocket!',
      type: 'Spell',
      super: 'Signature',
      energy: 4,
      might: 0,
      power: 0,
      rarity: 'Epic',
      setCode: 'OGN',
      colors: ['Fury', 'Chaos'],
      imageUrl: 'https://example.com/card.webp',
      cardmarketId: null,
      priceEur: null,
      printings: [],
      isBanned: false,
    });
    expect(card.super).toBe('Signature');
    expect(card.isSignature).toBe(true);
  });
});
