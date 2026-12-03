import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { timingSafeEqual } from 'node:crypto';

// Credenciales de producción: FIREBASE_SERVICE_ACCOUNT (JSON o base64) o, como están cargadas
// hoy en Vercel, FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY por separado.
function splitCredentials() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  return projectId && clientEmail && privateKey ? { projectId, clientEmail, privateKey } : null;
}

function firebaseReady(): boolean {
  return Boolean(process.env.FIREBASE_SERVICE_ACCOUNT || splitCredentials() || process.env.FIRESTORE_EMULATOR_HOST);
}

function getDb() {
  // Se busca la app por defecto (no cualquier app): otra app con nombre propio no la reemplaza.
  if (!getApps().some((app) => app.name === '[DEFAULT]')) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    const split = splitCredentials();
    if (raw) {
      const jsonStr = raw.trim().startsWith('{')
        ? raw
        : Buffer.from(raw, 'base64').toString('utf8');
      initializeApp({ credential: cert(JSON.parse(jsonStr)) });
    } else if (split) {
      initializeApp({ credential: cert(split) });
    } else if (process.env.FIRESTORE_EMULATOR_HOST) {
      initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'sokify-rules-test' });
    } else {
      throw new Error('Credenciales de Firebase no configuradas');
    }
  }
  return getFirestore();
}

function verifySecret(headerVal: string | string[] | undefined): boolean {
  const expected = process.env.SOKIFY_WEBHOOK_SECRET;
  if (!expected || !headerVal) return false;
  const provided = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

interface PlanSpec {
  plan: 'esencial' | 'basico' | 'avanzado' | 'pro';
  days: number;
  minClp: number;
  minUsd: number;
}

// Catálogo oficial sincronizado con Landing 2/api/pago.ts: el servidor nunca confía
// en el plan ni en el monto calculado por el cliente.
export const PLAN_CATALOG: Record<string, PlanSpec> = {
  'sokify-esencial-mensual': { plan: 'esencial', days: 30, minClp: 5900, minUsd: 6 },
  'sokify-esencial-anual': { plan: 'esencial', days: 365, minClp: 59000, minUsd: 62 },
  'sokify-mensual': { plan: 'avanzado', days: 30, minClp: 15900, minUsd: 16 },
  'sokify-avanzado-mensual': { plan: 'avanzado', days: 30, minClp: 15900, minUsd: 16 },
  'sokify-anual': { plan: 'avanzado', days: 365, minClp: 159000, minUsd: 167 },
  'sokify-avanzado-anual': { plan: 'avanzado', days: 365, minClp: 159000, minUsd: 167 },
  'sokify-pro-mensual': { plan: 'pro', days: 30, minClp: 24900, minUsd: 25 },
  'sokify-pro-anual': { plan: 'pro', days: 365, minClp: 249000, minUsd: 262 },
};

function sanitizeDocId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140);
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-sokify-secret');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      firebaseReady: firebaseReady(),
      secretReady: Boolean(process.env.SOKIFY_WEBHOOK_SECRET),
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  if (!verifySecret(req.headers['x-sokify-secret'])) {
    return res.status(401).json({ error: 'No autorizado' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const restaurantSlug = String(body?.restaurantSlug || body?.ref || '').trim();
  const itemId = String(body?.itemId || '').trim();
  const provider = String(body?.provider || 'mercadopago').trim().toLowerCase();
  const paymentId = String(body?.paymentId || '').trim();
  const currency = String(body?.currency || 'CLP').trim().toUpperCase();
  const amount = Number(body?.amount ?? 0);

  if (!restaurantSlug || !/^[a-zA-Z0-9_-]{2,80}$/.test(restaurantSlug)) {
    return res.status(400).json({ error: 'restaurantSlug inválido o faltante' });
  }
  const spec = PLAN_CATALOG[itemId];
  if (!spec) {
    return res.status(400).json({ error: `itemId no válido para activación: ${itemId || '(vacío)'}` });
  }
  if (!paymentId) {
    return res.status(400).json({ error: 'paymentId requerido para idempotencia' });
  }
  const minExpected = currency === 'USD' ? spec.minUsd : currency === 'CLP' ? spec.minClp : Infinity;
  if (!Number.isFinite(amount) || amount < minExpected) {
    return res.status(400).json({
      error: `Monto insuficiente (${amount} ${currency}) para ${itemId}; mínimo requerido: ${minExpected} ${currency}`,
    });
  }

  try {
    const db = getDb();
    const restRef = db.collection('restaurantes').doc(restaurantSlug);
    const idempKey = sanitizeDocId(`${provider}_${paymentId}`);
    const pagoRef = db.collection('pagos_procesados').doc(idempKey);

    const outcome = await db.runTransaction(async (tx) => {
      const pagoSnap = await tx.get(pagoRef);
      if (pagoSnap.exists) {
        const prev = pagoSnap.data() || {};
        return {
          idempotent: true,
          notFound: false,
          plan: prev.plan || spec.plan,
          paidUntil: prev.paidUntil || null,
        };
      }

      const restSnap = await tx.get(restRef);
      if (!restSnap.exists) {
        return { idempotent: false, notFound: true, plan: spec.plan, paidUntil: null };
      }

      const restData = restSnap.data() || {};
      const nowMs = Date.now();
      const existingPaidMs = restData.paidUntil ? Date.parse(String(restData.paidUntil)) : NaN;
      const baseMs = Number.isFinite(existingPaidMs) && existingPaidMs > nowMs ? existingPaidMs : nowMs;
      const paidUntil = new Date(baseMs + spec.days * 24 * 60 * 60 * 1000).toISOString();
      const paidAt = new Date(nowMs).toISOString();

      tx.update(restRef, {
        estado: 'activo',
        plan: spec.plan,
        paidUntil,
        ultimoPago: {
          provider,
          paymentId,
          orderId: String(body?.orderId || ''),
          itemId,
          amount,
          currency,
          payerEmail: String(body?.payerEmail || ''),
          paidAt,
        },
        actualizadoEn: FieldValue.serverTimestamp(),
      });

      tx.create(pagoRef, {
        provider,
        paymentId,
        orderId: String(body?.orderId || ''),
        restaurantSlug,
        itemId,
        plan: spec.plan,
        amount,
        currency,
        paidUntil,
        processedAt: FieldValue.serverTimestamp(),
      });

      return { idempotent: false, notFound: false, plan: spec.plan, paidUntil };
    });

    if (outcome.notFound) {
      return res.status(404).json({ error: `Restaurante '${restaurantSlug}' no existe` });
    }

    return res.status(200).json({
      ok: true,
      idempotent: outcome.idempotent,
      restaurantSlug,
      estado: 'activo',
      plan: outcome.plan,
      paidUntil: outcome.paidUntil,
    });
  } catch (err: any) {
    console.error('Error activando suscripción Sokify:', err);
    return res.status(500).json({ error: err?.message || 'Error interno activando plan' });
  }
}
