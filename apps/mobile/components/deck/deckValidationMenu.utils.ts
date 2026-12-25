import { deckValidationIsValid } from '@riftbound/contracts';
import type { DeckValidationMessage } from '@/lib/deck-types';

export function deckValidationHeadline(messages: DeckValidationMessage[]): {
  status: 'valid' | 'warning' | 'error';
  label: string;
  issueCount: number;
  needsFixing: boolean;
} {
  const errors = messages.filter((m) => m.type === 'error');
  const warnings = messages.filter((m) => m.type === 'warning');
  const issues = {
    issueCount: errors.length + warnings.length,
    needsFixing: !deckValidationIsValid(messages),
  };
  if (errors.length > 0) {
    return {
      status: 'error',
      label: errors.length === 1 ? '1 issue' : `${errors.length} issues`,
      ...issues,
    };
  }
  if (warnings.length > 0) {
    return {
      status: 'warning',
      label: warnings.length === 1 ? '1 warning' : `${warnings.length} warnings`,
      ...issues,
    };
  }
  return { status: 'valid', label: 'Valid', ...issues };
}
