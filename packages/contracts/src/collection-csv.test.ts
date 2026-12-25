import { describe, expect, test } from 'bun:test';
import {
  COLLECTION_CSV_HEADERS,
  aggregateImportItems,
  csvRowToImportItem,
  parseCollectionCsv,
  type CollectionCsvRow,
} from './collection-csv.js';

function row(overrides: Partial<CollectionCsvRow>): CollectionCsvRow {
  const blank = Object.fromEntries(
    COLLECTION_CSV_HEADERS.map((header) => [header, ''])
  );
  return {
    ...blank,
    'Variant Number': 'OGN-001',
    Quantity: '1',
    ...overrides,
  } as CollectionCsvRow;
}

describe('csvRowToImportItem', () => {
  test('rejects a row whose fields exceed the import limits instead of failing the chunk', () => {
    expect(csvRowToImportItem(row({ Notes: 'x'.repeat(2001) }), 2)).toEqual({
      error: { row: 2, message: expect.stringContaining('notes') },
    });
    expect(
      csvRowToImportItem(row({ 'Grading Company': 'x'.repeat(65) }), 3)
    ).toMatchObject({ error: { row: 3 } });
    expect(csvRowToImportItem(row({ Quantity: '99999999999' }), 4)).toMatchObject({
      error: { row: 4 },
    });
    expect(csvRowToImportItem(row({ Notes: 'fine' }), 5)).toMatchObject({
      item: { variantNumber: 'OGN-001', notes: 'fine' },
    });
  });

  test('drops NUL characters, which the database cannot store', () => {
    const header = COLLECTION_CSV_HEADERS.join(',');
    const cells = COLLECTION_CSV_HEADERS.map((name) =>
      name === 'Notes' ? 'a\0b' : ''
    );
    const { rows } = parseCollectionCsv(`${header}\n${cells.join(',')}`);
    expect(rows[0]?.Notes).toBe('ab');
  });
});

test('merges repeated rows without exceeding what one batch may hold', () => {
  const item = (variantNumber: string, quantity: number) => ({
    variantNumber,
    quantity,
    condition: 'near_mint' as const,
    language: 'en',
  });
  const merged = aggregateImportItems([
    item('OGN-001', 2),
    item('ogn-001', 3),
    item('OGN-002', 600_000),
    item('OGN-002', 600_000),
  ]);
  expect(merged.map((entry) => entry.quantity)).toEqual([5, 1_000_000]);
});
