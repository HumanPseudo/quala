import salesJson from "../src/data/sales.json";
import manifestJson from "../src/data/manifest.json";
import type { DataManifest, RawSale } from "../src/domain/types";

interface StoredDataset {
  id: string;
  name: string;
  sha256: string;
  row_count: number;
  columns_count: number;
  bom_detected: number;
  created_at: string;
  min_month: string;
  max_month: string;
  quarter_split: string;
  rows_json: string;
}

const manifest = manifestJson as DataManifest;

function seedDataset(): StoredDataset {
  return {
    id: "default",
    name: "Dataset 2026 H1 (incluido)",
    sha256: manifest.csv_sha256,
    row_count: manifest.csv_rows,
    columns_count: manifest.csv_columns,
    bom_detected: manifest.bom_detected ? 1 : 0,
    created_at: "2026-01-01T00:00:00.000Z",
    min_month: "2026-01",
    max_month: "2026-06",
    quarter_split: "2026-03",
    rows_json: JSON.stringify(salesJson as RawSale[]),
  };
}

class StubStatement {
  private values: unknown[] = [];

  constructor(
    private readonly db: StubD1,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): StubStatement {
    this.values = values;
    return this;
  }

  async all<T>(): Promise<{ results: T[] }> {
    if (this.sql.includes("FROM datasets ORDER BY")) {
      return {
        results: [...this.db.datasets.values()].sort((a, b) =>
          a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
        ) as T[],
      };
    }
    if (this.sql.includes("FROM dataset_months ORDER BY")) {
      return {
        results: [...this.db.months.entries()]
          .map(([month, dataset_id]) => ({ month, dataset_id }))
          .sort((a, b) => a.month.localeCompare(b.month)) as T[],
      };
    }
    if (this.sql.includes("FROM documents ORDER BY")) {
      return { results: [...this.db.documents.values()] as T[] };
    }
    if (this.sql.includes("FROM document_chunks c JOIN documents d")) {
      const wanted = this.values.length > 0 ? new Set(this.values.map(String)) : null;
      return {
        results: [...this.db.chunks.values()]
          .filter((chunk) => !wanted || wanted.has(String(chunk.document_id)))
          .map((chunk) => {
            const doc = this.db.documents.get(String(chunk.document_id))!;
            return { ...chunk, doc_name: doc.name, source: doc.source };
          }) as T[],
      };
    }
    throw new Error(`all() no implementado: ${this.sql}`);
  }

  async first<T>(): Promise<T | null> {
    if (this.sql.includes("SELECT rows_json FROM datasets WHERE id = ?")) {
      const row = this.db.datasets.get(String(this.values[0]));
      return row ? ({ rows_json: row.rows_json } as T) : null;
    }
    throw new Error(`first() no implementado: ${this.sql}`);
  }

  async run(): Promise<{ meta: { changes: number } }> {
    if (this.sql.startsWith("DELETE FROM datasets")) {
      const before = this.db.datasets.size;
      this.db.datasets.delete(String(this.values[0]));
      for (const [month, datasetId] of this.db.months) {
        if (datasetId === this.values[0]) this.db.months.delete(month);
      }
      return { meta: { changes: before - this.db.datasets.size } };
    }
    throw new Error(`run() no implementado: ${this.sql}`);
  }

  async execute(): Promise<{ meta: { changes: number } } | undefined> {
    if (this.sql.startsWith("INSERT INTO datasets")) {
      const [
        id, name, sha256, rowCount, columnsCount, bomDetected,
        createdAt, minMonth, maxMonth, quarterSplit, rowsJson,
      ] = this.values;
      if (this.db.datasets.has(String(id))) throw new Error("UNIQUE constraint failed: datasets.id");
      if ([...this.db.datasets.values()].some((row) => row.sha256 === sha256)) {
        throw new Error("UNIQUE constraint failed: datasets.sha256");
      }
      this.db.datasets.set(String(id), {
        id: String(id),
        name: String(name),
        sha256: String(sha256),
        row_count: Number(rowCount),
        columns_count: Number(columnsCount),
        bom_detected: Number(bomDetected),
        created_at: String(createdAt),
        min_month: String(minMonth),
        max_month: String(maxMonth),
        quarter_split: String(quarterSplit),
        rows_json: String(rowsJson),
      });
      return;
    }
    if (this.sql.startsWith("INSERT INTO dataset_months")) {
      const month = String(this.values[0] ?? "");
      const datasetId = String(this.values[1] ?? "");
      if (this.db.months.has(month)) {
        throw new Error(`UNIQUE constraint failed: dataset_months.month (${month})`);
      }
      this.db.months.set(month, datasetId);
      return;
    }
    if (this.sql.startsWith("INSERT INTO documents")) {
      const [id, name, file, source, code, sha256, bytes, createdAt, chunkCount, flaggedCount] = this.values;
      if ([...this.db.documents.values()].some((doc) => doc.sha256 === sha256)) {
        throw new Error("UNIQUE constraint failed: documents.sha256");
      }
      this.db.documents.set(String(id), {
        id, name, file, source, code, sha256, bytes,
        created_at: createdAt, chunk_count: chunkCount, flagged_count: flaggedCount,
      });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith("INSERT INTO document_chunks")) {
      const [id, documentId, seq, section, region, theme, text, securityFlag] = this.values;
      if (this.db.chunks.has(String(id))) throw new Error("UNIQUE constraint failed: document_chunks.id");
      this.db.chunks.set(String(id), {
        id, document_id: documentId, seq, section, region, theme, text, security_flag: securityFlag,
      });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith("DELETE FROM document_chunks")) {
      let changes = 0;
      for (const [id, chunk] of this.db.chunks) {
        if (chunk.document_id === this.values[0]) {
          this.db.chunks.delete(id);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }
    if (this.sql.startsWith("DELETE FROM documents")) {
      const removed = this.db.documents.delete(String(this.values[0]));
      return { meta: { changes: removed ? 1 : 0 } };
    }
    throw new Error(`execute() no implementado: ${this.sql}`);
  }
}

export class StubD1 {
  readonly datasets = new Map<string, StoredDataset>();
  readonly months = new Map<string, string>();
  readonly documents = new Map<string, Record<string, unknown>>();
  readonly chunks = new Map<string, Record<string, unknown>>();

  constructor() {
    const seed = seedDataset();
    this.datasets.set(seed.id, seed);
    for (const month of ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]) {
      this.months.set(month, seed.id);
    }
  }

  prepare(sql: string): StubStatement {
    return new StubStatement(this, sql);
  }

  async batch(statements: StubStatement[]): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const statement of statements) results.push(await statement.execute());
    return results;
  }
}

export function makeCsv(
  months: string[],
  options: { prefix?: string; start?: number; sale?: number } = {},
): string {
  const prefix = options.prefix ?? "N";
  const start = options.start ?? 1;
  const sale = options.sale ?? 1_000_000;
  const header = [
    "registro_id", "mes", "marca", "region", "canal",
    "punto_venta_id", "presentacion", "unidades", "venta_neta_cop",
  ];
  const lines = months.map((month, index) => [
    `${prefix}${String(start + index).padStart(3, "0")}`,
    month,
    "Brío",
    "Norte",
    "Tradicional",
    "NO-T-001",
    "Individual",
    "100",
    String(sale),
  ]);
  return `\uFEFF${[header, ...lines].map((row) => row.join(",")).join("\n")}\n`;
}
