import type { QueryClient } from '@tanstack/react-query';
import { Platform } from 'react-native';
import { toast } from '@/components/ui/toast.api';
import { clearLocalAccountData } from '@/services/accountCleanupService';
import { flushRemoteDeckSave } from '@/services/deckService';
import { readLastCachedUserId } from '@/services/userCacheScope';
import { setUnauthorizedHandler } from '@/src/api/authedClient';
import {
  collectionQueryKeys,
  deckQueryKeys,
  wishlistQueryKeys,
} from '@/src/api/queryKeys';
import { authClient } from '@/src/lib/auth-client';

let sessionCheck: Promise<void> | null = null;

/** Asks the server whether this session still exists; the app shows sign-in once it is gone. */
export function refreshSession(): Promise<void> {
  const session = authClient.$store.atoms.session?.get();
  // Requests that fail after the session ended have nothing left to check.
  if (!session?.data) return Promise.resolve();
  sessionCheck ??= Promise.resolve(session.refetch()).finally(() => {
    sessionCheck = null;
  });
  return sessionCheck;
}

setUnauthorizedHandler(() => void refreshSession());

/** Removes the account from this device. Unsaved deck edits stay queued for when the user returns. */
async function forgetAccount(queryClient: QueryClient): Promise<void> {
  // Removing a query does not update a screen that shows it; resetting it does.
  for (const queryKey of [
    collectionQueryKeys.all,
    wishlistQueryKeys.all,
    deckQueryKeys.all,
  ]) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey }))
      query.reset();
  }
  await clearLocalAccountData(queryClient);
}

/** Clears what an account left behind once its session is over, also when it ended while the app was closed. */
export async function forgetEndedAccount(queryClient: QueryClient): Promise<void> {
  if (await readLastCachedUserId()) await forgetAccount(queryClient);
}

/** Sends deck edits that are still waiting; decks without any are skipped. */
export async function saveWaitingDeckEdits(queryClient: QueryClient): Promise<void> {
  const deckIds = new Set(
    queryClient
      .getQueriesData({ queryKey: deckQueryKeys.all })
      .flatMap(([key]) => (key.length === 2 ? [String(key[1])] : []))
  );
  const owned = queryClient.getQueryData<{ id: string }[]>(deckQueryKeys.list('owned'));
  for (const deck of owned ?? []) deckIds.add(deck.id);
  await Promise.allSettled([...deckIds].map((id) => flushRemoteDeckSave(id)));
}

/** Signs out and clears this device, even when the server cannot be reached. */
export async function signOutOfDevice(queryClient: QueryClient): Promise<void> {
  await saveWaitingDeckEdits(queryClient);
  let reached = false;
  try {
    reached = !(await authClient.signOut()).error;
    if (reached) await refreshSession();
  } catch {
    // Offline; told below.
  }
  await forgetAccount(queryClient);
  if (reached) return;
  // Only the server can remove a browser's session cookie; the app deletes its own.
  toast.error(
    Platform.OS === 'web'
      ? 'Could not reach the server, so this browser is still signed in. Try again when you are online.'
      : 'Signed out on this device, but the server could not be reached.'
  );
}
