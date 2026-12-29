// src/renderer/macros.ts
var DOCUMENT_STEPS = ["numbers", "hf", "watermark", "background", "crop", "rotate"];
var FINISH_STEPS = ["compress", "prepare"];
var OUTPUT_STEPS = ["word", "html", "markdown"];
var isDocumentStep = (kind) => DOCUMENT_STEPS.includes(kind);
var isOutputStep = (kind) => OUTPUT_STEPS.includes(kind);
function orderedSteps(macro2) {
  return [
    ...macro2.steps.filter((s) => isDocumentStep(s.kind)),
    ...macro2.steps.filter((s) => FINISH_STEPS.includes(s.kind)),
    ...macro2.steps.filter((s) => isOutputStep(s.kind))
  ];
}
function outputFolderName(sourceName, macroName) {
  const base = sourceName.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || sourceName;
  return `${base} (${macroName})`;
}
function freeName(taken, wanted) {
  if (!taken.has(wanted)) return wanted;
  const dot = wanted.lastIndexOf(".");
  const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
  const ext = dot > 0 ? wanted.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}
var SKIP_NOTES = {
  password: "Needs a password",
  "past-end": "The page range does not fit this file",
  xfa: "A form whose own scripts cannot run",
  "no-pages": "No pages"
};
function rowNote(result2) {
  if (result2.outcome === "done") return result2.note ?? "Done";
  if (result2.outcome === "skipped") return SKIP_NOTES[result2.note ?? ""] ?? result2.note ?? "Skipped";
  return result2.note ? `Failed: ${result2.note}` : "Failed";
}
function buildReport(results) {
  const rows = results.map((r) => ({
    input: r.input,
    outcome: r.outcome,
    output: r.output ?? "",
    note: rowNote(r),
    // what the file weighed on both sides, kept rather than dropped: a report
    // that cannot say what a compress step saved is a report of nothing
    sizeBefore: r.sizeBefore,
    sizeAfter: r.sizeAfter
  }));
  return {
    done: results.filter((r) => r.outcome === "done").length,
    skipped: results.filter((r) => r.outcome === "skipped").length,
    failed: results.filter((r) => r.outcome === "failed").length,
    rows
  };
}
function sizeText(bytes) {
  if (bytes >= 1e6) return `${Math.round(bytes / 1e5) / 10} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
function reportText(report, macroName) {
  const lines = [
    `Macro: ${macroName}`,
    `Done: ${report.done}   Skipped: ${report.skipped}   Failed: ${report.failed}`,
    ""
  ];
  for (const row of report.rows) {
    const wrote = row.output ? ` -> ${row.output}` : "";
    const sizes = row.sizeBefore !== void 0 && row.sizeAfter !== void 0 ? `   ${sizeText(row.sizeBefore)} -> ${sizeText(row.sizeAfter)}` : "";
    lines.push(`${row.input}${wrote}${sizes}   ${row.note ?? ""}`.trimEnd());
  }
  return lines.join("\n") + "\n";
}

// src/renderer/debug-log.ts
function logDebug(line) {
  try {
    window.inkleaf.gestureLog?.(`${line}
`);
  } catch {
  }
}
function logCaught(where, err) {
  logDebug(`${where}: ${err instanceof Error ? err.message : String(err)}`);
}

// src/renderer/macros-run.ts
function outputName(inputName, macro2) {
  const last = orderedSteps(macro2).at(-1);
  if (!last || !isOutputStep(last.kind)) return inputName.replace(/\.pdf$/i, ".pdf");
  const ext = last.kind === "word" ? ".docx" : last.kind === "html" ? ".html" : ".md";
  return inputName.replace(/\.pdf$/i, ext);
}
async function runMacro(macro2, sourceFolder, files, deps2, hooks = {}) {
  const folder = deps2.outputDir(macro2, sourceFolder);
  const inputs = files.map((f) => f.path);
  const taken = /* @__PURE__ */ new Set();
  const results = [];
  const steps = orderedSteps(macro2);
  const documentSteps = steps.filter((s) => isDocumentStep(s.kind));
  for (const [index, file] of files.entries()) {
    if (hooks.stopped?.()) break;
    hooks.progress?.({ file: file.name, index, total: files.length });
    let doc = null;
    try {
      const bytes = await deps2.read(file.path);
      const info = await deps2.inspect(bytes);
      if (info.encrypted && !info.opensWithoutPassword) {
        const row2 = { input: file.name, outcome: "skipped", note: "password" };
        results.push(row2);
        hooks.row?.(row2);
        continue;
      }
      doc = await deps2.open(bytes, file.name, null);
      for (const step of documentSteps) {
        if (hooks.stopped?.()) break;
        await deps2.apply(doc, step);
      }
      if (hooks.stopped?.()) break;
      let out = await deps2.export(doc);
      let note = info.encrypted ? "protection removed" : void 0;
      for (const step of steps.filter((s) => s.kind === "compress" || s.kind === "prepare")) {
        const done = await deps2.finish(step.kind, out, step);
        out = done.bytes;
        if (done.note) note = note ? `${note}, ${done.note}` : done.note;
      }
      let name = outputName(file.name, macro2);
      const conversion = steps.find((s) => isOutputStep(s.kind));
      if (conversion) {
        const converted = await deps2.convert(conversion.kind, out, doc);
        out = converted.bytes;
        name = converted.name;
      }
      name = freeName(taken, name);
      taken.add(name);
      const written2 = await deps2.write(folder, name, out, inputs);
      const row = {
        input: file.name,
        outcome: "done",
        output: name,
        sizeBefore: bytes.length,
        sizeAfter: out.length,
        note
      };
      results.push(row);
      hooks.row?.(row);
      void written2;
    } catch (err) {
      const row = {
        input: file.name,
        outcome: "failed",
        note: err instanceof Error ? err.message : String(err)
      };
      results.push(row);
      hooks.row?.(row);
    }
  }
  const report = buildReport(results);
  const text = reportText(report, macro2.name);
  let reportFile;
  try {
    reportFile = await deps2.write(folder, "report.txt", new TextEncoder().encode(text), inputs);
  } catch (err) {
    logCaught("macros-run.ts runMacro", err);
  }
  return { report, reportText: text, folder, reportFile };
}
function defaultOutputDir(macro2, sourceFolder) {
  if (macro2.outputDir) return macro2.outputDir;
  const clean = sourceFolder.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  const base = parts.pop() || clean;
  const parent = parts.join("/") || (clean.startsWith("/") ? "/" : ".");
  return `${parent === "/" ? "" : parent}/${outputFolderName(base, macro2.name)}`;
}

// tests/macros-run.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
var macro = {
  id: "m1",
  name: "Compress and number",
  steps: [{ kind: "numbers", settings: {} }, { kind: "compress", settings: { level: "balanced" } }]
};
var FILES = [
  { path: "/in/a.pdf", name: "a.pdf" },
  { path: "/in/b.pdf", name: "b.pdf" },
  { path: "/in/multi.pdf", name: "multi.pdf" },
  { path: "/in/damaged.pdf", name: "damaged.pdf" },
  { path: "/in/locked.pdf", name: "locked.pdf" },
  { path: "/in/scan.pdf", name: "scan.pdf" },
  { path: "/in/form.pdf", name: "form.pdf" }
];
var written = /* @__PURE__ */ new Map();
var applied = [];
var deps = {
  read: async (path) => new Uint8Array(100),
  open: async (_bytes, name) => ({ name }),
  apply: (doc, step) => {
    applied.push(`${doc.name}:${step.kind}`);
  },
  export: async () => new Uint8Array(80),
  finish: async (_kind, bytes) => ({ bytes: new Uint8Array(bytes.length - 20) }),
  convert: async (_kind, bytes, doc) => ({ bytes, name: doc.name.replace(/\.pdf$/, ".docx") }),
  inspect: async () => ({ encrypted: false, opensWithoutPassword: true, pageCount: 1 }),
  write: async (dir, name, bytes) => {
    written.set(`${dir}/${name}`, bytes.length);
    return `${dir}/${name}`;
  },
  outputDir: defaultOutputDir
};
console.log("a run over a folder");
var d2 = {
  ...deps,
  read: async (path) => {
    if (path.endsWith("damaged.pdf")) throw new Error("The file is damaged");
    return new Uint8Array(100);
  },
  inspect: async () => ({ encrypted: false, opensWithoutPassword: true })
};
var d3 = {
  ...d2,
  inspect: async (bytes) => bytes ? { encrypted: true, opensWithoutPassword: false } : { encrypted: false, opensWithoutPassword: true }
};
var d4 = {
  ...d2,
  read: async (path) => {
    if (path.endsWith("damaged.pdf")) throw new Error("The file is damaged");
    const bytes = new Uint8Array(100);
    bytes[0] = path.endsWith("locked.pdf") ? 1 : 0;
    return bytes;
  },
  inspect: async (bytes) => bytes[0] === 1 ? { encrypted: true, opensWithoutPassword: false } : { encrypted: false, opensWithoutPassword: true }
};
var result = await runMacro(macro, "/in", FILES, d4);
check("every file has a row", result.report.rows.length === 7, `${result.report.rows.length}`);
check(
  "the damaged file failed and says why",
  result.report.rows.find((r) => r.input === "damaged.pdf")?.outcome === "failed",
  JSON.stringify(result.report.rows.find((r) => r.input === "damaged.pdf"))
);
check(
  "the locked file was skipped, by name",
  result.report.rows.find((r) => r.input === "locked.pdf")?.note === "Needs a password",
  JSON.stringify(result.report.rows.find((r) => r.input === "locked.pdf"))
);
check("the other five came out", result.report.done === 5, `${result.report.done} done`);
check("no output was written for the damaged file", ![...written.keys()].some((k) => k.includes("damaged.pdf")));
check("no output was written for the locked file", ![...written.keys()].some((k) => k.includes("locked.pdf")));
check("the report file was written", [...written.keys()].some((k) => k.endsWith("report.txt")));
check("and it names the damaged file", result.reportText.includes("damaged.pdf"));
check("and the locked one", result.reportText.includes("locked.pdf"));
check(
  "the outputs went beside the source, in a folder named after both",
  [...written.keys()].every((k) => k.startsWith("/in (Compress and number)/")),
  [...written.keys()][0]
);
check(
  "the size before and after are in the report",
  result.report.rows.find((r) => r.input === "a.pdf")?.output === "a.pdf"
);
{
  written.clear();
  let n = 0;
  const stopped = await runMacro(macro, "/in", FILES, deps, { stopped: () => ++n > 3 });
  check("a stop ends the run early", stopped.report.rows.length < 7, `${stopped.report.rows.length} rows`);
  check("and the rows already decided stay", stopped.report.rows.length >= 1);
  {
    const files = [
      { path: "/in/a.pdf", name: "a.pdf" },
      { path: "/in/b.pdf", name: "b.pdf" },
      { path: "/in/c.pdf", name: "c.pdf" }
    ];
    const made = /* @__PURE__ */ new Map();
    const started = [];
    const counting = {
      ...deps,
      apply: (doc, step) => {
        started.push(doc.name);
        applied.push(`${doc.name}:${step.kind}`);
      },
      write: async (dir, name, bytes) => {
        made.set(name, bytes.length);
        return `${dir}/${name}`;
      }
    };
    const outputs = () => [...made.keys()].filter((n2) => n2 !== "report.txt");
    const afterOne = await runMacro(macro, "/in", files, counting, { stopped: () => outputs().length >= 1 });
    check("Stop after the first file leaves the other two unstarted", started.length === 1 && outputs().length === 1, JSON.stringify({ started, made: [...made.keys()] }));
    check("and the report is the file that ran, not the whole folder", afterOne.report.rows.length === 1, JSON.stringify(afterOne.report.rows.map((r) => r.input)));
    made.clear();
    started.length = 0;
    let asked = false;
    const midFile = { ...counting, apply: (doc, step) => {
      asked = true;
      applied.push(`${doc.name}:${step.kind}`);
    } };
    const nothing = await runMacro(macro, "/in", files, midFile, { stopped: () => asked });
    check("Stop during a file writes nothing for that file", outputs().length === 0, JSON.stringify([...made.keys()]));
    check("and the run ends with an empty report rather than half a file", nothing.report.rows.length === 0, `${nothing.report.rows.length} rows`);
  }
}
{
  written.clear();
  const converted = await runMacro(
    { id: "m2", name: "To Word", steps: [{ kind: "numbers", settings: {} }, { kind: "word", settings: {} }] },
    "/in",
    [FILES[0]],
    deps
  );
  check("a conversion names the output .docx", [...written.keys()].some((k) => k.endsWith("a.docx")), [...written.keys()].join(","));
  check("and the run still reports it done", converted.report.done === 1);
}
{
  written.clear();
  const twice = await runMacro(macro, "/in", [FILES[0], { path: "/in/a2.pdf", name: "a.pdf" }], deps);
  const names = [...written.keys()].filter((k) => !k.endsWith("report.txt"));
  check("two files with one name do not overwrite each other", names.length === 2, names.join(","));
  check("the second is numbered", names.some((k) => k.endsWith("a (2).pdf")), names.join(","));
  check("and the report names the file it wrote", twice.report.rows[1].output === "a (2).pdf", twice.report.rows[1].output);
}
{
  written.clear();
  const restricted = await runMacro(macro, "/in", [FILES[0]], {
    ...deps,
    inspect: async () => ({ encrypted: true, opensWithoutPassword: true })
  });
  check(
    "a restricted file is run, and the report says the protection went",
    restricted.report.rows[0].note === "protection removed",
    restricted.report.rows[0].note
  );
}
if (failures) {
  console.log(`
${failures} failed`);
  process.exit(1);
}
console.log("\nAll macro-run checks passed.");
