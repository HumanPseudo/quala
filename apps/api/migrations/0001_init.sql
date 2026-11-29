CREATE TABLE datasets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  row_count INTEGER NOT NULL,
  columns_count INTEGER NOT NULL,
  bom_detected INTEGER NOT NULL CHECK (bom_detected IN (0, 1)),
  created_at TEXT NOT NULL,
  min_month TEXT NOT NULL,
  max_month TEXT NOT NULL,
  quarter_split TEXT NOT NULL,
  rows_json TEXT NOT NULL DEFAULT ''
);

CREATE TABLE dataset_months (
  month TEXT PRIMARY KEY,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE
);

CREATE INDEX dataset_months_dataset_idx ON dataset_months(dataset_id);

INSERT INTO datasets (
  id, name, sha256, row_count, columns_count, bom_detected,
  created_at, min_month, max_month, quarter_split, rows_json
) VALUES (
  'default',
  'Dataset 2026 H1 (incluido)',
  '05a505ecdee72a7e7ad810f81a45d1438856d8c68224f6d8862edb533cf7719a',
  4000,
  9,
  1,
  '2026-01-01T00:00:00.000Z',
  '2026-01',
  '2026-06',
  '2026-03',
  ''
);

INSERT INTO dataset_months (month, dataset_id) VALUES
  ('2026-01', 'default'),
  ('2026-02', 'default'),
  ('2026-03', 'default'),
  ('2026-04', 'default'),
  ('2026-05', 'default'),
  ('2026-06', 'default');
