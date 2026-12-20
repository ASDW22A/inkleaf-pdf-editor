// SPDX-License-Identifier: GPL-3.0-or-later
// A macro: a named list of steps with their settings fixed, run over a folder
// of PDFs, one output per input, into a new folder beside the source, with a
// report that names every file that did not come out and why.
//
// This file is the part that has no DOM and no pdf.js in it - the shape of a
// macro, what may be added to one, how a name that is taken becomes the next
// free one, and what the report says. The windows and the run itself live in
// macros-run.ts and the builder; keeping this half pure is what lets its test
// run in bare node.
//
// The rules here come from docs/macros.md: one output per input, so Split,
// Merge and Print are not steps; the export is the seam, so document steps come
// before it and finish and output steps after; nothing may follow a conversion.

import type { PageRange } from './types';

/** The steps a macro may hold, in the two groups the builder shows. */
export type StepKind =
  // change the document, drawn at save
  | 'numbers' | 'hf' | 'watermark' | 'background' | 'crop' | 'rotate'
  // finish the file, after the export
  | 'compress' | 'prepare'
  // change the file's type, and therefore the last step
  | 'word' | 'html' | 'markdown';

export const DOCUMENT_STEPS: StepKind[] = ['numbers', 'hf', 'watermark', 'background', 'crop', 'rotate'];
export const FINISH_STEPS: StepKind[] = ['compress', 'prepare'];
export const OUTPUT_STEPS: StepKind[] = ['word', 'html', 'markdown'];

export const isDocumentStep = (kind: StepKind): boolean => DOCUMENT_STEPS.includes(kind);
export const isOutputStep = (kind: StepKind): boolean => OUTPUT_STEPS.includes(kind);

/** One step: which command it is, its settings, and which pages it applies to. */
export interface MacroStep {
  kind: StepKind;
  /** What the single-file window would have applied, kept as it was returned. */
  settings: Record<string, unknown>;
  /** Absent means every page. A "current page" or "selected pages" range is refused. */
  pages?: PageRange;
}

export interface Macro {
  /** A stable id, so a rename does not lose its place. */
  id: string;
  name: string;
  steps: MacroStep[];
  /** Where the results go, when the person chose somewhere other than beside the source. */
  outputDir?: string;
}

export interface Refusal {
  ok: false;
  why: string;
}

export type Allowed = { ok: true };

/**
 * Whether a step may be added to a macro as it stands. A conversion is last, so
 * nothing follows it; a second conversion is refused because a `.docx` has no
 * pages to number; Split, Merge and Print are not steps at all.
 */
export function canAddStep(macro: Macro, step: MacroStep): Allowed | Refusal {
  if (macro.steps.some((s) => isOutputStep(s.kind))) {
    return { ok: false, why: 'A conversion is the last step: nothing can come after it.' };
  }
  if (isOutputStep(step.kind) && macro.steps.some((s) => isOutputStep(s.kind))) {
    return { ok: false, why: 'Only one conversion can be in a macro.' };
  }
  if (step.pages && (step.pages.mode === 'current' || step.pages.mode === 'selected')) {
    return { ok: false, why: 'A range of "the current page" or "the pages selected" means nothing across a folder.' };
  }
  return { ok: true };
}

/** Adds a step if it may be added, and leaves the macro alone when it may not. */
export function addStep(macro: Macro, step: MacroStep): { macro: Macro; refused: Refusal | null } {
  const allowed = canAddStep(macro, step);
  if (!allowed.ok) return { macro, refused: allowed };
  return { macro: { ...macro, steps: [...macro.steps, step] }, refused: null };
}

/** Moves a step within its own group: a document step cannot cross the export. */
export function moveStep(macro: Macro, from: number, to: number): Macro {
  const steps = [...macro.steps];
  if (from < 0 || from >= steps.length || to < 0 || to >= steps.length) return macro;
  const moving = steps[from];
  const target = steps[to];
  if (isDocumentStep(moving.kind) !== isDocumentStep(target.kind)) return macro;
  if (isOutputStep(moving.kind) || isOutputStep(target.kind)) return macro;
  steps.splice(from, 1);
  steps.splice(to, 0, moving);
  return { ...macro, steps };
}

/** A macro's steps in the order the run applies them: document, finish, output. */
export function orderedSteps(macro: Macro): MacroStep[] {
  return [
    ...macro.steps.filter((s) => isDocumentStep(s.kind)),
    ...macro.steps.filter((s) => FINISH_STEPS.includes(s.kind)),
    ...macro.steps.filter((s) => isOutputStep(s.kind)),
  ];
}

/** The folder the results go in: beside the source, named after both. */
export function outputFolderName(sourceName: string, macroName: string): string {
  const base = sourceName.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || sourceName;
  return `${base} (${macroName})`;
}

/**
 * A name that is free: `a.pdf`, then `a (2).pdf`, counting up while it is
 * taken. The same rule the app already uses for a saved copy.
 */
export function freeName(taken: ReadonlySet<string>, wanted: string): string {
  if (!taken.has(wanted)) return wanted;
  const dot = wanted.lastIndexOf('.');
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
  const ext = dot > 0 ? wanted.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Why a file did not come out. Skipped is nobody's fault; Failed is a step throwing. */
export type Outcome = 'done' | 'skipped' | 'failed';

export interface FileResult {
  /** The path as the person knows it, relative to the folder they picked. */
  input: string;
  outcome: Outcome;
  /** What it was written as, when it was. */
  output?: string;
  sizeBefore?: number;
  sizeAfter?: number;
  /** The step that failed, or the reason a file was skipped. */
  note?: string;
}

const SKIP_NOTES: Record<string, string> = {
  password: 'Needs a password',
  'past-end': 'The page range does not fit this file',
  xfa: 'A form whose own scripts cannot run',
  'no-pages': 'No pages',
};

/** The words a row is shown with, in the app's own phrasing. */
export function rowNote(result: FileResult): string {
  if (result.outcome === 'done') return result.note ?? 'Done';
  if (result.outcome === 'skipped') return SKIP_NOTES[result.note ?? ''] ?? result.note ?? 'Skipped';
  return result.note ? `Failed: ${result.note}` : 'Failed';
}

export interface Report {
  done: number;
  skipped: number;
  failed: number;
  rows: { input: string; outcome: Outcome; output: string; note: string; sizeBefore?: number; sizeAfter?: number }[];
}

/** The report the person reads, and the same thing written beside the files. */
export function buildReport(results: readonly FileResult[]): Report {
  const rows = results.map((r) => ({
    input: r.input,
    outcome: r.outcome,
    output: r.output ?? '',
    note: rowNote(r),
    // what the file weighed on both sides, kept rather than dropped: a report
    // that cannot say what a compress step saved is a report of nothing
    sizeBefore: r.sizeBefore,
    sizeAfter: r.sizeAfter,
  }));
  return {
    done: results.filter((r) => r.outcome === 'done').length,
    skipped: results.filter((r) => r.outcome === 'skipped').length,
    failed: results.filter((r) => r.outcome === 'failed').length,
    rows,
  };
}

/** A file's size in words, for a report that has to say what a step did. */
export function sizeText(bytes: number): string {
  if (bytes >= 1e6) return `${Math.round(bytes / 1e5) / 10} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** The report as the text file that stays in the output folder. */
export function reportText(report: Report, macroName: string): string {
  const lines = [
    `Macro: ${macroName}`,
    `Done: ${report.done}   Skipped: ${report.skipped}   Failed: ${report.failed}`,
    '',
  ];
  for (const row of report.rows) {
    const wrote = row.output ? ` -> ${row.output}` : '';
    // what the file weighed before and after: the whole point of a compress
    // step, and the one thing a person wants to see on a row that worked
    const sizes = row.sizeBefore !== undefined && row.sizeAfter !== undefined
      ? `   ${sizeText(row.sizeBefore)} -> ${sizeText(row.sizeAfter)}`
      : '';
    lines.push(`${row.input}${wrote}${sizes}   ${row.note ?? ''}`.trimEnd());
  }
  return lines.join('\n') + '\n';
}

// --- the macro as a file ----------------------------------------------------

/** A macro read back from disk, or why it could not be read. */
export function parseMacro(json: string): { macro: Macro } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { error: 'That macro file is not readable JSON.' };
  }
  const m = raw as Partial<Macro>;
  if (!m || typeof m !== 'object') return { error: 'That macro file is empty.' };
  if (typeof m.name !== 'string' || !m.name.trim()) return { error: 'That macro has no name.' };
  if (!Array.isArray(m.steps)) return { error: 'That macro has no steps.' };
  const steps: MacroStep[] = [];
  for (const s of m.steps) {
    const step = s as Partial<MacroStep>;
    if (!step || typeof step.kind !== 'string') return { error: 'A step in that macro has no kind.' };
    const known = [...DOCUMENT_STEPS, ...FINISH_STEPS, ...OUTPUT_STEPS] as string[];
    if (!known.includes(step.kind)) return { error: `That macro uses a step this version does not know: ${step.kind}.` };
    steps.push({ kind: step.kind as StepKind, settings: (step.settings ?? {}) as Record<string, unknown>, pages: step.pages });
  }
  return {
    macro: {
      id: typeof m.id === 'string' && m.id ? m.id : `macro-${Math.random().toString(36).slice(2, 10)}`,
      name: m.name,
      steps,
      outputDir: typeof m.outputDir === 'string' ? m.outputDir : undefined,
    },
  };
}

/** The macro as it is written to disk: one readable JSON file per macro. */
export function serialiseMacro(macro: Macro): string {
  return JSON.stringify({ id: macro.id, name: macro.name, steps: macro.steps, outputDir: macro.outputDir }, null, 2) + '\n';
}
