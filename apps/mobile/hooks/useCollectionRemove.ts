import { useCallback, useState } from 'react';
import { useCollectionMutations } from '@/hooks/useCollection';
import type { CollectedPrintingRow } from '@/utils/collectionRemove';
import { confirmRemoveFromCollection } from '@/utils/collectionConfirm';
import { hapticPress } from '@/utils/haptics';

interface RemoveSheetState {
  cardName: string;
  items: CollectedPrintingRow[];
}

export function useCollectionRemove() {
  const { adjustQuantity, removeMany } = useCollectionMutations();
  const [sheet, setSheet] = useState<RemoveSheetState | null>(null);

  const closeSheet = useCallback(() => {
    setSheet(null);
  }, []);

  // Relative, because the count on screen can be older than the server's.
  const { mutate: adjust } = adjustQuantity;
  const removeOne = useCallback(
    ({ variantNumber, isFoil }: CollectedPrintingRow) => {
      adjust({ variantNumber, isFoil, delta: -1 });
    },
    [adjust]
  );

  const promptRemove = useCallback(
    async (cardName: string, collected: CollectedPrintingRow[]) => {
      if (collected.length === 0) return;
      await hapticPress();

      if (collected.length === 1) {
        const only = collected[0]!;
        if (only.quantity > 1) {
          removeOne(only);
          return;
        }
        confirmRemoveFromCollection(cardName, () => removeOne(only));
        return;
      }

      setSheet({ cardName, items: collected });
    },
    [removeOne]
  );

  const onSheetRemovePrinting = useCallback(
    (selection: { variantNumber: string; isFoil: boolean }) => {
      if (!sheet) return;
      const item = sheet.items.find(
        (row) =>
          row.variantNumber === selection.variantNumber &&
          row.isFoil === selection.isFoil
      );
      if (!item) return;
      closeSheet();

      if (item.quantity > 1) {
        removeOne(item);
        return;
      }

      confirmRemoveFromCollection(sheet.cardName, () => removeOne(item));
    },
    [sheet, closeSheet, removeOne]
  );

  const onSheetRemoveAll = useCallback(() => {
    if (!sheet) return;
    const { cardName, items } = sheet;
    closeSheet();
    confirmRemoveFromCollection(`all printings of ${cardName}`, () => {
      removeMany.mutate(items);
    });
  }, [sheet, closeSheet, removeMany]);

  return {
    sheet,
    closeSheet,
    promptRemove,
    onSheetRemovePrinting,
    onSheetRemoveAll,
  };
}
