/* ============================================================================
 *  SILENCES INTERDIT — Webhook Chariow (Netlify Function)
 *  Fichier : netlify/functions/chariow-webhook.mjs
 * ----------------------------------------------------------------------------
 *  Reçoit les Pulses (webhooks) de Chariow, vérifie leur authenticité par
 *  signature HMAC-SHA256, puis enregistre les paiements réussis dans la table
 *  `payments` de Supabase via la clé service_role (écriture côté serveur,
 *  contourne la RLS). Le frontend story.html lit ensuite cette table pour
 *  débloquer l'histoire premium correspondant au ?tx=YYY de l'URL de retour.
 *
 *  Runtime : Node.js (ESM), Netlify Functions v2 (signature `(req, context)`).
 *
 *  Variables d'environnement requises (à définir sur Netlify) :
 *    - CHARIOW_PULSE_SECRET          : secret du Pulse (préfixe `whsec_…`)
 *    - SUPABASE_URL                  : URL du projet Supabase
 *    - SUPABASE_SERVICE_ROLE_KEY     : clé service_role (SERVOnly — JAMAIS côté client)
 *
 *  Réponses HTTP :
 *    200 OK                  — paiement traité, ou événement/statut ignoré (non réussi)
 *    400 Bad Request         — corps absent / trop grand / JSON invalide / story_id invalide
 *    401 Unauthorized        — signature invalide ou absente
 *    405 Method Not Allowed  — méthode autre que POST
 *    500 Internal Server Error — échec d'écriture en base (Chariow réessaiera)
 * ============================================================================ */

import crypto from 'node:crypto';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/* ----- Constantes de sécurité ----- */
const MAX_BODY_BYTES = 1 * 1024 * 1024;          // 1 Mo max
const SIGNATURE_HEADER = 'x-chariow-signature';  // format attendu : `sha256=<hex>`
const SIGNATURE_PREFIX = 'sha256=';

/* Statuts considérés comme « paiement réussi ».
   Chariow peut émettre `success` ou `paid` selon l'événement ; on accepte les deux. */
const SUCCESS_STATUSES = new Set(['success', 'paid']);

/* Événements de vente traités (les autres sont ignorés sans erreur). */
const HANDLED_EVENTS = new Set([
    'successful.sale',
    'sale.success',
    'payment.success',
    'payment.succeeded'
]);

/* =====================================================================
 *  Lecture d'une variable d'environnement (Netlify v2 + fallback process.env)
 * =====================================================================
 *  Sur Netlify Functions v2, l'API recommandée est `Netlify.env.get('KEY')`.
 *  On utilise ce canal en priorité, avec `process.env` en fallback pour le
 *  développement local (`netlify dev`) et les tests hors plateforme.
 * ===================================================================== */
function env(name) {
    try {
        if (typeof Netlify !== 'undefined' && Netlify.env && typeof Netlify.env.get === 'function') {
            const v = Netlify.env.get(name);
            if (v) return v;
        }
    } catch (_) { /* fallback ci-dessous */ }
    return process.env[name];
}

/* =====================================================================
 *  Handler principal — Netlify Functions v2 : async (req, context) => Response
 * ===================================================================== */
export default async function handler(req, context) {
    const requestId = context?.awsRequestId || crypto.randomUUID();

    // --- 1. Méthode HTTP ---
    if (req.method !== 'POST') {
        console.log(`[${requestId}] 405 — méthode ${req.method} refusée`);
        return json(405, { error: 'Method Not Allowed' });
    }

    // --- 2. Lecture du RAW BODY (octets bruts) ---
    //    On utilise req.text() — JAMAIS req.json() ni JSON.stringify(req.body).
    //
    //    Raison : Chariow signe les OCTETS BRUTS du corps HTTP. Si on parse
    //    puis re-sérialise, les octets changent et la signature échoue. Le
    //    piège classique est l'échappement des barres obliques : Chariow peut
    //    envoyer `"url":"https:\/\/example.com"` (forme JSON valide, barres
    //    échappées), mais JSON.parse puis JSON.stringify produit
    //    `"url":"https://example.com"` (barres non échappées). Les deux
    //    chaînes sont JSON-équivalentes mais ont des octets différents →
    //    HMAC différent → 401 systématique.
    //
    //    Solution : on signe la chaîne brute reçue, intacte, puis on la
    //    parse APRÈS vérification.
    let rawBody;
    try {
        rawBody = await req.text();
    } catch (err) {
        console.log(`[${requestId}] 400 — lecture du corps impossible`);
        return json(400, { error: 'Bad Request: unreadable body' });
    }

    if (!rawBody || rawBody.length === 0) {
        console.log(`[${requestId}] 400 — corps vide`);
        return json(400, { error: 'Bad Request: empty body' });
    }
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
        console.log(`[${requestId}] 400 — corps trop volumineux (> ${MAX_BODY_BYTES} octets)`);
        return json(400, { error: 'Bad Request: body too large' });
    }

    // --- 3. Vérification de la signature HMAC-SHA256 ---
    const sigHeader = req.headers.get(SIGNATURE_HEADER) || '';
    const sigCheck = verifySignature(rawBody, sigHeader, env('CHARIOW_PULSE_SECRET'));
    if (!sigCheck.ok) {
        console.log(`[${requestId}] 401 — signature invalide (${sigCheck.reason})`);
        return json(401, { error: 'Unauthorized: invalid signature' });
    }

    // --- 4. Parse JSON (après vérification) ---
    let payload;
    try {
        payload = JSON.parse(rawBody);
    } catch (err) {
        console.log(`[${requestId}] 400 — JSON invalide`);
        return json(400, { error: 'Bad Request: invalid JSON' });
    }

    // --- 5. Extraction des données du paiement ---
    //    On tolère deux formes de payload Chariow :
    //      { event, data: { ... } }   (format recommandé / enveloppe)
    //      { event, ...champs à plat } (forme alternative, sans enveloppe)
    const event = (payload.event || payload.type || '').toLowerCase();
    const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;

    // On n'enregistre que les événements de vente réussis.
    // Un événement non pertinent renvoie 200 (pour que Chariow ne réessaie pas)
    // mais n'écrit rien en base.
    if (event && !HANDLED_EVENTS.has(event)) {
        console.log(`[${requestId}] 200 — événement ignoré : ${event}`);
        return json(200, { received: true, ignored: true, event });
    }

    const extracted = extractPayment(data);
    if (!extracted.ok) {
        console.log(`[${requestId}] 400 — données incomplètes : ${extracted.reason}`);
        return json(400, { error: `Bad Request: ${extracted.reason}` });
    }

    // --- 6. Vérifier que le paiement est réussi ---
    if (!SUCCESS_STATUSES.has(extracted.payment.status)) {
        console.log(`[${requestId}] 200 — statut non réussi : ${extracted.payment.status}`);
        return json(200, { received: true, ignored: true, status: extracted.payment.status });
    }

    // --- 7. Écriture en base (Supabase, clé service_role) ---
    try {
        const result = await recordPayment(extracted.payment);
        if (!result.ok) {
            console.log(`[${requestId}] 500 — échec écriture payments : ${result.reason}`);
            return json(500, { error: 'Internal Server Error: DB write failed' });
        }
        console.log(
            `[${requestId}] 200 — paiement enregistré ` +
            `(tx=${extracted.payment.transaction_id}, story=${extracted.payment.story_id}, ` +
            `amount=${extracted.payment.amount} ${extracted.payment.currency || ''}, ` +
            `created=${result.created})`
        );
        return json(200, { received: true, stored: true, created: result.created });
    } catch (err) {
        console.log(`[${requestId}] 500 — exception Supabase : ${safeErr(err)}`);
        return json(500, { error: 'Internal Server Error' });
    }
}

/* =====================================================================
 *  Vérification de signature HMAC-SHA256 (comparaison à temps constant)
 * =====================================================================
 *  Chariow signe le corps brut de la requête avec HMAC-SHA256, en utilisant
 *  le secret du Pulse (`whsec_…`). L'en-tête `x-chariow-signature` contient
 *  `sha256=<hex>`. On recalcule le HMAC côté serveur et on compare les deux
 *  digests en hexadécimal avec `crypto.timingSafeEqual` pour empêcher toute
 *  attaque par chronométrage (qui permettrait de reconstruire la signature
 *  octet par octet).
 * ===================================================================== */
function verifySignature(rawBody, sigHeader, secret) {
    if (!secret) return { ok: false, reason: 'secret manquant (env CHARIOW_PULSE_SECRET)' };
    if (!sigHeader || !sigHeader.startsWith(SIGNATURE_PREFIX)) {
        return { ok: false, reason: 'en-tête absent ou mal formé' };
    }
    const providedHex = sigHeader.slice(SIGNATURE_PREFIX.length).trim();
    // Un digest SHA-256 en hex = 64 caractères.
    if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
        return { ok: false, reason: 'format de digest invalide' };
    }

    const expected = crypto
        .createHmac('sha256', secret)
        .update(rawBody, 'utf8')
        .digest('hex');

    // Comparaison à temps constant : les deux buffers doivent avoir la même
    // longueur, sinon timingSafeEqual lève une exception.
    const a = Buffer.from(providedHex, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length || a.length === 0) {
        return { ok: false, reason: 'longueur de signature incohérente' };
    }
    if (!crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'digest différent' };
    }
    return { ok: true };
}

/* =====================================================================
 *  Extraction et validation des champs du paiement
 * =====================================================================
 *  On lit `transaction_id` (fallback `sale_id`, `id`) et `story_id` depuis
 *  les métadonnées de la transaction (Option A — recommandée).
 *  Chariow permet de passer un champ personnalisé `metadata` dans le lien de
 *  paiement ; on y place `story_id`. C'est l'option la plus simple à mettre
 *  en œuvre côté Chariow (aucune table de correspondance à maintenir).
 *
 *  Toutes les entrées sont validées : types, longueurs, formats (UUID pour
 *  story_id, email normalisé, montant numérique fini).
 * ===================================================================== */
function extractPayment(data) {
    if (!data || typeof data !== 'object') {
        return { ok: false, reason: 'payload de données manquant' };
    }

    const transactionId = str(data.transaction_id || data.sale_id || data.id);
    if (!transactionId) return { ok: false, reason: 'transaction_id manquant' };
    if (transactionId.length > 128) return { ok: false, reason: 'transaction_id trop long' };

    // story_id : d'abord dans metadata (Option A), puis à plat (compat).
    const metadata = (data.metadata && typeof data.metadata === 'object') ? data.metadata : {};
    const storyId = str(metadata.story_id || data.story_id || metadata.product_ref);
    if (!storyId) return { ok: false, reason: 'story_id manquant (attendu dans metadata.story_id)' };
    if (!isValidUuid(storyId)) return { ok: false, reason: 'story_id n\'est pas un UUID valide' };

    const status = str(data.status).toLowerCase();
    if (!status) return { ok: false, reason: 'status manquant' };
    if (status.length > 32) return { ok: false, reason: 'status trop long' };

    const amount = parseAmount(data.amount);
    const currency = str(data.currency).toUpperCase();
    const buyerEmail = data.buyer_email ? normalizeEmail(data.buyer_email) : null;

    if (currency && currency.length > 8) return { ok: false, reason: 'currency trop long' };
    if (buyerEmail && buyerEmail.length > 320) return { ok: false, reason: 'buyer_email trop long' };

    return {
        ok: true,
        payment: {
            transaction_id: transactionId,
            story_id: storyId,
            status,
            amount,
            currency: currency || null,
            buyer_email: buyerEmail
        }
    };
}

/* =====================================================================
 *  Écriture du paiement dans Supabase (table `payments`)
 * =====================================================================
 *  On utilise la clé service_role : RLS contournée. Le webhook est le SEUL
 *  composant autorisé à écrire dans `payments`.
 *
 *  Déduplication : on upsert avec `onConflict: 'transaction_id'`. La table
 *  doit avoir une contrainte UNIQUE sur `transaction_id`. `created` indique
 *  si une ligne a réellement été insérée (false = doublon déjà présent).
 *
 *  Normalisation du statut : on écrit toujours `status = 'success'` en base,
 *  quelle que soit la variante reçue (`success` ou `paid`). Cela simplifie la
 *  requête de vérification côté frontend (story.html) qui filtre sur
 *  `status = 'success'`.
 * ===================================================================== */
let _sb = null;
function getSupabase() {
    if (_sb) return _sb;
    const url = env('SUPABASE_URL');
    const key = env('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) {
        throw new Error('Variables Supabase manquantes (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)');
    }
    _sb = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false }
    });
    return _sb;
}

async function recordPayment(payment) {
    const sb = getSupabase();
    const row = {
        story_id: payment.story_id,
        transaction_id: payment.transaction_id,
        amount: payment.amount,
        currency: payment.currency,
        status: 'success',                          // normalisé (cf. ci-dessus)
        buyer_email: payment.buyer_email,
        received_at: new Date().toISOString()
    };

    const { data, error } = await sb
        .from('payments')
        .upsert(row, { onConflict: 'transaction_id' })
        .select('id')
        .single();

    if (error) {
        return { ok: false, reason: safeErr(error) };
    }
    // Sur un doublon, upsert renvoie la ligne existante sans insertion :
    // on l'indique pour les logs, mais on renvoie 200 (déjà traité).
    return { ok: true, created: !!data };
}

/* =====================================================================
 *  Utilitaires
 * ===================================================================== */

/** Réponse JSON uniforme. */
function json(status, body) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' }
    });
}

/** Convertit en chaîne sécurisée (null/undefined → ''). */
function str(v) {
    if (v === null || v === undefined) return '';
    return String(v).trim();
}

/** Valide un UUID (v1 à v5, format canonique 8-4-4-4-12). */
function isValidUuid(v) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** Parse un montant : accepte nombre ou chaîne numérique. */
function parseAmount(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
}

/** Normalise un email : minuscules, trim, longueur limitée. */
function normalizeEmail(v) {
    const s = str(v).toLowerCase();
    if (s.length > 320) return s.slice(0, 320);
    return s;
}

/** Sécurise un message d'erreur pour les logs (jamais de secret). */
function safeErr(err) {
    if (!err) return 'unknown';
    if (typeof err === 'string') return err;
    return err.message || JSON.stringify(err).slice(0, 300);
}

/* Note : pas de handler nommé exporté — Netlify Functions v2 détecte
 * automatiquement le `export default`. */
