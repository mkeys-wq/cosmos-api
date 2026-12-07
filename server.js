import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import 'dotenv/config';
import { timingSafeEqual, createHash } from 'node:crypto';
import { pool, initDb, pingDb } from './db.js';

const app = express();

// ---------- CONFIG ----------

// Origens autorizadas: o site publicado, desenvolvimento local e as indicadas em
// FRONTEND_ORIGIN (várias separadas por vírgulas, ex.: para um domínio próprio).
const allowedOrigins = [
  'https://cosmos-mzht.onrender.com',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://localhost:3000',
  ...(process.env.FRONTEND_ORIGIN || '').split(',').map(s => s.trim())
].filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    if (allowedOrigins.includes(origin)) return cb(null, true);
    return cb(null, false); // sem cabeçalhos CORS: o browser bloqueia a resposta
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-Admin-Token']
}));

app.use(express.json({ limit: '10kb' }));
app.set('trust proxy', 1);

const testimonialPostLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: { error: 'Muitos testemunhos submetidos. Tenta novamente em 10 minutos.' },
  standardHeaders: true,
  legacyHeaders: false
});

// ---------- ROUTES ----------

app.get('/health', async (req, res) => {
  try {
    const dbTime = await pingDb();
    res.json({ status: 'ok', db: 'connected', db_time: dbTime, time: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: 'degraded', db: 'error', error: err.message });
  }
});

app.get('/api/testimonials', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, place, story, created_at
       FROM testimonials
       ORDER BY created_at DESC
       LIMIT 200`
    );
    res.json({
      count: result.rows.length,
      testimonials: result.rows
    });
  } catch (err) {
    console.error('[GET testimonials]', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

app.post('/api/testimonials', testimonialPostLimiter, async (req, res) => {
  const { name, place, story } = req.body || {};

  if (!story || typeof story !== 'string') {
    return res.status(400).json({ error: 'story_required' });
  }
  const cleanStory = story.trim().slice(0, 600);
  if (cleanStory.length < 3) {
    return res.status(400).json({ error: 'story_too_short' });
  }
  const cleanName = (typeof name === 'string' ? name.trim() : '').slice(0, 40) || null;
  const cleanPlace = (typeof place === 'string' ? place.trim() : '').slice(0, 80) || null;

  try {
    const result = await pool.query(
      `INSERT INTO testimonials (name, place, story)
       VALUES ($1, $2, $3)
       RETURNING id, name, place, story, created_at`,
      [cleanName, cleanPlace, cleanStory]
    );
    res.status(201).json({ testimonial: result.rows[0] });
  } catch (err) {
    console.error('[POST testimonials]', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

// ---------- ADMIN ----------

// Compara em tempo constante (os hashes têm sempre o mesmo comprimento).
function sameSecret(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'too_many_requests' },
  standardHeaders: true,
  legacyHeaders: false
});

// O token só é aceite no cabeçalho X-Admin-Token: na URL ficaria gravado em registos e no histórico.
if (process.env.ADMIN_TOKEN && process.env.ADMIN_TOKEN.length < 24) {
  console.warn('[ADMIN] ADMIN_TOKEN tem menos de 24 caracteres: substituir por um segredo mais longo (openssl rand -hex 24)');
}
function requireAdmin(req, res, next) {
  const token = req.get('X-Admin-Token');
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) {
    console.warn('[ADMIN] ADMIN_TOKEN não configurado');
    return res.status(503).json({ error: 'admin_not_configured' });
  }
  if (!token || !sameSecret(token, expected)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
}

app.delete('/api/testimonials/:id', adminLimiter, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const result = await pool.query(
      'DELETE FROM testimonials WHERE id = $1 RETURNING id, name, place, story',
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'not_found' });
    }
    console.log(`[ADMIN] Testemunho #${id} apagado`);
    res.json({ deleted: result.rows[0] });
  } catch (err) {
    console.error('[DELETE testimonial]', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

// ---------- RELATÓRIOS DE ERROS CIENTÍFICOS ----------

const reportPostLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: { error: 'too_many_reports' },
  standardHeaders: true,
  legacyHeaders: false
});

const REPORT_STATUSES = ['novo', 'em_revisao', 'corrigido', 'rejeitado'];
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

app.post('/api/reports', reportPostLimiter, async (req, res) => {
  const b = req.body || {};
  const ref = str(b.ref, 120);
  const message = str(b.message, 1500);
  if (!ref || !/^[a-z0-9:_\/-]+$/i.test(ref)) return res.status(400).json({ error: 'invalid_ref' });
  if (message.length < 10) return res.status(400).json({ error: 'message_too_short' });
  let sourceUrl = str(b.source_url, 300) || null;
  if (sourceUrl) {
    try {
      const u = new URL(sourceUrl);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error();
    } catch { return res.status(400).json({ error: 'invalid_source_url' }); }
  }
  try {
    const r = await pool.query(
      `INSERT INTO error_reports (ref, page, title, message, source_url)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, status, created_at`,
      [ref, str(b.page, 80) || null, str(b.title, 200) || null, message, sourceUrl]
    );
    res.status(201).json({ report: r.rows[0] });
  } catch (err) {
    console.error('[POST reports]', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

app.get('/api/reports', adminLimiter, requireAdmin, async (req, res) => {
  const status = REPORT_STATUSES.includes(req.query.status) ? req.query.status : null;
  try {
    const r = await pool.query(
      `SELECT id, ref, page, title, message, source_url, status, resolution, created_at, updated_at
       FROM error_reports
       WHERE ($1::text IS NULL OR status = $1)
       ORDER BY created_at DESC LIMIT 500`,
      [status]
    );
    res.json({ count: r.rows.length, reports: r.rows });
  } catch (err) {
    console.error('[GET reports]', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

app.patch('/api/reports/:id', adminLimiter, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = req.body?.status;
  if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
  if (!REPORT_STATUSES.includes(status)) return res.status(400).json({ error: 'invalid_status' });
  try {
    const r = await pool.query(
      `UPDATE error_reports SET status = $2, resolution = $3, updated_at = NOW()
       WHERE id = $1 RETURNING id, status, resolution, updated_at`,
      [id, status, str(req.body?.resolution, 600) || null]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.json({ report: r.rows[0] });
  } catch (err) {
    console.error('[PATCH reports]', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'not_found', path: req.path });
});

// ---------- BOOT ----------

const port = Number(process.env.PORT) || 3000;

initDb()
  .then(() => {
    app.listen(port, () => {
      console.log(`[COSMOS-API] a ouvir em :${port}`);
      console.log(`[COSMOS-API] ambiente: ${process.env.NODE_ENV || 'development'}`);
    });
  })
  .catch((err) => {
    console.error('[COSMOS-API] falha a arrancar:', err);
    process.exit(1);
  });
