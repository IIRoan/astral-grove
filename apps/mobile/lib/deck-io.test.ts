import { describe, expect, test } from 'bun:test';
import { addCardToDeck, createEmptyDeck } from '@/lib/deck-card';
import {
  exportPiltoverArchive,
  importDeckList,
  importDeckText,
  replaceDeckCards,
} from '@/lib/deck-io';
import type { DeckCard } from '@/lib/deck-types';

const SAMPLE = `Legend:
1 Jinx, Loose Cannon

Champion:
1 Jinx, Demolitionist

MainDeck:
3 Flame Chompers

Battlefields:
1 Zaun Warrens

Runes:
12 Fury Rune`;

function mockResolver(cards: Record<string, DeckCard>) {
  return (name: string) => cards[name] ?? null;
}

describe('deck-io', () => {
  test('exports PiltoverArchive sections', () => {
    let deck = createEmptyDeck('Budget Jinx');
    deck = addCardToDeck(
      deck,
      {
        cardId: '1',
        variantNumber: 'OGN-251',
        name: 'Jinx - Loose Cannon',
        type: 'Legend',
        super: null,
        tags: ['Jinx'],
        colors: ['Fury', 'Chaos'],
        energy: 0,
        setCode: 'OGN',
        rarity: 'Rare',
        variantType: 'Standard',
        isSignature: false,
      },
      { section: 'legend' }
    );

    const text = exportPiltoverArchive(deck);
    expect(text).toContain('Legend:\n1 Jinx, Loose Cannon');
  });

  test('imports PiltoverArchive deck text', async () => {
    const cards: Record<string, DeckCard> = {
      'Jinx - Loose Cannon': {
        cardId: '1',
        variantNumber: 'OGN-251',
        name: 'Jinx - Loose Cannon',
        type: 'Legend',
        super: null,
        tags: ['Jinx'],
        colors: ['Fury', 'Chaos'],
        energy: 0,
        setCode: 'OGN',
        rarity: 'Rare',
        variantType: 'Standard',
        isSignature: false,
      },
      'Jinx - Demolitionist': {
        cardId: '2',
        variantNumber: 'OGN-030',
        name: 'Jinx - Demolitionist',
        type: 'Unit',
        super: 'Champion',
        tags: ['Jinx'],
        colors: ['Fury'],
        energy: 3,
        setCode: 'OGN',
        rarity: 'Rare',
        variantType: 'Standard',
        isSignature: false,
      },
      'Flame Chompers': {
        cardId: '3',
        variantNumber: 'OGN-006',
        name: 'Flame Chompers',
        type: 'Unit',
        super: null,
        tags: [],
        colors: ['Fury'],
        energy: 2,
        setCode: 'OGN',
        rarity: 'Common',
        variantType: 'Standard',
        isSignature: false,
      },
      'Zaun Warrens': {
        cardId: '4',
        variantNumber: 'OGN-300',
        name: 'Zaun Warrens',
        type: 'Battlefield',
        super: null,
        tags: [],
        colors: ['Chaos'],
        energy: 0,
        setCode: 'OGN',
        rarity: 'Uncommon',
        variantType: 'Standard',
        isSignature: false,
      },
      'Fury Rune': {
        cardId: '5',
        variantNumber: 'OGN-001',
        name: 'Fury Rune',
        type: 'Rune',
        super: null,
        tags: [],
        colors: ['Fury'],
        energy: 0,
        setCode: 'OGN',
        rarity: 'Common',
        variantType: 'Standard',
        isSignature: false,
      },
    };

    const { deck, unresolved } = await importDeckList(SAMPLE, mockResolver(cards));
    expect(unresolved).toEqual([]);
    expect(deck.legend?.name).toBe('Jinx - Loose Cannon');
    expect(deck.champion?.name).toBe('Jinx - Demolitionist');
    expect(deck.mainDeck.get('Flame Chompers')?.count).toBe(3);
    expect(deck.battlefields.get('Zaun Warrens')?.count).toBe(1);
    expect(deck.runes.get('Fury Rune')?.count).toBe(12);
  });

  test('flat import keeps extra champion copies in the main deck', async () => {
    const champion: DeckCard = {
      cardId: '2',
      variantNumber: 'OGN-077',
      name: 'Jinx - Demolitionist',
      type: 'Unit',
      super: 'Champion',
      tags: ['Jinx'],
      colors: ['Fury'],
      energy: 3,
      setCode: 'OGN',
      rarity: 'Rare',
      variantType: 'Standard',
      isSignature: false,
    };
    const { deck } = await importDeckList(
      '3 Jinx, Demolitionist (OGN-077)',
      mockResolver({ [champion.name]: champion })
    );
    expect(deck.champion?.name).toBe('Jinx - Demolitionist');
    expect(deck.mainDeck.get('Jinx - Demolitionist')?.count).toBe(2);
  });

  const unit = (name: string): DeckCard => ({
    cardId: name,
    variantNumber: `OGN-${name}`,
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
  });
  const irelia: DeckCard = { ...unit('Irelia - Blade Dancer'), type: 'Legend' };
  const resolve = mockResolver({
    [irelia.name]: irelia,
    'En Garde': unit('En Garde'),
    Defy: unit('Defy'),
  });

  test.each([
    'MainDeck:\n3 En Garde',
    'Main Deck:\n3 En Garde',
    'Main Deck\n3 En Garde (SFD-001)',
    '3 En Garde',
    '3x En Garde (SFD-001)',
    '3 x En Garde',
    '3 En Garde (SFD-001)',
  ])('reads every common way to write a line: %j', async (text) => {
    const { deck, unresolved } = await importDeckList(text, resolve);
    expect([...deck.mainDeck.values()].map((entry) => entry.count)).toEqual([3]);
    expect(unresolved).toEqual([]);
  });

  test('reads the example shown in the import sheet', async () => {
    const { deck, unresolved } = await importDeckList(
      'Legend:\nIrelia, Blade Dancer\n\nMain Deck:\n3 En Garde (SFD-001)',
      resolve
    );
    expect(deck.legend?.name).toBe('Irelia - Blade Dancer');
    expect(deck.mainDeck.get('En Garde')?.count).toBe(3);
    expect(unresolved).toEqual([]);
  });

  test.each([
    'Legend\n1 Irelia, Blade Dancer (OGN-103)\nCreatures\n3 En Garde\nTricks\n2 Defy',
    'Legend\n1 Irelia, Blade Dancer\nUnits\n3 En Garde\nSpells\n2 Defy',
    'My Irelia deck:\n1 Irelia, Blade Dancer\nUnits:\n3 En Garde\n\nSpells:\n2 Defy',
    'Legend (1)\n1 Irelia, Blade Dancer\nMain Deck (5):\n3 En Garde\n2 Defy',
  ])('places cards by type below headers it does not know: %j', async (text) => {
    const { deck } = await importDeckList(text, resolve);
    expect(deck.legend?.name).toBe('Irelia - Blade Dancer');
    expect(deck.mainDeck.get('En Garde')?.count).toBe(3);
    expect(deck.mainDeck.get('Defy')?.count).toBe(2);
  });

  test.each([
    '// Sideboard',
    '// Sideboard (2)',
    '// Sideboard (2 cards)',
    'Sideboard: 2',
    'Sideboard - 2 cards',
    'Side Deck:',
    'Side:',
    'Sideboard:\nSpells:',
    'Sideboard\nSpells (2)',
    'Sideboard:\nTricks:',
  ])('keeps the sideboard apart below %j', async (header) => {
    const { deck, unresolved } = await importDeckList(
      `3 En Garde\n${header}\n2 Defy`,
      resolve
    );
    expect(deck.sideboard.get('Defy')?.count).toBe(2);
    expect(deck.mainDeck.has('Defy')).toBe(false);
    expect(unresolved).toEqual([]);
  });

  test.each(['Maybeboard:\nSpells:', 'Tokens:'])(
    'leaves cards below %j out of the deck and reports them',
    async (header) => {
      const { deck, unresolved } = await importDeckList(
        `3 En Garde\n${header}\n2 Defy`,
        resolve
      );
      expect(deck.mainDeck.size).toBe(1);
      expect(unresolved).toEqual(['2 Defy']);
    }
  );

  test.each(['Rune Deck', 'Energy Cards'])(
    'sorts runes out of the main deck below %j',
    async (header) => {
      const { deck } = await importDeckList(
        `Main Deck\n3 En Garde\n${header}\n12 Calm Rune`,
        mockResolver({
          'En Garde': unit('En Garde'),
          'Calm Rune': { ...unit('Calm Rune'), type: 'Rune' },
        })
      );
      expect(deck.runes.get('Calm Rune')?.count).toBe(12);
      expect(deck.mainDeck.size).toBe(1);
    }
  );

  test('reports a battlefield that does not fit and a count it cannot read', async () => {
    const battlefields = ['Altar', 'Bandle Tree', 'Hallowed Tomb', 'Void Gate'];
    const { deck, unresolved } = await importDeckList(
      `Battlefields:\n${battlefields.join('\n')}\nMain Deck:\nDefy (3)`,
      mockResolver({
        Defy: unit('Defy'),
        ...Object.fromEntries(
          battlefields.map((name) => [name, { ...unit(name), type: 'Battlefield' }])
        ),
      })
    );
    expect(deck.battlefields.size).toBe(3);
    expect(unresolved).toEqual(['Void Gate', 'Defy (3)']);
  });

  test('a listed champion keeps its slot and every copy is counted', async () => {
    const champion = (name: string) => ({ ...unit(name), super: 'Champion' });
    const { deck } = await importDeckList(
      'Units:\n2 Yasuo\nChampion:\n3 Ahri',
      mockResolver({ Yasuo: champion('Yasuo'), Ahri: champion('Ahri') })
    );
    expect(deck.champion?.name).toBe('Ahri');
    expect(deck.mainDeck.get('Yasuo')?.count).toBe(2);
    expect(deck.mainDeck.get('Ahri')?.count).toBe(2);
  });

  test('a line too long to be a card is reported without being looked up', async () => {
    const note = 'word '.repeat(60).trim();
    const lookup = async (name: string) => {
      if (name.length > 200) throw new Error('400');
      return resolve(name);
    };
    const { deck, unresolved } = await importDeckList(`${note}\n3 En Garde`, lookup);
    expect(deck.mainDeck.get('En Garde')?.count).toBe(3);
    expect(unresolved).toEqual([note]);
  });

  test('reports every line it could not use', async () => {
    const { deck, unresolved } = await importDeckList(
      '2 Defy\nhttps://piltoverarchive.com/decks/abc\n// a comment\nMaybeboard:\n1 En Garde\n// Sideboard\n1 Defy',
      resolve
    );
    expect(deck.mainDeck.get('Defy')?.count).toBe(2);
    expect(deck.sideboard.get('Defy')?.count).toBe(1);
    expect(unresolved).toEqual(['https://piltoverarchive.com/decks/abc', '1 En Garde']);
  });

  test('a failed card lookup rejects instead of returning a deck with cards missing', async () => {
    const failing = () => Promise.reject(new Error('offline'));
    await expect(importDeckText('3 En Garde', failing, failing)).rejects.toThrow(
      'offline'
    );
  });

  test('replacing cards keeps everything else about the deck', () => {
    const deck = {
      ...addCardToDeck(createEmptyDeck('Mine', 'My notes', 'pre-rift'), unit('Defy')),
      versionId: 'dver_a',
      shareToken: 'token',
    };
    const imported = addCardToDeck(createEmptyDeck('Other'), unit('En Garde'));
    const next = replaceDeckCards(deck, imported);
    expect(next).toMatchObject({
      id: deck.id,
      name: 'Mine',
      description: 'My notes',
      format: 'pre-rift',
      versionId: 'dver_a',
      shareToken: 'token',
    });
    expect([...next.mainDeck.keys()]).toEqual(['En Garde']);
  });
});
