import { addCardToDeck, createEmptyDeck, sectionForCardType } from '@/lib/deck-card';
import { mapPool } from '@/lib/asyncPool';
import {
  importDeckCode,
  looksLikeDeckCode,
  type VariantResolver,
} from '@/lib/deck-codes';
import type { DeckCard, DeckSectionKey, DeckState } from '@/lib/deck-types';

export type CardResolver = (name: string) => Promise<DeckCard | null> | DeckCard | null;

async function resolveCardByNames(
  resolveCard: CardResolver,
  names: string[]
): Promise<DeckCard | null> {
  const results = await Promise.all(names.map((name) => resolveCard(name)));
  for (const card of results) {
    if (card) return card;
  }
  return null;
}

function formatPAName(name: string): string {
  return name.replace(' - ', ', ');
}

function parsePAName(paName: string): string {
  return paName.replace(', ', ' - ');
}

export function exportPiltoverArchive(deck: DeckState): string {
  const sections: string[] = [];

  if (deck.legend) {
    sections.push(`Legend:\n1 ${formatPAName(deck.legend.name)}`);
  }
  if (deck.champion) {
    sections.push(`Champion:\n1 ${formatPAName(deck.champion.name)}`);
  }

  const mainLines = [...deck.mainDeck.values()].map(
    (entry) => `${entry.count} ${formatPAName(entry.card.name)}`
  );
  if (mainLines.length) sections.push(`MainDeck:\n${mainLines.join('\n')}`);

  const battlefieldLines = [...deck.battlefields.values()].map(
    (entry) => `${entry.count} ${formatPAName(entry.card.name)}`
  );
  if (battlefieldLines.length) {
    sections.push(`Battlefields:\n${battlefieldLines.join('\n')}`);
  }

  const runeLines = [...deck.runes.values()].map(
    (entry) => `${entry.count} ${formatPAName(entry.card.name)}`
  );
  if (runeLines.length) sections.push(`Runes:\n${runeLines.join('\n')}`);

  const sideboardLines = [...deck.sideboard.values()].map(
    (entry) => `${entry.count} ${formatPAName(entry.card.name)}`
  );
  if (sideboardLines.length) {
    sections.push(`Sideboard:\n${sideboardLines.join('\n')}`);
  }

  return sections.join('\n\n');
}

const SECTION_BY_HEADER: Record<string, DeckSectionKey> = {
  legend: 'legend',
  champion: 'champion',
  maindeck: 'mainDeck',
  battlefield: 'battlefields',
  battlefields: 'battlefields',
  rune: 'runes',
  runes: 'runes',
  sideboard: 'sideboard',
};

type ParsedLine = {
  text: string;
  count: number;
  name: string;
  /** Null places the card by its type; 'unknown' is a section the deck does not have. */
  section: DeckSectionKey | 'unknown' | null;
};

function parseDeckList(text: string): ParsedLine[] {
  const parsed: ParsedLine[] = [];
  let section: ParsedLine['section'] = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const label = line.replace(/^\/\/\s*/, '');
    const known =
      SECTION_BY_HEADER[label.replace(/:$/, '').replace(/\s+/g, '').toLowerCase()];
    if (known) {
      section = known;
      continue;
    }
    if (!line || line.startsWith('//')) continue;
    if (/^[A-Za-z ]+:$/.test(line)) {
      section = 'unknown';
      continue;
    }

    // "3 Name", "3x Name", "Name", each with an optional "(SET-123)".
    const match = line.match(/^(?:(\d+)\s*x?\s+)?(.+?)(?:\s+\([A-Za-z0-9*-]+\))?$/i);
    if (!match?.[2]) continue;
    parsed.push({
      text: line,
      count: match[1] ? Number.parseInt(match[1], 10) : 1,
      name: match[2],
      section,
    });
  }
  return parsed;
}

/** Import a card list, with or without section headers. Lines that match no card come back as `unresolved`. */
export async function importDeckList(
  text: string,
  resolveCard: CardResolver
): Promise<{ deck: DeckState; unresolved: string[] }> {
  let deck = createEmptyDeck();
  const unresolved: string[] = [];
  const lines = parseDeckList(text);

  const uniqueNames = [
    ...new Set(
      lines.filter((line) => line.section !== 'unknown').map((line) => line.name)
    ),
  ];
  const resolvedCards = await mapPool(uniqueNames, 6, (name) =>
    resolveCardByNames(resolveCard, [parsePAName(name), name])
  );
  const cardByName = new Map(
    uniqueNames.map((name, index) => [name, resolvedCards[index] ?? null])
  );

  for (const line of lines) {
    const card = cardByName.get(line.name) ?? null;
    if (!card || line.section === 'unknown' || line.count < 1) {
      unresolved.push(line.text);
      continue;
    }

    const section = line.section ?? sectionForCardType(card);
    if (section === 'champion' && line.section === null) {
      // First copy fills the champion slot; extra copies live in the main deck (as deck codes do).
      const extra = deck.champion ? line.count : line.count - 1;
      if (!deck.champion) deck = { ...deck, champion: card };
      if (extra > 0)
        deck = addCardToDeck(deck, card, { section: 'mainDeck', count: extra });
    } else {
      deck = addCardToDeck(deck, card, { section, count: line.count });
    }
  }

  return { deck, unresolved };
}

export async function importDeckText(
  text: string,
  resolveCard: CardResolver,
  resolveVariant: VariantResolver
): Promise<{ deck: DeckState; unresolved: string[] }> {
  return looksLikeDeckCode(text)
    ? importDeckCode(text, resolveVariant)
    : importDeckList(text, resolveCard);
}

/** Put imported cards into an existing deck, keeping its name, notes, versions and sharing. */
export function replaceDeckCards(deck: DeckState, imported: DeckState): DeckState {
  return {
    ...deck,
    legend: imported.legend,
    champion: imported.champion,
    mainDeck: imported.mainDeck,
    runes: imported.runes,
    battlefields: imported.battlefields,
    sideboard: imported.sideboard,
    updatedAt: Date.now(),
  };
}
