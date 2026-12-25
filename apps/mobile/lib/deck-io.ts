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

/** The card search rejects longer names. */
const MAX_CARD_NAME_LENGTH = 200;

const SECTION_BY_HEADER: Record<string, ParsedLine['section']> = {
  legend: 'legend',
  champion: 'champion',
  maindeck: 'mainDeck',
  battlefield: 'battlefields',
  battlefields: 'battlefields',
  rune: 'runes',
  runes: 'runes',
  sideboard: 'sideboard',
  main: 'mainDeck',
  chosenchampion: 'champion',
  battlefielddeck: 'battlefields',
  runedeck: 'runes',
  side: 'sideboard',
  sidedeck: 'sideboard',
  maybeboard: 'unknown',
  tokens: 'unknown',
  units: null,
  spells: null,
  gear: null,
};

type ParsedLine = {
  text: string;
  count: number;
  name: string;
  /** Null places the card by its type; 'unknown' cards are not part of the deck. */
  section: DeckSectionKey | 'unknown' | null;
};

function parseDeckList(text: string): ParsedLine[] {
  const parsed: ParsedLine[] = [];
  let section: ParsedLine['section'] = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    // "Main Deck:", "// Sideboard (8)", "Runes - 12 cards", "Side: 8"
    const label = line
      .replace(/^\/\/\s*/, '')
      .replace(/[\s:(-]+\d+(?:\s*cards?)?\)?\s*:?$/i, '')
      .replace(/\s*:$/, '');
    const known = SECTION_BY_HEADER[label.replace(/\s+/g, '').toLowerCase()];
    if (known) {
      section = known;
      continue;
    }
    if (known === null || (line.endsWith(':') && /^[A-Za-z ]+$/.test(label))) {
      // Card types split up the section they are in; only the deck itself is sorted by type.
      if (section !== 'sideboard' && section !== 'unknown') section = null;
      continue;
    }
    if (!line || line.startsWith('//')) continue;

    // "3 Name", "3x Name", "Name", each with an optional "(SET-123)".
    const match = line.match(
      /^(?:(\d+)\s*x?\s+)?(.+?)(?:\s+\((?=[^)]*[A-Za-z])[A-Za-z0-9*-]+\))?$/i
    );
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

  const hasChampionHeader = lines.some((line) => line.section === 'champion');

  const uniqueNames = [
    ...new Set(
      lines
        .filter(
          (line) =>
            line.section !== 'unknown' && line.name.length <= MAX_CARD_NAME_LENGTH
        )
        .map((line) => line.name)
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

    const byType = sectionForCardType(card);
    // Any card fits the sideboard, and extra champions the main deck; otherwise a wrong type means a header we did not recognise.
    const section =
      line.section === 'sideboard' ||
      (line.section === 'mainDeck' && byType === 'champion')
        ? line.section
        : byType;
    if (section === 'champion') {
      // First copy fills the champion slot; extra copies live in the main deck (as deck codes do).
      const fillsSlot =
        !deck.champion && (line.section === 'champion' || !hasChampionHeader);
      if (fillsSlot) deck = { ...deck, champion: card };
      const extra = fillsSlot ? line.count - 1 : line.count;
      if (extra > 0)
        deck = addCardToDeck(deck, card, { section: 'mainDeck', count: extra });
      continue;
    }
    const next = addCardToDeck(deck, card, { section, count: line.count });
    if (next === deck) unresolved.push(line.text);
    deck = next;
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
