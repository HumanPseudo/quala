-- Documentos cargados por el analista (los precargados viven en src/data/).
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  file TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('reporte', 'consumidor', 'canales', 'otro')),
  code TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  chunk_count INTEGER NOT NULL,
  flagged_count INTEGER NOT NULL
);

CREATE TABLE document_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  section TEXT,
  region TEXT,
  theme TEXT NOT NULL,
  text TEXT NOT NULL,
  security_flag INTEGER NOT NULL CHECK (security_flag IN (0, 1))
);

CREATE INDEX document_chunks_document_idx ON document_chunks(document_id);
