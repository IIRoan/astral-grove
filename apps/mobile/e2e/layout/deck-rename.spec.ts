import { expect, test } from '@playwright/test';
import { installMockApi } from '../helpers/mock-api';

test('the rename sheet shows its field above the buttons and leaves the page in place', async ({
  context,
  page,
}) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 1024, 'wide screens rename in place');
  await installMockApi(context);
  await page.goto('/decks/deck-0?mode=edit');
  await page.getByLabel(/^Rename deck /).click();

  const field = page.getByLabel('Deck name', { exact: true });
  await expect(field).toBeFocused();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await expect
    .poll(async () => {
      const [fieldBox, cancelBox] = [
        await field.boundingBox(),
        await cancel.boundingBox(),
      ];
      return fieldBox && cancelBox ? cancelBox.y - (fieldBox.y + fieldBox.height) : -1;
    })
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
