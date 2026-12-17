const fs = require('node:fs');
if (fs.existsSync('.env')) process.loadEnvFile('.env');

const express = require('express');
const path = require('node:path');
const { db, remaining, nowIso } = require('./src/db');
const payments = require('./src/payments');
const { createOrder, applyPaymentResult, getOrder, getEvent, ticketsOf, HttpError } = require('./src/orders');
const { ticketPdf } = require('./src/pdf');
const adminRouter = require('./src/admin');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
  });
  next();
});

const publicEvent = (e) => ({
  id: e.id, title: e.title, artist: e.artist, venue: e.venue, city: e.city,
  startsAt: e.starts_at, price: e.price, description: e.description,
  remaining: remaining(e.id),
});

// ---------- Public : événements ----------
app.get('/api/events', (req, res) => {
  const rows = db.prepare(`SELECT * FROM events WHERE active = 1 AND starts_at > ? ORDER BY starts_at`).all(nowIso());
  res.json(rows.map(publicEvent));
});
app.get('/api/events/:id', (req, res) => {
  const e = getEvent(Number(req.params.id));
  if (!e || !e.active) return res.status(404).json({ error: 'Événement introuvable' });
  res.json(publicEvent(e));
});

// ---------- Public : commande ----------
// Limitation simple par IP : 10 commandes / 10 min (anti-spam de réservations)
const hits = new Map();
function orderLimiter(req, res, next) {
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < 600_000);
  if (arr.length >= 10) return res.status(429).json({ error: 'Trop de demandes, réessayez plus tard' });
  arr.push(now);
  hits.set(req.ip, arr);
  next();
}

app.post('/api/orders', orderLimiter, async (req, res, next) => {
  try {
    res.status(201).json(await createOrder(req.body || {}));
  } catch (e) { next(e); }
});

app.get('/api/orders/:ref', (req, res) => {
  const o = getOrder(req.params.ref);
  if (!o) return res.status(404).json({ error: 'Commande introuvable' });
  const e = getEvent(o.event_id);
  const out = {
    ref: o.ref, status: o.status, qty: o.qty, amount: o.amount, name: o.name,
    expiresAt: o.expires_at, paymentUrl: o.status === 'pending' ? o.payment_url : null,
    event: { id: e.id, title: e.title, artist: e.artist, venue: e.venue, city: e.city, startsAt: e.starts_at },
  };
  if (o.status === 'paid') out.tickets = ticketsOf(o.id).map((t) => ({ code: t.code, pdf: `/api/tickets/${t.code}.pdf` }));
  res.json(out);
});

app.get('/api/tickets/:code.pdf', async (req, res, next) => {
  try {
    const t = db.prepare('SELECT * FROM tickets WHERE code = ?').get(req.params.code);
    if (!t) return res.status(404).json({ error: 'Billet introuvable' });
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(t.order_id);
    const all = ticketsOf(order.id);
    const index = all.findIndex((x) => x.code === t.code) + 1;
    const buf = await ticketPdf({ ticket: t, event: getEvent(t.event_id), order, index, total: all.length });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="billet-${order.ref}-${index}.pdf"`, 'Cache-Control': 'private, no-store' });
    res.send(buf);
  } catch (e) { next(e); }
});

// ---------- Webhook de paiement ----------
app.post('/webhooks/payment', async (req, res) => {
  try {
    const r = await payments.parseWebhook(req, { getOrder });
    if (r && r.status !== 'pending') applyPaymentResult(r.ref, r.status);
    res.json({ received: true });
  } catch (e) {
    console.error('[webhook]', e.message);
    res.status(500).json({ error: 'erreur' }); // le fournisseur réessaiera
  }
});

// ---------- Simulation locale (désactivée hors mode mock) ----------
if (payments.name === 'mock') {
  app.get('/pay/mock/:ref', (req, res) => {
    const o = getOrder(req.params.ref);
    if (!o) return res.status(404).send('Commande introuvable');
    res.type('html').send(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Paiement (simulation)</title>
<style>body{font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px}button{display:block;width:100%;padding:14px;margin:10px 0;font-size:16px;border:0;border-radius:10px;color:#fff;cursor:pointer}
.w{background:#1dc8f2}.o{background:#ff7900}.x{background:#6b7280}</style>
<h2>Paiement — simulation</h2><p>Commande <b>${o.ref}</b><br>Montant : <b>${o.amount.toLocaleString('fr-FR')} FCFA</b></p>
<p style="color:#b45309">Mode développement : aucun argent réel n'est débité.</p>
<button class=w onclick="pay('success')">Payer avec Wave (succès)</button>
<button class=o onclick="pay('success')">Payer avec Orange Money (succès)</button>
<button class=x onclick="pay('failed')">Annuler / échec</button>
<script>async function pay(s){await fetch('/webhooks/payment',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ref:'${o.ref}',status:s})});location.href='/#/commande/${o.ref}'}</script>`);
  });
}

// ---------- Admin ----------
app.use('/api/admin', adminRouter);

// ---------- Statique ----------
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));

app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Erreur interne' });
});

// Expiration des commandes en attente (libère les places)
setInterval(() => {
  db.prepare(`UPDATE orders SET status = 'expired' WHERE status = 'pending' AND expires_at < ?`).run(nowIso());
}, 60_000).unref();

// Données de démonstration
if (process.env.SEED === '1' && db.prepare('SELECT COUNT(*) n FROM events').get().n === 0) {
  const d = (days) => new Date(Date.now() + days * 86400_000).toISOString();
  const ins = db.prepare(`INSERT INTO events (title, artist, venue, city, starts_at, price, capacity, description) VALUES (?,?,?,?,?,?,?,?)`);
  ins.run('Nuit Mbalax', 'Artiste Démo', 'Grand Théâtre National', 'Dakar', d(30), 10000, 500, 'Une soirée live avec orchestre complet.');
  ins.run('Festival Sunset', 'Collectif Démo', 'Plage de la Somone', 'Somone', d(60), 5000, 1000, 'Concert en plein air au coucher du soleil.');
}

const PORT = Number(process.env.PORT || 3000);
if (require.main === module) {
  app.listen(PORT, () => console.log(`Billetterie sur http://localhost:${PORT} (paiement : ${payments.name})`));
}
module.exports = app;
