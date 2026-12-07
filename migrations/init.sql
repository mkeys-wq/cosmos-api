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
