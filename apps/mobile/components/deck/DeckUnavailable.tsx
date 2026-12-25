import { useRouter } from 'expo-router';
import { ScreenLayout, ScreenLayoutBody } from '@/components/shell/ScreenLayout';
import { Button, ButtonText } from '@/components/ui/button';
import { Text } from '@/components/ui/text';

interface DeckUnavailableProps {
  /** The load failed, so trying again can help; otherwise the deck does not exist. */
  failed: boolean;
  shared?: boolean;
  onRetry: () => void;
}

/** Shown by the deck screens when there is no deck to show. */
export function DeckUnavailable({
  failed,
  shared = false,
  onRetry,
}: DeckUnavailableProps) {
  const router = useRouter();
  const missing = shared ? 'This deck is no longer shared.' : 'Deck not found.';

  return (
    <ScreenLayout>
      <ScreenLayoutBody>
        <Text className="text-muted-foreground">
          {failed ? 'Could not load this deck. Please try again.' : missing}
        </Text>
        {failed ? (
          <Button className="mt-4" onPress={onRetry}>
            <ButtonText>Try again</ButtonText>
          </Button>
        ) : null}
        <Button className="mt-4" onPress={() => router.replace('/decks')}>
          <ButtonText>Back to decks</ButtonText>
        </Button>
      </ScreenLayoutBody>
    </ScreenLayout>
  );
}
