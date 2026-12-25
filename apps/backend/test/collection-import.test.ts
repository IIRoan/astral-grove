import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import {
  CollectionImportPreviewResponse,
  CollectionImportResponse,
  CollectionListResponse,
} from '@riftbound/contracts';
import { createHarness, json, password } from './support';

setDefaultTimeout(60000);
const harness = createHarness();
let app: Awaited<ReturnType<typeof harness.startServer>>;
let upstreamRequests = 0;
const upstream = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch() {
    upstreamRequests++;
    return Response.json({ error: 'Fixture upstream unavailable' }, { status: 503 });
  },
});

beforeAll(async () => {
  app = await harness.startServer({ PA_BASE_URL: upstream.url.origin });
});
afterAll(async () => {
  await harness.stopServer();
  upstream.stop(true);
});

test.each(['import', 'import/preview'])(
  '%s resolves mixed-case local variant numbers without contacting upstream',
  async (operation) => {
    const user = await harness.signup(app, 'import-case');
    const before = upstreamRequests;
    const response = await app.fetch(
      `/api/v1/collection/${operation}`,
      json(
        {
          items: [
            { variantNumber: ' ogn-001 ', quantity: 2 },
            { variantNumber: 'oGn-001', quantity: 3 },
          ],
        },
        user.cookie
      )
    );
    expect(response.status).toBe(200);
    if (operation === 'import') {
      const { data } = CollectionImportResponse.parse(await response.json());
      expect(data).toMatchObject({
        imported: 1,
        totalCopies: 5,
        resolvedFromUpstream: 0,
        failedRows: 0,
      });
      const collection = CollectionListResponse.parse(
        await (
          await app.fetch('/api/v1/collection', { headers: { cookie: user.cookie } })
        ).json()
      );
      expect(collection.data).toHaveLength(1);
      expect(collection.data[0]).toMatchObject({
        variantNumber: 'OGN-001',
        quantity: 5,
      });
    } else {
      const { data } = CollectionImportPreviewResponse.parse(await response.json());
      expect(data).toMatchObject({
        totalTokens: 5,
        totalCopies: 5,
        uniquePrintings: 1,
        unresolvedCount: 0,
      });
      expect(data.items[0]).toMatchObject({ variantNumber: 'OGN-001', quantity: 5 });
    }
    expect(upstreamRequests).toBe(before);
  }
);

test.each([
  ['OGN-001', false],
  ['OGN-111', true],
] as const)(
  'imports merge inferred and explicit finishes for %s without losing copies',
  async (variantNumber, isFoil) => {
    const user = await harness.signup(app, 'import-finish');
    const items = [
      { variantNumber, quantity: 2 },
      { variantNumber, quantity: 3, isFoil },
      { variantNumber, quantity: 4, isFoil: !isFoil },
    ];
    const previewResponse = await app.fetch(
      '/api/v1/collection/import/preview',
      json({ items }, user.cookie)
    );
    expect(previewResponse.status).toBe(200);
    const preview = CollectionImportPreviewResponse.parse(await previewResponse.json());
    const response = await app.fetch(
      '/api/v1/collection/import',
      json({ items }, user.cookie)
    );
    expect(response.status).toBe(200);
    const result = CollectionImportResponse.parse(await response.json());
    const collection = CollectionListResponse.parse(
      await (
        await app.fetch('/api/v1/collection', { headers: { cookie: user.cookie } })
      ).json()
    );
    expect(collection.meta.totalQuantity).toBe(9);
    expect(collection.data).toHaveLength(2);
    expect(collection.data.find((item) => item.isFoil === isFoil)?.quantity).toBe(5);
    expect(collection.data.find((item) => item.isFoil !== isFoil)?.quantity).toBe(4);
    expect(result.data).toMatchObject({ imported: 2, totalCopies: 9, failedRows: 0 });
    expect(preview.data).toMatchObject({
      totalCopies: 9,
      uniquePrintings: 2,
      unresolvedCount: 0,
    });
    expect(preview.data.items).toEqual([
      { variantNumber, quantity: 5, isFoil, condition: 'near_mint', language: 'en' },
      {
        variantNumber,
        quantity: 4,
        isFoil: !isFoil,
        condition: 'near_mint',
        language: 'en',
      },
    ]);
  }
);

test('add imports retain metadata on new stacks and preserve existing stack metadata', async () => {
  const user = await harness.signup(app, 'import-metadata');
  const original = {
    variantNumber: 'OGN-001',
    quantity: 2,
    notes: 'First purchase',
    isGraded: true,
    gradeCompany: 'PSA',
    gradeScore: '10',
  };
  for (const item of [
    original,
    { ...original, notes: 'Second purchase', gradeScore: '9' },
  ]) {
    const response = await app.fetch(
      '/api/v1/collection/import',
      json({ mode: 'add', items: [item] }, user.cookie)
    );
    expect(response.status).toBe(200);
    const result = CollectionImportResponse.parse(await response.json());
    expect(result.data).toMatchObject({ imported: 1, totalCopies: 2, failedRows: 0 });
    const collection = CollectionListResponse.parse(
      await (
        await app.fetch('/api/v1/collection', { headers: { cookie: user.cookie } })
      ).json()
    );
    expect(collection.data).toHaveLength(1);
    expect(collection.data[0]).toMatchObject({
      ...original,
      quantity: item === original ? 2 : 4,
    });
  }
});

type Stack = {
  condition?: string;
  language?: string;
  isFoil?: boolean;
  quantity: number;
  notes?: string | null;
};

async function ownStacks(cookie: string, stacks: Stack[]) {
  const response = await app.fetch(
    '/api/v1/collection/import',
    json(
      { items: stacks.map((stack) => ({ variantNumber: 'OGN-001', ...stack })) },
      cookie
    )
  );
  expect(response.status).toBe(200);
}

async function listStacks(cookie: string) {
  const response = await app.fetch('/api/v1/collection', { headers: { cookie } });
  return CollectionListResponse.parse(await response.json()).data;
}

const write = (
  cookie: string,
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: object
) =>
  app.fetch(`/api/v1/collection/OGN-001${path}`, {
    ...(body ? json(body, cookie) : { headers: { cookie } }),
    method,
  });

test.each([
  ['POST', '/remove', { delta: 1, isFoil: false }],
  ['PUT', '', { quantity: 2, isFoil: false }],
] as const)(
  'removing one copy with %s %s takes it from the stack that exists',
  async (method, path, body) => {
    const { cookie } = await harness.signup(app, 'remove-stack');
    await ownStacks(cookie, [
      { condition: 'mint', isFoil: false, quantity: 3 },
      { condition: 'mint', isFoil: true, quantity: 2 },
    ]);
    expect((await write(cookie, method, path, body)).status).toBe(200);
    const stacks = await listStacks(cookie);
    expect(
      stacks.map(({ condition, isFoil, quantity }) => ({ condition, isFoil, quantity }))
    ).toEqual(
      expect.arrayContaining([
        { condition: 'mint', isFoil: false, quantity: 2 },
        { condition: 'mint', isFoil: true, quantity: 2 },
      ])
    );
    expect(stacks).toHaveLength(2);
  }
);

test('removals drain ungraded near mint English first and a named stack stays separate', async () => {
  const { cookie } = await harness.signup(app, 'drain-stacks');
  await ownStacks(cookie, [
    { condition: 'near_mint', isFoil: false, quantity: 1 },
    { condition: 'mint', language: 'fr', isFoil: false, quantity: 3 },
  ]);
  const quantities = async () =>
    Object.fromEntries(
      (await listStacks(cookie)).map((stack) => [stack.condition, stack.quantity])
    );

  await write(cookie, 'POST', '/remove', { delta: 2, isFoil: false });
  expect(await quantities()).toEqual({ mint: 2 });
  await write(cookie, 'POST', '/add', { delta: 1, isFoil: false });
  expect(await quantities()).toEqual({ mint: 2, near_mint: 1 });
  await write(cookie, 'PUT', '', { quantity: 5, isFoil: false, condition: 'damaged' });
  expect(await quantities()).toEqual({ mint: 2, near_mint: 1, damaged: 5 });
  await write(cookie, 'POST', '/remove', { isFoil: false, condition: 'mint' });
  expect(await quantities()).toEqual({ mint: 1, near_mint: 1, damaged: 5 });
  await write(cookie, 'DELETE', '?isFoil=false&condition=damaged');
  expect(await quantities()).toEqual({ mint: 1, near_mint: 1 });
  await write(cookie, 'DELETE', '?isFoil=false');
  expect(await quantities()).toEqual({});

  await write(cookie, 'PUT', '', { quantity: 2, isFoil: false, isGraded: true });
  await write(cookie, 'PUT', '', { quantity: 3, isFoil: false, condition: 'mint' });
  await write(cookie, 'POST', '/remove', { delta: 4, isFoil: false });
  expect(await quantities()).toEqual({ near_mint: 1 });
});

test('changing a quantity keeps the details it does not mention', async () => {
  const { cookie } = await harness.signup(app, 'keep-details');
  const details = {
    notes: 'Signed at worlds',
    isGraded: true,
    gradeCompany: 'PSA',
    gradeScore: '10',
    acquiredAt: '2026-01-02T03:04:05.000Z',
    acquiredPriceCents: 1250,
  };
  await write(cookie, 'PUT', '', { quantity: 3, isFoil: false, ...details });
  await write(cookie, 'PUT', '', { quantity: 2, isFoil: false });
  expect((await listStacks(cookie))[0]).toMatchObject({ quantity: 2, ...details });

  await write(cookie, 'PUT', '', { quantity: 2, isFoil: false, notes: null });
  expect((await listStacks(cookie))[0]).toMatchObject({ ...details, notes: null });
});

test('details without a named stack only touch the near mint English one', async () => {
  const { cookie } = await harness.signup(app, 'details-stack');
  await ownStacks(cookie, [
    { condition: 'near_mint', isFoil: false, quantity: 1 },
    { condition: 'mint', isFoil: false, quantity: 3 },
  ]);
  const signed = { isFoil: false, notes: 'Signed' };
  expect((await write(cookie, 'PUT', '', signed)).status).toBe(422);
  expect((await write(cookie, 'PUT', '', { ...signed, quantity: 2 })).status).toBe(200);
  const stacks = await listStacks(cookie);
  expect(stacks.find((stack) => stack.condition === 'near_mint')).toMatchObject({
    quantity: 2,
    notes: 'Signed',
  });
  expect(stacks.find((stack) => stack.condition === 'mint')).toMatchObject({
    quantity: 3,
    notes: null,
  });
});

async function recentActivity(cookie: string, limit = 50) {
  const response = await app.fetch(
    '/api/v1/collection/activity-history',
    json({ variantNumbers: ['OGN-001'], limit }, cookie)
  );
  const { data } = (await response.json()) as {
    data: { quantityDelta: number; quantityAfter: number }[];
  };
  return data.map((event) => [event.quantityDelta, event.quantityAfter] as const);
}

test('recent activity reports the copies left across all stacks', async () => {
  const { cookie } = await harness.signup(app, 'activity-total');
  await ownStacks(cookie, [
    { condition: 'near_mint', isFoil: false, quantity: 1 },
    { condition: 'mint', isFoil: false, quantity: 3 },
    { condition: 'mint', isFoil: true, quantity: 5 },
  ]);
  await write(cookie, 'POST', '/remove', { delta: 2, isFoil: false });
  await write(cookie, 'POST', '/add', { delta: 2, isFoil: false });
  expect(await recentActivity(cookie, 3)).toEqual([
    [2, 4],
    [-1, 2],
    [-1, 3],
  ]);
});

test('recent activity keeps its totals after a merge and after the partner leaves', async () => {
  const owner = await harness.signup(app, 'activity-owner');
  const member = await harness.signup(app, 'activity-member');
  await ownStacks(owner.cookie, [{ isFoil: false, quantity: 3 }]);
  await ownStacks(member.cookie, [{ condition: 'mint', isFoil: false, quantity: 2 }]);
  const invitation = (await (
    await app.fetch('/api/v1/collection/share/invite', json({}, owner.cookie))
  ).json()) as { data: { token: string } };
  const joined = await app.fetch(
    `/api/v1/collection/share/invite/${invitation.data.token}/accept`,
    json({ mode: 'merge' }, member.cookie)
  );
  expect(joined.status).toBe(200);
  await write(member.cookie, 'POST', '/remove', { delta: 1, isFoil: false });
  await write(owner.cookie, 'POST', '/add', { delta: 1, isFoil: false });
  expect(await recentActivity(owner.cookie)).toEqual([
    [1, 5],
    [-1, 4],
    [2, 5],
    [3, 3],
  ]);
  const left = await app.fetch(
    '/api/auth/delete-user',
    json({ password }, member.cookie)
  );
  expect(left.status).toBe(200);
  expect(await recentActivity(owner.cookie)).toEqual([
    [1, 5],
    [3, 3],
  ]);
});

test('parallel imports of one CSV wait their turn instead of being rejected', async () => {
  const { cookie, user } = await harness.signup(app, 'import-queue');
  await listStacks(cookie);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // Holding the collection row keeps the first imports in their slots until every request has arrived.
  const blocker = harness.sql.begin(async (tx) => {
    await tx`SELECT c.id FROM collections c JOIN collection_members m ON m.collection_id=c.id WHERE m.user_id=${user.id} FOR UPDATE OF c`;
    await held;
  });
  const imports = Array.from({ length: 6 }, (_, index) =>
    app.fetch(
      '/api/v1/collection/import',
      json(
        {
          items: [
            { variantNumber: 'OGN-001', language: `l${index}`, quantity: index + 1 },
          ],
        },
        cookie
      )
    )
  );
  await Bun.sleep(1000);
  release();
  await blocker;
  const responses = await Promise.all(imports);
  expect(responses.map((response) => response.status)).toEqual(Array(6).fill(200));
  expect((await listStacks(cookie)).reduce((sum, item) => sum + item.quantity, 0)).toBe(
    21
  );
});
