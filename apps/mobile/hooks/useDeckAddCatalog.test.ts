import { expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { CardListItem } from '@riftbound/contracts';
import { DEFAULT_CATALOG_FILTERS } from '@/constants/catalogFilters';
import { createEmptyDeck } from '@/lib/deck-card';
import { deckAddInfiniteQueryKey } from '@/lib/deck-add-catalog';

const card = (name: string): CardListItem => ({
  cardId: name,
  variantNumber: name,
  name,
  type: 'Spell',
  energy: 1,
  might: 0,
  power: 0,
  rarity: 'Common',
  setCode: 'OGN',
  colors: ['Mind'],
  imageUrl: '',
  cardmarketId: null,
  priceEur: null,
  printings: [
    { variantNumber: name, variantLabel: 'Standard', isFoil: false, priceEur: null },
  ],
  isBanned: false,
});

let indexReads = 0;
const indexItems = [card('Local spell')];
Object.defineProperty(indexItems[0], 'type', {
  get: () => {
    indexReads += 1;
    return 'Spell';
  },
});
mock.module('@/hooks/useCatalogIndex', () => ({
  useCatalogIndex: () => ({ data: undefined }),
  getCatalogIndexItems: () => indexItems,
}));
mock.module('@/hooks/useCollection', () => ({
  useCollection: () => ({ data: [] }),
}));

const { useDeckAddCatalog } = await import('@/hooks/useDeckAddCatalog');

function shownNames(client: QueryClient): string[] {
  let names: string[] = [];
  function Probe() {
    names = useDeckAddCatalog(deck, 'mainDeck', 'spell').cards.map((c) => c.name);
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
  return names;
}
const deck = createEmptyDeck();

test('the saved catalog fills in until the server answers', () => {
  expect(shownNames(new QueryClient())).toEqual(['Local spell']);
});

test('the saved catalog is not searched while server results are shown', () => {
  const client = new QueryClient();
  client.setQueryData(
    deckAddInfiniteQueryKey('mainDeck', deck, 'spell', DEFAULT_CATALOG_FILTERS),
    {
      pages: [
        { data: [card('Server spell')], meta: { pagination: { hasNext: false } } },
      ],
      pageParams: [1],
    }
  );
  indexReads = 0;
  expect(shownNames(client)).toEqual(['Server spell']);
  expect(indexReads).toBe(0);
});
