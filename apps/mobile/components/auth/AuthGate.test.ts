import { beforeEach, expect, mock, test } from 'bun:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

type User = { id: string; email: string; emailVerified: boolean };
const state = {
  user: null as User | null,
  sessionPending: false,
  health: { data: true as boolean | undefined, isPending: false },
};

mock.module('react-native', () => ({
  View: ({ children }: { children?: ReactNode }) => children,
}));
mock.module('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
mock.module('@/components/auth/AuthPlaymat', () => ({
  AuthPlaymat: ({ children }: { children?: ReactNode }) => children,
}));
mock.module('@/components/auth/AuthPanel', () => ({
  AuthPanel: ({ pendingVerificationEmail }: { pendingVerificationEmail?: string }) =>
    pendingVerificationEmail ? `verify ${pendingVerificationEmail}` : 'sign in',
}));
mock.module('@/components/auth/useAuthWideLayout', () => ({
  useAuthWideLayout: () => false,
}));
mock.module('@/components/ui/app-loader', () => ({
  AppLoadingScreen: () => 'loading',
}));
mock.module('@/hooks/useAppBootstrap', () => ({
  useAppBootstrap: () => ({ isUserReady: true }),
}));
mock.module('@/hooks/useEmailVerificationRequired', () => ({
  useEmailVerificationRequired: () => state.health,
}));
mock.module('@/src/lib/auth-client', () => ({
  authClient: {
    useSession: () => ({
      data: state.user ? { user: state.user } : null,
      isPending: state.sessionPending,
    }),
  },
}));

const { AuthGate } = await import('@/components/auth/AuthGate');
const screen = (allowGuest = false) =>
  renderToStaticMarkup(createElement(AuthGate, { allowGuest, children: 'app' }));
const user = (emailVerified: boolean): User => ({
  id: 'u1',
  email: 'Player@Example.test',
  emailVerified,
});
const waiting = { data: undefined, isPending: true };
const failed = { data: undefined, isPending: false };

beforeEach(() => {
  state.user = null;
  state.sessionPending = false;
  state.health = { data: true, isPending: false };
});

test('a session restored from the device opens the app before the server answers', () => {
  state.user = user(true);
  state.sessionPending = true;
  state.health = waiting;
  expect(screen()).toBe('app');
});

test('without a stored session the gate waits for the session check only', () => {
  state.sessionPending = true;
  expect(screen(true)).toBe('loading');
  state.sessionPending = false;
  state.health = waiting;
  expect(screen(true)).toBe('app');
  expect(screen()).toBe('sign in');
});

test('an unverified account never reaches the app while verification is required or unknown', () => {
  state.user = user(false);
  state.sessionPending = true;
  state.health = waiting;
  expect(screen(true)).toBe('loading');
  state.health = failed;
  expect(screen(true)).toBe('verify player@example.test');
  state.health = { data: true, isPending: false };
  expect(screen(true)).toBe('verify player@example.test');
});

test('an unverified account gets in when the server needs no verification', () => {
  state.user = user(false);
  state.health = { data: false, isPending: false };
  expect(screen()).toBe('app');
});
