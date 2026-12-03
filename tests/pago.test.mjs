import assert from 'node:assert/strict';
import { initializeApp, deleteApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.GCLOUD_PROJECT = 'sokify-rules-test';
process.env.SOKIFY_WEBHOOK_SECRET = 'test-webhook-secret-123';

// Import handler dynamically after env vars are set
const { default: handler } = await import('../api/pago.ts');

function mockRes() {
  const out = { statusCode: 200, headers: {}, body: null };
  return {
    out,
    setHeader(k, v) { out.headers[k] = v; },
    status(code) { out.statusCode = code; return this; },
    json(data) { out.body = data; return this; },
    end() { return this; },
  };
}

async function callHandler(method, body = {}, headers = {}) {
  const req = { method, body, headers };
  const res = mockRes();
  await handler(req, res);
  return res.out;
}

const seedApp = initializeApp({ projectId: 'sokify-rules-test' }, 'pago-seed');
const db = getFirestore(seedApp);

try {
  // Seed test restaurant
  const slug = `test-pago-${Date.now()}`;
  const restRef = db.collection('restaurantes').doc(slug);
  await restRef.set({
    nombre: 'Local Pago Test',
    ownerUids: ['owner-pago-1'],
    estado: 'activo_prueba_3_meses',
    plan: 'esencial',
  });

  // 1. GET health
  const g = await callHandler('GET');
  assert.equal(g.statusCode, 200);
  assert.equal(g.body.secretReady, true);

  // 2. Unauthorized secret -> 401
  const r401 = await callHandler('POST', { restaurantSlug: slug, itemId: 'sokify-pro-mensual', paymentId: 'mp-1', amount: 24900 }, { 'x-sokify-secret': 'wrong' });
  assert.equal(r401.statusCode, 401);

  // 3. Unknown itemId -> 400
  const rBadItem = await callHandler('POST', { restaurantSlug: slug, itemId: 'inventado-gratis', paymentId: 'mp-2', amount: 1 }, { 'x-sokify-secret': 'test-webhook-secret-123' });
  assert.equal(rBadItem.statusCode, 400);

  // 4. Underpaid amount -> 400
  const rUnder = await callHandler('POST', { restaurantSlug: slug, itemId: 'sokify-pro-mensual', paymentId: 'mp-3', amount: 100, currency: 'CLP' }, { 'x-sokify-secret': 'test-webhook-secret-123' });
  assert.equal(rUnder.statusCode, 400);

  // 5. Non-existent restaurant -> 404
  const r404 = await callHandler('POST', { restaurantSlug: 'no-existe-local-999', itemId: 'sokify-pro-mensual', paymentId: 'mp-4', amount: 24900, currency: 'CLP' }, { 'x-sokify-secret': 'test-webhook-secret-123' });
  assert.equal(r404.statusCode, 404);

  // 6. Valid Plan Básico ($29.900 CLP) activation -> 200
  const rOk = await callHandler('POST', {
    restaurantSlug: slug,
    itemId: 'sokify-pro-mensual',
    provider: 'mercadopago',
    paymentId: 'mp-ok-100',
    orderId: 'ord-100',
    amount: 24900,
    currency: 'CLP',
    payerEmail: 'cliente@local.cl',
  }, { 'x-sokify-secret': 'test-webhook-secret-123' });
  assert.equal(rOk.statusCode, 200);
  assert.equal(rOk.body.ok, true);
  assert.equal(rOk.body.idempotent, false);
  assert.equal(rOk.body.plan, 'pro');
  const firstPaidUntil = Date.parse(rOk.body.paidUntil);
  assert.ok(firstPaidUntil > Date.now() + 25 * 86400000);

  // 7. Replayed webhook with same paymentId -> idempotent: true, paidUntil unchanged
  const rReplay = await callHandler('POST', {
    restaurantSlug: slug,
    itemId: 'sokify-pro-mensual',
    provider: 'mercadopago',
    paymentId: 'mp-ok-100',
    amount: 24900,
    currency: 'CLP',
  }, { 'x-sokify-secret': 'test-webhook-secret-123' });
  assert.equal(rReplay.statusCode, 200);
  assert.equal(rReplay.body.idempotent, true);
  assert.equal(rReplay.body.paidUntil, rOk.body.paidUntil);

  // 8. Renewal with new paymentId extends from existing paidUntil (+30 days -> ~60 days total)
  const rRenew = await callHandler('POST', {
    restaurantSlug: slug,
    itemId: 'sokify-pro-mensual',
    provider: 'mercadopago',
    paymentId: 'mp-ok-101',
    amount: 24900,
    currency: 'CLP',
  }, { 'x-sokify-secret': 'test-webhook-secret-123' });
  assert.equal(rRenew.statusCode, 200);
  assert.equal(rRenew.body.idempotent, false);
  const renewedPaidUntil = Date.parse(rRenew.body.paidUntil);
  assert.ok(renewedPaidUntil >= firstPaidUntil + 29 * 86400000);

  console.log('ALL_API_PAGO_TESTS_PASSED');
} finally {
  await Promise.all(getApps().map((a) => deleteApp(a)));
}
