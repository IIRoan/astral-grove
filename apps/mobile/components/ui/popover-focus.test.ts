import { afterEach, beforeEach, expect, test } from 'bun:test';
import { closeOnEscape, focusPopover } from '@/components/ui/popover-focus';

type FakeElement = { tagName: string; inside: FakeElement[] };
const element = (tagName: string, inside: FakeElement[] = []) => {
  const node = {
    tagName,
    inside,
    contains: (other: FakeElement) => other === node || inside.includes(other),
    focus: () => {
      page.activeElement = node;
    },
  };
  return node;
};
const body = element('BODY');
const trigger = element('BUTTON');
const searchField = element('INPUT');
const item = element('BUTTON');
const popover = element('DIV', [item]);
const page = Object.assign(new EventTarget(), { body, activeElement: body as unknown });
const open = () => focusPopover(popover as unknown as HTMLElement);
/** Returns whether the key press still reaches the dialog below. */
const press = (key: string) => {
  let reaches = true;
  const stopPropagation = () => {
    reaches = false;
  };
  page.dispatchEvent(Object.assign(new Event('keyup'), { key, stopPropagation }));
  return reaches;
};

const originalDocument = globalThis.document;
beforeEach(() => {
  globalThis.document = page as unknown as Document;
  page.activeElement = body;
});
afterEach(() => {
  globalThis.document = originalDocument;
});

test('focus moves into the popover and back to its trigger', () => {
  trigger.focus();
  const close = open();
  expect(page.activeElement).toBe(popover);
  item.focus();
  close();
  expect(page.activeElement).toBe(trigger);
});

test('focus returns when the closed popover already left the page', () => {
  trigger.focus();
  const close = open();
  page.activeElement = body;
  close();
  expect(page.activeElement).toBe(trigger);
});

test('a popover that opens while someone types leaves the cursor alone', () => {
  searchField.focus();
  const close = open();
  expect(page.activeElement).toBe(searchField);
  close();
  expect(page.activeElement).toBe(searchField);
});

test('closing keeps focus on whatever was pressed outside', () => {
  trigger.focus();
  const close = open();
  searchField.focus();
  close();
  expect(page.activeElement).toBe(searchField);
});

test('Escape closes the popover but not the dialog under it', () => {
  let closed = 0;
  const stop = closeOnEscape(() => closed++);
  expect(press('a')).toBe(true);
  expect(closed).toBe(0);
  expect(press('Escape')).toBe(false);
  expect(closed).toBe(1);
  stop();
  expect(press('Escape')).toBe(true);
  expect(closed).toBe(1);
});
