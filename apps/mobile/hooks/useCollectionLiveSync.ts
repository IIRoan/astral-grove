import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { collectionLiveRefresh } from '@/hooks/collectionLiveSync';
import { useCollectionShareStatus } from '@/hooks/useCollectionShare';
import { isLiveStreamDisconnect } from '@/lib/live-stream-disconnect';
import { logActionFailure, wasActionFailureLogged } from '@/lib/logger';
import { subscribeCollectionLiveEvents } from '@/services/collectionLiveService';
import { refreshSession } from '@/services/accountSession';
import { authClient } from '@/src/lib/auth-client';

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** Hermes has no DOMException — use Error with AbortError name. */
function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? abortError());
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Shared-collection SSE: invalidate on remote changes; defer while local mutations are in flight. */
export function useCollectionLiveSync(enabled = true) {
  const queryClient = useQueryClient();
  const sessionQuery = authClient.useSession();
  const userId = sessionQuery.data?.user?.id;
  const signedIn = Boolean(userId);
  const shareStatus = useCollectionShareStatus(enabled && signedIn);
  const isShared = shareStatus.data?.shared === true;

  useEffect(() => {
    if (!enabled || !signedIn || !isShared) return;

    const controller = new AbortController();
    let attempt = 0;
    let stopped = false;
    const refresh = collectionLiveRefresh(queryClient);

    const run = async () => {
      while (!stopped && !controller.signal.aborted) {
        try {
          await subscribeCollectionLiveEvents({
            signal: controller.signal,
            onEvent: (event) => {
              if (event.type === 'heartbeat') return;
              if (event.type === 'collection.changed' && event.actorUserId === userId) {
                return;
              }
              // Apply remote changes (incl. other sessions / invite-ready); defer only while local mutations are in flight.
              refresh.changed();
            },
          });
          attempt = 0;
        } catch (error) {
          if (stopped || controller.signal.aborted) break;
          // The server closes the stream of an ended session, which may be the first sign of it here.
          if (
            /^collection\.live 401\b/.test(String((error as Error | null)?.message))
          ) {
            void refreshSession();
          }
          if (!isLiveStreamDisconnect(error) && !wasActionFailureLogged(error)) {
            logActionFailure('collection.live.subscribe', error, {
              attempt,
              platform: Platform.OS,
            });
          }
          const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
          attempt += 1;
          try {
            await sleep(delay, controller.signal);
          } catch {
            break;
          }
        }
      }
    };

    void run();

    return () => {
      stopped = true;
      controller.abort();
      refresh.stop();
    };
  }, [enabled, signedIn, isShared, queryClient]);
}
