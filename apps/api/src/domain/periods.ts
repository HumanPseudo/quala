/** Nombres de período para la persona («1.er trimestre de 2026»); T1/T2 es solo interno. Lo comparten la API y la web. */

const LONG = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const QUARTER = ["1.er", "2.º", "3.er", "4.º"];
const HALF = ["1.er", "2.º"];

export interface PeriodName {
  kind: "mes" | "trimestre" | "semestre" | "año" | "rango";
  name: string;
  the: string;
  short: string;
  /** Sin el año, para «del 1.er al 2.º trimestre». */
  bare: string;
  year: string;
  months: string;
}

const index = (month: string) => Number(month.slice(5, 7)) - 1;
const yearOf = (month: string) => month.slice(0, 4);
const ordinal = (month: string) => Number(yearOf(month)) * 12 + index(month);

function listWords(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

export function describePeriod(input: string[]): PeriodName {
  const months = [...new Set(input)].sort();
  const first = months[0];
  const last = months[months.length - 1];
  if (!first || !last) return { kind: "rango", name: "sin meses", the: "sin meses", short: "—", bare: "", year: "", months: "" };
  const y1 = yearOf(first);
  const y2 = yearOf(last);
  const consecutive = months.every((m, i) => i === 0 || ordinal(m) === ordinal(months[i - 1]!) + 1);
  const covered = y1 === y2
    ? `${listWords(months.map((m) => LONG[index(m)]!))} de ${y1}`
    : listWords(months.map((m) => `${LONG[index(m)]} de ${yearOf(m)}`));
  const base = { year: y2, months: covered };

  if (months.length === 1) {
    const name = `${LONG[index(first)]} de ${y1}`;
    return { ...base, kind: "mes", name, the: name, short: `${SHORT[index(first)]} ${y1}`, bare: LONG[index(first)]! };
  }
  if (consecutive && y1 === y2) {
    const start = index(first);
    if (months.length === 3 && start % 3 === 0) {
      const n = QUARTER[start / 3]!;
      return { ...base, kind: "trimestre", name: `${n} trimestre de ${y1}`, the: `el ${n} trimestre de ${y1}`, short: `${n} trim. ${y1}`, bare: n };
    }
    if (months.length === 6 && start % 6 === 0) {
      const n = HALF[start / 6]!;
      return { ...base, kind: "semestre", name: `${n} semestre de ${y1}`, the: `el ${n} semestre de ${y1}`, short: `${n} sem. ${y1}`, bare: n };
    }
    if (months.length === 12) {
      return { ...base, kind: "año", name: `año ${y1}`, the: `el año ${y1}`, short: y1, bare: y1 };
    }
  }
  const span = y1 === y2
    ? `${SHORT[index(first)]}–${SHORT[index(last)]} ${y1}`
    : `${SHORT[index(first)]} ${y1}–${SHORT[index(last)]} ${y2}`;
  const name = consecutive ? span : `${span} (faltan meses)`;
  return { ...base, kind: "rango", name, the: name, short: span, bare: span };
}

export function ofPeriod(p: PeriodName): string {
  return p.the.startsWith("el ") ? `del ${p.the.slice(3)}` : `de ${p.the}`;
}

export function inPeriod(p: PeriodName): string {
  return `en ${p.the}`;
}

export function comparePeriods(a: PeriodName, b: PeriodName): string {
  if (a.kind === b.kind && a.year === b.year) {
    if (a.kind === "trimestre" || a.kind === "semestre") return `del ${a.bare} al ${b.bare} ${a.kind} de ${a.year}`;
    if (a.kind === "mes") return `de ${a.bare} a ${b.bare} de ${a.year}`;
    if (a.kind === "rango" && !a.name.includes("faltan") && /^\S+ \d{4}$/.test(a.name)) {
      return `de ${a.name.replace(/ \d{4}$/, "")} a ${b.name}`;
    }
  }
  const to = b.the.startsWith("el ") ? `al ${b.the.slice(3)}` : `a ${b.the}`;
  return `${ofPeriod(a)} ${to}`;
}

export interface Comparison {
  desde: string;
  corte: string;
  hasta: string;
  a: PeriodName;
  b: PeriodName;
  label: string;
  group: string;
}

const GROUPS: Array<{ size: number; group: string; aligned: boolean }> = [
  { size: 12, group: "Año contra año", aligned: true },
  { size: 6, group: "Semestre contra semestre", aligned: true },
  { size: 3, group: "Trimestre contra trimestre", aligned: true },
  { size: 1, group: "Mes contra mes", aligned: false },
];

export function comparisonLabel(a: PeriodName, b: PeriodName): string {
  const sameYear = a.year === b.year && a.kind === b.kind && a.kind !== "rango" && a.kind !== "año";
  const first = sameYear ? a.name.replace(/ de \d{4}$/, "") : a.name;
  return `${first.charAt(0).toUpperCase()}${first.slice(1)} frente a ${b.name}`;
}

/** Solo pares seguidos y del mismo largo: un trimestre frente a un mes daría una caída falsa. */
export function comparisonOptions(input: string[]): Comparison[] {
  const months = [...new Set(input)].sort();
  const out: Comparison[] = [];
  const pairAt = (i: number, size: number, group: string) => {
    const a = months.slice(i, i + size);
    const b = months.slice(i + size, i + 2 * size);
    if (b.length < size) return;
    const all = [...a, ...b];
    if (!all.every((m, k) => k === 0 || ordinal(m) === ordinal(all[k - 1]!) + 1)) return;
    const pa = describePeriod(a);
    const pb = describePeriod(b);
    out.push({ desde: a[0]!, corte: a[size - 1]!, hasta: b[size - 1]!, a: pa, b: pb, label: comparisonLabel(pa, pb), group });
  };
  for (const { size, group, aligned } of GROUPS) {
    const before = out.length;
    for (let i = 0; i + 2 * size <= months.length; i += 1) {
      if (!aligned || index(months[i]!) % size === 0) pairAt(i, size, group);
    }
    if (size === 3 && out.length === before) {
      for (let i = 0; i + 6 <= months.length; i += 1) pairAt(i, 3, "Tres meses contra tres meses");
    }
  }
  return out;
}

export function defaultComparison(options: Comparison[], months: string[], split: string): Comparison | null {
  const last = [...months].sort().at(-1);
  return (
    options.find((o) => o.corte === split && o.hasta === last) ??
    options.find((o) => o.hasta === last) ??
    options[0] ??
    null
  );
}
