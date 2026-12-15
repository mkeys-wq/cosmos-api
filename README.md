# cosmos-api

Backend do almanaque COSMOS. Node.js + Express + PostgreSQL.

## Endpoints atuais

| Método | Rota | Descrição |
|--------|------|-----------|
| `GET`  | `/health` | Verifica se serviço + DB estão vivos |
| `GET`  | `/api/testimonials` | Lista testemunhos, mais recentes primeiro (max 200) |
| `POST` | `/api/testimonials` | Submete testemunho (rate-limited: 5 por 10 min por IP) |
| `DELETE` | `/api/testimonials/:id` | Apaga testemunho (admin) |
| `POST` | `/api/reports` | Comunica erro científico (5 por 10 min por IP; sem dados pessoais) |
| `GET` | `/api/reports?status=` | Lista relatórios (admin) |
| `PATCH` | `/api/reports/:id` | Muda estado: novo, em_revisao, corrigido, rejeitado (admin) |

Rotas de admin exigem o cabeçalho `X-Admin-Token` igual a `ADMIN_TOKEN` (recomendado: 24+ caracteres).

## Estrutura

```
cosmos-api/
├── server.js              ← Express + rotas
├── db.js                  ← ligação e migrações Postgres
├── migrations/init.sql    ← schema (corre automático no boot)
├── package.json
├── render.yaml            ← deploy declarativo
└── .env.example
```

## Local development

Precisas de Node 20+ e PostgreSQL a correr.

```bash
# 1. Instalar dependências
npm install

# 2. Criar base de dados local
createdb cosmos

# 3. Copiar .env.example para .env e ajustar DATABASE_URL
cp .env.example .env

# 4. Arrancar em modo watch (recarrega ao alterar código)
npm run dev
```

Testa que está vivo:

```bash
curl http://localhost:3000/health
# → {"status":"ok","db":"connected",...}

curl -X POST http://localhost:3000/api/testimonials \
  -H "Content-Type: application/json" \
  -d '{"name":"A.","place":"Arouca","story":"Fui ver o eclipse no cimo do Monte da Freita."}'
# → {"testimonial":{"id":1,...}}

curl http://localhost:3000/api/testimonials
# → {"count":1,"testimonials":[{...}]}
```

## Deploy em Render

Ver `RENDER-SETUP.md` na raiz do repo para o guia passo-a-passo.

Resumo: `render.yaml` faz tudo — cria serviço + DB e liga a variável
`DATABASE_URL` automaticamente. Único passo manual pós-deploy é preencher
`FRONTEND_ORIGIN` no dashboard com a URL do frontend.

## Extending

Para adicionar novos endpoints:

1. Adiciona rota no `server.js`
2. Se precisares de nova tabela, edita `migrations/init.sql`
   (é seguro adicionar `CREATE TABLE IF NOT EXISTS` — corre em cada boot)
3. Commit + push — Render faz deploy automaticamente

## Registos de observação (comunidade)

| Método | Caminho | Descrição |
|---|---|---|
| GET | `/api/observations` | Registos publicados (máx. 300) |
| POST | `/api/observations` | Publica um registo: `object`, `observed_on` (AAAA-MM-DD), `place` (cidade ou região), `equipment` (`olho_nu`, `binoculos`, `telescopio`, `camara`), `description`, `name` (opcional), `consent: true`. Devolve `edit_code` só ao autor. Máx. 3 por IP a cada 10 min; sem ligações nem emails no texto. |
| DELETE | `/api/observations/:id/own` | O autor apaga o seu registo (cabeçalho `X-Edit-Code`) |
| POST | `/api/observations/:id/flag` | Denúncia (`reason`: `dados_pessoais`, `ofensivo`, `spam`, `falso`, `outro`); duas denúncias de origens diferentes escondem o registo |
| GET | `/api/observations/admin?status=` | Administração (cabeçalho `X-Admin-Token`) |
| PATCH | `/api/observations/:id` | Administração: `status` `publicado`, `oculto` ou `rejeitado` |
| DELETE | `/api/observations/:id` | Administração: apagar |

Testes: `TEST_DATABASE_URL=postgres://… npm test` (usa uma base de dados Postgres real).
