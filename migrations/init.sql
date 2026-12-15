CREATE TABLE IF NOT EXISTS testimonials (
  id           SERIAL PRIMARY KEY,
  name         VARCHAR(40),
  place        VARCHAR(80),
  story        VARCHAR(600) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_testimonials_created
  ON testimonials(created_at DESC);

-- Relatórios de erros científicos (COSMOS SCIENCE TRUST). Sem dados pessoais:
-- só a referência do conteúdo, o texto e uma ligação opcional para a fonte.
CREATE TABLE IF NOT EXISTS error_reports (
  id           SERIAL PRIMARY KEY,
  ref          VARCHAR(120) NOT NULL,
  page         VARCHAR(80),
  title        VARCHAR(200),
  message      VARCHAR(1500) NOT NULL,
  source_url   VARCHAR(300),
  status       VARCHAR(20) NOT NULL DEFAULT 'novo'
               CHECK (status IN ('novo', 'em_revisao', 'corrigido', 'rejeitado')),
  resolution   VARCHAR(600),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_error_reports_status
  ON error_reports(status, created_at DESC);

-- Registos de observação da comunidade. Sem dados pessoais obrigatórios: nome opcional (ou inicial) e local
-- aproximado (cidade ou região), indicados pelo próprio, com consentimento explícito para publicação.
-- Publicados logo (pós-moderação); duas denúncias distintas escondem o registo até ser revisto.
-- edit_hash: hash de um código devolvido só ao autor, que lhe permite apagar o próprio registo.
CREATE TABLE IF NOT EXISTS observations (
  id           SERIAL PRIMARY KEY,
  object       VARCHAR(80) NOT NULL,
  observed_on  DATE NOT NULL,
  place        VARCHAR(80) NOT NULL,
  equipment    VARCHAR(20) NOT NULL CHECK (equipment IN ('olho_nu', 'binoculos', 'telescopio', 'camara')),
  description  VARCHAR(600) NOT NULL,
  name         VARCHAR(40),
  status       VARCHAR(12) NOT NULL DEFAULT 'publicado' CHECK (status IN ('publicado', 'oculto', 'rejeitado')),
  edit_hash    CHAR(64) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_observations_pub ON observations(status, created_at DESC);

CREATE TABLE IF NOT EXISTS observation_flags (
  id              SERIAL PRIMARY KEY,
  observation_id  INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
  reason          VARCHAR(20) NOT NULL CHECK (reason IN ('dados_pessoais', 'ofensivo', 'spam', 'falso', 'outro')),
  ip_hash         CHAR(64) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (observation_id, ip_hash)
);
