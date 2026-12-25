import { ChevronDownIcon, ChevronUpIcon, ThemedIcon } from '@/components/icons';
import { Pressable, View, useWindowDimensions } from 'react-native';
import {
  Popover,
  PopoverContent,
  PopoverOverlay,
  PopoverPortal,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Text } from '@/components/ui/text';
import { deckValidationHeadline } from '@/components/deck/deckValidationMenu.utils';
import type { DeckValidationMessage } from '@/lib/deck-types';
import { cn } from '@/lib/utils';
import { hapticPress } from '@/utils/haptics';

const POPOVER_MAX_WIDTH = 304;
const POPOVER_GUTTER = 16;

function messageTone(type: DeckValidationMessage['type']) {
  if (type === 'error') {
    return {
      dot: 'bg-destructive',
      text: 'text-foreground',
    };
  }
  if (type === 'warning') {
    return {
      dot: 'bg-warning',
      text: 'text-foreground',
    };
  }
  return {
    dot: 'bg-success',
    text: 'text-muted-foreground',
  };
}

function triggerTone(status: 'valid' | 'warning' | 'error') {
  if (status === 'error') {
    return {
      border: 'border-border',
      bg: 'bg-card',
      ink: 'text-destructive',
    };
  }
  if (status === 'warning') {
    return {
      border: 'border-border',
      bg: 'bg-card',
      ink: 'text-foreground',
    };
  }
  return {
    border: 'border-border',
    bg: 'bg-card',
    ink: 'text-foreground',
  };
}

interface DeckValidationMenuProps {
  messages: DeckValidationMessage[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showLabel?: boolean;
  align?: 'start' | 'end' | 'stretch';
  className?: string;
}

export function DeckValidationMenu({
  messages,
  open,
  onOpenChange,
  showLabel = true,
  align = 'end',
  className,
}: DeckValidationMenuProps) {
  const { width: windowWidth } = useWindowDimensions();
  if (messages.length === 0) return null;

  const headline = deckValidationHeadline(messages);
  const tone = triggerTone(headline.status);
  const popoverAlign = align === 'start' ? 'start' : 'end';
  // 19rem, never wider than the window minus a 1rem gutter each side (numeric: calc/min
  // arbitrary classes do not resolve on native).
  const popoverWidth = Math.min(POPOVER_MAX_WIDTH, windowWidth - POPOVER_GUTTER * 2);

  return (
    <View className={cn('relative shrink-0', className)}>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`Deck validation: ${headline.label}`}
            className={cn(
              'h-9 flex-row items-center rounded-[3px] border active:bg-card-panel',
              showLabel ? 'gap-1.5 px-2.5' : 'min-w-9 justify-center gap-1 px-1.5',
              tone.border,
              tone.bg,
              open && 'border-foreground'
            )}
            onPress={() => {
              hapticPress();
            }}
          >
            <View
              className={cn(
                'size-1.5 rounded-full',
                headline.status === 'error' && 'bg-destructive',
                headline.status === 'warning' && 'bg-warning',
                headline.status === 'valid' && 'bg-success'
              )}
            />
            {showLabel ? (
              <Text className={cn('text-[12px] font-normal', tone.ink)}>
                {headline.label}
              </Text>
            ) : headline.issueCount > 0 ? (
              <Text
                className={cn(
                  'font-mono text-[12px] font-normal tabular-nums',
                  tone.ink
                )}
              >
                {headline.issueCount}
              </Text>
            ) : null}
            <ThemedIcon
              icon={open ? ChevronUpIcon : ChevronDownIcon}
              size={14}
              color="muted-foreground"
            />
          </Pressable>
        </PopoverTrigger>

        <PopoverPortal name="deck-validation-menu">
          <PopoverOverlay className="bg-transparent" closeOnPress />
          <PopoverContent
            side="bottom"
            align={popoverAlign}
            sideOffset={6}
            width={align === 'stretch' ? 'trigger' : popoverWidth}
            className="z-50 overflow-hidden rounded-[10px] border border-border bg-popover p-0 shadow-none"
          >
            <View className="border-b border-border px-3 py-2.5">
              <Text className="text-[13px] font-normal text-foreground">
                {headline.label}
              </Text>
              {headline.needsFixing ? (
                <Text className="mt-0.5 text-[12px] text-muted-foreground">
                  Fix these before the list is tournament-ready.
                </Text>
              ) : null}
            </View>

            <View className="py-1">
              {messages.map((message, index) => {
                const row = messageTone(message.type);
                return (
                  <View
                    key={message.message}
                    className={cn(
                      'flex-row items-start gap-2.5 px-3 py-2.5',
                      index < messages.length - 1 && 'border-b border-border/60'
                    )}
                  >
                    <View
                      className={cn('mt-1.5 size-1.5 shrink-0 rounded-[3px]', row.dot)}
                    />
                    <Text
                      className={cn(
                        'min-w-0 flex-1 text-[13px] leading-snug',
                        row.text
                      )}
                    >
                      {message.message}
                    </Text>
                  </View>
                );
              })}
            </View>
          </PopoverContent>
        </PopoverPortal>
      </Popover>
    </View>
  );
}
