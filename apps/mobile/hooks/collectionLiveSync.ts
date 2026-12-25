import type { QueryClient } from '@tanstack/react-query';
import type { CollectionShareStatus } from '@riftbound/contracts';
import { getCollectionMutationGeneration } from '@/hooks/collectionMutationGeneration';
import { collectionMutationKey, collectionQueryKeys } from '@/src/api/queryKeys';

const PENDING_SHARE_POLL_MS = 5_000;

export function collectionSharePollInterval(
  status: CollectionShareStatus | undefined
): number | false {
  return status?.shared === false && status.pendingInvite !== null
    ? PENDING_SHARE_POLL_MS
    : false;
}

export function collectionMutationsPending(queryClient: QueryClient): boolean {
  return queryClient.isMutating({ mutationKey: collectionMutationKey }) > 0;
}

/** Calls `onInterrupted` when an edit cancelled the refresh before it could show the change. */
export function invalidateCollectionFromLive(
  queryClient: QueryClient,
  onInterrupted?: () => void
): void {
  const generation = getCollectionMutationGeneration(queryClient);
  void Promise.all([
    queryClient.invalidateQueries({ queryKey: collectionQueryKeys.all, exact: true }),
    queryClient.invalidateQueries({ queryKey: collectionQueryKeys.ownershipRoot }),
    queryClient.invalidateQueries({ queryKey: collectionQueryKeys.recentAddsRoot }),
  ]).then(() => {
    if (getCollectionMutationGeneration(queryClient) !== generation) onInterrupted?.();
  });
}

/** Handle remote collection.changed; returns whether invalidate stays deferred until mutations settle. */
export function onCollectionLiveChanged(
  queryClient: QueryClient,
  onInterrupted?: () => void
): boolean {
  if (collectionMutationsPending(queryClient)) return true;
  invalidateCollectionFromLive(queryClient, onInterrupted);
  return false;
}

/** Flush a deferred live invalidate once collection mutations have settled. */
export function flushCollectionLiveInvalidate(
  queryClient: QueryClient,
  pendingInvalidate: boolean,
  onInterrupted?: () => void
): boolean {
  if (!pendingInvalidate || collectionMutationsPending(queryClient)) {
    return pendingInvalidate;
  }
  invalidateCollectionFromLive(queryClient, onInterrupted);
  return false;
}

/** Refreshes after a partner's change, and again after an edit that interrupted the refresh. */
export function collectionLiveRefresh(queryClient: QueryClient) {
  let pending = false;
  const again = () => {
    pending = flushCollectionLiveInvalidate(queryClient, true, again);
  };
  const stop = queryClient.getMutationCache().subscribe(() => {
    pending = flushCollectionLiveInvalidate(queryClient, pending, again);
  });
  return {
    changed: () => {
      pending = onCollectionLiveChanged(queryClient, again);
    },
    stop,
  };
}
