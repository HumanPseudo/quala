import { describePeriod } from "./periods";

/**
 * Trimestres y semestres de calendario (T1–T4, S1–S2 de cualquier año) que la
 * pregunta nombra, resueltos contra los meses que de verdad trae el CSV.
 *
 * La comparación sigue siendo «período A frente a período B»; este módulo solo
 * decide QUÉ meses son A y cuáles B. Si la pregunta no nombra ninguno se usa el
 * corte del dataset.
 */

export interface Span {
  kind: "trimestre" | "semestre";
  year: number;
  /** 1–4 para trimestre, 1–2 para semestre. */
  n: number;
  /** Meses de ese período que están en los datos. */
  months: string[];
  label: string;
}

export interface Window {
  months: string[];
  /** Último mes del período A. */
  split: string;
}

export interface PeriodPlan {
  /** Ventana principal, si la pregunta pide una distinta de la del dataset. */
  main?: Window;
  /** Segundo corte (un trimestre frente al anterior) cuando la pregunta mezcla semestre y trimestre. */
  extra?: Window;
  /** Períodos nombrados que no están en los datos. */
  missing: string[];
  /** Trimestres presentes, para decir qué sí se puede comparar. */
  available: string[];
}

interface Mention {
  kind: Span["kind"];
  n: number;
  year: number | null;
  last?: boolean;
}

const ORDINAL: Array<[RegExp, number]> = [
  [/^(primer|primero|1(\.?\s?er|\.?º|°)?)$/i, 1],
  [/^(segundo|2(\.?\s?do|\.?º|°)?)$/i, 2],
  [/^(tercer|tercero|3(\.?\s?er|\.?º|°)?)$/i, 3],
  [/^(cuarto|4(\.?\s?to|\.?º|°)?)$/i, 4],
];
const ORD_WORD = String.raw`(primer|primero|segundo|tercer|tercero|cuarto|[1-4](?:\.?\s?(?:er|do|to)|\.?º|°)?)`;
const YEAR = String.raw`(?:\s*(?:de|del)?\s*(?:año\s+)?(20\d{2}))?`;
const QUARTER_CODE = new RegExp(String.raw`\b[TQ]\s?([1-4])\b${YEAR}`, "gi");
const QUARTER_WORD = new RegExp(String.raw`(?<![\p{L}])${ORD_WORD}\s+trimestre${YEAR}`, "giu");
const SEMESTER_CODE = new RegExp(String.raw`\b[SH]([12])\b${YEAR}`, "gi");
const SEMESTER_WORD = new RegExp(String.raw`(?<![\p{L}])${ORD_WORD}\s+semestre${YEAR}`, "giu");
const LAST_QUARTER = /[uú]ltimo\s+trimestre/i;
const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const monthNumber = (month: string) => Number(month.slice(5, 7));
const yearNumber = (month: string) => Number(month.slice(0, 4));
const sizeOf = (kind: Span["kind"]) => (kind === "trimestre" ? 3 : 6);

function ordinal(word: string): number | null {
  for (const [pattern, value] of ORDINAL) if (pattern.test(word.trim())) return value;
  return null;
}

function mentions(query: string): Mention[] {
  const out: Mention[] = [];
  const push = (kind: Span["kind"], n: number | null, year?: string) => {
    if (n === null || (kind === "semestre" && n > 2)) return;
    out.push({ kind, n, year: year ? Number(year) : null });
  };
  for (const m of query.matchAll(QUARTER_CODE)) push("trimestre", Number(m[1]), m[2]);
  for (const m of query.matchAll(QUARTER_WORD)) push("trimestre", ordinal(m[1]!), m[2]);
  for (const m of query.matchAll(SEMESTER_CODE)) push("semestre", Number(m[1]), m[2]);
  for (const m of query.matchAll(SEMESTER_WORD)) push("semestre", ordinal(m[1]!), m[2]);
  if (LAST_QUARTER.test(query)) out.push({ kind: "trimestre", n: 0, year: null, last: true });
  return out;
}

function span(kind: Span["kind"], year: number, n: number, months: string[]): Span {
  const size = sizeOf(kind);
  const first = (n - 1) * size + 1;
  const calendar = Array.from({ length: size }, (_, i) => `${year}-${String(first + i).padStart(2, "0")}`);
  return {
    kind,
    year,
    n,
    months: months.filter((month) => calendar.includes(month)),
    label: describePeriod(calendar).name,
  };
}

function clean(input: string[]): string[] {
  return [...new Set(input)].filter((month) => VALID_MONTH.test(month)).sort();
}

export function calendarQuarters(input: string[]): Span[] {
  const months = clean(input);
  const keys = [...new Set(months.map((month) => `${yearNumber(month)}|${Math.ceil(monthNumber(month) / 3)}`))];
  return keys.map((key) => {
    const [year, n] = key.split("|").map(Number) as [number, number];
    return span("trimestre", year, n, months);
  });
}

function shift(s: Span, by: number, months: string[]): Span {
  const per = s.kind === "trimestre" ? 4 : 2;
  const index = s.year * per + (s.n - 1) + by;
  return span(s.kind, Math.floor(index / per), (index % per) + 1, months);
}

const windowOf = (a: Span, b: Span): Window => ({
  months: [...a.months, ...b.months].sort(),
  split: a.months[a.months.length - 1]!,
});

function aroundOne(s: Span, months: string[]): Window | undefined {
  const before = shift(s, -1, months);
  if (before.months.length > 0) return windowOf(before, s);
  const after = shift(s, 1, months);
  return after.months.length > 0 ? windowOf(s, after) : undefined;
}

function isDefaultSide(s: Span, months: string[], split: string): boolean {
  const sides = [months.filter((m) => m <= split), months.filter((m) => m > split)];
  return sides.some((side) => side.length === s.months.length && side.every((m, i) => m === s.months[i]));
}

export function planPeriods(query: string, input: string[], defaultSplit: string): PeriodPlan {
  const months = clean(input);
  const quarters = calendarQuarters(months);
  const plan: PeriodPlan = { missing: [], available: quarters.map((q) => q.label) };
  const found = mentions(query);
  if (found.length === 0 || quarters.length === 0) return plan;

  const years = [...new Set([...query.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1])))];
  const globalYear = years.length === 1 ? years[0]! : null;
  const latestYearWith = (kind: Span["kind"], n: number) =>
    [...new Set(months.map(yearNumber))]
      .sort((a, b) => b - a)
      .find((year) => span(kind, year, n, months).months.length > 0) ?? null;

  const pick = (kind: Span["kind"]) => {
    const spans = new Map<string, Span>();
    const missing = new Set<string>();
    for (const mention of found.filter((m) => m.kind === kind)) {
      if (mention.last) {
        const last = quarters[quarters.length - 1]!;
        spans.set(`${last.year}|${last.n}`, last);
        continue;
      }
      const year = mention.year ?? globalYear ?? latestYearWith(kind, mention.n);
      const s = year === null ? null : span(kind, year, mention.n, months);
      if (s && s.months.length > 0) spans.set(`${s.year}|${s.n}`, s);
      else missing.add(s?.label ?? `${kind === "trimestre" ? "T" : "S"}${mention.n}`);
    }
    return {
      spans: [...spans.values()].sort((a, b) => a.months[0]!.localeCompare(b.months[0]!)),
      missing: [...missing],
    };
  };

  const semesters = pick("semestre");
  const named = pick("trimestre");
  const semesterContext = semesters.spans.length > 0 || /\bsemestre\b/i.test(query);
  // «Da T1, T2 y Δ%» en una pregunta de semestres, o en datos que no tienen esos
  // trimestres: T1/T2 nombran los dos lados de la comparación, no el calendario.
  const bareNs = new Set(found.filter((m) => m.kind === "trimestre" && !m.last && m.year === null).map((m) => m.n));
  const sideNames =
    bareNs.size === 2 && bareNs.has(1) && bareNs.has(2) && globalYear === null &&
    (semesterContext || named.missing.length > 0);

  plan.missing.push(...semesters.missing);
  if (semesters.spans.length >= 2) {
    plan.main = windowOf(semesters.spans[0]!, semesters.spans[semesters.spans.length - 1]!);
  } else if (semesters.spans.length === 1 && !isDefaultSide(semesters.spans[0]!, months, defaultSplit)) {
    plan.main = aroundOne(semesters.spans[0]!, months);
  }

  if (sideNames) return plan;
  if (named.missing.length > 0) {
    plan.missing.push(...named.missing);
    return plan;
  }
  if (named.spans.length === 0) return plan;

  if (semesterContext) {
    // «¿La peor región del semestre y la peor del Q4?»: el trimestre va como segundo corte.
    if (named.spans.length === 1) plan.extra = aroundOne(named.spans[0]!, months);
    return plan;
  }
  if (named.spans.length >= 2) {
    plan.main = windowOf(named.spans[0]!, named.spans[named.spans.length - 1]!);
  } else if (!isDefaultSide(named.spans[0]!, months, defaultSplit)) {
    plan.main = aroundOne(named.spans[0]!, months);
  }
  return plan;
}
