// Statistiques de visite du site (anonymes)
const express = require('express');
const rateLimit = require('express-rate-limit');
const { client } = require('../db');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();
const EVENTS = ['pageview', 'product_view', 'add_to_cart', 'checkout'];

// Source lisible à partir du site d'origine
function sourceOf(ref, utm) {
  const r = String(utm || ref || '').toLowerCase();
  if (!r) return 'Direct';
  if (r.includes('tiktok')) return 'TikTok';
  if (r.includes('instagram')) return 'Instagram';
  if (r.includes('facebook') || r.includes('fb.')) return 'Facebook';
  if (r.includes('whatsapp') || r.includes('wa.me')) return 'WhatsApp';
  if (r.includes('google')) return 'Google';
  if (r.includes('blingbling')) return 'Direct';
  try { return new URL(r.startsWith('http') ? r : 'https://' + r).hostname.replace(/^www\./, ''); } catch (e) { return 'Autre'; }
}

// POST /api/stats/track — appelé par le site (public, limité)
router.post('/track', rateLimit({ windowMs: 60 * 1000, max: 60 }), async (req, res) => {
  try {
    const { event, visitor, path, ref, utm, product_id } = req.body || {};
    if (!EVENTS.includes(event)) return res.status(400).json({ error: 'événement inconnu' });
    const ua = String(req.headers['user-agent'] || '');
    if (/bot|crawl|spider|preview|headless/i.test(ua)) return res.json({ ok: true }); // on ignore les robots
    const device = /mobile|android|iphone|ipad/i.test(ua) ? 'Téléphone' : 'Ordinateur';
    await client.execute({
      sql: 'INSERT INTO visits (visitor, event, path, source, device, product_id) VALUES (?, ?, ?, ?, ?, ?)',
      args: [String(visitor || '').slice(0, 40), event, String(path || '/').slice(0, 120), sourceOf(ref, utm), device,
        Number.isInteger(Number(product_id)) ? Number(product_id) : null],
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/stats/summary?days=30 — tableau de bord (admin)
router.get('/summary', requireAdmin, async (req, res) => {
  const days = Math.max(1, Math.min(365, parseInt(req.query.days, 10) || 30));
  const since = `datetime('now', '-${days} days')`;
  const q = async (sql) => (await client.execute(sql)).rows;
  try {
    const [totals] = await q(`SELECT
        COUNT(DISTINCT CASE WHEN event='pageview' THEN visitor END) AS visitors,
        SUM(event='pageview') AS pageviews,
        SUM(event='product_view') AS product_views,
        SUM(event='add_to_cart') AS add_to_cart,
        SUM(event='checkout') AS checkouts
      FROM visits WHERE created_at >= ${since}`);
    const [today] = await q(`SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS pageviews
      FROM visits WHERE event='pageview' AND date(created_at) = date('now')`);
    const [online] = await q(`SELECT COUNT(DISTINCT visitor) AS n FROM visits WHERE created_at >= datetime('now','-5 minutes')`);
    const perDay = await q(`SELECT date(created_at) AS day, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS pageviews
      FROM visits WHERE event='pageview' AND created_at >= ${since} GROUP BY day ORDER BY day`);
    const sources = await q(`SELECT source, COUNT(DISTINCT visitor) AS visitors FROM visits
      WHERE event='pageview' AND created_at >= ${since} GROUP BY source ORDER BY visitors DESC LIMIT 8`);
    const devices = await q(`SELECT device, COUNT(DISTINCT visitor) AS visitors FROM visits
      WHERE event='pageview' AND created_at >= ${since} GROUP BY device ORDER BY visitors DESC`);
    const topProducts = await q(`SELECT v.product_id, p.name, p.image_url, COUNT(*) AS views,
        SUM(CASE WHEN v.event='add_to_cart' THEN 1 ELSE 0 END) AS carts
      FROM visits v LEFT JOIN products p ON p.id = v.product_id
      WHERE v.product_id IS NOT NULL AND v.created_at >= ${since}
      GROUP BY v.product_id ORDER BY views DESC LIMIT 10`);
    const [orders] = await q(`SELECT COUNT(*) AS n, COALESCE(SUM(total_millimes),0) AS revenue FROM orders WHERE created_at >= ${since}`);
    res.json({ days, totals, today, online: online.n, perDay, sources, devices, topProducts, orders });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
