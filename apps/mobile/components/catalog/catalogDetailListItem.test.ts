import { expect, test } from 'bun:test';
import { collectionFinishKey } from '@riftbound/contracts';
import { pickedPrinting } from '@/components/catalog/catalogDetailListItem';

const standard = { variantNumber: 'OGN-015' };
const foil = { variantNumber: 'OGN-015-Foil' };

test('the printing picker resolves to the printing that was chosen', () => {
  const pick = (id: string) => pickedPrinting([standard, foil], id);

  expect(pick(collectionFinishKey(foil.variantNumber, true))).toBe(foil);
  expect(pick(collectionFinishKey(standard.variantNumber, false))).toBe(standard);
  expect(pick(foil.variantNumber)).toBe(foil);
  expect(pick('GONE-001::std')).toBeUndefined();
});
