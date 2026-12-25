import { beforeEach, expect, mock, test } from 'bun:test';
import type { ReactElement } from 'react';

let onAppState: (state: string) => void = () => undefined;
mock.module('react-native', () => ({
  View: 'View',
  Keyboard: { dismiss: () => undefined },
  AppState: {
    addEventListener: (_event: string, listener: typeof onAppState) => {
      onAppState = listener;
      return { remove: () => undefined };
    },
  },
}));
mock.module('@/components/ui/button', () => ({
  Button: 'Button',
  ButtonText: 'ButtonText',
}));
mock.module('@/components/ui/label', () => ({ Label: 'Label' }));
mock.module('@/components/ui/text', () => ({ Text: 'Text' }));
mock.module('@/components/ui/text-input', () => ({ TextInput: 'TextInput' }));
mock.module('@/src/lib/auth-client', () => ({
  authClient: {
    emailOtp: { verifyEmail: async () => ({ error: { message: 'Invalid OTP' } }) },
  },
}));

// The form runs outside a component: what it stores in state is collected instead.
const stored: unknown[] = [];
const React = await import('react');
mock.module('react', () => ({
  ...React,
  useId: () => 'id',
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, (value: unknown) => stored.push(value)],
  useEffect: (effect: () => void) => effect(),
}));
const { EmailVerificationForm } = await import('./EmailVerificationForm');

const continueIfVerified = mock(async () => true);
const onVerified = mock();
const renderForm = () =>
  EmailVerificationForm({
    email: 'someone@test.riftbound.dev',
    initialOtp: '123456',
    continueIfVerified,
    onVerified,
  }) as ReactElement<{ children: ReactElement<{ onPress: () => void }>[] }>;

async function submitCode() {
  const form = renderForm();
  form.props.children
    .find((child) => (child?.type as unknown) === 'Button')!
    .props.onPress();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  stored.length = 0;
  continueIfVerified.mockClear();
});

test('a code that the mailed link already used up still continues', async () => {
  await submitCode();
  expect(continueIfVerified).toHaveBeenCalledTimes(1);
  expect(stored).not.toContain('Invalid OTP');

  continueIfVerified.mockImplementationOnce(async () => false);
  await submitCode();
  expect(stored).toContain('Invalid OTP');
});

test('coming back to the app looks for a used link, at most once per ten seconds', () => {
  renderForm();
  onAppState('background');
  expect(continueIfVerified).not.toHaveBeenCalled();
  onAppState('active');
  onAppState('active');
  expect(continueIfVerified).toHaveBeenCalledTimes(1);
});
