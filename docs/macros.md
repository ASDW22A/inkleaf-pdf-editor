# Macros: run a set of steps over a folder of PDFs

**Status:** built. This is the page cited at `src/renderer/macros.ts:12` and
`src/renderer/macros-run.ts:5`, and it describes the app as it is today. The pieces are
`src/renderer/macros.ts` (a macro's shape, the order its steps run in, the report),
`macros-dialog.ts` (the builder), `macros-run.ts` (the runner), `macros-apply.ts` (one step
applied to one document), `src/main/main.ts:876-940` (where a macro is kept, and where its
outputs are written) and `src/renderer/app.ts:460` (`runMacroCommand`, the command). The test
is `tests/macros.mjs` (`node --experimental-strip-types tests/macros.mjs`).

---

## 0. In one line

A macro is a named list of steps, with each step's settings fixed when it is built, that runs
over a folder of PDFs: one output per input, into a new folder beside the source, with a
report that names every file that did not come out and why.

A macro is data, not a program. Its whole vocabulary is the eleven step kinds in §1 and the
settings those steps carry; nothing in a macro file is executed (§5).

---

## 1. What a step can be

Eleven kinds, in the groups the builder offers them in: six change the document, two finish
the file, and three change the file's type (the three conversions share a row below). The
group decides when the step runs, because the export is the seam in the middle: document steps
set what is drawn when the file is saved, finish steps work on the bytes that come out of that
save, and a conversion changes what kind of file it is.

| Step | What it does | Group | Runs |
| --- | --- | --- | --- |
| Page numbers | Numbers on the pages: style, position, size, the first number, and whether a cover is left unnumbered. | Change the document | before the export |
| Header and footer | Six slots of text across the top and bottom margins, with `{page}`, `{total}`, `{date}` and `{file}` filled in. | Change the document | before the export |
| Watermark | Words or a picture across the pages, with the window's position, scale, angle and opacity. | Change the document | before the export |
| Background | The same window as the watermark, behind the page instead of on top of it. | Change the document | before the export |
| Crop margins | One margin, in points, off each edge of every page (0 to 200). 0 means no crop. | Change the document | before the export |
| Rotate | Every page, 90° right, 180°, or 90° left. | Change the document | before the export |
| Compress | Light, Balanced or Smallest file. | Finish the file | after the export |
| Prepare to send | The Prepare to Send pass: flatten what the reader should only see, strip what the reader should not get. | Finish the file | after the export |
| Convert to Word / HTML / Markdown | The file comes out as `.docx`, `.html` or `.md`. | Finish the file | last |

The run always applies document steps, then finish steps, then the conversion, whatever order
they were added in (`orderedSteps`, `src/renderer/macros.ts:98`). The builder lists the steps
in the order they were added, so a compress added before a watermark still runs after it.

Two rules follow from that seam, and both are enforced when a step is added
(`canAddStep`, `src/renderer/macros.ts:64`):

- **Nothing may be added after a conversion.** A `.docx` has no pages to number.
- **Only one conversion can be in a macro.**

These are not steps, and a macro cannot hold them: Split, Merge and Print (one input to many
outputs, many inputs to one, and an interactive print dialog), and OCR, Password Protect,
Enhance and Repair, which exist in the app as commands of their own but have no step kind.
A repair is something you do to a single file, by hand: Tools › Repair a Damaged PDF…
(`src/shared/commands.ts:167`), or the Try to repair button offered when a file will not open.

---

## 2. Where macros live, and what is in the file

One JSON file per macro, in the app's own data folder, in a `Macros` folder beside Backups and
the folder index (`src/main/main.ts:876`). On Windows that is
`%APPDATA%\Inkleaf\Macros`. A macro is therefore a file you can copy to another machine or
send to someone.

The file is the macro, exactly (`serialiseMacro`, `src/renderer/macros.ts:226`):

```json
{
  "id": "macro-mc4x1a9b",
  "name": "Prepare and send as Word",
  "steps": [
    { "kind": "prepare", "settings": { "keepFormFillable": true } },
    { "kind": "word", "settings": {} }
  ]
}
```

| Field | What it is |
| --- | --- |
| `id` | A stable id, so a rename does not lose the macro's place. The builder saves the file as `<id>.json`. |
| `name` | What the run panel and `report.txt` call it. |
| `steps` | The steps in the order they were added. Each is a `kind` and its `settings`. |
| `outputDir` | Optional. Where the results go, when it is set. The builder does not set it (§3). |

`settings` is the object the single-file window returned, kept as it was returned
(`macros-apply.ts` then hands it to the document the same way the window would). A conversion
carries none: it has no settings, only a kind. A page range, where a window offers one, travels
inside the settings with everything else, and is read again for each file.

Three things the main process does with these files (`src/main/main.ts:876-912`):

- **The file name is reduced to a bare name.** `path.basename`, then anything that is not a
  word character, a dot or a hyphen becomes `_`, so a call cannot reach outside the `Macros`
  folder.
- **A macro is capped at 1 MiB** ("That macro is too large to keep.").
- **Every write goes through `writeFileSafely`** (`src/main/safe-write.ts`): a temp file beside
  the target, renamed over it, so a save that dies halfway cannot leave a broken macro. A file
  in the folder that cannot be read is left where it is, not deleted.

---

## 3. Writing and running one

**Where it is.** Tools › Run a Macro… (`src/shared/commands.ts:147`, command `macros`,
`src/renderer/app.ts:2117`), and the same entry in All Tools under Optimize.

**The builder** is a name, a folder, a list of steps, and Save or Run
(`macroBuilderDialog`, `src/renderer/macros-dialog.ts`):

1. **Name** the macro. The field suggests "Compress and number" as a placeholder.
2. **Choose a folder.** The native folder picker; the count of PDFs it found is shown under
   the button, and the path under that.
3. **Add steps** from the two rows of buttons: **Change the document** (Page numbers…, Header
   and footer…, Watermark…, Background…, Crop margins…, Rotate…) and **Finish the file**
   (Compress…, Prepare to send…, Convert to Word, Convert to HTML, Convert to Markdown).
   Each one opens the same window the single-file command opens, against a blank A4 page, so
   the preview shows what it would show with no document open. What you set there is kept as
   the step's settings; cancelling the window adds nothing. Crop margins and Rotate ask one
   small question of their own instead of opening the drag-a-box crop.
4. **Remove** a step with the × beside it.
5. **Save** writes the file and says so; **Run** starts the run. Both need a name, at least one
   step, and a folder ("Give the macro a name.", "Add at least one step.", "Choose a folder
   first.").

Saving keeps the macro as a file. The builder lists the macros already saved above the fields,
with **Open** beside the list: choosing one fills the builder with it, so a saved macro is
something you can come back to, not only a file to keep, copy or send.

**The run** (`runMacro`, `src/renderer/macros-run.ts:66`):

- The folder is listed first, every PDF in it and in its subfolders (up to 12 levels and 5000
  files; folders whose name starts with a dot, `node_modules`, `$RECYCLE.BIN` and System Volume
  Information are skipped).
- A panel opens, titled with the macro's name, showing the file being worked on and
  "12 of 40", and one line per file as soon as that file is decided. It has one button, Stop.
- Stop (or Esc) closes that panel and stops the run: the file being worked on is abandoned
  without writing anything, the files after it are never started, and the report covers the
  files already decided (`stopped`, `src/renderer/macros-run.ts:43`). A stop is not a failure -
  the rows already decided stay as they are.
- When the run ends, a Finished window says how many were done, skipped and failed, names the
  output folder, and offers Close and Open the folder.

**Where the results go.** A new folder beside the source, named after both:
`C:\Users\me\Invoices` becomes `C:\Users\me\Invoices (Compress and number)`. The folder is
created by the first write into it, and `report.txt` is written into it even when every file
failed. A macro file may carry an `outputDir` of its own, and then that is used instead; the
builder has no control for it.

**What the outputs are called.** The input's own name, or the converted extension when the
macro ends in a conversion. A name already taken in the output folder becomes `a (2).pdf`,
counting up while it is taken (`freeName`, `src/renderer/macros.ts:116`), so two files of the
same name from two subfolders both survive.

**The report** is on screen and in the folder. `report.txt` is written beside the outputs:

```
Macro: Compress and number
Done: 2   Skipped: 1   Failed: 0

a.pdf -> a.pdf   1.4 MB -> 1.4 MB   already compact
b.pdf -> b.pdf   2.1 MB -> 840 KB   Done
c.pdf   Needs a password
```

A row is the input, an arrow and the output when there is one, then what the file weighed
before and after when it came out, then what happened. The notes a row can carry:

| Note | Means |
| --- | --- |
| `Done` | The file came out. |
| `already compact` | A Compress step ran and the file did not get smaller. |
| `protection removed` | The file opened with a password and the copy does not have one. Only said when the file really had it. |
| `signature no longer holds` | A Prepare to send step ran on a signed file. |
| `Needs a password` | The file needs one to open, and a run cannot ask (§4). |
| `Failed: <message>` | A step threw; the message is the reason. |

---

## 4. When a macro or a file is damaged

**A damaged macro file.** A macro read from disk goes through `parseMacro`
(`src/renderer/macros.ts:196`), which refuses it with one of these, and nothing runs:

| The file | The refusal |
| --- | --- |
| is not JSON | That macro file is not readable JSON. |
| is not an object | That macro file is empty. |
| has no name | That macro has no name. |
| has no list of steps | That macro has no steps. |
| has a step with no `kind` | A step in that macro has no kind. |
| uses a kind this version does not know | That macro uses a step this version does not know: `<kind>`. |

It checks the shape, not the values. A step whose settings are nonsense is not refused by the
loader; the run falls back to the single-file default where there is one (Compress: Balanced;
Crop: no crop; Rotate: 90° right).

**A damaged PDF in the folder.** Each file is its own try/catch
(`src/renderer/macros-run.ts:104-146`), so one bad file is one row. A file that cannot be
opened, or a step that throws on it, is `Failed` with the message as the note, it gets no
output at all (bytes only reach the disk after every step of that file has succeeded), and the
other files still finish.

**A file with a password.** A run cannot open a dialog, so it asks the core first
(`core.inspect`): a file that needs a password to open is **skipped** and named in the report.
A file that opens with restrictions **is** processed, and its row says `protection removed`,
because the copy the run writes is a plain PDF. Nothing is re-encrypted afterwards, which is
why the row has to say it.

---

## 5. The security model

**A macro is data.** Loading one is `JSON.parse` and a shape check
(`src/renderer/macros.ts:196-225`). There is no scripting language, no expression, no formula,
no plugin, no URL and no program name anywhere in the format, and nothing in a macro file is
executed. The only verbs a macro has are the eleven step kinds in §1, and each of them can
only do that one command's job on the copy of a file being worked on.

**What a macro can read.** Only PDFs the app has already listed. The runner reads each input
through `app://inkleaf/@open` (`src/renderer/app.ts:495`), and that route answers 403 for any
path the app has not registered as readable (`src/main/main.ts:102-104`, `readableFiles`). The
folder listing is what registers them (`src/main/main.ts:777-805`), so a run reaches the files
in the folder it was run over and nothing else. It cannot open a network address, and it cannot
name a path outside that folder.

**What a macro can write.** Only through one handler, `macros:write-output`
(`src/main/main.ts:929`), and three things happen there: the output name is reduced to a bare
file name, a target that resolves to one of the run's own inputs is refused ("A run never
writes over one of its own files."), and the bytes go through `writeFileSafely`, which writes a
temp file beside the target and renames it over. So a run never overwrites the files it was
given, whatever the macro says, and a write that dies halfway leaves no half file.

**The one path a macro names itself** is `outputDir`. The builder never sets it and the default
is a new folder beside the source. A macro file written by hand, or one someone sends you, can
name any folder the app can write to, and the run will write there. It still cannot overwrite a
file it is reading. Treat the output folder in an unfamiliar macro the way you would treat any
file from someone else.

**What the app refuses to run:**

- a step kind this version does not know, and a step with no kind at all;
- a second conversion, or anything placed after a conversion;
- a macro with no name, or with no steps;
- a macro file larger than 1 MiB;
- a run with no folder;
- a file that needs a password to open (skipped, never prompted);
- any write whose target is one of the run's inputs.

**What a macro cannot do:** ask for a password; print; merge or split; OCR; set a password;
enhance; repair; touch the document you have open (the run opens its own copy of each file,
with no path, and saves nothing back); leave a file encrypted. A macro that ends in Prepare to
send does what that command does to each file, and the row says so. Whatever a macro does to
the files you give it, the report says.
