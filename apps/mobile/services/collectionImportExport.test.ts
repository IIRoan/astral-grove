import { beforeEach, expect, mock, test } from 'bun:test';
import { COLLECTION_CSV_HEADERS } from '@riftbound/contracts';

let csv = '';
let importBatch: (items: { quantity: number }[]) => Promise<unknown>;

mock.module('react-native', () => ({ Platform: { OS: 'ios' } }));
mock.module('expo-document-picker', () => ({
  getDocumentAsync: async () => ({
    canceled: false,
    assets: [{ uri: 'file:///c.csv' }],
  }),
}));
mock.module('expo-file-system/legacy', () => ({
  EncodingType: { UTF8: 'utf8' },
  readAsStringAsync: async () => csv,
}));
mock.module('expo-sharing', () => ({}));
mock.module('@/services/remoteCollectionService', () => ({
  remoteExportCollectionCsv: async () => '',
  remoteImportCollectionItems: (items: { quantity: number }[]) => importBatch(items),
}));

const { pickAndImportCollectionCsv } = await import('./collectionImportExport');

const row = (number: number, quantity: number) =>
  COLLECTION_CSV_HEADERS.map(
    (header) =>
      ({
        'Variant Number': `OGN-${number}`,
        Quantity: String(quantity),
        Language: 'English',
        Condition: 'Near Mint',
      })[header as string] ?? ''
  ).join(',');

const stored = (items: { quantity: number }[]) => ({
  imported: items.length,
  totalCopies: items.reduce((sum, item) => sum + item.quantity, 0),
  failedRows: 0,
  errors: [],
});

let running = 0;
let mostAtOnce = 0;
let batches = 0;

beforeEach(() => {
  running = mostAtOnce = batches = 0;
  importBatch = async (items) => {
    batches++;
    mostAtOnce = Math.max(mostAtOnce, ++running);
    await Bun.sleep(1);
    running--;
    return stored(items);
  };
});

function useRows(count: number, extra: string[] = []) {
  const rows = Array.from({ length: count }, (_, index) => row(index + 1, 2));
  csv = [COLLECTION_CSV_HEADERS.join(','), ...extra, ...rows].join('\n');
}

test('sends one batch at a time and one unusable row does not stop the rest', async () => {
  useRows(350, [row(999, 99_999_999_999)]);
  const result = await pickAndImportCollectionCsv();
  expect(mostAtOnce).toBe(1);
  expect(batches).toBeGreaterThan(1);
  expect(result).toMatchObject({ imported: 350, totalCopies: 700, failedRows: 1 });
});

test('counts only the copies the server stored', async () => {
  useRows(2);
  importBatch = async (items) => ({ ...stored(items.slice(1)), failedRows: 1 });
  expect(await pickAndImportCollectionCsv()).toMatchObject({
    imported: 1,
    totalCopies: 2,
    failedRows: 1,
  });
});

test('says how far an interrupted import got', async () => {
  useRows(350);
  const store = importBatch;
  importBatch = async (items) => {
    if (batches === 1) throw new Error('offline');
    return store(items);
  };
  await expect(pickAndImportCollectionCsv()).rejects.toThrow(
    /Import stopped after 200 of 700 copies/
  );
});
