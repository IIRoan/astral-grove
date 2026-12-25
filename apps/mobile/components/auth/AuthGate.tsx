import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AuthPanel } from '@/components/auth/AuthPanel';
import { AuthPlaymat } from '@/components/auth/AuthPlaymat';
import { useAuthWideLayout } from '@/components/auth/useAuthWideLayout';
import type { Mode } from '@/components/auth/auth-types';
import { AppLoadingScreen } from '@/components/ui/app-loader';
import { useAppBootstrap } from '@/hooks/useAppBootstrap';
import { useEmailVerificationRequired } from '@/hooks/useEmailVerificationRequired';
import { normalizeVerificationEmail } from '@/lib/email-verification';
import { authClient } from '@/src/lib/auth-client';

export function AuthGate({
  children,
  allowGuest = false,
}: {
  children: React.ReactNode;
  /** Signed-out visitors pass straight through; signed-in users still wait for bootstrap. */
  allowGuest?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const wide = useAuthWideLayout();
  const [mode, setMode] = useState<Mode>('sign-in');
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<
    string | null
  >(null);
  const [sessionReady, setSessionReady] = useState(false);
  const { data: session, isPending } = authClient.useSession();
  const { isUserReady } = useAppBootstrap();
  const verificationQuery = useEmailVerificationRequired();
  const verificationRequired = verificationQuery.data === true;

  // A session restored from this device is enough; the server confirms it in the background.
  if (!sessionReady && (!isPending || session?.user)) {
    setSessionReady(true);
  }

  const unverifiedUser = session?.user?.emailVerified === false ? session.user : null;
  // No answer counts as required, so a failed check cannot let an unverified account in.
  const unverifiedEmail =
    unverifiedUser && verificationQuery.data !== false
      ? normalizeVerificationEmail(unverifiedUser.email)
      : null;

  // Hold unverified sessions on the playmat once mail is configured.
  useEffect(() => {
    if (!verificationRequired || !unverifiedEmail) return;
    setPendingVerificationEmail(unverifiedEmail);
  }, [verificationRequired, unverifiedEmail]);

  // Drop the verify gate only after the account is confirmed.
  useEffect(() => {
    if (session?.user?.emailVerified === true && pendingVerificationEmail) {
      setPendingVerificationEmail(null);
    }
  }, [session?.user?.emailVerified, pendingVerificationEmail]);

  // First session resolve only — later refetches must not remount the login UI.
  if (!sessionReady || (unverifiedUser && verificationQuery.isPending)) {
    return (
      <View
        className="flex-1 bg-background"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <AppLoadingScreen size="lg" className="bg-transparent" />
      </View>
    );
  }

  const heldEmail = pendingVerificationEmail ?? unverifiedEmail;
  const holdForVerification = heldEmail !== null;

  if (allowGuest && !session?.user && !holdForVerification) {
    return <>{children}</>;
  }

  if (!session?.user || holdForVerification) {
    return (
      <AuthPlaymat mode={mode}>
        <AuthPanel
          variant="screen"
          screenLayout={wide ? 'wide' : 'mobile'}
          mode={mode}
          onModeChange={setMode}
          pendingVerificationEmail={heldEmail}
          onPendingVerificationEmailChange={setPendingVerificationEmail}
        />
      </AuthPlaymat>
    );
  }

  if (!isUserReady) {
    return (
      <View
        className="flex-1 bg-background"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <AppLoadingScreen size="lg" className="bg-transparent" />
      </View>
    );
  }

  return <>{children}</>;
}
