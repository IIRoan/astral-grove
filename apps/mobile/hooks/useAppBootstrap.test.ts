import { beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';

type Session = {
  data: { user: { id: string } } | null;
  error: { status?: number } | null;
  isPending: boolean;
};
let session: Session;
const steps: string[] = [];
let finishForgetting: () => void = () => undefined;

mock.module('@/src/lib/auth-client', () => ({
  authClient: { useSession: () => session },
}));
mock.module('@/services/accountSession', () => ({
  forgetEndedAccount: () =>
    new Promise<void>((resolve) => {
      steps.push('forget');
      finishForgetting = resolve;
    }),
  saveWaitingDeckEdits: async () => steps.push('save deck edits'),
}));
mock.module('@/services/appBootstrapService', () => ({
  bootstrapAppColdStart: async () => undefined,
  bootstrapSignedInUser: async (
    _client: QueryClient,
    options: { userId: string; onPhaseComplete: (phase: string) => void }
  ) => {
    steps.push(`load ${options.userId}`);
    options.onPhaseComplete('user');
    options.onPhaseComplete('deferred');
  },
}));

const client = new QueryClient();
const ReactQuery = await import('@tanstack/react-query');
mock.module('@tanstack/react-query', () => ({
  ...ReactQuery,
  useQueryClient: () => client,
  useIsRestoring: () => false,
}));

// Runs the hook outside a component: refs last between renders and effects run when an input changed.
let refs: { current: unknown }[] = [];
let inputs: unknown[][] = [];
let refIndex = 0;
let effectIndex = 0;
const React = await import('react');
mock.module('react', () => ({
  ...React,
  useCallback: <T>(callback: T) => callback,
  useMemo: <T>(create: () => T) => create(),
  useState: (initial: () => unknown) => [initial(), () => undefined],
  useRef: (initial: unknown) => (refs[refIndex++] ??= { current: initial }),
  useEffect: (effect: () => void, deps: unknown[]) => {
    const index = effectIndex++;
    // `markPhase` is stable in a component.
    const next = deps.filter((dep) => typeof dep !== 'function');
    const changed = inputs[index]?.some((dep, i) => !Object.is(dep, next[i])) ?? true;
    inputs[index] = next;
    if (changed) effect();
  },
}));

const { AppBootstrapProvider } = await import('./useAppBootstrap');

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function render(next: Partial<Session>) {
  session = { data: null, error: null, isPending: false, ...next };
  refIndex = effectIndex = 0;
  AppBootstrapProvider({
    signedInUserId: session.data?.user.id ?? null,
    children: null,
  });
  await settle();
}
const signedIn = (id: string) => ({ data: { user: { id } } });

beforeEach(() => {
  refs = [];
  inputs = [];
  steps.length = 0;
});

test('loading and failed session checks keep the account on the device', async () => {
  await render({ isPending: true });
  await render({ error: {} });
  await render({ error: { status: 503 } });
  await render({ error: { status: 429 } });
  expect(steps).toEqual([]);
});

test('a session that ended clears the account once, before the next sign-in loads', async () => {
  await render(signedIn('user_1'));
  steps.length = 0;
  await render({});
  await render({});
  expect(steps).toEqual(['forget']);

  await render(signedIn('user_2'));
  expect(steps).toEqual(['forget']);
  finishForgetting();
  await settle();
  expect(steps).toEqual(['forget', 'load user_2', 'save deck edits']);
});

test('a session the server rejects counts as ended', async () => {
  await render({ error: { status: 401 } });
  expect(steps).toEqual(['forget']);
});
