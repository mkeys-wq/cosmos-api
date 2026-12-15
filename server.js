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
  allowedHeaders: ['Content-Type', 'X-Admin-Token', 'X-Edit-Code']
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

// ---------- REGISTOS DE OBSERVAÇÃO ----------

const EQUIP = ['olho_nu', 'binoculos', 'telescopio', 'camara'];
const FLAGS = ['dados_pessoais', 'ofensivo', 'spam', 'falso', 'outro'];
const OBS_STATUSES = ['publicado', 'oculto', 'rejeitado'];
const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
// Sem ligações nem endereços de email no texto público (spam e dados pessoais).
const hasLinkOrEmail = (t) => /(https?:\/\/|www\.|[a-z0-9-]+\.(com|pt|net|org|io|ly|ru|xyz)\b|\S+@\S+\.\S+)/i.test(t);
const obsPostLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 3, message: { error: 'too_many_observations' }, standardHeaders: true, legacyHeaders: false });
const obsFlagLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 10, message: { error: 'too_many_flags' }, standardHeaders: true, legacyHeaders: false });
const PUBLIC_COLS = "id, object, to_char(observed_on, 'YYYY-MM-DD') AS observed_on, place, equipment, description, name, created_at";

app.get('/api/observations', async (req, res) => {
  try {
    const r = await pool.query(`SELECT ${PUBLIC_COLS} FROM observations WHERE status = 'publicado' ORDER BY observed_on DESC, created_at DESC LIMIT 300`);
    res.json({ count: r.rows.length, observations: r.rows });
  } catch (err) { console.error('[GET observations]', err); res.status(500).json({ error: 'internal_error' }); }
});

app.post('/api/observations', obsPostLimiter, async (req, res) => {
  const b = req.body || {};
  if (str(b.website, 200)) return res.status(400).json({ error: 'rejected' }); // campo-armadilha para robôs
  if (b.consent !== true) return res.status(400).json({ error: 'consent_required' });
  const object = str(b.object, 80), place = str(b.place, 80), description = str(b.description, 600), name = str(b.name, 40) || null;
  if (object.length < 2) return res.status(400).json({ error: 'object_required' });
  if (place.length < 2) return res.status(400).json({ error: 'place_required' });
  if (description.length < 10) return res.status(400).json({ error: 'description_too_short' });
  if (!EQUIP.includes(b.equipment)) return res.status(400).json({ error: 'invalid_equipment' });
  if ([object, place, description, name || ''].some(hasLinkOrEmail)) return res.status(400).json({ error: 'no_links_or_emails' });
  const d = /^\d{4}-\d{2}-\d{2}$/.test(b.observed_on || '') ? new Date(b.observed_on + 'T00:00:00Z') : null;
  const today = new Date(); today.setUTCHours(23, 59, 59, 999);
  if (!d || isNaN(d) || d > today || d < new Date(Date.UTC(1950, 0, 1))) return res.status(400).json({ error: 'invalid_date' });
  const code = createHash('sha256').update(`${Date.now()}-${Math.random()}-${req.ip}`).digest('hex').slice(0, 32);
  try {
    const r = await pool.query(
      `INSERT INTO observations (object, observed_on, place, equipment, description, name, edit_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${PUBLIC_COLS}`,
      [object, b.observed_on, place, b.equipment, description, name, sha(code)]
    );
    res.status(201).json({ observation: r.rows[0], edit_code: code }); // o código só é devolvido ao autor, uma vez
  } catch (err) { console.error('[POST observations]', err); res.status(500).json({ error: 'internal_error' }); }
});

// O autor apaga o próprio registo com o código recebido ao publicar.
app.delete('/api/observations/:id/own', obsFlagLimiter, async (req, res) => {
  const id = parseInt(req.params.id, 10), code = req.get('X-Edit-Code') || '';
  if (isNaN(id) || code.length < 16) return res.status(400).json({ error: 'invalid_request' });
  try {
    const r = await pool.query('DELETE FROM observations WHERE id = $1 AND edit_hash = $2 RETURNING id', [id, sha(code)]);
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.json({ deleted: id });
  } catch (err) { console.error('[DELETE own observation]', err); res.status(500).json({ error: 'internal_error' }); }
});

app.post('/api/observations/:id/flag', obsFlagLimiter, async (req, res) => {
  const id = parseInt(req.params.id, 10), reason = req.body?.reason;
  if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
  if (!FLAGS.includes(reason)) return res.status(400).json({ error: 'invalid_reason' });
  try {
    const ins = await pool.query(
      `INSERT INTO observation_flags (observation_id, reason, ip_hash) SELECT id, $2, $3 FROM observations WHERE id = $1
       ON CONFLICT (observation_id, ip_hash) DO NOTHING RETURNING id`, [id, reason, sha('cosmos-flag:' + req.ip)]);
    const n = await pool.query('SELECT COUNT(*)::int AS n FROM observation_flags WHERE observation_id = $1', [id]);
    if (n.rows[0].n >= 2) await pool.query(`UPDATE observations SET status = 'oculto' WHERE id = $1 AND status = 'publicado'`, [id]);
    res.status(ins.rows.length ? 201 : 200).json({ flagged: id, hidden: n.rows[0].n >= 2 });
  } catch (err) { console.error('[POST flag]', err); res.status(500).json({ error: 'internal_error' }); }
});

app.get('/api/observations/admin', adminLimiter, requireAdmin, async (req, res) => {
  const status = OBS_STATUSES.includes(req.query.status) ? req.query.status : null;
  try {
    const r = await pool.query(
      `SELECT o.id, o.object, to_char(o.observed_on, 'YYYY-MM-DD') AS observed_on, o.place, o.equipment, o.description, o.name, o.created_at, o.status,
         COALESCE(json_agg(f.reason) FILTER (WHERE f.id IS NOT NULL), '[]') AS flags
       FROM observations o LEFT JOIN observation_flags f ON f.observation_id = o.id
       WHERE ($1::text IS NULL OR o.status = $1) GROUP BY o.id ORDER BY o.created_at DESC LIMIT 500`, [status]);
    res.json({ count: r.rows.length, observations: r.rows });
  } catch (err) { console.error('[GET observations admin]', err); res.status(500).json({ error: 'internal_error' }); }
});

app.patch('/api/observations/:id', adminLimiter, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10), status = req.body?.status;
  if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
  if (!OBS_STATUSES.includes(status)) return res.status(400).json({ error: 'invalid_status' });
  try {
    const r = await pool.query('UPDATE observations SET status = $2 WHERE id = $1 RETURNING id, status', [id, status]);
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    if (status === 'publicado') await pool.query('DELETE FROM observation_flags WHERE observation_id = $1', [id]); // revisto: limpa as denúncias
    res.json({ observation: r.rows[0] });
  } catch (err) { console.error('[PATCH observation]', err); res.status(500).json({ error: 'internal_error' }); }
});

app.delete('/api/observations/:id', adminLimiter, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const r = await pool.query('DELETE FROM observations WHERE id = $1 RETURNING id', [id]);
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.json({ deleted: id });
  } catch (err) { console.error('[DELETE observation]', err); res.status(500).json({ error: 'internal_error' }); }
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
