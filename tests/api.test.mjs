// Testes da API contra uma base de dados Postgres real (local).
// Uso: TEST_DATABASE_URL=postgres://user@host:porta/bd npm test  (sem a variável, os testes são ignorados)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const DB = process.env.TEST_DATABASE_URL;
const PORT = 3999, BASE = `http://127.0.0.1:${PORT}`, ADMIN = 'teste-admin-token-com-mais-de-24-caracteres';
let srv, ipn = 1;
// cada pedido de teste vem de um IP diferente (o limite de 3 publicações por 10 minutos é por IP)
const skip = !DB && 'sem TEST_DATABASE_URL';

before(async () => {
  if (!DB) return;
  srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, DATABASE_URL: DB, PORT: String(PORT), ADMIN_TOKEN: ADMIN, NODE_ENV: 'test' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, fail) => { srv.stdout.on('data', (d) => /a ouvir/.test(d) && ok()); srv.on('exit', (c) => fail(new Error('servidor saiu ' + c))); setTimeout(() => fail(new Error('timeout')), 10000); });
});
after(() => srv?.kill());

const call = (path, opt = {}) => fetch(BASE + path, { ...opt, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.9.${ipn >> 8 & 255}.${ipn++ & 255}`, ...(opt.headers || {}) }, body: opt.body ? JSON.stringify(opt.body) : undefined })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const good = { object: 'Júpiter e as luas galileanas', observed_on: '2026-12-10', place: 'Évora', equipment: 'binoculos', description: 'Vi as quatro luas alinhadas, muito nítidas.', name: 'M.', consent: true };

test('observações: publicar, listar e apagar com o código do autor', { skip }, async () => {
  const p = await call('/api/observations', { method: 'POST', body: good });
  assert.equal(p.status, 201);
  assert.ok(p.body.edit_code && p.body.edit_code.length === 32);
  assert.equal(p.body.observation.edit_hash, undefined, 'o hash nunca sai da API');
  assert.equal(p.body.observation.observed_on, '2026-12-10', 'data devolvida como AAAA-MM-DD');
  const l = await call('/api/observations');
  assert.ok(l.body.observations.some((o) => o.id === p.body.observation.id));
  const wrong = await call(`/api/observations/${p.body.observation.id}/own`, { method: 'DELETE', headers: { 'X-Edit-Code': 'x'.repeat(32) } });
  assert.equal(wrong.status, 404);
  const ok = await call(`/api/observations/${p.body.observation.id}/own`, { method: 'DELETE', headers: { 'X-Edit-Code': p.body.edit_code } });
  assert.equal(ok.status, 200);
});

test('observações: validação, consentimento, ligações e campo-armadilha', { skip }, async () => {
  const bad = async (patch, err) => { const r = await call('/api/observations', { method: 'POST', body: { ...good, ...patch } }); assert.equal(r.status, 400); assert.equal(r.body.error, err); };
  await bad({ consent: false }, 'consent_required');
  await bad({ description: 'curto' }, 'description_too_short');
  await bad({ equipment: 'radar' }, 'invalid_equipment');
  await bad({ observed_on: '2999-01-01' }, 'invalid_date');
  await bad({ description: 'Vejam as minhas fotos em www.exemplo.com por favor' }, 'no_links_or_emails');
  await bad({ name: 'eu@exemplo.pt' }, 'no_links_or_emails');
  await bad({ website: 'http://spam' }, 'rejected');
});

test('observações: duas denúncias escondem o registo; o administrador revê', { skip }, async () => {
  const p = await call('/api/observations', { method: 'POST', body: { ...good, object: 'Lua' } });
  const id = p.body.observation.id;
  const f1 = await call(`/api/observations/${id}/flag`, { method: 'POST', body: { reason: 'spam' }, headers: { 'X-Forwarded-For': '10.0.0.1' } });
  assert.equal(f1.body.hidden, false);
  const f2 = await call(`/api/observations/${id}/flag`, { method: 'POST', body: { reason: 'ofensivo' }, headers: { 'X-Forwarded-For': '10.0.0.2' } });
  assert.equal(f2.body.hidden, true);
  assert.ok(!(await call('/api/observations')).body.observations.some((o) => o.id === id), 'escondido da lista pública');
  assert.equal((await call('/api/observations/admin')).status, 401);
  const adm = await call('/api/observations/admin?status=oculto', { headers: { 'X-Admin-Token': ADMIN } });
  assert.ok(adm.body.observations.find((o) => o.id === id).flags.length === 2);
  const rev = await call(`/api/observations/${id}`, { method: 'PATCH', body: { status: 'publicado' }, headers: { 'X-Admin-Token': ADMIN } });
  assert.equal(rev.body.observation.status, 'publicado');
  assert.ok((await call('/api/observations')).body.observations.some((o) => o.id === id));
  assert.equal((await call(`/api/observations/${id}`, { method: 'DELETE', headers: { 'X-Admin-Token': ADMIN } })).status, 200);
});

test('observações: o limite de publicações por IP funciona', { skip }, async () => {
  const h = { 'X-Forwarded-For': '10.200.0.9' };
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await call('/api/observations', { method: 'POST', body: { ...good, consent: false }, headers: h })).status);
  assert.deepEqual(codes, [400, 400, 400, 429]);
});

test('testemunhos e saúde continuam a funcionar', { skip }, async () => {
  assert.equal((await call('/health')).body.status, 'ok');
  assert.equal((await call('/api/testimonials')).status, 200);
});
