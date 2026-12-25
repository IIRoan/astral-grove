import { describe, expect, test } from 'bun:test';
import { deckValidationHeadline } from '@/components/deck/deckValidationMenu.utils';

const message = (type: 'error' | 'warning' | 'valid') => ({
  type,
  code: type,
  message: type,
});

describe('deckValidationHeadline', () => {
  test('a valid deck has nothing to fix', () => {
    expect(deckValidationHeadline([message('valid')])).toEqual({
      status: 'valid',
      label: 'Valid',
      issueCount: 0,
      needsFixing: false,
    });
  });

  test('advice on a valid deck is counted but does not have to be fixed', () => {
    expect(
      deckValidationHeadline([message('warning'), message('valid')])
    ).toMatchObject({
      status: 'warning',
      issueCount: 1,
      needsFixing: false,
    });
  });

  test('errors and warnings are all counted', () => {
    expect(
      deckValidationHeadline([message('error'), message('warning')])
    ).toMatchObject({
      label: '1 issue',
      issueCount: 2,
      needsFixing: true,
    });
  });
});
