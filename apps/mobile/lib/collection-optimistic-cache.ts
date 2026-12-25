import type { QueryClient } from '@tanstack/react-query';
import { collectionFinishKey } from '@riftbound/contracts';
import type { CollectionEntry } from '@/services/collectionService';
import { collectionQueryKeys } from '@/src/api/queryKeys';
import { mergeOwnershipRecords } from '@/utils/collectionOwnership';

type OwnershipRecord = Record<string, number>;

export type CollectionEntrySeed = Omit<
  CollectionEntry,
  'quantity' | 'addedAt' | 'updatedAt' | 'variantNumber'
>;

export function getOwnershipRecord(queryClient: QueryClient): OwnershipRecord {
  return (
    queryClient.getQueryData<OwnershipRecord>(collectionQueryKeys.ownershipRoot) ?? {}
  );
}

export function setOwnershipQuantity(
  queryClient: QueryClient,
  variantNumber: string,
  quantity: number,
  isFoil = false
) {
  const current = getOwnershipRecord(queryClient);
  const finishKey = collectionFinishKey(variantNumber, isFoil);
  const otherFinishKey = collectionFinishKey(variantNumber, !isFoil);
  const otherQty = current[otherFinishKey] ?? 0;
  const merged = mergeOwnershipRecords(current, {
    [finishKey]: quantity,
    [variantNumber]: quantity + otherQty,
  });
  queryClient.setQueryData(collectionQueryKeys.ownershipRoot, merged);
  queryClient.setQueriesData<OwnershipRecord>(
    { queryKey: collectionQueryKeys.ownershipRoot },
    () => merged
  );
}

/** The list has one entry per condition and language; counts shown to the user cover all of them. */
export function ownedStacks(
  entries: readonly CollectionEntry[],
  variantNumber: string,
  isFoil: boolean
): CollectionEntry[] {
  return entries.filter(
    (entry) => entry.variantNumber === variantNumber && entry.isFoil === isFoil
  );
}

export function sumCopies(stacks: readonly CollectionEntry[]): number {
  return stacks.reduce((sum, stack) => sum + stack.quantity, 0);
}

function isNearMintEnglish(entry: CollectionEntry): boolean {
  return (
    (entry.condition ?? 'near_mint') === 'near_mint' &&
    (entry.language ?? 'en') === 'en'
  );
}

/** An edit is not a fetch, so the list keeps the age of its last one. */
function setEditedList(queryClient: QueryClient, entries: CollectionEntry[]) {
  const state = queryClient.getQueryState(collectionQueryKeys.all);
  queryClient.setQueryData(collectionQueryKeys.all, entries, {
    updatedAt: state && !state.isInvalidated ? state.dataUpdatedAt : 0,
  });
}

export function applyCollectionQuantity(
  queryClient: QueryClient,
  variantNumber: string,
  quantity: number,
  seed?: CollectionEntrySeed,
  isFoil = false
) {
  const now = Date.now();
  const all =
    queryClient.getQueryData<CollectionEntry[]>(collectionQueryKeys.all) ?? [];
  // Same order as the API: near mint English first, then the most recently changed stack.
  const stacks = ownedStacks(all, variantNumber, isFoil).sort(
    (a, b) =>
      Number(isNearMintEnglish(b)) - Number(isNearMintEnglish(a)) ||
      b.updatedAt - a.updatedAt
  );

  if (quantity <= 0) {
    setEditedList(
      queryClient,
      all.filter(
        (entry) => !(entry.variantNumber === variantNumber && entry.isFoil === isFoil)
      )
    );
    queryClient.setQueryData(collectionQueryKeys.entry(variantNumber), null);
    setOwnershipQuantity(queryClient, variantNumber, 0, isFoil);
    return;
  }

  setOwnershipQuantity(queryClient, variantNumber, quantity, isFoil);

  if (stacks.length > 0) {
    let change = quantity - sumCopies(stacks);
    const updated = new Map<CollectionEntry, CollectionEntry>();
    for (const stack of stacks) {
      if (change === 0 && updated.size > 0) break;
      const next = Math.max(0, stack.quantity + change);
      change -= next - stack.quantity;
      updated.set(stack, { ...stack, quantity: next, updatedAt: now });
    }
    const nextAll = all
      .map((entry) => updated.get(entry) ?? entry)
      .filter((entry) => entry.quantity > 0);
    setEditedList(queryClient, nextAll);
    queryClient.setQueryData(
      collectionQueryKeys.entry(variantNumber),
      ownedStacks(nextAll, variantNumber, isFoil)[0]
    );
    return;
  }

  if (!seed) return;

  const created: CollectionEntry = {
    ...seed,
    variantNumber,
    isFoil,
    quantity,
    addedAt: now,
    updatedAt: now,
  };
  setEditedList(queryClient, [created, ...all]);
  queryClient.setQueryData(collectionQueryKeys.entry(variantNumber), created);
}
