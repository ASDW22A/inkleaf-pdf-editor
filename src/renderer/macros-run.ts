// SPDX-License-Identifier: GPL-3.0-or-later
// Running a macro over a folder: one output per input, into a folder beside the
// source, with a report that names every file that did not come out and why.
//
// The rules are the ones in docs/macros.md and they are structural here, not
// promises: this file only ever reads the inputs (through the same route an
// opened file takes) and only ever writes into the output folder, one file at a
// time and only after every step has succeeded. One file failing is a row in
// the report, never the end of the run.

import type { EditorDoc } from './document';
import type { Macro, MacroStep, FileResult, Outcome } from './macros';
import { buildReport, freeName, orderedSteps, outputFolderName, reportText, isDocumentStep, isOutputStep } from './macros';
import { logCaught } from './debug-log';

/** What the run needs from the app, so the pipeline can be read and tested on its own. */
export interface RunDeps {
  /** The bytes of an input file, as the page reads them. */
  read(path: string): Promise<Uint8Array>;
  /** Opens a document the way the app does. */
  open(bytes: Uint8Array, name: string, path: string | null): Promise<EditorDoc>;
  /** Draws the document's marks and hands back the bytes. */
  export(doc: EditorDoc): Promise<Uint8Array>;
  /** A finish step: bytes in, bytes out. */
  finish(kind: 'compress' | 'prepare', bytes: Uint8Array, step: MacroStep): Promise<{ bytes: Uint8Array; note?: string }>;
  /** An output step: a different file type. */
  convert(kind: 'word' | 'html' | 'markdown', bytes: Uint8Array, doc: EditorDoc): Promise<{ bytes: Uint8Array; name: string }>;
  /** Applies a document step to the open document. */
  apply(doc: EditorDoc, step: MacroStep): Promise<void> | void;
  /** Whether a file needs a password before it can be opened, or opens with restrictions. */
  inspect(bytes: Uint8Array): Promise<{ encrypted: boolean; opensWithoutPassword: boolean; pageCount?: number }>;
  /** Writes one output; refuses a target that is one of the inputs. */
  write(dir: string, name: string, bytes: Uint8Array, inputs: string[]): Promise<string>;
  /** Where the results go: beside the source unless the macro says otherwise. */
  outputDir(macro: Macro, sourceFolder: string): string;
}

export interface RunHooks {
  /** The file being worked on, and how far along the run is. */
  progress?(info: { file: string; index: number; total: number }): void;
  /** One file's row, as soon as it is decided. */
  row?(result: FileResult): void;
  /** Whether the person has asked to stop; the file in hand then writes nothing. */
  stopped?(): boolean;
}

export interface RunResult {
  report: ReturnType<typeof buildReport>;
  reportText: string;
  folder: string;
  /** The path of the report file written beside the outputs, when it could be. */
  reportFile?: string;
}

/** The name an output gets, before a collision is resolved. */
function outputName(inputName: string, macro: Macro): string {
  const last = orderedSteps(macro).at(-1);
  if (!last || !isOutputStep(last.kind)) return inputName.replace(/\.pdf$/i, '.pdf');
  const ext = last.kind === 'word' ? '.docx' : last.kind === 'html' ? '.html' : '.md';
  return inputName.replace(/\.pdf$/i, ext);
}

/**
 * Runs a macro over the files of one folder. Every file is its own try/catch, so
 * a damaged one is a row in the report and the other thirty-nine still finish.
 */
export async function runMacro(
  macro: Macro,
  sourceFolder: string,
  files: readonly { path: string; name: string }[],
  deps: RunDeps,
  hooks: RunHooks = {},
): Promise<RunResult> {
  const folder = deps.outputDir(macro, sourceFolder);
  const inputs = files.map((f) => f.path);
  const taken = new Set<string>();
  const results: FileResult[] = [];
  const steps = orderedSteps(macro);
  const documentSteps = steps.filter((s) => isDocumentStep(s.kind));

  for (const [index, file] of files.entries()) {
    if (hooks.stopped?.()) break;
    hooks.progress?.({ file: file.name, index, total: files.length });
    let doc: EditorDoc | null = null;
    try {
      const bytes = await deps.read(file.path);
      const info = await deps.inspect(bytes);
      if (info.encrypted && !info.opensWithoutPassword) {
        const row: FileResult = { input: file.name, outcome: 'skipped', note: 'password' };
        results.push(row);
        hooks.row?.(row);
        continue;
      }

      doc = await deps.open(bytes, file.name, null);
      for (const step of documentSteps) {
        if (hooks.stopped?.()) break;
        await deps.apply(doc, step);
      }
      if (hooks.stopped?.()) break;

      let out = await deps.export(doc);
      let note: string | undefined = info.encrypted ? 'protection removed' : undefined;
      for (const step of steps.filter((s) => s.kind === 'compress' || s.kind === 'prepare')) {
        const done = await deps.finish(step.kind as 'compress' | 'prepare', out, step);
        out = done.bytes;
        if (done.note) note = note ? `${note}, ${done.note}` : done.note;
      }

      let name = outputName(file.name, macro);
      const conversion = steps.find((s) => isOutputStep(s.kind));
      if (conversion) {
        const converted = await deps.convert(conversion.kind as 'word' | 'html' | 'markdown', out, doc);
        out = converted.bytes;
        name = converted.name;
      }

      // a name that is taken becomes the next free one; the report says both sides
      name = freeName(taken, name);
      taken.add(name);
      const written = await deps.write(folder, name, out, inputs);
      const row: FileResult = {
        input: file.name,
        outcome: 'done',
        output: name,
        sizeBefore: bytes.length,
        sizeAfter: out.length,
        note,
      };
      results.push(row);
      hooks.row?.(row);
      void written;
    } catch (err) {
      const row: FileResult = {
        input: file.name,
        outcome: 'failed',
        note: err instanceof Error ? err.message : String(err),
      };
      results.push(row);
      hooks.row?.(row);
    }
  }

  const report = buildReport(results);
  const text = reportText(report, macro.name);
  let reportFile: string | undefined;
  try {
    reportFile = await deps.write(folder, 'report.txt', new TextEncoder().encode(text), inputs);
  } catch (err) {
    logCaught('macros-run.ts runMacro', err);
    // a report that cannot be written is still a report on screen
  }
  return { report, reportText: text, folder, reportFile };
}

/** The folder a macro's results go in: beside the source, unless it says otherwise. */
export function defaultOutputDir(macro: Macro, sourceFolder: string): string {
  if (macro.outputDir) return macro.outputDir;
  const clean = sourceFolder.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  const base = parts.pop() || clean;
  const parent = parts.join('/') || (clean.startsWith('/') ? '/' : '.');
  return `${parent === '/' ? '' : parent}/${outputFolderName(base, macro.name)}`;
}

export type { Outcome };
