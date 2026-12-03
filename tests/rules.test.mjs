import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';

const PROJECT_ID = 'sokify-rules-test';
const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: {
    rules,
    host: '127.0.0.1',
    port: 8080,
  },
});

try {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.collection('restaurantes').doc('local-a').set({
      nombre: 'Local A',
      ownerUids: ['owner-a'],
      estado: 'activo_prueba_3_meses',
      plan: 'esencial',
    });
    await db.collection('restaurantes').doc('local-a').collection('platos').doc('p1').set({
      nombre: 'Burger',
      precio: 7990,
      stock: 5,
    });
    await db.collection('restaurantes').doc('local-a').collection('pedidos').doc('ord1').set({
      total: 7990,
      estado: 'pendiente',
    });
    await db.collection('restaurantes').doc('local-a').collection('clientes').doc('56911111111').set({
      nombre: 'Juan',
      telefono: '+56911111111',
      totalPedidos: 2,
      totalGastado: 15980,
    });
    await db.collection('restaurantes').doc('local-a').collection('descuentos').doc('PROMO10').set({
      porcentaje: 10,
      usosActuales: 0,
    });
    await db.collection('cuponesPlanes').doc('ZOKIFY50').set({
      activo: true,
      usos: 0,
      usosMax: 2,
      descuento: 50,
    });
    await db.collection('catalogo_maestro_global').doc('7801234567890').set({
      name: 'Producto Owner A',
      price: 1990,
      createdBy: 'owner-a',
    });
    await db.collection('pagos_procesados').doc('mercadopago_tx1').set({
      restaurantSlug: 'local-a',
      plan: 'basico',
      amount: 29900,
    });
  });

  const ownerA = testEnv.authenticatedContext('owner-a', { email: 'a@local.cl', email_verified: true }).firestore();
  const ownerB = testEnv.authenticatedContext('owner-b', { email: 'b@otro.cl', email_verified: true }).firestore();
  const anon = testEnv.unauthenticatedContext().firestore();
  const admin = testEnv.authenticatedContext('admin-1', { email: 'contacto@zokify.app', email_verified: true }).firestore();

  // 1. Multi-tenant isolation: Owner B CANNOT read Owner A PII (clientes, pedidos) or write platos
  await assertFails(ownerB.collection('restaurantes').doc('local-a').collection('clientes').doc('56911111111').get());
  await assertFails(ownerB.collection('restaurantes').doc('local-a').collection('pedidos').doc('ord1').get());
  await assertFails(ownerB.collection('restaurantes').doc('local-a').collection('platos').doc('p1').update({ precio: 1 }));

  // 2. Owner A CAN manage their own restaurant and read their pedidos/clientes, CANNOT self-upgrade plan/estado
  await assertSucceeds(ownerA.collection('restaurantes').doc('local-a').collection('pedidos').doc('ord1').get());
  await assertSucceeds(ownerA.collection('restaurantes').doc('local-a').update({ nombre: 'Local A Plus' }));
  await assertFails(ownerA.collection('restaurantes').doc('local-a').update({ estado: 'activo', plan: 'pro' }));

  // 3. Onboarding create works with ownerUids containing caller uid
  await assertSucceeds(
    ownerB.collection('restaurantes').doc('local-b').set({
      nombre: 'Local B',
      ownerUids: ['owner-b'],
      estado: 'activo_prueba_3_meses',
    })
  );

  // 3b. Trial: 30 días se acepta; 90 días, fecha en texto o paidUntil propio se rechazan.
  const { Timestamp } = await import('firebase/firestore');
  const DIA = 24 * 60 * 60 * 1000;
  await assertSucceeds(
    ownerB.collection('restaurantes').doc('local-trial-30').set({
      nombre: 'Trial 30', ownerUids: ['owner-b'], estado: 'activo_prueba_3_meses',
      trialEndsAt: Timestamp.fromMillis(Date.now() + 30 * DIA),
    })
  );
  await assertFails(
    ownerB.collection('restaurantes').doc('local-trial-90').set({
      nombre: 'Trial 90', ownerUids: ['owner-b'], estado: 'activo_prueba_3_meses',
      trialEndsAt: Timestamp.fromMillis(Date.now() + 90 * DIA),
    })
  );
  await assertFails(
    ownerB.collection('restaurantes').doc('local-trial-str').set({
      nombre: 'Trial texto', ownerUids: ['owner-b'], estado: 'activo_prueba_3_meses',
      trialEndsAt: new Date(Date.now() + 30 * DIA).toISOString(),
    })
  );
  await assertFails(
    ownerB.collection('restaurantes').doc('local-paid-self').set({
      nombre: 'Auto pagado', ownerUids: ['owner-b'], paidUntil: '2099-01-01T00:00:00.000Z',
    })
  );
  await assertFails(ownerA.collection('restaurantes').doc('local-a').update({ paidUntil: '2099-01-01T00:00:00.000Z' }));

  // 4. Public checkout: CAN create pedido, decrement stock, increment descuento usosActuales; CANNOT tamper price or reset uses
  await assertSucceeds(anon.collection('restaurantes').doc('local-a').collection('pedidos').add({ total: 7990, notes: 'Sin cebolla' }));
  await assertSucceeds(anon.collection('restaurantes').doc('local-a').collection('platos').doc('p1').update({ stock: 4 }));
  await assertFails(anon.collection('restaurantes').doc('local-a').collection('platos').doc('p1').update({ precio: 10 }));
  await assertSucceeds(anon.collection('restaurantes').doc('local-a').collection('descuentos').doc('PROMO10').update({ usosActuales: 1 }));
  await assertFails(anon.collection('restaurantes').doc('local-a').collection('descuentos').doc('PROMO10').update({ porcentaje: 99 }));

  // 5. Public CRM clientes: monotonic checks (can increment, CANNOT decrease/wipe totals or spoof empty name)
  await assertSucceeds(anon.collection('restaurantes').doc('local-a').collection('clientes').doc('56911111111').update({
    nombre: 'Juan',
    telefono: '+56911111111',
    totalPedidos: 3,
    totalGastado: 23970,
  }));
  await assertFails(anon.collection('restaurantes').doc('local-a').collection('clientes').doc('56911111111').update({
    nombre: 'Juan',
    telefono: '+56911111111',
    totalPedidos: 0,
    totalGastado: 0,
  }));
  await assertFails(anon.collection('restaurantes').doc('local-a').collection('clientes').doc('56922222222').set({
    nombre: '',
    telefono: '12',
    totalPedidos: 1,
    totalGastado: 1000,
  }));

  // 6. cuponesPlanes: authenticated user can increment usos (+1) within limit; cannot alter descuento; admin can manage
  await assertSucceeds(ownerA.collection('cuponesPlanes').doc('ZOKIFY50').update({ usos: 1 }));
  await assertFails(ownerA.collection('cuponesPlanes').doc('ZOKIFY50').update({ descuento: 100 }));
  await assertSucceeds(admin.collection('cuponesPlanes').doc('ZOKIFY50').get());

  // 7. catalogo_maestro_global: creator can update their own barcode, another tenant CANNOT overwrite it
  await assertSucceeds(ownerA.collection('catalogo_maestro_global').doc('7801234567890').update({
    name: 'Producto Owner A Editado',
    price: 2190,
    createdBy: 'owner-a',
  }));
  await assertFails(ownerB.collection('catalogo_maestro_global').doc('7801234567890').update({
    name: 'Hackeado',
    price: 1,
    createdBy: 'owner-a',
  }));
  await assertFails(ownerB.collection('catalogo_maestro_global').doc('7809999999999').set({
    name: 'Spoof',
    createdBy: 'owner-a',
  }));

  // 8. pagos_procesados: completely locked from client SDKs (even admin client — server Admin SDK only)
  await assertFails(anon.collection('pagos_procesados').doc('mercadopago_tx1').get());
  await assertFails(ownerA.collection('pagos_procesados').doc('mercadopago_tx1').get());
  await assertFails(ownerA.collection('pagos_procesados').doc('fake_tx').set({ plan: 'pro' }));
  await assertFails(admin.collection('pagos_procesados').doc('mercadopago_tx1').get());

  console.log('ALL_FIRESTORE_RULES_TESTS_PASSED');
} finally {
  await testEnv.cleanup();
}
