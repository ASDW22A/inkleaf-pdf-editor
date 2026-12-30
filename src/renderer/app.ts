// SPDX-License-Identifier: GPL-3.0-or-later
import { currentLocale, i18nMisses, isRtl, msg, t } from '../shared/i18n';
import { TextToolbar } from './text-toolbar';
import type { Macro } from './macros';
import { bootDone, bootPhase } from './boot-timing';
import { onFontsChanged } from './custom-fonts';
import { CONVERTIBLE, type CombineRequest, type MenuCommand, type OpenedFile, type RecentFile, type ShellJobRequest, type UpdateState } from '../shared/api';
import { combineListDialog } from './combine-order';
import { baseOf } from '../shared/shell-menu';
import { FindBar } from './find';
import { SearchPanel } from './search-panel';
import { CommentsPanel, NotePopup } from './notes';
import { OutlinePanel } from './outline';
import { printDocument } from './print';
import { compressDialog, decorDialog, imagesToPdf, pdfToImages, protectDialog, ToolHost } from './tools';
import { watermarkDialog } from './watermark';
import { documentProperties } from './doc-properties';
import { NO_DECOR } from './document';
import { DISCORD_URL, DONATE_URL, ISSUES_URL, REDDIT_URL, REPO_URL } from '../shared/config';
import { isMobile, supports } from '../shared/platform';
import { AutoSave, SaveState } from './autosave';
import { exportWithOverride } from './export-anyway';
import { Projections } from './projections';
import type { Box, PageRef } from './types';
import type { ReadingMode } from './viewer';
import { AppCommand, displayShortcut, MENU, MenuEntry } from '../shared/commands';
import { ChangeDetail, EditorDoc } from './document';
import { Editor } from './editor';
import { gestureLogRunning, installGestureLog, startGestureLog } from './gesture-log';
import { copySelectedText, onWholePageText, onWordsWanted, pageTextSelection, selectAllText } from './text-select';
import { actionFor, commandKey, keyOf, menuOverrides, onShortcutsChanged, showKey, StyleShortcut, toolKey } from './shortcuts';
import { SHAPES, SHAPE_TOOLS, paintShapeButton, rememberShape } from './shape-menu';
import type { ExportOptions, ExportResult } from './exporter';
import { boxLines, lineWidth, loadFontMetrics } from './fonts';
import { readableItems } from './shaped-text';
import { FormLayer, SignFieldRequest } from './forms';
import { sidebarResizer } from './side-resize';
import { XfaBar, XfaPages, xfaOf, xfaToRegularPdf } from './xfa';
import { core } from './core';
import { scriptsOf } from './xfa/scripting';
import { countSave } from './store-prompt';
import { askToSign, newFieldName, paintSignatureField, placeBox, recheckSignatures, SignatureBar, signatureLines, signaturePicture, signatureState, signBytes, signedFileBytes, showSignatureDetails } from './signatures-ui';
import { handlesFor, newId } from './geometry';
import { installCopyOrder } from './copy-order';
import { Inspector } from './inspector';
import {
  blankPdf, extractPages, insertBlankPage, insertPdfFiles, insertSourcePages, showWarnings, splitDocument, withUnlocked,
} from './page-tools';
import { logCaught } from './debug-log';
import type { PDFPageProxy } from './pdf';
import { chooseSignature } from './signature';
import { Thumbnails } from './thumbnails';
import { linkDialog as createLinkDialog } from './link-dialog';
import { mailtoUri, namedDestinationsIn } from './link-targets';
import type { ImageAnnot, LinkAnnot, TextAnnot, Tool } from './types';
import { pageRange } from './page-range';
import { LockedError, receiveCodeDialog, receiveFileDialog, secureShareDialog } from './secure-share';
import { setupRail } from './rail';
import { isPinned, itemOf, openCustomize, renderQat, togglePinned, type QatItem } from './qat';
import { createRibbon, type Ribbon } from './ribbon';
import { ReadMode } from './read-mode';
import { Ruler } from './ruler';
import { Snapshot } from './snapshot';
import { TextView } from './text-view';
import { confirmDialog, h, hydrateIcons, icon, imageFileToDataUrl, localizeStatic, isModalOpen, liveStatus, modal, pickImage, richText, toast, toastHook } from './ui';
import { EnhancedView, NEUTRAL, enhancePanel, enhancedCopy, isNeutral, type Enhance } from './enhance';
import { Viewer } from './viewer';
import { lastPage, rememberPage } from './reading-place';

const api = window.inkleaf;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const isMac = navigator.platform.toLowerCase().startsWith('mac');
document.documentElement.classList.add(isMac ? 'is-mac' : 'is-win');
let packaged = true;

/** Loads the PDF writer on first use, so it isn't part of start-up. */
async function exportPdf(target: EditorDoc, pageIds?: string[], options?: ExportOptions): Promise<ExportResult> {
  const { exportPdf } = await import('./exporter');
  return exportPdf(target, pageIds, options);
}

// --- tabs -------------------------------------------------------------------
// Each tab is one open document. Only the active one is on screen; the others
// keep their edits, undo history and scroll position until you come back.

interface Tab {
  id: string;
  doc: EditorDoc;
  scale: number | null;
  scrollTop: number;
  scrollLeft: number;
  /** Where it was (page from 0, plus how far down it: see viewer.readingPlace), for reopening it next time. */
  page: number;
  /** A place to go to the first time it's shown (last session's, or where the file was left). */
  pendingPage?: number;
  /** Two-page view read right to left; null until worked out (see readingDirection). */
  rtl: boolean | null;
}

const tabs: Tab[] = [];
let activeTab: Tab | null = null;
let doc: EditorDoc | null = null;
const getDoc = () => doc;

// --- core objects -----------------------------------------------------------

const viewer: Viewer = new Viewer($('#viewport'), $('#pages'), {
  hidden: () => editor.hidden(),
  coverOnly: () => editor.coverOnly(),
  selected: () => editor.selectedId(),
  selectedIds: () => editor.selectedIds(),
  // The Edit object tool draws the handles that resize a page picture and turn
  // it; Select draws a picture of his own with eight handles and no turning
  // knob, because that is what it does with a placed picture (editor.ts).
  // A selected text box shows its four corners in whatever tool has it: they
  // are the only thing that resizes it, and a corner says where the box is
  // (the object tool's set, which for a text box is the same four corners).
  handleSet: () => {
    const chosen = editor.selectedAnnot();
    if (chosen && (chosen.type === 'text' || chosen.type === 'replace')) return 'annot';
    return editor.tool === 'object' ? 'annot' : editor.tool === 'select' ? 'picture' : false;
  },
  // the outline follows the picture, not the file: a moved picture is a mark of
  // its own and the box the page used to draw it in is no longer where it is
  objectSelection: () => {
    const picked = editor.objectSelection;
    return picked ? editor.objectSelectionFor(picked.pageId) : null;
  },
  // a box catches several: each one gets its outline, wherever the object is now
  objectSelections: () => editor.placedSelections(),
  afterRender: (view) => {
    void forms.layout(view);
    findBar.layout(view);
    // an XFA page's words arrive a moment later; mark Find's hits once they're there
    if (xfaOf(doc)) void xfaPages.layout(view).then(() => findBar.layout(view));
    if (editor.text.active) editor.text.layout();
    editor.layoutGrips();
  },
});
const editor = new Editor(viewer, getDoc);
// a diagnostic that is off unless asked for (see gesture-log.ts)
installGestureLog({ editor, viewer, doc: getDoc });
const forms = new FormLayer(viewer, getDoc);
// XFA forms: laid out over their pages to be filled in (xfa.ts)
const xfaPages = new XfaPages(getDoc, (d) => d.markUnsaved(), (d) => void regrowForm(d), (d, el, field) => paintSignatureField(el, field, signatureState(d, trustedRoots),
  () => void tool(t('Couldn’t sign'), () => signWithCertificate(d, field)),
  () => void showSignatureDetails(d, trustedRoots, () => void sigBar.update(doc))),
  (d, submit) => void sendForm(d, submit));
const xfaBar = new XfaBar($('#workspace'), () => void run('save-regular'));
/** The system's trusted roots, for checking who signed a PDF (read once, when a signed PDF is first checked). */
const trustedRoots = () => api.trustedRoots();
const sigBar = new SignatureBar($('#workspace'), trustedRoots, (d) => void showSignatureDetails(d, trustedRoots, () => void sigBar.update(doc)));
let sigBarTimer = 0;
/**
 * Brings the note over the pages up to date once a change has landed in the
 * document's history: whether anything has changed since it was signed is read
 * from there, so it can't be known until the change is committed.
 */
function refreshSignatureBar() {
  clearTimeout(sigBarTimer);
  sigBarTimer = window.setTimeout(() => void sigBar.update(doc), 100);
}
/**
 * Documents whose file would lose a signature if it were written out again.
 * Auto-save leaves those alone: breaking a signature is the person's decision,
 * asked for when they save (see keepSignatures).
 */
const signedFiles = new WeakMap<EditorDoc, boolean>();
function wouldBreakSignature(target: EditorDoc): boolean {
  return signedFiles.get(target) === true;
}

/** Reads the file once, to know whether saving it would break a signature. */
function noteSignatures(target: EditorDoc) {
  void signatureState(target, trustedRoots).then((state) => {
    // an XFA form's answers are added after its bytes, which keeps its signatures
    const breaks = state.checks.length > 0 && !xfaOf(target);
    if (signedFiles.get(target) === breaks) return;
    signedFiles.set(target, breaks);
    if (target === doc) updateSaveState();
  }).catch(() => {});
}
// an XFA form can only keep what's typed into it: the other tools work on a regular copy
editor.canUseTool = (tool) => !xfaOf(doc) || tool === 'select' || tool === 'hand';
editor.addEventListener('locked', () => {
  if (xfaOf(doc)) toast(t('That tool can’t be used on an XFA form. Use File › Save as a Regular PDF to make a copy you can comment on, sign and edit.'), 'info', 7000);
});

// A click that asked to edit text and found none. On a scan there is no text to
// change until OCR has read it, so say so and offer the OCR the app already has
// instead of leaving the click with no answer at all. Asked once per page: after
// that a line of text says where the OCR lives.
const noTextPages = new Set<string>();
editor.addEventListener('textedit-none', (event) => {
  const { pageId } = (event as CustomEvent<{ pageId: string }>).detail;
  if (noTextPages.has(pageId)) {
    toast(t('This page is a picture of text. Tools › Recognise text (OCR) reads the words so you can change them.'), 'info', 7000);
    return;
  }
  noTextPages.add(pageId);
  void confirmDialog(
    t('This page has no text to edit'),
    t('It looks like a scan, so there are no words to change yet. Recognise text (OCR) reads them, and then you can search, copy and edit them. The page looks exactly the same afterwards.'),
    t('Recognise text…'),
  ).then((wanted) => { if (wanted) void run('ocr'); });
});
// A block that cannot be re-flowed safely: say so, rather than letting him type
// into something that will not lay itself out again.
const toldNoReflow = new Set<string>();
editor.addEventListener('textedit-noreflow', (event) => {
  const { pageId, reason } = (event as CustomEvent<{ pageId: string; reason?: 'mixed' | 'runsOff' | 'column' }>).detail;
  if (toldNoReflow.has(pageId)) return;
  toldNoReflow.add(pageId);
  const why = reason === 'mixed'
    ? t('This block mixes sizes or styles, so its words will not re-flow as one paragraph. Edit a line at a time here.')
    : reason === 'runsOff'
      ? t('This block runs off the edge of its column or page, so its words will not re-flow as one paragraph. Edit a line at a time here.')
      : t('This block is a column of separate lines rather than a paragraph, so the words will not re-flow. Edit a line at a time here.');
  toast(why, 'info', 8000);
});
const thumbs = new Thumbnails($('#thumbs'), viewer, getDoc);
thumbs.addEventListener('selectionchange', () => updatePageSelection());
const inspector = new Inspector($('#inspector'), editor, getDoc, (command) => run(command as Command));
const textToolbar = new TextToolbar(editor, viewer, getDoc);
const findBar = new FindBar(viewer, getDoc);

/**
 * Searching a whole folder (search-panel.ts). The files are listed by the main
 * process and streamed here through @open, the same route an opened file takes;
 * the reading itself is pageText, so a hit found in the panel is a hit Find
 * finds again once the file opens.
 */
const searchPanel = new SearchPanel(
  async (file) => {
    const res = await fetch(`app://inkleaf/@open?path=${encodeURIComponent(file.path)}`);
    if (!res.ok) throw new Error(`Couldn’t read “${file.name}” (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  },
  () => api.pickFolder(),
  (file, page) => void openFromSearch(file.path, page),
  // the stored text of a folder, kept in the app's own data folder by main
  {
    read: (folder) => api.readSearchIndex(folder),
    write: (folder, json) => api.writeSearchIndex(folder, json),
  },
);

/** Opens a file a folder search found, on the page the hit is on. */
async function openFromSearch(filePath: string, page: number) {
  const opened = await api.openPath(filePath).catch(() => null);
  if (!opened) {
    toast(t('That file could not be opened.'), 'error');
    return;
  }
  await openFileNow(opened);
  const doc = getDoc();
  const ref = doc?.pages[page];
  if (ref) viewer.scrollToPage(ref.id);
  const words = (document.querySelector('.search-input') as HTMLInputElement | null)?.value.trim();
  if (words) findBar.open(words);
}

onWordsWanted((pageId) => void viewer.layOutTextNow(pageId));
// a copy of the page's words comes out in reading order, not the drawing order
installCopyOrder();
// copying words from pages that aren't laid out (picked by Ctrl+A, or in the middle of a long drag)
onWholePageText(async (pageId) => {
  const ref = doc?.page(pageId);
  const pdf = ref && doc!.sources.get(ref.src)?.pdf;
  if (!ref || !pdf) return '';
  const content = await (await pdf.getPage(ref.index + 1)).getTextContent();
  // a shaped line is drawn back to front: read it the way it's meant
  return readableItems(content.items).map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
});
let userName = '';
const comments = new CommentsPanel($('#comments'), editor, viewer, getDoc, () => userName);
const bookmarks = new OutlinePanel($('#bookmarks'), viewer, getDoc, { busy: withBusy, progress });
new NotePopup(editor, viewer, getDoc);

// The View tab's reading tools and the Home tab's Snapshot. Each is its own
// small module; this is what ties it to the window, the document and the
// ribbon: Read Mode gives the page the screen, Text Viewer puts the page's
// words beside it, Ruler measures the page, and Snapshot copies a piece of it.
const readMode = new ReadMode($('#app'), () => {
  updateRibbon();
  requestAnimationFrame(() => viewer.layout());
});
const textView = new TextView(getDoc, viewer, () => updateRibbon());
$('#workspace').append(textView.el);
const ruler = new Ruler(viewer, $('#viewport'));
const snapshot = new Snapshot(viewer, $('#viewport'), () => updateRibbon());

// a font finishing loading changes how text measures and looks
onFontsChanged(() => {
  viewer.redraw();
  if (editor.text.active) editor.text.layout();
});

// --- busy indicator -------------------------------------------------------------

/** Engine mode (Android): told about changes so the native screens can follow. */
let engine: typeof import('./engine') | null = null;

let busyTimer = 0;
function busy(message: string | false) {
  clearTimeout(busyTimer);
  engine?.setBusy(message || null);
  const el = $('#busy');
  if (message === false) {
    el.hidden = true;
    return;
  }
  $('#busy-text').textContent = message;
  // only show it if the work takes long enough to notice
  busyTimer = window.setTimeout(() => (el.hidden = false), 250);
}

async function withBusy<T>(message: string, work: () => Promise<T>): Promise<T> {
  busy(message);
  try {
    return await work();
  } finally {
    busy(false);
  }
}

/** Updates the busy indicator's message while long work runs. */
function progress(message: string) {
  $('#busy-text').textContent = message;
  engine?.setBusy(message);
}

// --- auto-save ------------------------------------------------------------------

/** The failure each document has already been put on the desktop for. */
const notifiedOf = new WeakMap<EditorDoc, string>();

const autosave = new AutoSave({
  docs: () => tabs.map((t) => t.doc),
  busy: () => editor.text.active || editor.gesturing || isModalOpen(),
  write: async (target) => {
    const at = target.version();
    const { exportPdf, MissingFaceError, UnreadableTextError } = await import('./exporter');
    let bytes: Uint8Array;
    try {
      ({ bytes } = await exportPdf(target, undefined, { requireCleanUp: true }));
    } catch (err) {
      // in the background there is nobody to ask about text that would land as
      // shapes, so the write stops and the reason is said in words: the way
      // forward is File › Save, which asks
      if (err instanceof MissingFaceError || err instanceof UnreadableTextError) {
        throw new Error(t('Some text needs a font this computer doesn’t have.'), { cause: err });
      }
      throw err;
    }
    try {
      await api.save(target.path!, bytes);
    } catch (err) {
      // auto-save has no one to ask: leave the file alone and let the window
      // say the save did not go through
      if (isChangedOnDisk(err)) throw new Error(t('Another program changed this file. Save it to choose what happens.'), { cause: err });
      throw err;
    }
    target.markSaved(target.name, target.path, at);
  },
  // a signed PDF saved in the background would lose its signature unasked
  keepForPerson: wouldBreakSignature,
  // A background save that could not write is said out loud: a toast in the
  // window, and a notification on the desktop when the window is not the one
  // being looked at. A file he believes is saved, and isn't, is the worst
  // thing a background save can leave behind.
  failed: (target, message, fresh) => {
    // once for each new reason: a write that fails every few seconds must not
    // turn into a wall of the same sentence
    if (fresh) toast(t('Auto Save couldn’t write “{name}”: {reason} Save it from File › Save to choose what to do.', { name: target.name, reason: message }), 'error', 15000);
    // the desktop is told when the window is not the one being looked at, and
    // once per reason: the window itself is enough when it is in front
    const key = `${target.path ?? target.name}|${message}`;
    if (!document.hasFocus() && notifiedOf.get(target) !== key) {
      notifiedOf.set(target, key);
      void api.notify?.(t('InkLeaf PDF couldn’t save {name}', { name: target.name }), t('{reason} Save it from File › Save to choose what to do.', { reason: message }));
    }
  },
  changed: () => updateSaveState(),
});

/**
 * Display copies of pages whose own pictures have been moved: a move shows on
 * the page itself rather than as a copy laid over it (projections.ts). The file
 * is untouched, and the save re-applies the same placements to its bytes.
 */
const projections = new Projections({
  doc: () => doc,
  busy: () => editor.gesturing || isModalOpen(),
  changed: (srcId) => {
    // the page draws the picture itself again, in its new place
    viewer.clearHidden(srcId);
    editor.forgetPictures(srcId);
    viewer.invalidateSource(srcId);
    thumbs.schedule();
  },
});

const SAVE_LABELS: Record<SaveState, [string, string]> = {
  saved: ['check', msg('Saved')],
  saving: ['refresh-cw', msg('Saving…')],
  unsaved: ['circle', msg('Not saved')],
  off: ['circle', msg('Not saved')],
  new: ['circle', msg('Not saved yet')],
  error: ['info', msg('Couldn’t auto-save')],
};

/** A save that takes a moment is worth a label; one that takes a blink is not. */
const SAVING_LABEL_AFTER = 250;
let savingSince = 0;
let savingTimer = 0;

function updateSaveState() {
  const el = $('#save-state');
  if (!doc) {
    el.replaceChildren();
    return;
  }
  const state = autosave.state(doc);
  // "saving" also covers the quiet moment before a save starts, which lasts as
  // long as the debounce: showing "Saving…" then reads as the app being busy
  // for seconds when the write itself takes a blink. The label waits for the
  // write, but until it starts the answer is still only here, so the label
  // must say "Not saved" rather than keep the "Saved" of an earlier write.
  const quiet = state === 'saving' && !autosave.writing(doc);
  if (quiet) {
    clearTimeout(savingTimer);
    savingTimer = window.setTimeout(updateSaveState, 100);
  } else if (state === 'saving') {
    // A write that takes a blink isn't worth a label either.
    if (!savingSince) savingSince = performance.now();
    const waited = performance.now() - savingSince;
    if (waited < SAVING_LABEL_AFTER) {
      clearTimeout(savingTimer);
      savingTimer = window.setTimeout(updateSaveState, SAVING_LABEL_AFTER - waited);
      return;
    }
  } else {
    savingSince = 0;
    clearTimeout(savingTimer);
  }
  const shown = quiet ? 'unsaved' : state;
  const [iconName, label] = SAVE_LABELS[shown];
  el.dataset.state = shown;
  el.title = state === 'error' ? t('Auto-save failed: {message}', { message: autosave.error(doc) ?? '' })
    : state === 'new' ? (isMobile() ? t('Save this document once and InkLeaf PDF will keep saving it for you') : t('Save this document once (Ctrl+S) and InkLeaf PDF will keep saving it for you'))
      : doc.wasProtected && autosave.enabled ? t('Auto-save is paused for protected PDFs: saving would remove the protection')
        : wouldBreakSignature(doc) && autosave.enabled ? t('Auto-save is paused for signed PDFs: saving would break the signature')
          : autosave.enabled ? t('Changes are saved automatically') : t('Auto-save is off');
  el.replaceChildren(icon(iconName), h('span', {}, t(label)));
}

/** Offers back unsaved work from a session that didn't close normally. */
async function offerRecovery() {
  const found = await api.recoveries().catch((err) => { logCaught('app.ts offerRecovery', err); return []; });
  if (!found.length) return;
  const when = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const choice = await modal({
    title: t('Restore unsaved work?'),
    body: h('div', {},
      h('p', { class: 'modal-text' }, t('InkLeaf PDF didn’t close properly last time. These documents had changes that weren’t saved:')),
      h('ul', { class: 'recover-list' }, ...found.map((r) => h('li', {}, h('strong', {}, r.name), h('span', { class: 'recover-when' }, when(r.savedAt))))),
    ),
    buttons: [{ label: t('Discard'), value: 'discard', danger: true }, { label: t('Restore'), value: 'restore', primary: true }],
    dismissValue: 'later',
  });
  if (choice === 'later') return;
  for (const r of found) {
    if (choice === 'restore') {
      try {
        const bytes = await api.readRecovery(r.id);
        // reopened as a new document, so nothing overwrites the original
        // until you choose where to save it
        const restored = await EditorDoc.open(bytes, r.name.replace(/(\.pdf)?$/i, ' (recovered).pdf'), null);
        // it only exists in memory: keep it unsaved, and keep its recovery
        // copy until it's saved or closed
        restored.markUnsaved();
        autosave.adopt(restored, r.id);
        addTab(restored);
        continue;
      } catch (err) {
        toast(t('Couldn’t restore “{name}”: {message}', { name: r.name, message: (err as Error).message }), 'error', 7000);
        continue;
      }
    }
    api.clearRecovery(r.id);
  }
}

/**
 * Run a macro: build it, then run it over a folder, showing what it is doing
 * and what happened to each file. Nothing is written until every step of a file
 * has succeeded, and the inputs are only ever read.
 */
async function runMacroCommand(): Promise<void> {
  const { macroBuilderDialog } = await import('./macros-dialog');
  const { EditorDoc } = await import('./document');
  const { blankPdf } = await import('./page-tools');
  const { modal } = await import('./ui');

  const scratch = async () => EditorDoc.open(await blankPdf(595, 842), 'blank.pdf', null);
  const built = await macroBuilderDialog(scratch, toolHost);
  if (!built) return;

  if (!built.run) {
    const json = (await import('./macros')).serialiseMacro(built.macro);
    await api.writeMacro(`${built.macro.id}.json`, json);
    await modal({ title: t('Macro saved'), body: t('“{name}” is ready to run from Tools › Run a macro…', { name: built.macro.name }) });
    return;
  }

  await runMacroPanel(built.macro, built.folder);
}

/**
 * The panel and the run behind it, for a macro and a folder. It is apart from
 * the builder so a run can be started without one - and so the panel, and its
 * Stop, can be exercised on their own.
 */
async function runMacroPanel(macro: Macro, folder: string): Promise<void> {
  const { runMacro, defaultOutputDir } = await import('./macros-run');
  const { sizeText } = await import('./macros');
  const { EditorDoc } = await import('./document');
  const { modal, h } = await import('./ui');
  const listed = await api.scanFolder(folder);
  let stop = false;
  let done = 0;
  const rows = h('div', { class: 'macro-rows' });
  const line = h('p', { class: 'modal-text' }, t('Starting…'));
  let closePanel = () => undefined as void;
  const panelDone = new Promise<void>((resolve) => {
    void modal({
      title: macro.name,
      body: h('div', {}, line, rows),
      buttons: [{ label: t('Stop'), value: 'stop', primary: true }],
      dismissValue: 'stop',
      onOpen: (closeModal) => { closePanel = () => closeModal('stop'); },
    // Stop is the only way out of this panel, so closing it is the ask: the
    // run then stops at the next file or step boundary and the file in hand
    // writes nothing. Before this, the panel closed and the work went on.
    }).then(() => { stop = true; resolve(); });
  });

  const result = await runMacro(macro, listed.folder, listed.files, {
    read: async (path) => new Uint8Array(await (await fetch(`app://inkleaf/@open?path=${encodeURIComponent(path)}`)).arrayBuffer()),
    open: (bytes, name) => EditorDoc.open(bytes, name, null),
    export: async (d) => (await exportPdf(d)).bytes,
    finish: async (kind, bytes, step) => {
      const { core } = await import('./core');
      if (kind === 'compress') {
        const out = await core.compress(bytes, String(step.settings.level ?? 'balanced') as never);
        return { bytes: out.pdf, note: out.report.before > out.report.after ? undefined : 'already compact' };
      }
      const { prepare } = await import('./prepare-to-send');
      const out = await prepare(bytes, { keepFormFillable: step.settings.keepFormFillable !== false } as never);
      // the row says what the copy is not: a signature in it no longer holds,
      // and protection that was on the original is not on the copy
      // only what prepare actually did: it removes a password only when the
      // file had one, and the runner says so itself from the file's own state
      const notes = [out.report.kept.signatures ? 'signature no longer holds' : ''].filter(Boolean);
      return { bytes: out.bytes, note: notes.join(', ') };
    },
    convert: async (kind, bytes, d) => {
      const { loadPdf } = await import('./pdf');
      const loaded = await loadPdf(bytes);
      const progress = (_page: number, _total: number) => undefined;
      if (kind === 'word') {
        const { pdfToWord } = await import('./word');
        return { bytes: await pdfToWord(loaded, progress), name: d.name.replace(/\.pdf$/i, '.docx') };
      }
      const formats = await import('./export-formats');
      const out = kind === 'html' ? await formats.pdfToHtml(loaded, d.name, progress) : await formats.pdfToMarkdown(loaded, progress);
      return { bytes: new TextEncoder().encode(out), name: d.name.replace(/\.pdf$/i, kind === 'html' ? '.html' : '.md') };
    },
    apply: async (d, step) => {
      const { applyDocumentStep } = await import('./macros-apply');
      await applyDocumentStep(d, step);
    },
    inspect: async (bytes) => (await import('./core')).core.inspect(bytes),
    write: (dir, name, bytes, inputs) => api.writeMacroOutput(dir, name, bytes, inputs),
    outputDir: defaultOutputDir,
  }, {
    stopped: () => stop,
    progress: ({ file, index, total }) => { line.textContent = t('{file} — {done} of {total}', { file, done: index + 1, total }); },
    row: (r) => {
      done++;
      // a row that worked says what the file weighed on both sides
      const sizes = r.sizeBefore !== undefined && r.sizeAfter !== undefined
        ? ` · ${t('{before} → {after}', { before: sizeText(r.sizeBefore), after: sizeText(r.sizeAfter) })}`
        : '';
      rows.append(h('p', { class: `macro-row ${r.outcome}` }, `${r.input} — ${r.note ?? (r.outcome === 'done' ? t('Done') : r.outcome)}${sizes}`));
    },
  });

  // the panel has done its work: close it before the report, so the person is
  // never looking at a run that has already finished
  closePanel();
  await panelDone;
  await new Promise((r) => setTimeout(r, 200));
  const { report } = result;
  await modal({
    title: t('Finished'),
    body: h('div', {},
      h('p', { class: 'modal-text' }, t('{done} done, {skipped} skipped, {failed} failed.', { done: report.done, skipped: report.skipped, failed: report.failed })),
      h('p', { class: 'field-hint' }, result.folder)),
    buttons: [
      { label: t('Close'), value: 'close' },
      { label: t('Open the folder'), value: 'folder', primary: true },
    ],
    validate: (value) => {
      if (value === 'folder') api.showInFolder(result.folder);
      return true;
    },
  });
  void done;
}

const toolHost: ToolHost = {
  withBusy,
  progress,
  openBytes: async (bytes, name) => {
    addTab(await EditorDoc.open(bytes, name, null));
  },
  currentPageId: () => viewer.currentPageId,
};

function showError(title: string, err: unknown) {
  console.error(err);
  // the main process's errors arrive wrapped in Electron's own wording
  const message = isReadOnlyFolder(err) ? READ_ONLY_MESSAGE() : String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  void modal({ title, body: message });
}

// --- reacting to edits -------------------------------------------------------------

let redrawQueued = new Set<string>();
let redrawFrame = 0;

/** Other apps' marks deleted so far, to notice when the pages need drawing again without them. */
const othersDeleted = new WeakMap<EditorDoc, string>();

function onDocChange(event: Event) {
  if (!doc || event.target !== doc) return; // a background tab
  const { kind, pageIds } = (event as CustomEvent<ChangeDetail>).detail;
  // the file draws other apps' marks into the page itself, so deleting one
  // (or undoing that) means drawing the page again
  const deleted = [...doc.deletedOthers()].sort().join();
  if (deleted !== (othersDeleted.get(doc) ?? '')) {
    othersDeleted.set(doc, deleted);
    viewer.invalidate();
  }
  if (kind === 'pages' || kind === 'all') {
    viewer.syncPages();
    thumbs.sync();
    viewer.redraw();
    inspector.render();
    findBar.refresh();
    projections.schedule();
  }
  if (kind === 'annots' || kind === 'all') {
    for (const id of pageIds ?? []) redrawQueued.add(id);
    cancelAnimationFrame(redrawFrame);
    redrawFrame = requestAnimationFrame(() => {
      viewer.redraw([...redrawQueued]);
      redrawQueued = new Set();
    });
    thumbs.schedule();
    // a picture the page drew, moved or undone: the page has to be drawn again
    editor.forgetPictures();
    projections.schedule();
    // the grips on the box being typed in follow it as the words change its size
    editor.layoutGrips();
  }
  if (kind === 'forms' || kind === 'all') {
    forms.sync();
    // an answer being typed reaches the document before the field lets go,
    // so the indicator, the tab's dot and the window's close prompt have to
    // hear about it
    updateSaveState();
    reportDocumentState();
    document.querySelector('#tabs .tab.active')?.classList.toggle('dirty', !!doc?.dirty);
  }
  if (kind === 'xfa') {
    // an answer typed into an XFA form is unsaved work as it is typed; a change
    // to everything is announced by the forms branch above, not twice
    updateSaveState();
    reportDocumentState();
    document.querySelector('#tabs .tab.active')?.classList.toggle('dirty', !!doc?.dirty);
  }
  if (kind === 'xfa-restored') xfaPages.apply(doc);
  if (kind === 'decor' || kind === 'all') {
    viewer.redraw();
    thumbs.schedule();
  }
  if (kind === 'outline' || kind === 'pages' || kind === 'all') {
    if (sidePane === 'bookmarks') void bookmarks.render();
  }
  if (kind === 'annots' || kind === 'pages' || kind === 'all') sideBadges();

  // undo can remove the thing that was selected
  if (editor.selection && !editor.selectedAnnot()) editor.select(null);
  // a change to a signed PDF means its signatures no longer cover it: the note
  // over the pages must stop saying nothing has changed (read once the change
  // is in the history, which is when that becomes visible)
  refreshSignatureBar();
}

/**
 * The Pages panel says how many pages are picked: "3 pages selected" beside the
 * page count, and nothing at all while just one is (that's only the page you
 * are on).
 */
function updatePageSelection() {
  const el = $('#pages-selection');
  const count = thumbs.selectedPages().length;
  const many = count > 1;
  el.hidden = !many;
  el.textContent = many ? t('{count, plural, one {# page selected} other {# pages selected}}', { count }) : '';
}

function updateChrome() {
  $('#app').classList.toggle('no-doc', !doc);
  // the offer moves between the chip and the strip as the command bar comes and goes
  renderUpdateStrip();
  document.querySelectorAll<HTMLButtonElement>('[data-command="undo"]').forEach((b) => (b.disabled = !doc?.canUndo));
  document.querySelectorAll<HTMLButtonElement>('[data-command="redo"]').forEach((b) => (b.disabled = !doc?.canRedo));
  $('#zoom-label').textContent = `${Math.round(viewer.scale * 100)}%`;
  $('#sidebar-count').textContent = doc ? String(doc.pages.length) : '';
  updatePageSelection();
  updateSaveState();
  updatePager();
  renderTabs();
  updateRibbon();
  // the panel that reads the page follows the document, and the ruler the page
  textView.refresh();
  ruler.schedule();
  reportDocumentState();
  engine?.notify();
}

/** Tells the window whether there is unsaved work: its title dot and its close prompt. */
function reportDocumentState() {
  const dirtyTabs = tabs.filter((t) => t.doc.dirty);
  api.setDocumentState({
    title: doc?.name ?? '',
    dirty: !!doc?.dirty,
    path: doc?.path ?? null,
    dirtyCount: dirtyTabs.length,
    dirtyName: dirtyTabs[0]?.doc.name ?? '',
  });
}

function updatePager() {
  const input = $<HTMLInputElement>('#page-input');
  const total = doc?.pages.length ?? 0;
  const index = doc && viewer.currentPageId ? doc.pageIndex(viewer.currentPageId) : -1;
  if (document.activeElement !== input) input.value = index >= 0 ? String(index + 1) : '';
  $('#page-count').textContent = t('of {total}', { total });
}

// --- tab management -------------------------------------------------------------

function renderTabs() {
  const strip = $('#tabs');
  strip.replaceChildren(...tabs.map((tab) => {
    const close = h('button', { class: 'tab-close', title: t('Close tab'), 'aria-label': t('Close {name}', { name: tab.doc.name }) }, icon('x'));
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      void closeTab(tab);
    });
    const el = h('div', {
      class: `tab${tab === activeTab ? ' active' : ''}${tab.doc.dirty ? ' dirty' : ''}`,
      role: 'tab',
      tabindex: '0',
      title: tab.doc.path ?? tab.doc.name,
      'aria-selected': String(tab === activeTab),
    },
    icon('file-text'),
    // the name's own first strong letter picks its direction, so an Arabic
    // name reads right to left and an English one left to right
    h('span', { class: 'tab-name', dir: 'auto' }, tab.doc.name.replace(/\.pdf$/i, '')),
    h('span', { class: 'tab-dot', 'aria-hidden': 'true' }),
    close);
    el.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void closeTab(tab);
      }
    });
    el.addEventListener('pointerdown', (e) => dragTab(e, tab, el));
    el.addEventListener('click', () => activate(tab));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') activate(tab);
      // Ctrl+Shift+Left/Right moves the tab along, for anyone not using a mouse
      const step = e.ctrlKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
        ? (e.key === 'ArrowRight') !== (getComputedStyle(strip).direction === 'rtl') ? 1 : -1 : 0;
      if (step) {
        e.preventDefault();
        moveTab(tab, tabs.indexOf(tab) + step);
        strip.querySelectorAll<HTMLElement>('.tab')[tabs.indexOf(tab)]?.focus();
      }
    });
    return el;
  }));
}

/** Puts a tab at another place in the row (the order is kept for next session too). */
function moveTab(tab: Tab, to: number) {
  const from = tabs.indexOf(tab);
  to = Math.max(0, Math.min(tabs.length - 1, to));
  if (from < 0 || from === to) return;
  tabs.splice(from, 1);
  tabs.splice(to, 0, tab);
  renderTabs();
  reportSession();
}

/**
 * Dragging a tab along the row moves it, like in a browser: it follows the
 * pointer, and the others make room where it would go.
 */
function dragTab(e: PointerEvent, tab: Tab, el: HTMLElement) {
  if (e.button !== 0 || tabs.length < 2 || (e.target as HTMLElement).closest('.tab-close')) return;
  const strip = el.parentElement!;
  const rtl = getComputedStyle(strip).direction === 'rtl';
  const startX = e.clientX;
  let dragging = false;
  let target = tabs.indexOf(tab);
  const others = [...strip.querySelectorAll<HTMLElement>('.tab')].filter((x) => x !== el);
  // where the other tabs' middles are before any of them moves aside
  let centres: number[] = [];
  const move = (m: PointerEvent) => {
    const dx = m.clientX - startX;
    if (!dragging) {
      if (Math.abs(dx) < 6) return;
      dragging = true;
      el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      centres = others.map((other) => { const r = other.getBoundingClientRect(); return r.left + r.width / 2; });
    }
    el.style.transform = `translateX(${dx}px)`;
    // where it would land: after every tab whose middle it has passed
    const middle = el.getBoundingClientRect().left + el.offsetWidth / 2;
    const width = el.offsetWidth + 2;
    target = centres.filter((centre) => (rtl ? centre > middle : centre < middle)).length;
    // the tabs it has passed slide over to make room
    const from = tabs.indexOf(tab);
    others.forEach((other, i) => {
      const shift = from <= i && i < target ? -1 : target <= i && i < from ? 1 : 0;
      other.style.translate = shift ? `${(rtl ? -shift : shift) * width}px 0` : '';
    });
  };
  const done = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', done);
    window.removeEventListener('pointercancel', done);
    if (!dragging) return;
    for (const x of strip.querySelectorAll<HTMLElement>('.tab')) x.style.translate = '';
    el.style.transform = '';
    el.classList.remove('dragging');
    // (the strip is drawn afresh after this, so the tab is brought to the front last)
    if (target !== tabs.indexOf(tab)) moveTab(tab, target);
    activate(tab);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', done);
  window.addEventListener('pointercancel', done);
}

function activate(tab: Tab | null) {
  if (tab === activeTab && tab) return;
  if (editor.text.active) editor.text.finish();
  editor.select(null);
  editor.cancelPlacement();

  // remember where we were in the tab we're leaving (if it was ever laid out:
  // one left straight after opening still gets its first fit next time)
  if (activeTab && activeTab.scale === null) {
    activeTab.page = activeTab.pendingPage ?? activeTab.page;
  } else if (activeTab) {
    activeTab.page = activeTab.pendingPage ?? viewer.readingPlace() ?? activeTab.page;
    activeTab.scale = viewer.scale;
    activeTab.scrollTop = viewer.container.scrollTop;
    activeTab.scrollLeft = viewer.container.scrollLeft;
  }

  activeTab = tab;
  doc = tab?.doc ?? null;
  // once the page has settled, note what's open for next time
  setTimeout(reportSession, 800);
  // the Ask panel shows the conversation about this document
  if (askLoaded) void askLoaded.then((m) => m.refreshAsk());
  // each document has its own enhancement (or none)
  closeEnhance();
  enhanced.reset((doc && enhanceFor.get(doc)) ?? NEUTRAL);
  updateEnhanceButton();
  // show the viewer before laying pages out, so positions can be measured
  $('#app').classList.toggle('no-doc', !doc);
  renderUpdateStrip();
  forms.reset();
  thumbs.clearSelection();
  viewer.setRtl(tab?.rtl ?? false);
  viewer.setDoc(doc);
  thumbs.sync();
  if (tab && tab.rtl === null) {
    void readingDirection(tab.doc).then((rtl) => {
      tab.rtl ??= rtl;
      if (tab === activeTab) {
        viewer.setRtl(tab.rtl);
        updateChrome();
      }
    });
  }

  if (tab) {
    editor.setTool('select');
    if (tab.scale === null) {
      // first visit: fit the width, but don't blow small pages up to poster size
      requestAnimationFrame(() => {
        // already switched to another tab: this one is fitted when it's shown again
        if (tab !== activeTab || tab.scale !== null) return;
        viewer.fitWidth();
        if (viewer.scale > 1.25) viewer.setScale(1.25);
        viewer.container.scrollTop = 0;
        tab.scale = viewer.scale;
        goToPendingPage(tab);
        viewer.updateCurrentPage();
        updateChrome();
      });
    } else {
      viewer.scale = tab.scale;
      viewer.layout();
      viewer.container.scrollTop = tab.scrollTop;
      viewer.container.scrollLeft = tab.scrollLeft;
      goToPendingPage(tab);
      viewer.updateCurrentPage();
    }
  } else {
    void renderWelcome();
  }
  inspector.render();
  textToolbar.update();
  findBar.reset();
  xfaBar.update(doc);
  void sigBar.update(doc);
  renderSide();
  // the tab in front may already have pictures moved in it
  projections.schedule();
  updateChrome();
}

// --- last session ---------------------------------------------------------------------------
// The files open in this window, and the page each is on, so they can come
// back next time Inkleaf starts (desktop only; a setting).

let lastSession = '';
function reportSession() {
  if (!api.reportSession) return;
  if (activeTab && activeTab.pendingPage === undefined) activeTab.page = viewer.readingPlace() ?? 0;
  const state = {
    tabs: tabs.filter((tab) => tab.doc.path).map((tab) => ({ path: tab.doc.path!, page: tab.page })),
    active: activeTab?.doc.path ?? null,
  };
  const json = JSON.stringify(state);
  if (json === lastSession) return;
  lastSession = json;
  api.reportSession(state);
}

/** Where the file was left (last session's place, or last time's), the first time its tab is in front. */
function goToPendingPage(tab: Tab) {
  if (tab.pendingPage === undefined || tab !== activeTab) return;
  const place = tab.pendingPage;
  const last = tab.doc.pages.length - 1;
  const index = Math.min(Math.floor(place), last);
  const page = tab.doc.pages[index];
  tab.page = place;
  tab.pendingPage = undefined;
  // a file that has lost pages since goes to the top of its last page
  if (page) viewer.scrollToPage(page.id, false, index === Math.floor(place) ? place - index : 0);
}

/** Listens to a document the way every tab's document is listened to. */
function watchDoc(next: EditorDoc) {
  next.addEventListener('change', onDocChange);
  noteSignatures(next);
  next.addEventListener('history', () => {
    autosave.schedule(next);
    updateChrome();
    if (next === doc) {
      inspector.render();
      textToolbar.update(); // undo can bring back or take away a text box
      refreshSignatureBar();
    }
  });
}

function addTab(next: EditorDoc) {
  watchDoc(next);
  const tab: Tab = { id: newId('t'), doc: next, scale: null, scrollTop: 0, scrollLeft: 0, page: 0, rtl: null };
  const at = activeTab ? tabs.indexOf(activeTab) + 1 : tabs.length;
  tabs.splice(at, 0, tab);
  activate(tab);
  return tab;
}

/**
 * Puts a new copy of a tab's document in its place: the same name and file,
 * and the same page on screen. Used when a form is opened again with new data.
 */
function replaceTabDoc(old: EditorDoc, next: EditorDoc) {
  const tab = tabs.find((x) => x.doc === old);
  if (!tab) return;
  if (tab === activeTab) {
    tab.page = viewer.readingPlace() ?? tab.page;
    tab.pendingPage = tab.page;
    tab.scale = viewer.scale;
    tab.scrollTop = viewer.container.scrollTop;
    tab.scrollLeft = viewer.container.scrollLeft;
  }
  watchDoc(next);
  autosave.forget(old);
  projections.forget();
  tab.doc = next;
  if (tab === activeTab) {
    activeTab = null;
    activate(tab);
  } else {
    updateChrome();
  }
  old.destroy();
}

async function closeTab(tab: Tab): Promise<boolean> {
  if (tab.doc.dirty) {
    if (tab !== activeTab) activate(tab);
    const choice = await modal({
      title: t('Save changes to “{name}”?', { name: tab.doc.name }),
      body: t('Your changes will be lost if you don’t save them.'),
      buttons: [
        { label: t('Cancel'), value: 'cancel' },
        { label: t('Don’t save'), value: 'discard' },
        { label: t('Save'), value: 'save', primary: true },
      ],
    });
    if (choice === 'cancel') return false;
    if (choice === 'save' && !(await save())) return false;
  }
  rememberReadingPlace(tab);
  const index = tabs.indexOf(tab);
  if (index < 0) return true;
  tabs.splice(index, 1);
  autosave.forget(tab.doc);
  projections.forget();
  if (tab === activeTab) {
    activeTab = null;
    activate(tabs[Math.min(index, tabs.length - 1)] ?? null);
  } else {
    updateChrome();
  }
  tab.doc.destroy();
  return true;
}

/** Where a tab is, kept so the file opens there again next time. */
function rememberReadingPlace(tab: Tab) {
  const page = tab === activeTab && tab.scale !== null && tab.pendingPage === undefined
    ? viewer.readingPlace() ?? tab.page
    : tab.pendingPage ?? tab.page;
  rememberPage(tab.doc.path, fingerprintOf(tab.doc), page);
}

/** The ID a PDF carries inside it, the same for every copy of the file. */
function fingerprintOf(d: EditorDoc): string | null {
  return d.sources.get(d.mainSource)?.pdf.fingerprints?.[0] ?? null;
}

function cycleTab(step: 1 | -1) {
  if (tabs.length < 2 || !activeTab) return;
  const i = tabs.indexOf(activeTab);
  activate(tabs[(i + step + tabs.length) % tabs.length]);
}

// --- opening & saving ------------------------------------------------------------

/** Stores a small picture of page one for the welcome screen. */
async function rememberThumbnail(opened: EditorDoc) {
  // an XFA form's pages are HTML, and pdf.js would only draw a blank page
  if (!opened.path || xfaOf(opened)) return;
  try {
    const page = await opened.sources.get(opened.mainSource)!.pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 220 / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    api.setRecentThumb(opened.path, canvas.toDataURL('image/jpeg', 0.72));
  } catch (err) {
    logCaught('app.ts rememberThumbnail', err);
    // a missing thumbnail just shows a plain card
  }
}

/** Files being opened right now, so the same one arriving twice (a download, say) opens once. */
const opening = new Map<string, Promise<void>>();

async function openFile(file: OpenedFile) {
  const busy = file.path ? opening.get(file.path) : undefined;
  if (busy) await busy;
  const existing = file.path ? tabs.find((t) => t.doc.path === file.path) : null;
  if (existing) {
    activate(existing);
    if (file.then) await run(file.then);
    return;
  }
  if (!file.path) return openFileNow(file);
  const done = openFileNow(file).finally(() => opening.delete(file.path!));
  opening.set(file.path, done);
  return done;
}

/**
 * The bytes of a file the main process handed over by path rather than by
 * value (OpenedFile.stream): a big PDF goes from disk straight into this
 * process, so it is copied once instead of twice on the way here.
 */
async function readOpenedFile(file: OpenedFile): Promise<Uint8Array> {
  const res = await fetch(`app://inkleaf/@open?path=${encodeURIComponent(file.path ?? '')}`);
  if (!res.ok) throw new Error(`Couldn’t read “${file.name}” (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function openFileNow(file: OpenedFile) {
  if (!/\.pdf$/i.test(file.name)) {
    // a Word file, spreadsheet, picture…: turn it into a PDF first
    await convertFiles([{ name: file.name, data: file.data ?? new Uint8Array() }]);
    return;
  }
  try {
    if (!file.data) file = { ...file, data: await readOpenedFile(file) };
    bootPhase('read');
    const opened = await withBusy(t('Opening…'), async () => {
      return withUnlocked(file.data!, file.name, async (bytes, wasProtected, protection) => {
        const next = await EditorDoc.open(bytes, file.name, file.path);
        next.wasProtected = wasProtected;
        next.protection = protection;
        return next;
      });
    });
    if (!opened) return;
    bootPhase('parsed');
    const tab = addTab(opened);
    bootPhase('tab');
    // two frames on: the page is drawn and on the screen
    requestAnimationFrame(() => requestAnimationFrame(() => bootDone()));
    // back where it was: last session's place, or wherever it was left last time
    const page = file.page || lastPage(file.path, fingerprintOf(opened));
    if (page) tab.pendingPage = page;
    void rememberThumbnail(opened);
    // marks already in the file (InkLeaf's own from an earlier save, and
    // other apps') can be edited or deleted, and its comments become notes
    opened.adoptExistingMarks().catch((err) => { logCaught('app.ts adoptExistingMarks', err); })
      .then(() => opened.adoptExistingNotes())
      .then(() => opened.adoptExistingLinks())
      .then(() => {
        if (opened === doc) renderSide();
      }).catch((err) => { logCaught('app.ts adoptExistingNotesLinks', err); });
    if (opened.wasProtected) {
      toast(t('This PDF is protected: it doesn’t allow changes. Saving it will ask whether to keep the protection.'), 'info', 8000);
    }
    // an XFA form gets its own note over the pages (XfaBar)
    if (!xfaOf(opened) && await forms.hasFields()) {
      toast(t('This PDF has form fields. Click a field to fill it in.'), 'info');
    }
    // "Print with Inkleaf" or "Compress with Inkleaf" from File Explorer, once the pages are in place
    if (file.then) {
      const then = file.then;
      requestAnimationFrame(() => setTimeout(() => void run(then), 200));
    }
  } catch (err) {
    console.error(err);
    if (err instanceof LockedError) {
      await modal({ title: t('Couldn’t open this PDF'), body: err.message });
      return;
    }
    const choice = await modal({
      title: t('Couldn’t open this PDF'),
      body: t('“{name}” looks damaged. InkLeaf PDF can try to repair it into a new copy; the original isn’t touched.', { name: file.name }),
      buttons: [{ label: t('Close'), value: 'cancel' }, { label: t('Try to repair'), value: 'repair', primary: true }],
    });
    if (choice === 'repair') await tool(t('Couldn’t repair the PDF'), () => repairFile(file));
  }
}

/**
 * An XFA form as an ordinary PDF, in a new tab: the pages as filled in, which
 * every InkLeaf tool can then work on. The form itself is left as it is.
 */
async function saveRegular(form: EditorDoc) {
  const pdf = xfaOf(form);
  if (!pdf) {
    toast(t('This is already a regular PDF.'), 'info');
    return;
  }
  const bytes = await withBusy(t('Making a regular PDF…'), () => xfaToRegularPdf(pdf, (html) => api.htmlToPdf(html, { margin: 0 })));
  const copy = await EditorDoc.open(bytes, form.name.replace(/(\.pdf)?$/i, ' (regular).pdf'), null);
  copy.markUnsaved();
  addTab(copy);
  toast(t('Here’s a regular PDF copy of the form. Every tool works on it; save it to keep it.'), 'success', 7000);
}

/**
 * Flatten: the marks that are still PDF annotations become part of the page
 * itself, and the document is opened again from those bytes in the same tab, so
 * the next save writes the flattened file. Every mark drawn here is already
 * written into the page when the file is saved, so what is left to bake is what
 * a reader still treats as an annotation: text marks (Highlight, Underline,
 * Strike, Squiggly) and anything another app left in the file.
 *
 * Links stay links, comments stay comments, and form fields stay fillable: a
 * flattened link is a box that goes nowhere, a comment's words live in its
 * pop-up (drawing the icon alone would lose them), and a fillable form is what
 * someone who wants a static copy uses Prepare to Send for.
 */
async function flattenDoc(target: EditorDoc) {
  if (xfaOf(target)) {
    toast(t('This is an XFA form. Save it as a regular PDF first.'), 'info', 7000);
    return;
  }
  // a document with changes in it loses the history that could take them back,
  // so the person is told before it happens
  if (target.dirty && !(await confirmDialog(t('Flatten this document?'),
    t('Every annotation becomes part of the page, and that can’t be undone. Nothing is saved until you save.'), t('Flatten')))) return;
  const done = await withBusy(t('Flattening the annotations…'), async () => {
    const { flattenAnnotations } = await import('./pdf-clean');
    const { PDFDocument } = await import('pdf-lib');
    const written = (await exportWithOverride(target, undefined, { requireCleanUp: true }))?.bytes;
    if (!written) return null;
    const pdf = await PDFDocument.load(written);
    const report = flattenAnnotations(pdf);
    return { report, bytes: await pdf.save() };
  });
  if (!done) return;
  const next = await EditorDoc.open(done.bytes, target.name, target.path);
  next.markUnsaved();
  replaceTabDoc(target, next);
  const kept = done.report.comments || done.report.links;
  const said = done.report.flattened
    ? t('{count} annotations are part of the page now.', { count: done.report.flattened })
      + (kept ? ` ${t('Comments and links stay as they are: a comment’s words live in its pop-up, and a flattened link would go nowhere.')}` : '')
      + ` ${t('Nothing is saved until you save.')}`
    : t('There was nothing to flatten: the marks are already part of the page.');
  toast(said, done.report.flattened ? 'success' : 'info', 9000);
  if (done.report.missed.length) {
    toast(t('Some of them couldn’t be drawn and were left as they are: {kinds}.', { kinds: done.report.missed.join(', ') }), 'info', 9000);
  }
}

/**
 * A form whose own scripts added or took away rows ("Add another child"):
 * its data goes into the file and the form is laid out again from it, so
 * the new rows appear (pdf.js lays a form out once, from its data).
 */
let regrowing: Promise<void> = Promise.resolve();
function regrowForm(form: EditorDoc) {
  regrowing = regrowing.then(async () => {
    const pdf = xfaOf(form);
    const scripts = scriptsOf(pdf);
    const source = form.sources.get(form.mainSource);
    if (!pdf || !scripts || !source || !tabs.some((x) => x.doc === form)) return;
    const packets = await scripts.layoutPackets();
    if (!packets) return;
    const focused = focusedFormField();
    const bytes = await core.xfaSetPackets(source.bytes, [{ name: 'template', xml: packets.template }, { name: 'datasets', xml: packets.datasets }]);
    const next = await EditorDoc.open(bytes, form.name, form.path);
    next.xfaSaveBase = form.xfaSaveBase ?? source.bytes;
    // it follows something the person did (a row added, a box ticked)
    next.markUnsaved();
    refocusRun++;
    replaceTabDoc(form, next);
    if (focused) void refocusFormField(focused);
  }).catch((err) => showError(t('Couldn’t lay the form out again'), err));
}

interface FocusedField { name: string; index: number; start: number | null; was: Element }

/** The form field being typed in, by name and which of that name it is, to find it again after a new layout. */
function focusedFormField(): FocusedField | null {
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const box = active?.closest<HTMLElement>('.xfaLayer [xfaname]');
  const name = box?.getAttribute('xfaname');
  if (!active || !box || !name) return null;
  const index = [...document.querySelectorAll(`.xfaLayer [xfaname="${CSS.escape(name)}"]`)].indexOf(box);
  return { name, index, start: 'selectionStart' in active ? active.selectionStart : null, was: active };
}

/** Counts refocuses, so only the latest new layout's one runs. */
let refocusRun = 0;

/**
 * Puts the cursor back in that field once the new layout is drawn (Tab out
 * of a box that grew, say). It gives up if the person has put the cursor
 * somewhere else meanwhile, or another new layout has started.
 */
async function refocusFormField(at: FocusedField) {
  const run = ++refocusRun;
  for (let waited = 0; waited < 4000; waited += 100) {
    if (run !== refocusRun) return;
    const active = document.activeElement;
    // moved on by the person: still on the page, and not the old field
    if (active && active !== document.body && active !== at.was && active.isConnected) return;
    const box = [...document.querySelectorAll(`.xfaLayer [xfaname="${CSS.escape(at.name)}"]`)][at.index];
    const input = box?.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
    if (input && input !== at.was) {
      input.focus({ preventScroll: true });
      if (at.start !== null && !(input instanceof HTMLSelectElement)) {
        try { input.setSelectionRange(at.start, at.start); } catch { /* not a text box */ }
      }
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The text of an XML file, read as the encoding its first bytes say. */
function xmlText(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  return new TextDecoder().decode(data);
}

const NOT_XFA = () => t('Form data files work with XFA forms, the kind many government and tax forms are. This PDF isn’t one.');

/** Fills the form from an XML data file, then opens it again so the new answers are laid out. */
async function importFormData(form: EditorDoc) {
  if (!xfaOf(form)) {
    toast(NOT_XFA(), 'info', 7000);
    return;
  }
  const [file] = await api.pickFormData();
  if (!file) return;
  const { importXfaData } = await import('./xfa-data');
  const { bytes, otherForm } = await withBusy(t('Reading the form data…'), () => importXfaData(form, xmlText(file.data)));
  if (otherForm && !(await confirmDialog(t('Import this data?'),
    t('“{name}” seems to be data for a different form, so some or all of it may not show up. Import it anyway?', { name: file.name }), t('Import')))) return;
  if (form.dirty && !(await confirmDialog(t('Replace your answers?'),
    t('The answers in the form will be replaced with the ones in “{name}”. This can’t be undone, but nothing is saved until you save.', { name: file.name }), t('Replace')))) return;
  const next = await withBusy(t('Filling in the form…'), () => EditorDoc.open(bytes, form.name, form.path));
  next.markUnsaved();
  replaceTabDoc(form, next);
  toast(t('The answers from “{name}” are in the form. Save to keep them.', { name: file.name }), 'success', 6000);
}

/** The form's answers as an XML data file, the kind Acrobat's Export Data makes. */
async function exportFormData(form: EditorDoc) {
  if (!xfaOf(form)) {
    toast(NOT_XFA(), 'info', 7000);
    return;
  }
  const { exportXfaData } = await import('./xfa-data');
  const data = await withBusy(t('Exporting the form data…'), () => exportXfaData(form, false));
  const saved = await api.saveCopy(data, `${form.name.replace(/\.pdf$/i, '')}.xml`, 'xml');
  if (saved) toast(t('Form data saved.'), 'success');
}

async function newBlank() {
  const bytes = await blankPdf(595.28, 841.89);
  const untitled = tabs.filter((t) => /^Untitled( \d+)?\.pdf$/.test(t.doc.name)).length;
  addTab(await EditorDoc.open(bytes, untitled ? `Untitled ${untitled + 1}.pdf` : 'Untitled.pdf', null));
}

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const READ_ONLY_MESSAGE = () => t('InkLeaf PDF isn’t allowed to save in that folder, so nothing was saved. Use Save As and pick another folder, such as Documents.');
const isReadOnlyFolder = (err: unknown) => String((err as Error)?.message ?? err).includes('inkleaf:read-only-folder');
/** Another program wrote the file since this app last had it. */
const isChangedOnDisk = (err: unknown) => String((err as Error)?.message ?? err).includes('inkleaf:changed-on-disk');

/** Saves the active document. Resolves true if it ended up on disk. */
/**
 * A form's "send this form" button. By email: once the person agrees, the
 * form is saved and their email app opens with a new email to the form's
 * address, and the saved file is shown to attach (a link can't carry a file).
 * To a web address: InkLeaf never sends forms online, so it says how instead.
 */
async function sendForm(form: EditorDoc, submit: { target: string; format: string }) {
  if (form !== doc) return;
  const mail = /^mailto:/i.test(submit.target);
  if (!mail) {
    await modal({
      title: t('Send the Form'),
      body: h('p', {}, submit.target
        ? t('This button sends the form to {address}. InkLeaf doesn’t send anything online: save the form and send it the way its instructions say.', { address: submit.target })
        : t('This button sends the form somewhere. InkLeaf doesn’t send anything online: save the form and send it the way its instructions say.')),
      buttons: [{ label: t('OK'), value: 'ok', primary: true }],
    });
    return;
  }
  const [address = '', query = ''] = submit.target.slice('mailto:'.length).split('?');
  const to = decodeURIComponent(address).replace(/[^A-Za-z0-9._%+@,-]/g, '');
  const answer = await modal({
    title: t('Email the Form'),
    body: h('p', {}, to
      ? t('This button emails the filled form to {address}. InkLeaf saves it first, then opens your email app with a new email; attach the saved form to it.', { address: to })
      : t('This button emails the filled form. InkLeaf saves it first, then opens your email app with a new email; attach the saved form to it.')),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Save and Email'), value: 'email', primary: true }],
  });
  if (answer !== 'email' || !(await save())) return;
  const subject = new URLSearchParams(query).get('subject') || form.name.replace(/\.pdf$/i, '');
  const name = form.path ? form.path.split(/[\\/]/).pop() ?? form.name : form.name;
  const e = encodeURIComponent;
  api.openExternal(`mailto:${e(to).replace(/%40/g, '@').replace(/%2C/g, ',')}?subject=${e(subject)}&body=${e(t('The filled form is attached: {name}', { name }))}`);
  if (form.path) api.showInFolder(form.path);
  toast(t('Attach {name} to the email.', { name }), 'info', 8000);
}

async function save(saveAs = false): Promise<boolean> {
  if (!doc) return false;
  if (editor.text.active) editor.text.finish();
  const current = doc;
  // the snapshot a save records is taken again just before the bytes are made
  // (beforeWrite), so it is the state the file is written from. This one stands
  // for every path that does not tell us when that is.
  let at = current.version();
  try {
    const kept = await keepSignatures(current);
    if (kept === false) return false;
    // a protected file's protection lives in its own bytes alone, and a save
    // builds the file afresh: asked before the first save that would take it
    // away, and the answer decides where the bytes go (see askAboutProtection)
    const protection = current.protection ? await askAboutProtection(current, saveAs) : 'strip';
    if (protection === 'cancel') return false;
    // written out again, a signed PDF no longer holds its signatures, and the
    // boxes on its pages would still say who signed it. An XFA form is the
    // exception: its answers are added after the original bytes, which keeps
    // its signatures (see keepSignatures)
    const brokeSignatures = !kept && !xfaOf(current) && (await signatureState(current, trustedRoots)).checks.length > 0;
    const exported = kept
      ? { bytes: kept, warnings: [] as string[] }
      : await withBusy(t('Saving…'), () => exportWithOverride(current, undefined, { requireCleanUp: true, beforeWrite: () => { at = current.version(); }, dropSignatureBoxes: brokeSignatures }));
    // in an unpackaged build a test may hold the save here, between the
    // snapshot above and the write below, so it can prove an answer typed in
    // that window still leaves the document dirty. A packaged build has no
    // such channel, so this is a no-op there.
    if (!exported) return false;
    const { bytes, warnings } = exported;
    await api.devSaveHold?.();
    if (protection === 'keep') return await saveKeepingProtection(current, bytes, warnings, saveAs, at);
    // the file is written out unprotected, so it isn't protected any more
    if (current.protection) current.wasProtected = false;
    let path = current.path;
    if (!saveAs && path) {
      try {
        await withBusy(t('Saving…'), () => api.save(path!, bytes));
      } catch (err) {
        if (isChangedOnDisk(err)) {
          // another program's work is on the other side of this save: it is
          // not ours to throw away without being asked
          const choice = await modal({
            title: t('Another program changed this file'),
            body: t('“{name}” was changed by another program while you had it open. Saving now would replace those changes with yours.', { name: current.name }),
            buttons: [
              { label: t('Save a Copy…'), value: 'copy', primary: true },
              { label: t('Save Over It'), value: 'over' },
              { label: t('Cancel'), value: 'cancel' },
            ],
          });
          if (choice === 'cancel') return false;
          if (choice === 'copy') {
            path = await api.saveAs(bytes, current.name);
            if (!path) return false;
          } else {
            await withBusy(t('Saving…'), () => api.save(path!, bytes, true));
          }
        } else if (isReadOnlyFolder(err)) {
          // a folder InkLeaf may only read, such as Downloads in the Flatpak:
          // say so and offer Save As straight away instead of just failing
          toast(READ_ONLY_MESSAGE(), 'info', 9000);
          path = await api.saveAs(bytes, current.name);
          if (!path) return false;
        } else {
          throw err;
        }
      }
    } else {
      path = await api.saveAs(bytes, current.name);
      if (!path) return false;
    }
    current.markSaved(fileName(path), path, at);
    autosave.forget(current);
    void rememberThumbnail(current);
    toast(t('Saved “{name}”', { name: current.name }), 'success', 2600);
    void api.info().then((info) => countSave(!!info.store, (url) => api.openExternal(url)));
    suggestCompressing(current, bytes.length);
    await showWarnings(warnings);
    if (brokeSignatures) await reopenSaved(current, bytes, path);
    return true;
  } catch (err) {
    showError(t('Couldn’t save'), err);
    return false;
  }
}

/** What a save does about a protected PDF's protection, once the person has said. */
const protectionAnswers = new WeakMap<EditorDoc, 'keep' | 'strip'>();
/** The copy a kept protection was written to, so the next save goes there too. */
const protectedCopies = new WeakMap<EditorDoc, string>();

/**
 * A protected PDF's protection lives in its own bytes: saved with changes it
 * is written out again unprotected, and the file on disk is then no longer
 * locked. Asked before the first save that would do that, the way a signed
 * PDF is asked about its signatures, and the answer holds for the rest of the
 * session so a second save does what was chosen instead of asking again.
 */
async function askAboutProtection(target: EditorDoc, saveAs: boolean): Promise<'keep' | 'strip' | 'cancel'> {
  const known = protectionAnswers.get(target);
  if (known) return known;
  const choice = await modal({
    title: t('Save without the protection?'),
    size: 'md',
    body: t('“{name}” was protected: it doesn’t allow changes. Saved with your changes, it’s written out again without that protection, so the saved file is no longer restricted. Keep the protection to save a locked copy instead, and leave this file as it is.', { name: target.name }),
    buttons: [
      { label: saveAs ? t('Keep the Protection') : t('Keep Protection, Save a Copy'), value: 'keep', primary: true },
      { label: t('Save Without Protection'), value: 'strip', danger: true },
      { label: t('Cancel'), value: 'cancel' },
    ],
  });
  if (choice === 'cancel') return 'cancel';
  const answer = choice === 'keep' ? 'keep' : 'strip';
  protectionAnswers.set(target, answer);
  return answer;
}

/** The name a protected PDF's copy is offered under. */
const copyName = (name: string) => `${name.replace(/\.pdf$/i, '')} (copy, still protected).pdf`;

/**
 * Writes the bytes with the file's own protection put back on. The first save
 * of a protected file goes into a copy next to it, so the file that was
 * opened is left as it is, and the tab goes on with that copy.
 */
async function saveKeepingProtection(
  target: EditorDoc,
  bytes: Uint8Array,
  warnings: string[],
  saveAs: boolean,
  at: ReturnType<EditorDoc['version']>,
): Promise<boolean> {
  const lock = target.protection!;
  // the original's owner password isn't needed to open the file, so it isn't
  // known here: a fresh one keeps the restrictions on rather than leaving them
  // there for anyone to lift (core derives it from its own random seed)
  const locked = await withBusy(t('Protecting the copy…'), () => core.protect(bytes, { ...lock, ownerPassword: '' }));
  const known = protectedCopies.get(target);
  const overwrite = !saveAs && !!known && known === target.path;
  let copy: string;
  if (overwrite) {
    copy = known!;
    await withBusy(t('Saving…'), () => api.save(copy, locked, true));
  } else {
    const saved = await api.saveCopy(locked, saveAs ? target.name : copyName(target.name), 'pdf', target.path ?? undefined);
    if (!saved) return false;
    copy = saved;
    protectedCopies.set(target, copy);
  }
  target.markSaved(fileName(copy), copy, at);
  autosave.forget(target);
  void rememberThumbnail(target);
  toast(overwrite
    ? t('Saved “{name}”, still protected.', { name: fileName(copy) })
    : t('Saved a copy as “{name}”. The original is untouched and still locked.', { name: fileName(copy) }), 'success', 6000);
  await showWarnings(warnings);
  return true;
}

/**
 * A digitally signed PDF saved as it was opened keeps its own bytes, and so
 * its signatures. Saved with changes, it's rewritten and they no longer hold:
 * that's asked first. Returns the bytes to save, null to save as usual, or
 * false when the person would rather not. XFA forms are left alone: their
 * answers are added after the original bytes, which keeps signatures.
 */
async function keepSignatures(target: EditorDoc): Promise<Uint8Array | null | false> {
  if (xfaOf(target)) return null;
  const state = await signatureState(target, trustedRoots);
  if (!state.checks.length) return null;
  if (target.untouched) return signedFileBytes(target);
  const ok = await confirmDialog(t('Save without the signatures?'),
    t('This PDF is digitally signed. Saved with your changes, it’s written out again, so its {count, plural, one {signature} other {# signatures}} will no longer be valid. The signed original stays as it is if you use Save As and give the copy a new name.', { count: state.checks.length }),
    t('Save Anyway'));
  return ok ? null : false;
}

/** The signatures in the document, or a note that there are none. */
async function signatureDetails(target: EditorDoc) {
  const state = await withBusy(t('Checking the signatures…'), () => signatureState(target, trustedRoots));
  if (!state.checks.length && state.failed) {
    toast(t('InkLeaf couldn’t read the signatures in this PDF, so it can’t say whether there are any.'), 'info');
    return;
  }
  if (!state.checks.length) {
    toast(t('This PDF has no digital signatures.'), 'info');
    return;
  }
  await showSignatureDetails(target, trustedRoots, () => void sigBar.update(doc));
}

/**
 * Shows the file that was just saved, in place of the document it was made
 * from. A signed PDF saved with changes is a different file: its signatures no
 * longer hold and the boxes that showed them are gone, so the tab reads the
 * file on disk rather than the document as it was opened.
 */
async function reopenSaved(target: EditorDoc, bytes: Uint8Array, path: string) {
  const next = await EditorDoc.open(bytes, fileName(path), path);
  await next.adoptExistingNotes();
  await next.adoptExistingMarks();
  replaceTabDoc(target, next);
}

/**
 * Signs the document with a certificate and saves the signed copy, which
 * then takes the document's place in its tab. `fixedField` is an XFA form's
 * signature field (the form draws the box; the signature itself is
 * invisible in the PDF).
 */
async function signWithCertificate(target: EditorDoc, fixedField?: string) {
  if (editor.text.active) editor.text.finish();
  const state = await withBusy(t('Checking the signatures…'), () => signatureState(target, trustedRoots));
  if (fixedField && state.checks.some((c) => c.info.field === fixedField)) {
    await showSignatureDetails(target, trustedRoots, () => void sigBar.update(doc));
    return;
  }
  const form = !!xfaOf(target);
  if (state.checks.length && !target.untouched && !form && !(await confirmDialog(t('Sign a changed copy?'),
    t('This PDF is already signed, and it’s been changed since it was opened. Signing saves those changes too, so the earlier signatures will no longer be valid.'),
    t('Sign Anyway')))) return;
  const choice = await askToSign(state, () => api.pickCertificate(), fixedField ?? (form ? newFieldName(state) : undefined));
  if (!choice) return;

  let place: { field: string; page: number; rect: [number, number, number, number] | null };
  if (choice.where.kind === 'field') {
    place = { field: choice.where.field.field, page: choice.where.field.page ?? 0, rect: choice.where.field.rect };
  } else if (choice.where.kind === 'draw') {
    const spot = await placeBox(viewer);
    if (!spot) return;
    place = { field: newFieldName(state), page: Math.max(0, target.pageIndex(spot.pageId)), rect: spot.rect };
  } else {
    const current = viewer.currentPageId ? target.pageIndex(viewer.currentPageId) : 0;
    place = { field: fixedField ?? newFieldName(state), page: Math.max(0, current), rect: null };
  }

  const at = new Date();
  const signed = await withBusy(t('Signing…'), async () => {
    const r = place.rect;
    const picture = r ? await signaturePicture(r[2] - r[0], r[3] - r[1], signatureLines(choice.identity.details.name, at, choice.reason, choice.location), choice.picture) : undefined;
    // the file's own bytes when nothing's been changed, so earlier signatures stay valid
    if (target.untouched) return signBytes(signedFileBytes(target), choice, place, picture, at);
    const made = await exportWithOverride(target);
    // the person chose to wait: nothing is signed, and nothing is saved
    if (!made) return null;
    return signBytes(made.bytes, choice, place, picture, at);
  });
  if (!signed) return;
  const name = `${target.name.replace(/\.pdf$/i, '')} (signed).pdf`;
  const path = await api.saveAs(signed, name);
  if (!path) {
    toast(t('Not signed: nothing was saved.'), 'info');
    return;
  }
  const next = await EditorDoc.open(signed, fileName(path), path);
  if (!form) {
    await next.adoptExistingNotes();
    await next.adoptExistingMarks();
    await next.adoptExistingLinks();
  }
  recheckSignatures(next);
  replaceTabDoc(target, next);
  toast(t('Signed and saved as “{name}”.', { name: fileName(path) }), 'success', 5000);
}

const suggestedCompressing = new WeakSet<EditorDoc>();

/**
 * Scans saved at full scanner resolution make huge files (tens of megabytes
 * a page). Saving keeps what's in the file; Compress is what shrinks it, so
 * say so once per document when a file comes out that big.
 */
function suggestCompressing(target: EditorDoc, size: number) {
  const mb = size / 1048576;
  if (mb < 25 || mb / Math.max(1, target.pages.length) < 2 || suggestedCompressing.has(target)) return;
  suggestedCompressing.add(target);
  toast(t('“{name}” is {size} MB, mostly from pictures or scans stored at full size. Compress can make it much smaller.', { name: target.name, size: Math.round(mb) }), 'info', 9000);
}

/** Closing the window: save every tab with changes, one by one. */
/**
 * The window is closing with unsaved work. The question is the app's own
 * dialog, in the app's own words, not the system's message box: it has to look
 * like it comes from here, and read in the language the rest of the app is in.
 */
async function askBeforeClose(info: { count: number; name: string }) {
  const choice = await modal({
    title: t('Save changes?'),
    size: 'sm',
    body: h('div', {},
      h('p', {}, info.count > 1
        ? t('You have unsaved changes in {count} documents. Save them?', { count: info.count })
        : t('Do you want to save the changes you made to “{name}”?', { name: info.name })),
      h('p', { class: 'field-hint' }, t('Your changes will be lost if you don’t save them.'))),
    buttons: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Don’t save'), value: 'dont-save' },
      { label: t('Save'), value: 'save', primary: true },
    ],
  });
  api.closeAnswer?.(choice === 'save' || choice === 'dont-save' ? choice : 'cancel');
}

async function saveAllBeforeClose(): Promise<boolean> {
  await autosave.flush();
  for (const tab of tabs.filter((t) => t.doc.dirty)) {
    activate(tab);
    if (!(await save())) return false;
  }
  return true;
}

// --- signatures & images ---------------------------------------------------------

// --- enhancing pages ---------------------------------------------------------------------------

const enhanced = new EnhancedView(viewer);
/** Each open document keeps its own enhancement. */
const enhanceFor = new WeakMap<EditorDoc, Enhance>();
let enhanceOpen: HTMLElement | null = null;

function updateEnhanceButton() {
  const button = document.getElementById('enhance-toggle');
  button?.setAttribute('aria-pressed', String(enhanced.active || !!enhanceOpen));
}

function closeEnhance() {
  // on a phone the panel sits in its own sheet
  (enhanceOpen?.closest('.enhance-sheet') ?? enhanceOpen)?.remove();
  enhanceOpen = null;
  updateEnhanceButton();
}

function toggleEnhance() {
  if (enhanceOpen) return closeEnhance();
  const target = doc!;
  enhanceOpen = enhancePanel({
    view: enhanced,
    remember: (s) => {
      if (isNeutral(s)) enhanceFor.delete(target);
      else enhanceFor.set(target, s);
      updateEnhanceButton();
    },
    saveCopy: (s) => void saveEnhancedCopy(target, s),
    close: closeEnhance,
  });
  if (isMobile()) {
    // a sheet along the bottom; the pages stay in view above it, and can
    // still be scrolled and zoomed while the sliders move
    $('#modal-root').append(h('div', { class: 'modal-backdrop show enhance-sheet' }, enhanceOpen));
  } else {
    $('#workspace').append(enhanceOpen);
  }
  updateEnhanceButton();
  enhanceOpen.querySelector<HTMLElement>('.chip')?.focus();
}

/** Bakes the enhancement into a new PDF, in a new tab; the original stays as it was. */
async function saveEnhancedCopy(source: EditorDoc, s: Enhance) {
  await tool(t('Couldn’t enhance this PDF'), async () => {
    const bytes = await withBusy(t('Enhancing pages…'), async () => {
      const { bytes: current } = await exportPdf(source);
      return enhancedCopy(current, s, (done, total) => progress(t('Enhancing page {page} of {total}…', { page: Math.min(done + 1, total), total })));
    });
    const name = `${source.name.replace(/\.pdf$/i, '')} (enhanced).pdf`;
    const opened = await EditorDoc.open(bytes, name, null);
    opened.markUnsaved();
    closeEnhance();
    addTab(opened);
    const ocr = await confirmDialog(
      t('Enhanced copy ready'),
      t('Its pages are now pictures, so their text can’t be searched or copied yet. Recognise the text now?'),
      t('Recognise text'),
    );
    if (ocr) await tool(t('Text recognition didn’t work'), () => runOcr(opened));
  });
}

async function startSign() {
  // The dialog, not a pop-up menu beside the button: the menu closed on the
  // next press, so clicking Sign and then the page made and placed nothing.
  // The dialog draws, types, uploads or reuses a saved signature, and once it
  // answers the tool arms and the next click on the page places it.
  editor.setTool('select');
  const picked = await chooseSignature('signature');
  if (!picked || !doc) return;
  const asset = await doc.addAsset(picked);
  editor.startPlacement({ assetId: asset.id, width: 150, then: 'sign' });
}

/** A picture from the system clipboard, read the way this platform allows. */
async function clipboardPicture(): Promise<Blob | null> {
  if (api.clipboardPicture) {
    const found = await api.clipboardPicture().catch(() => null);
    return found ? new Blob([found.data as BlobPart], { type: found.type }) : null;
  }
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((ty) => ty.startsWith('image/'));
      if (type) return await item.getType(type);
    }
  } catch (err) {
    logCaught('app.ts clipboardPicture', err);
    // no permission, or nothing readable
  }
  return null;
}

/**
 * Pastes a copied picture or screenshot onto the page being read, in the
 * middle of what's on screen, ready to move, resize and turn. False if the
 * clipboard holds no picture.
 */
async function pastePicture(): Promise<boolean> {
  if (!doc || xfaOf(doc)) return false;
  const blob = await clipboardPicture();
  if (!blob || !doc) return false;
  let dataUrl: string;
  try {
    dataUrl = await imageFileToDataUrl(blob);
  } catch {
    toast(t('That picture couldn’t be read.'), 'error');
    return true;
  }
  const target = doc;
  const asset = await target.addAsset(dataUrl);
  const pageId = viewer.currentPageId ?? target.pages[0]?.id;
  const page = pageId ? target.page(pageId) : null;
  if (!page || target !== doc) return true;
  const angle = target.displayRotation(page);
  const box = target.viewBox(page);
  const shown = target.displaySize(page);
  // 96 dots per inch, like a screenshot shown at its real size, but never more than half the page
  let lw = (asset.width * 72) / 96, lh = (asset.height * 72) / 96;
  const fit = Math.min(1, (shown.width * 0.5) / lw, (shown.height * 0.5) / lh);
  lw *= fit;
  lh *= fit;
  const sideways = angle % 180 !== 0;
  const w = sideways ? lh : lw, h = sideways ? lw : lh;
  const centre = viewer.visibleCentre(page.id) ?? { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const x = Math.min(Math.max(centre.x - w / 2, box.x), box.x + box.w - w);
  const y = Math.min(Math.max(centre.y - h / 2, box.y), box.y + box.h - h);
  const annot: ImageAnnot = { id: newId('img'), type: 'image', angle, asset: asset.id, x, y, w, h };
  target.addAnnot(page.id, annot);
  target.commit();
  editor.setTool('select');
  editor.select({ pageId: page.id, id: annot.id });
  return true;
}

async function startImage() {
  editor.setTool('select');
  const dataUrl = await pickImage();
  if (!dataUrl || !doc) return;
  const asset = await doc.addAsset(dataUrl);
  const page = viewer.currentPageId ? doc.page(viewer.currentPageId) : doc.pages[0];
  const pageWidth = page ? doc.displaySize(page).width : 595;
  // treat the image as 96 dpi, but never wider than half the page
  const width = Math.min((asset.width * 72) / 96, pageWidth * 0.5);
  editor.startPlacement({ assetId: asset.id, width, then: 'image' });
}

forms.addEventListener('sign-field', async (event) => {
  const { pageId, rect } = (event as CustomEvent<SignFieldRequest>).detail;
  const dataUrl = await chooseSignature();
  if (!dataUrl || !doc) return;
  const asset = await doc.addAsset(dataUrl);
  const page = doc.page(pageId)!;
  const angle = doc.displayRotation(page);
  const sideways = angle % 180 !== 0;
  // fit the signature inside the field, keeping its proportions
  const ratio = asset.width / asset.height;
  const fieldW = sideways ? rect.h : rect.w, fieldH = sideways ? rect.w : rect.h;
  let lw = fieldW * 0.95, lh = lw / ratio;
  if (lh > fieldH * 0.9) {
    lh = fieldH * 0.9;
    lw = lh * ratio;
  }
  const w = sideways ? lh : lw, h = sideways ? lw : lh;
  const annot: ImageAnnot = {
    id: newId('img'), type: 'image', angle, asset: asset.id,
    x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h,
  };
  doc.addAnnot(pageId, annot);
  doc.commit();
  editor.setTool('select');
  editor.select({ pageId, id: annot.id });
});

// --- page commands -----------------------------------------------------------------

async function deletePages(ids: string[]) {
  if (!doc || !ids.length) return;
  if (ids.length >= doc.pages.length) {
    toast(t('A PDF needs at least one page.'), 'error');
    return;
  }
  if (ids.length > 1 && !(await confirmDialog(t('{count, plural, one {Delete # page?} other {Delete # pages?}}', { count: ids.length }), isMobile() ? t('You can undo this.') : t('You can undo this with Ctrl+Z.'), t('Delete'), true))) return;
  const first = doc.pageIndex(ids[0]) + 1;
  doc.deletePages(ids);
  thumbs.clearSelection();
  toast(ids.length === 1 ? (isMobile() ? t('Deleted page {page}. Tap Undo to bring it back.', { page: first }) : t('Deleted page {page}. Press Ctrl+Z to undo.', { page: first })) : t('{count, plural, one {Deleted # page.} other {Deleted # pages.}}', { count: ids.length }));
}

/**
 * Reverses the page order: the pages picked, or the whole document when none
 * are picked, which is what Foxit's Reverse does.
 */
function reversePages() {
  if (!doc) return;
  const picked = thumbs.selectedPages();
  const ids = picked.length ? picked : doc.pages.map((p) => p.id);
  if (ids.length < 2) {
    toast(t('A PDF needs at least two pages to reverse.'), 'info');
    return;
  }
  doc.reversePages(ids);
  toast(picked.length
    ? t('{count, plural, one {Reversed # page.} other {Reversed # pages.}}', { count: ids.length })
    : t('Reversed the page order.'));
}

/**
 * Copies pages, as a PDF, onto the app's own page clipboard. The copy is a file
 * of its own, so it is exported the way a save exports one, clean-up pass and
 * all: that pass re-reads the whole file, which takes a moment on a big one, so
 * the window says what it is doing, and it can refuse, so a refusal reaches the
 * reader in plain words instead of the menu going quiet.
 */
async function copyPages(ids: string[]) {
  const source = doc;
  if (!source || !ids.length) return;
  const { CleanUpRefused, ExportRefused } = await import('./exporter');
  let bytes: Uint8Array;
  try {
    const copy = await withBusy(t('Copying pages…'), () => exportWithOverride(source, ids, { requireCleanUp: true }));
    // the person chose to wait rather than write words no reader could find
    if (!copy) return;
    bytes = copy.bytes;
  } catch (err) {
    // the window gets words about the copy; the console keeps what threw, so a
    // report of it still says which line and which file
    const said = err instanceof CleanUpRefused
      // the copy had to be clean and could not be made so: the pages carry
      // something that still belongs to the pages left behind
      ? t('Nothing was copied. A link, a bookmark or a form field on these pages points at another page in the file, and a copy can’t carry that with it.')
      // the export itself says what is wrong and how out of it, in the reader's
      // language already: an XFA form, a page set with nothing in it
      : err instanceof ExportRefused ? t('Nothing was copied. {reason}', { reason: (err as Error).message })
        // anything else it trips over says nothing a reader can use
        : t('Nothing was copied. The file holds something a copy can’t take with it.');
    showError(t('Couldn’t copy those pages.'), new Error(said, { cause: err }));
    return;
  }
  // where the copy goes back to: straight after the last page that was copied
  const inOrder = [...ids].sort((a, b) => source.pageIndex(a) - source.pageIndex(b));
  const last = source.pageIndex(inOrder[inOrder.length - 1]);
  const done = await window.inkleaf.copyPages?.(bytes, ids.length, last + 1);
  if (!done?.ok) {
    toast(t('Couldn’t copy those pages.'), 'error');
    return;
  }
  // which pages went onto the clipboard, in the order the copy has them, so a
  // paste in this window can put their links back where they belong
  lastCopy = { doc: source, pageIds: inOrder };
  const first = source.pageIndex(ids[0]) + 1;
  toast(ids.length === 1
    ? t('Copied page {page}.', { page: first })
    : t('{count, plural, one {Copied # page.} other {Copied # pages.}}', { count: ids.length }));
}

/**
 * Inserts the pages on the app's page clipboard after the page they were copied
 * from, wherever the reader happens to be looking now, which is what Foxit does.
 * A copy taken in another file lands at the same place in this one: the nearest
 * thing this document has to where it came from. Nothing on the clipboard is not
 * an error: it says so and leaves the document alone.
 */
/** The pages the last copy in this window took, in the order the copy has them. */
let lastCopy: { doc: EditorDoc; pageIds: string[] } | null = null;

/**
 * The source a copy's pages live in, made the first time those pages are pasted
 * here and used again after that: a second paste of the same copy adds pages,
 * not another file called "Copied pages.pdf" to the document.
 */
const pastedSources = new WeakMap<EditorDoc, Map<string, string>>();

function clipFingerprint(data: Uint8Array): string {
  // enough to tell one copy from another: its length, and a hash of the bytes
  // sampled across it, which is all a clipboard needs to be recognised by
  let h = 0x811c9dc5;
  const step = Math.max(1, Math.floor(data.length / 2048));
  for (let i = 0; i < data.length; i += step) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${data.length}:${h.toString(36)}`;
}

async function pastedSource(target: EditorDoc, clip: { data: Uint8Array; name: string }): Promise<string> {
  let known = pastedSources.get(target);
  if (!known) {
    known = new Map();
    pastedSources.set(target, known);
  }
  const key = clipFingerprint(clip.data);
  const had = known.get(key);
  if (had && target.sources.has(had)) return had;
  const source = await target.addSource(clip.data, clip.name);
  known.set(key, source.id);
  return source.id;
}

/**
 * Puts the links of a copied run of pages back on the pages they came with. A
 * link that pointed at another page of the same copy now opens that page as it
 * sits in this document; one that pointed at a page left behind is left out,
 * because there is nothing here for it to open, and a link-shaped annotation
 * that opens nothing is a trap; a web or email address comes across as it is.
 */
function repasteLinks(target: EditorDoc, from: readonly string[], created: readonly PageRef[]) {
  const to = new Map(from.map((pageId, i) => [pageId, created[i]?.id] as const));
  created.forEach((page, i) => {
    for (const annot of target.annots(from[i]) ?? []) {
      if (annot.type !== 'link') continue;
      if (annot.target.kind === 'page') {
        const landed = to.get(annot.target.pageId);
        if (!landed) continue;
        target.addAnnot(page.id, { ...annot, id: newId('link'), target: { ...annot.target, pageId: landed } });
      } else {
        target.addAnnot(page.id, { ...annot, id: newId('link') });
      }
    }
  });
}

async function pastePages() {
  if (!doc) return;
  const clip = await window.inkleaf.pastePages?.();
  if (!clip || !clip.data?.length) {
    toast(t('There is nothing on the page clipboard yet. Copy a page first.'));
    return;
  }
  const target = doc;
  const at = Math.min(Math.max(0, Math.round(Number(clip.after) || 0)), target.pages.length);
  // a copy taken from this very document knows where each page came from, so
  // the links between the copied pages can be put back on the pages they came
  // with rather than left pointing at the ones they were copied from
  const from = lastCopy && lastCopy.doc === target && lastCopy.pageIds.length === clip.count ? lastCopy.pageIds : null;
  let created: PageRef[] = [];
  try {
    created = await withBusy(t('Pasting pages…'), async () => {
      const srcId = await pastedSource(target, clip);
      return insertSourcePages(target, srcId, at, {
        links: !from,
        then: from ? (pages) => repasteLinks(target, from, pages) : undefined,
      });
    });
  } catch (err) {
    toast(t('Couldn’t insert “{name}”: {message}', { name: clip.name, message: (err as Error).message }), 'error', 7000);
    return;
  }
  if (!created.length || target !== doc) return;
  // what came in is what the panel shows as picked, so the next thing done to
  // "the pages" is done to these
  viewer.scrollToPage(created[0].id);
  thumbs.select(created.map((p) => p.id));
}

thumbs.addEventListener('delete', (e) => deletePages((e as CustomEvent<string[]>).detail));
// The strip's own keys: Ctrl+C and Ctrl+V on a focused thumbnail copy and
// paste pages. Thumbnails.ts catches them before the window's shortcut
// handler sees them, so text and object copy keep their usual meaning
// everywhere else.
thumbs.addEventListener('copy-pages', () => void run('copy-pages'));
thumbs.addEventListener('paste-pages', () => void run('paste-pages'));
thumbs.addEventListener('insert-files', async (e) => {
  const { files, index } = (e as CustomEvent<{ files: File[]; index: number }>).detail;
  if (!doc) return;
  const picked = await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
  await withBusy(t('Inserting pages…'), () => insertPdfFiles(doc!, picked, index));
});
thumbs.addEventListener('move', async (e) => {
  const { ids, index } = (e as CustomEvent<{ ids: string[]; index: number }>).detail;
  doc?.movePages(ids, index);
});

// Right-clicking a page opens the same menu Foxit puts on a thumbnail, with the
// page actions this app has. A page outside the selection is picked first, so
// the menu always acts on what it is pointing at.
$('#thumbs').addEventListener('contextmenu', (e) => {
  if (!doc) return;
  const el = (e.target as HTMLElement).closest<HTMLElement>('.thumb');
  // the menu belongs to the panel, not to one thumbnail: on the panel's own
  // space it still opens, and the items that need a page say why they cannot
  // be pressed instead of vanishing
  if (el) thumbs.contextPage(el.dataset.pageId!);
  e.preventDefault();
  const count = thumbs.selectedPages().length;
  const several = count > 1;
  const noPage = !el;
  showMenu(null, [
    // Foxit's order on a page thumbnail: add, copy and paste, delete, extract,
    // rotate, then print; select all stays at the end where it has always been
    { label: t('Add'), icon: 'file-plus-2', command: 'insert-blank', disabled: noPage, submenu: () => [
      { label: t('Blank page'), icon: 'file-plus-2', command: 'insert-blank', action: () => run('insert-blank') },
      { label: t('Page from another file…'), icon: 'file-plus', command: 'insert-pdf', action: () => run('insert-pdf') },
    ] },
    { label: several ? t('Copy {count} pages', { count }) : t('Copy page'), icon: 'copy', hint: displayShortcut('Mod+C', isMac), command: 'copy-pages', disabled: noPage, action: () => run('copy-pages') },
    { label: t('Paste page'), icon: 'clipboard-paste', hint: displayShortcut('Mod+V', isMac), command: 'paste-pages', disabled: noPage, action: () => run('paste-pages') },
    'separator',
    { label: several ? t('Delete {count} selected pages', { count }) : t('Delete page'), icon: 'trash-2', command: 'delete-pages', action: () => run('delete-pages') },
    { label: t('Extract pages…'), icon: 'file-output', command: 'extract', action: () => run('extract') },
    'separator',
    { label: several ? t('Rotate {count} selected pages left', { count }) : t('Rotate page left'), icon: 'rotate-ccw', command: 'rotate-left', action: () => run('rotate-left') },
    { label: several ? t('Rotate {count} selected pages right', { count }) : t('Rotate page right'), icon: 'rotate-cw', command: 'rotate-right', action: () => run('rotate-right') },
    'separator',
    { label: several ? t('Print selected pages ({count})…', { count }) : t('Print…'), icon: 'printer', command: 'print', action: () => run('print') },
    'separator',
    { label: t('Select all pages'), icon: 'layout-grid', command: 'select-all-pages', action: () => run('select-all-pages') },
  ], { x: e.clientX, y: e.clientY });
});

function afterCurrentIndex() {
  if (!doc) return 0;
  const id = viewer.currentPageId;
  return id ? doc.pageIndex(id) + 1 : doc.pages.length;
}

// --- commands ------------------------------------------------------------------------

function isTyping() {
  const el = document.activeElement;
  return !!el?.closest('input, textarea, select, [contenteditable="true"]');
}

/**
 * Focus is in a box whose characters are the document's own words: a text box,
 * a form field, a field in an XFA form. Undo there means "undo my typing".
 *
 * A box the app owns — the page number, the find box, the zoom box — is not
 * that: undo and redo pressed while it has focus are for the document.
 */
function isTypingWords() {
  const el = document.activeElement;
  return !!el?.closest('.text-editor, .form-field, .xfaLayer input, .xfaLayer textarea, .xfaLayer select, .note-text');
}

type Command = AppCommand | 'prev-page' | 'next-page';

// --- reading direction ----------------------------------------------------------------
//
// Books bound on the right (Chinese, Japanese and Korean vertical text,
// Arabic, Hebrew…) read right to left, so their two-page view puts the first
// page of each pair on the right. Each document remembers its own choice;
// one never chosen follows what the PDF itself asks for, if anything.

const DIRECTIONS_KEY = 'inkleaf.rtl';

/** The documents someone chose a direction for, by file (or name), oldest first. */
function chosenDirections(): Record<string, boolean> {
  try {
    const saved = JSON.parse(localStorage.getItem(DIRECTIONS_KEY) ?? '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch (err) {
    logCaught('app.ts chosenDirections', err);
    return {};
  }
}

const directionKey = (d: EditorDoc) => d.path ?? `name:${d.name}`;

function rememberDirection(d: EditorDoc, rtl: boolean) {
  const all = chosenDirections();
  delete all[directionKey(d)];
  all[directionKey(d)] = rtl;
  // only the most recent few hundred are worth keeping
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete all[k];
  try { localStorage.setItem(DIRECTIONS_KEY, JSON.stringify(all)); } catch (err) {
    logCaught('app.ts rememberDirection', err); /* fine: it's just not remembered */ }
}

/** Whether a document reads right to left: as chosen before, or as the PDF says (its /Direction /R2L). */
async function readingDirection(d: EditorDoc): Promise<boolean> {
  const chosen = chosenDirections()[directionKey(d)];
  if (typeof chosen === 'boolean') return chosen;
  try {
    const prefs: unknown = await d.sources.get(d.mainSource)?.pdf.getViewerPreferences();
    const direction = prefs instanceof Map ? prefs.get('Direction') : (prefs as { Direction?: string } | null)?.Direction;
    return direction === 'R2L';
  } catch (err) {
    logCaught('app.ts readingDirection', err);
    return false;
  }
}

/** Only for XFA forms (xfa-data.ts). */
const FORM_DATA = new Set<Command>(['form-data-import', 'form-data-export']);

const NO_DOC_NEEDED = new Set<Command>([
  'new', 'open', 'about', 'shortcuts', 'close', 'close-tab', 'new-window', 'quit', 'fullscreen', 'devtools',
  'theme-system', 'theme-light', 'theme-dark', 'images-to-pdf', 'convert-to-pdf', 'check-updates', 'default-app', 'receive-code', 'receive-file', 'toggle-autosave', 'open-backups', 'open-github', 'open-discord', 'open-reddit', 'report-problem', 'donate', 'get-started',
  'web-to-pdf', 'scan-to-pdf', 'repair', 'unlock', 'ai-settings', 'all-tools', 'language', 'terms', 'privacy', 'link-pair',
  'app-settings', 'combine-files', 'toggle-ribbon', 'select-all', 'gesture-log',
  // a folder can be searched before any file is open
  'search-folder',
]);

/** Runs one of the bigger tools, turning failures into a readable dialog. */
async function tool(title: string, work: () => Promise<unknown>) {
  if (editor.text.active) editor.text.finish();
  try {
    await work();
  } catch (err) {
    showError(title, err);
  }
}

/**
 * Runs a command and then repaints the marks that say what is on. Every way in
 * - the ribbon, the classic bar, a menu, a key - comes through here, so a
 * control never keeps a mark the app has moved on from (the reading mode was
 * the one that did: Continuous stayed marked whatever was picked).
 */
async function run(command: Command) {
  try {
    return await runCommand(command);
  } finally {
    updateRibbon();
  }
}

async function runCommand(command: Command) {
  closeMenu();
  if (!supports(command)) return;
  if (isModalOpen() && !['undo', 'redo', 'copy', 'cut', 'paste', 'select-all'].includes(command)) return;
  if (!NO_DOC_NEEDED.has(command) && !doc) return;

  switch (command) {
    case 'new': return newBlank();
    case 'open': {
      const picked = await api.openDialog().catch((err) => (showError(t('Couldn’t open this file'), err), null));
      if (!picked) return;
      // each in its own tab, in the order picked; the last one ends up in front
      for (const file of picked.files) await openFile(file);
      if (picked.failed.length === 1) showError(t('Couldn’t open this file'), new Error(`${picked.failed[0].name}: ${picked.failed[0].message}`));
      else if (picked.failed.length) showError(t('Couldn’t open some of these files'), new Error(picked.failed.map((f) => `${f.name}: ${f.message}`).join('\n')));
      return;
    }
    case 'save': return void save();
    case 'save-as': return void save(true);
    case 'save-regular': return tool(t('Couldn’t make a regular PDF'), () => saveRegular(doc!));
    case 'document-properties': return void documentProperties(doc!);
    case 'form-data-import': return tool(t('Couldn’t import the form data'), () => importFormData(doc!));
    case 'form-data-export': return tool(t('Couldn’t export the form data'), () => exportFormData(doc!));
    case 'sign-certificate': return tool(t('Couldn’t sign'), () => signWithCertificate(doc!));
    case 'signatures': return tool(t('Couldn’t check the signatures'), () => signatureDetails(doc!));
    case 'close':
    case 'close-tab':
      if (activeTab) await closeTab(activeTab);
      else window.close();
      return;
    case 'next-tab': return cycleTab(1);
    case 'prev-tab': return cycleTab(-1);

    case 'new-window':
    case 'quit':
    case 'fullscreen':
    case 'devtools':
      return api.windowCommand(command);
    case 'theme-system':
    case 'theme-light':
    case 'theme-dark':
      return setTheme(command.slice(6) as ThemeSetting);

    case 'undo':
    case 'redo':
      if (isTypingWords()) return api.nativeEdit(command);
      if (editor.text.active) editor.text.finish();
      if (command === 'undo') doc!.undo();
      else doc!.redo();
      // the box the answer was typed in is still focused: it has to show the
      // value undo put back
      forms.sync(undefined, true);
      return;
    case 'copy':
    case 'cut':
    case 'paste':
      if (isTyping() || isModalOpen()) return api.nativeEdit(command);
      // words selected on the pages copy as plain text, every picked page's
      if (command === 'copy' && pageTextSelection()) {
        if (!(await copySelectedText())) api.nativeEdit('copy');
        return;
      }
      if (command === 'paste') return void pastePicture().then((done) => done || editor.paste());
      if (editor.copySelected(command === 'cut')) api.forgetClipboardPicture?.();
      return;
    case 'delete':
      if (isTyping()) return;
      if (!editor.deleteSelected() && thumbs.selected.size) void deletePages(thumbs.chosenPages());
      return;
    case 'duplicate': return void editor.duplicateSelected();
    case 'select-all-pages': return thumbs.selectAll();
    case 'select-all': {
      // in a box being typed into, its own text; in the page list, every page
      if (isTyping() || isModalOpen()) return api.nativeEdit('selectAll');
      if (!doc) return;
      if (document.activeElement?.closest('#thumbs, .thumbs')) return thumbs.selectAll();
      if (editor.tool !== 'select' && editor.tool !== 'highlight') editor.setTool('select');
      // every mark on the page in view; on a page with no marks, every word on
      // it, which is what Ctrl+A did before marks could be picked in numbers
      const pageId = viewer.currentPageId ?? doc.pages[0]?.id;
      const marks = pageId ? doc.annots(pageId).filter((a) => a.type !== 'other') : [];
      if (marks.length) {
        editor.selectMany(marks.map((a) => ({ pageId, id: a.id })));
        return;
      }
      return selectAllText(viewer.pagesEl);
    }

    case 'zoom-in': return viewer.setScale(nextZoom(1));
    case 'zoom-out': return viewer.setScale(nextZoom(-1));
    case 'zoom-reset': return viewer.setScale(1);
    case 'zoom-fit-width': return viewer.fitWidth();
    case 'zoom-fit-page': return viewer.fitPage();
    case 'toggle-sidebar':
    case 'toggle-inspector': {
      if (command === 'toggle-inspector' && narrowWindow()) {
        // a narrow window: the panel slides in over the page, and isn't remembered
        setPanelOver(!$('#app').classList.contains('inspector-over'));
        panelOpenedForSelection = false;
        return;
      }
      const cls = command === 'toggle-sidebar' ? 'sidebar-hidden' : 'inspector-hidden';
      const hidden = $('#app').classList.toggle(cls);
      if (isMobile()) {
        // on a phone the panels are drawers over the page: one at a time
        if (!hidden) $('#app').classList.add(cls === 'sidebar-hidden' ? 'inspector-hidden' : 'sidebar-hidden');
      } else {
        try { localStorage.setItem(`inkleaf.${cls}`, hidden ? '1' : ''); } catch (err) {
          logCaught('app.ts rememberPanelHidden', err); /* fine */ }
      }
      updatePanelButtons();
      viewer.layout();
      return;
    }

    case 'insert-pdf': {
      const files = await api.pickPdfs();
      if (files.length) await withBusy(t('Inserting pages…'), () => insertPdfFiles(doc!, files, afterCurrentIndex()));
      return;
    }
    case 'insert-scan': {
      // scanned pages go in after the page on screen
      const target = doc!;
      const at = afterCurrentIndex();
      const { scanDialog } = await import('./scan');
      const scanned = await scanDialog({ insert: true });
      if (!scanned) return;
      const had = target.pages.length;
      try {
        const bytes = await withBusy(t('Making the pages…'), () => scanned.make(progress));
        await withBusy(t('Inserting pages…'), () => insertPdfFiles(target, [{ name: 'Scan.pdf', data: bytes }], at));
      } catch (err) {
        return showError(t('Couldn’t add the scanned pages'), err);
      }
      // insertPdfFiles reports a file it can't use and carries on, so nothing may have come in
      if (target.pages.length <= had) return;
      if (target === doc) viewer.scrollToPage(target.pages[at].id);
      if (scanned.ocr) await tool(t('Text recognition didn’t work'), () => runOcr(target));
      return;
    }
    case 'insert-blank': {
      const page = await insertBlankPage(doc!, viewer.currentPageId);
      viewer.scrollToPage(page.id);
      return;
    }
    case 'extract':
      return extractPages(doc!, thumbs.chosenPages()).catch((err) => showError(t('Couldn’t extract pages'), err));
    case 'split':
      return splitDocument(doc!).catch((err) => showError(t('Couldn’t split the document'), err));
    case 'rotate-pages': return tool(t('Couldn’t turn those pages'), async () => {
      const { rotatePagesDialog } = await import('./rotate-pages');
      await rotatePagesDialog(doc!, toolHost, thumbs.chosenPages());
    });
    case 'rotate-left': return doc!.rotatePages(thumbs.chosenPages(), -90);
    case 'rotate-right': return doc!.rotatePages(thumbs.chosenPages(), 90);
    case 'delete-pages': return deletePages(thumbs.chosenPages());
    case 'reverse-pages': return reversePages();
    case 'move-pages': return tool(t('Couldn’t move those pages'), async () => {
      const { movePagesDialog } = await import('./page-arrange');
      await movePagesDialog(doc!, toolHost, thumbs.chosenPages());
    });
    case 'swap-pages': return tool(t('Couldn’t swap those pages'), async () => {
      const { swapPagesDialog } = await import('./page-arrange');
      await swapPagesDialog(doc!, toolHost, thumbs.chosenPages());
    });
    case 'resize-pages': return tool(t('Couldn’t resize those pages'), async () => {
      const { resizePagesDialog } = await import('./resize-pages');
      await resizePagesDialog(doc!, toolHost, thumbs.chosenPages());
    });
    case 'copy-pages': return copyPages(thumbs.chosenPages());
    case 'underline-text': return markSelectedWords('underline');
    case 'strike-text': return markSelectedWords('strike');
    case 'squiggly-text': return markSelectedWords('squiggly');
    case 'paste-pages': return pastePages();

    // Foxit's three page windows, and the files a PDF carries
    case 'rearrange-pages': return tool(t('Couldn’t rearrange the pages'), async () => {
      const { rearrangePagesDialog } = await import('./page-arrange');
      await rearrangePagesDialog(doc!);
    });
    case 'replace-page': return tool(t('Couldn’t replace the page'), async () => {
      const { replacePageDialog } = await import('./page-arrange');
      // the page's picture has to be drawn again: it is a different page now,
      // in the same place and under the same id
      if (await replacePageDialog(doc!, thumbs.chosenPages())) viewer.invalidate();
    });
    case 'interleave': return tool(t('Couldn’t interleave the two documents'), async () => {
      const { interleaveDialog } = await import('./page-arrange');
      await interleaveDialog(doc!);
    });
    case 'attachments': return tool(t('Couldn’t open the attachments'), async () => {
      const { attachmentsDialog } = await import('./attachments');
      await attachmentsDialog(doc!);
    });

    case 'prev-page':
    case 'next-page': {
      const index = viewer.currentPageId ? doc!.pageIndex(viewer.currentPageId) : 0;
      const target = doc!.pages[index + (command === 'next-page' ? 1 : -1)];
      if (target) viewer.scrollToPage(target.id);
      return;
    }

    case 'search-folder': {
      // the rail keeps its own column even when no file is open (styles.css)
      $('#app').classList.add('folder-search');
      showSide('search');
      return searchPanel.focus();
    }
    case 'find': {
      // text picked on the page becomes the search; text in a box being typed into doesn't
      const picked = isTyping() ? '' : window.getSelection()?.toString().trim();
      return findBar.open(picked && !picked.includes('\n') ? picked : undefined);
    }
    case 'print': {
      if (editor.text.active) editor.text.finish();
      try {
        const target = doc!;
        const current = Math.max(0, target.pages.findIndex((p) => p.id === viewer.currentPageId));
        await withBusy(t('Preparing to print…'), () => printDocument(target,
          (done, total) => progress(t('Preparing page {page} of {total} for printing…', { page: Math.min(done + 1, total), total })),
          current,
          // the pages picked in the thumbnails print as "Selected pages"
          thumbs.selectedIndices(),
          // the preview is a dialog of its own, so the busy cover steps aside for it
          () => busy(false)));
      } catch (err) {
        showError(t('Couldn’t print'), err);
      }
      return;
    }
    case 'enhance': return toggleEnhance();
    case 'compress': return tool(t('Couldn’t compress this PDF'), () => compressDialog(doc!, toolHost));
    case 'prepare-to-send': return tool(t('Couldn’t prepare the copy'), async () => (await import('./prepare-to-send')).prepareToSendDialog(doc!, toolHost));
    case 'flatten': return tool(t('Couldn’t flatten this PDF'), () => flattenDoc(doc!));
    case 'macros': return runMacroCommand();
    case 'protect': return tool(t('Couldn’t protect this PDF'), () => protectDialog(doc!, toolHost));
    case 'secure-share': return tool(t('Couldn’t lock this PDF'), () => secureShareDialog(doc!, toolHost));
    case 'receive-code': return receiveCodeDialog();
    case 'receive-file': return receiveFileDialog((data, name) => openFile({ name: /\.pdf$/i.test(name) ? name : `${name}.pdf`, path: null, data }), withBusy);
    case 'decor': return tool(t('Couldn’t add that'), () => decorDialog(doc!));
    case 'header-footer': {
      const current = Math.max(0, doc!.pages.findIndex((p) => p.id === viewer.currentPageId));
      return tool(t('Couldn’t add the header and footer'), async () => (await import('./header-footer')).headerFooterDialog(doc!, current));
    }
    case 'watermark':
    case 'background': {
      const current = Math.max(0, doc!.pages.findIndex((p) => p.id === viewer.currentPageId));
      return tool(t('Couldn’t add that'), () => watermarkDialog(doc!, command === 'background' ? 'background' : 'watermark', current));
    }
    case 'remove-watermark': return doc!.setDecor({ ...doc!.decor, watermark: null });
    case 'remove-background': return doc!.setDecor({ ...doc!.decor, background: null });
    case 'repeated-parts': return tool(t('Couldn’t look for repeated parts'), async () => {
      const { repeatedPartsDialog } = await import('./repeated-parts');
      const added = await repeatedPartsDialog(doc!, withBusy, progress);
      if (added) toast(t('{count, plural, one {Added # box. Undo takes it away.} other {Added # boxes. Undo takes them all away.}}', { count: added }), 'success');
    });
    case 'remove-decor': return doc!.setDecor(NO_DECOR);
    case 'images-to-pdf': return tool(t('Couldn’t make a PDF from those pictures'), () => imagesToPdf(toolHost));
    case 'toggle-ribbon': return setLayout(!usingRibbon(), true);
    case 'object-filter-all':
    case 'object-filter-text':
    case 'object-filter-image':
    case 'object-filter-shape':
    case 'object-filter-shading': {
      const filter = command.slice('object-filter-'.length) as 'all' | 'text' | 'image' | 'shape' | 'shading';
      if (editor.tool !== 'object') editor.setTool('object');
      editor.setObjectFilter(filter);
      return;
    }
    case 'combine-files': {
      const files = await api.pickPdfs(t('Choose the PDFs to combine'));
      if (files.length) await combineFiles({ name: files.length > 1 ? t('Combined.pdf') : files[0].name, files: files.map((f) => ({ ...f, path: null })) });
      return;
    }
    case 'convert-to-pdf': {
      const files = await api.pickConvertible();
      if (files.length) await convertFiles(files);
      return;
    }
    case 'convert-from-pdf': return tool(t('Couldn’t convert this PDF'), () => convertFromPdf(doc!));
    case 'web-to-pdf': return tool(t('Couldn’t make a PDF of that page'), webToPdf);
    case 'scan-to-pdf': return tool(t('Couldn’t make the scan'), scanToPdf);
    case 'repair': return tool(t('Couldn’t repair the PDF'), () => repairFile());
    case 'unlock': return tool(t('Couldn’t unlock the PDF'), unlockFile);
    case 'pdf-to-pdfa': return tool(t('Couldn’t make a PDF/A'), () => saveAsPdfA(doc!));
    case 'ai-settings': return tool(t('Couldn’t change the AI settings'), async () => void (await aiTools()).aiSettings());
    case 'ai-summarize': return tool(t('Couldn’t summarize this PDF'), async () => (await aiTools()).summarize(doc!, aiHost));
    case 'ai-translate': return tool(t('Couldn’t translate this PDF'), async () => (await aiTools()).translate(doc!, aiHost));
    case 'ai-ask': return tool(t('Couldn’t open Ask this PDF'), async () => (await askModule()).openAsk(askHost));
    case 'all-tools': return tool(t('Something went wrong'), openAllTools);
    case 'link-pair': return tool(t('Couldn’t connect'), async () => (await import('./link-ui')).linkDialog());
    case 'link-send': {
      const current = doc!;
      if (editor.text.active) editor.text.finish();
      return tool(isMobile() ? t('Couldn’t send it to the computer') : t('Couldn’t send it to the phone'), async () =>
        (await import('./link-ui')).sendToDevice(current.name, async () => {
          const made = await withBusy(t('Making PDF…'), () => exportWithOverride(current, undefined, { requireCleanUp: true }));
          // nothing to send when the person chose to wait
          if (!made) throw new Error(t('Nothing was sent: the PDF was not made.'));
          return made.bytes;
        }));
    }
    case 'share': {
      const current = doc!;
      if (editor.text.active) editor.text.finish();
      return tool(t('Couldn’t share it'), async () => {
        const made = await withBusy(t('Making PDF…'), () => exportWithOverride(current, undefined, { requireCleanUp: true }));
        if (!made) return;
        await api.shareFile?.(made.bytes, current.name);
      });
    }
    case 'language': return tool(t('Couldn’t change the language'), chooseLanguage);
    case 'app-settings': return tool(t('Couldn’t open Settings'), async () => (await import('./desktop-settings')).desktopSettingsDialog());
    case 'terms': return tool(t('Couldn’t show the terms'), () => showLegal('terms'));
    case 'privacy': return tool(t('Couldn’t show the privacy policy'), () => showLegal('privacy'));
    case 'pdf-to-images': return tool(t('Couldn’t export the pages'), () => pdfToImages(doc!, toolHost));
    case 'pdf-to-word': return tool(t('Couldn’t export to Word'), () => exportWord(doc!));
    case 'ocr': return tool(t('Text recognition didn’t work'), () => runOcr(doc!));
    case 'compare': return tool(t('Couldn’t compare'), () => compareWith(doc!));
    case 'form-builder': return editor.setTool('field');
    // Foxit's other way in: drag a box on the page, and the window opens on it
    case 'crop-drag': return editor.setTool('crop');
    case 'link': return editor.setTool('link');
    case 'crop': {
      const pageId = viewer.currentPageId ?? undefined;
      return tool(t('Couldn’t open the crop window'), async () => {
        const { openCropWindow } = await import('./crop-window');
        const pickedIds = thumbs.selectedPages();
        const picked = pickedIds.map((id) => doc!.pages.findIndex((p) => p.id === id) + 1).filter((n) => n > 0).sort((x, y) => x - y);
        await openCropWindow(doc!, { pageId, picked });
      });
    }
    case 'uncrop-page':
      if (viewer.currentPageId) doc!.setCrop([viewer.currentPageId], null);
      return;
    case 'uncrop-all': return doc!.setCrop(doc!.pages.map((p) => p.id), null);
    case 'mode-continuous':
    case 'mode-spread':
    case 'mode-single': {
      const mode = command.slice(5) as ReadingMode;
      viewer.setMode(mode);
      try { localStorage.setItem('inkleaf.mode', mode); } catch (err) {
        logCaught('app.ts rememberMode', err); /* fine */ }
      return;
    }
    case 'reading-rtl': {
      const rtl = !viewer.rtl;
      if (activeTab) activeTab.rtl = rtl;
      rememberDirection(doc!, rtl);
      viewer.setRtl(rtl);
      // it only shows in the two-page view, so turning it on goes there
      if (rtl && viewer.mode !== 'spread') void run('mode-spread');
      updateChrome();
      return;
    }
    case 'toggle-autosave':
      autosave.setEnabled(!autosave.enabled);
      toast(autosave.enabled ? t('Auto-save is on. Documents you’ve saved before are kept saved as you work.') : (isMobile() ? t('Auto-save is off. Save with the save button.') : t('Auto-save is off. Save with Ctrl+S.')), 'info', 4500);
      return;
    case 'open-backups': return api.listBackups ? backupsDialog() : api.openBackups();
    case 'open-github': return api.openExternal(REPO_URL);
    case 'open-discord': return api.openExternal(DISCORD_URL);
    case 'open-reddit': return api.openExternal(REDDIT_URL);
    case 'get-started': return tool(t('Couldn’t open Get Started'), async () => {
      const [{ getStarted }, info] = await Promise.all([import('./get-started'), api.info()]);
      await getStarted(api, !!info.store);
    });
    case 'report-problem': return api.openExternal(ISSUES_URL);
    case 'donate': return api.openExternal(DONATE_URL || REPO_URL);
    case 'show-comments': return showSide('comments');
    case 'show-bookmarks': return showSide('bookmarks');
    case 'add-bookmark':
      // the page you are on, where you are on it: the panel is where it lands
      showSide('bookmarks');
      return void bookmarks.addHere();
    case 'read-mode': return readMode.toggle();
    case 'text-viewer': return textView.toggle();
    case 'ruler': return ruler.toggle();
    case 'snapshot': return snapshot.toggle();
    case 'show-fields': return showSide('fields');
    case 'show-a11y': return showSide('a11y');
    case 'check-updates': return api.checkForUpdates();
    case 'gesture-log': {
      // A drag that does nothing on one machine: this writes every input event
      // to a file until the app is closed, and says where it is. Off by default
      // and never on in a shipped build unless someone asks for it here.
      const was = gestureLogRunning();
      startGestureLog();
      const file = await api.gestureLogFile?.().catch(() => '');
      toast(was
        ? t('The input log is already being written to {file}.', { file: file || t('the app’s data folder') })
        : t('Writing input events to {file}. Now press a picture and drag it, then send that file.', { file: file || t('the app’s data folder') }), 'info', 12000);
      return;
    }
    case 'default-app': return makeDefaultFromMenu();

    case 'shortcuts': return showShortcuts();
    case 'about': return showAbout();
  }
}

// --- the bigger tools --------------------------------------------------------------------

/** Every file as a PDF: PDFs as they are, pictures and documents converted first. */
async function toPdfs(files: { name: string; data?: Uint8Array }[]) {
  const { convertToPdf } = await import('./to-pdf');
  const pdfs: { name: string; data: Uint8Array }[] = [];
  const notes = new Set<string>();
  for (const file of files) {
    const data = file.data;
    if (!data) continue;
    if (/\.pdf$/i.test(file.name)) {
      pdfs.push({ name: file.name, data });
      continue;
    }
    try {
      const result = await withBusy(t('Converting “{name}”…', { name: file.name }), () => convertToPdf({ name: file.name, data }, progress));
      result.notes.forEach((n) => notes.add(n));
      pdfs.push({ name: file.name.replace(/\.[^.]+$/, '.pdf'), data: result.bytes });
    } catch (err) {
      showError(t('Couldn’t convert “{name}”', { name: file.name }), err);
    }
  }
  return { pdfs, notes };
}

/** All of them as one new document, in the order given. */
async function combinedDoc(pdfs: { name: string; data: Uint8Array }[], name: string): Promise<EditorDoc | null> {
  return withBusy(t('Combining {count, plural, one {# file} other {# files}}…', { count: pdfs.length }), async () => {
    const first = await withUnlocked(pdfs[0].data, pdfs[0].name, async (bytes) => EditorDoc.open(bytes, name, null));
    if (!first) return null;
    if (pdfs.length > 1) await insertPdfFiles(first, pdfs.slice(1), first.pages.length);
    return first;
  });
}

/**
 * Several files made into one new PDF, in the order given (the app's own
 * "Combine files into one PDF", or several pictures dropped on Inkleaf's icon).
 */
async function combineFiles(request: CombineRequest) {
  // the list is where the job is defined: the files, their order, and what to
  // add or take out before anything is merged
  const listed = await combineListDialog({
    files: request.files.map((f) => ({ name: f.name, data: f.data })),
    pick: () => (api.pickCombine ? api.pickCombine() : Promise.resolve([])),
  });
  if (!listed) return;
  const { pdfs, notes } = await toPdfs(listed.files);
  if (!pdfs.length) return;
  try {
    const combined = await combinedDoc(pdfs, listed.name);
    if (!combined) return;
    // it only exists in Inkleaf so far: closing should offer to save it
    combined.markUnsaved();
    addTab(combined);
    toast(t('{count, plural, one {# file} other {# files}} combined into “{name}”. Save it to keep it.', { count: pdfs.length, name: listed.name }), 'info', 7000);
  } catch (err) {
    showError(t('Couldn’t combine the files'), err);
  }
  if (notes.size) toast([...notes].join(' '), 'info', 9000);
}

// --- the right-click menu's jobs ---------------------------------------------------------------

/** Reads a file the main process pointed at, by path, the way a PDF is read. */
async function readFileAt(file: string): Promise<Uint8Array> {
  const res = await fetch(`app://inkleaf/@open?path=${encodeURIComponent(file)}`);
  if (!res.ok) throw new Error(t('Couldn’t read “{name}” ({status})', { name: baseOf(file), status: res.status }));
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * A dialog of the app's own that is already open stays in front: the native
 * Save dialog must never open on top of one, and the work must not run behind
 * it where nobody sees it.
 */
async function whenNoModal(): Promise<void> {
  let waited = 0;
  let told = false;
  while (isModalOpen()) {
    await new Promise((r) => setTimeout(r, 200));
    waited += 200;
    // a dialog the app is waiting on stays in front of the work, and the work
    // is the person's own right-click: say why nothing has happened yet
    if (!told && waited >= 10_000) {
      told = true;
      // name the dialog: "something is in the way" is not a thing a person can act on
      const open = document.querySelector('.modal .modal-title, .modal h2')?.textContent?.trim();
      toast(open
        ? t('Close “{title}” and the PDF will be made.', { title: open })
        : t('Close the dialog on screen and the PDF will be made.'), 'info', 8000);
    }
  }
}

/** One right-click job at a time, in the order they arrived. */
let shellJobs: Promise<void> = Promise.resolve();

function queueShellJob(request: ShellJobRequest) {
  shellJobs = shellJobs
    .then(() => runShellJob(request))
    .catch((err) => { logCaught('app.ts runShellJob', err); });
}

/**
 * "Convert to PDF" or "Combine into one PDF" from File Explorer: make the PDF,
 * ask where it goes, and stop there. No tab opens and the document in front of
 * the person is not touched; the file they chose is the only thing written.
 */
async function runShellJob(request: ShellJobRequest) {
  await whenNoModal();
  const inputs = request.files.map((f) => f.path);
  try {
    // the list can name the file as well as order it, so the combine path hands
    // back the name it settled on rather than the one guessed from the files
    const made = request.verb === 'convert' ? await convertForShell(request) : await combineForShell(request);
    if (made) {
      // the dialog starts next to the files it was made from
      const saved = await api.saveCopy(made.bytes, made.name, 'pdf', inputs[0], inputs);
      if (saved) toast(t('Saved “{name}”.', { name: baseOf(saved) }), 'success', 5000);
    }
  } catch (err) {
    showError(request.verb === 'convert' ? t('Couldn’t convert that file') : t('Couldn’t combine the files'), err);
  }
  // what was left out, by name: a selection is never quietly shortened
  if (request.skipped.length) {
    toast(t('Skipped {count, plural, one {# file} other {# files}}: {names}', { count: request.skipped.length, names: request.skipped.join(', ') }), 'info', 12000);
  }
}

async function convertForShell(request: ShellJobRequest): Promise<{ bytes: Uint8Array; name: string } | null> {
  const [file] = request.files;
  if (!file) return null;
  const { convertToPdf } = await import('./to-pdf');
  const data = await readFileAt(file.path);
  const result = await withBusy(t('Converting “{name}”…', { name: file.name }), () => convertToPdf({ name: file.name, data }, progress));
  if (result.notes.length) toast(result.notes.join(' '), 'info', 9000);
  return { bytes: result.bytes, name: request.name };
}

async function combineForShell(request: ShellJobRequest): Promise<{ bytes: Uint8Array; name: string } | null> {
  const files: { name: string; data: Uint8Array }[] = [];
  for (const file of request.files) files.push({ name: file.name, data: await readFileAt(file.path) });
  // the same list the app's own combine shows: the order is the person's to
  // change here too, and the name it returns is the name of the saved file
  const listed = await combineListDialog({
    files,
    pick: () => (api.pickCombine ? api.pickCombine() : Promise.resolve([])),
  });
  if (!listed) return null;
  const { pdfs, notes } = await toPdfs(listed.files);
  if (!pdfs.length) return null;
  const combined = await combinedDoc(pdfs, listed.name);
  if (!combined) return null;
  const bytes = (await withBusy(t('Making the PDF…'), async () => exportWithOverride(combined, undefined, { requireCleanUp: true })))?.bytes;
  if (!bytes) return null;
  if (notes.size) toast([...notes].join(' '), 'info', 9000);
  return { bytes, name: listed.name };
}

async function convertFiles(files: { name: string; data: Uint8Array }[]) {
  const { convertToPdf } = await import('./to-pdf');
  const notes = new Set<string>();
  for (const file of files) {
    try {
      const result = await withBusy(t('Converting “{name}”…', { name: file.name }), () => convertToPdf(file, progress));
      result.notes.forEach((n) => notes.add(n));
      const opened = await EditorDoc.open(result.bytes, file.name.replace(/\.[^.]+$/, '.pdf'), null);
      // it only exists in Inkleaf so far: closing should offer to save it
      opened.markUnsaved();
      addTab(opened);
    } catch (err) {
      showError(t('Couldn’t convert “{name}”', { name: file.name }), err);
    }
  }
  if (notes.size) toast([...notes].join(' '), 'info', 9000);
}

type ExportFormat = 'docx' | 'xlsx' | 'pptx' | 'images' | 'pdfa' | 'txt' | 'md' | 'html';

/** "Convert PDF to…": pick a format, then convert the open document (with its edits). */
async function convertFromPdf(target: EditorDoc, initial: ExportFormat = 'docx') {
  // An XFA form draws itself: its words are in the form's own packet, not on
  // the page, so a page of it reads as blank to every export. Converting one
  // used to crash on the first page with "undefined is not iterable"; with
  // that crash gone it would hand back a blank document instead, which is
  // worse than being told. The copy it needs is one command away.
  if (xfaOf(target)) return toast(t('This is an XFA form. Save it as a regular PDF first.'), 'info', 7000);
  const formats: { value: ExportFormat; title: string; detail: string; icon: string }[] = [
    { value: 'docx', title: t('Word'), detail: t('Editable text with headings, paragraphs and pictures.'), icon: 'file-text' },
    { value: 'xlsx', title: t('Excel'), detail: t('Tables become rows and columns, one sheet per page. Numbers stay numbers.'), icon: 'table' },
    { value: 'pptx', title: t('PowerPoint'), detail: t('One slide per page, exactly as it looks. Page text goes in the notes.'), icon: 'presentation' },
    { value: 'images', title: t('Pictures'), detail: t('Each page as a PNG or JPEG.'), icon: 'file-image' },
    { value: 'pdfa', title: t('PDF/A'), detail: t('The archiving standard: fonts built in, nothing that can stop it opening in years to come.'), icon: 'archive' },
    { value: 'txt', title: t('Plain text'), detail: t('Just the words, for pasting anywhere.'), icon: 'type' },
    { value: 'md', title: t('Markdown'), detail: t('Text with headings, bold and italic, for notes apps and websites.'), icon: 'hash' },
    { value: 'html', title: t('Web page'), detail: t('A single HTML file that opens in any browser.'), icon: 'globe' },
  ];
  let chosen = initial;
  const list = h('div', { class: 'format-grid', role: 'radiogroup' }, ...formats.map((f) => {
    const input = h('input', { type: 'radio', name: 'format', value: f.value, checked: f.value === chosen });
    input.addEventListener('change', () => (chosen = f.value));
    return h('label', { class: 'format-card' }, input, icon(f.icon), h('span', {}, h('strong', {}, f.title), h('span', {}, f.detail)));
  }));
  const go = await modal({
    title: t('Convert PDF to…'),
    size: 'md',
    body: h('div', {}, h('p', { class: 'modal-text' }, t('Makes a new file from this document, including your edits. The PDF itself isn’t changed.')), list),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Convert…'), value: 'ok', primary: true }],
  });
  if (go !== 'ok') return;
  if (chosen === 'images') return pdfToImages(target, toolHost);
  if (chosen === 'docx') return exportWord(target);
  if (chosen === 'pdfa') return saveAsPdfA(target);

  const base = target.name.replace(/\.pdf$/i, '');
  const saved: Record<string, string> = {
    xlsx: t('Saved the Excel workbook.'), pptx: t('Saved the PowerPoint presentation.'), txt: t('Saved the text file.'),
    md: t('Saved the Markdown file.'), html: t('Saved the web page.'),
  };
  const bytes = await withBusy(t('Reading the document…'), async () => {
    const [formats, { exportPdf }, { loadPdf }] = await Promise.all([import('./export-formats'), import('./exporter'), import('./pdf')]);
    const pdf = await loadPdf((await exportPdf(target)).bytes);
    const step = (n: number, total: number) => progress(t('Converting page {n} of {total}…', { n, total }));
    try {
      const text = (s: string) => new TextEncoder().encode(s);
      switch (chosen) {
        // awaited here, so the PDF isn't closed (below) while still being read
        case 'xlsx': return await formats.pdfToExcel(pdf, step);
        case 'pptx': return await formats.pdfToPowerPoint(pdf, base, step);
        case 'txt': return text(await formats.pdfToText(pdf, step));
        case 'md': return text(await formats.pdfToMarkdown(pdf, step));
        default: return text(await formats.pdfToHtml(pdf, base, step));
      }
    } finally {
      void pdf.loadingTask.destroy();
    }
  });
  const path = await api.saveCopy(bytes, `${base}.${chosen}`, chosen as Exclude<ExportFormat, 'images' | 'pdfa'>);
  if (path) toast(saved[chosen], 'success');
}

/** The PDF/A-2b archiving format. */
async function saveAsPdfA(target: EditorDoc) {
  const result = await withBusy(t('Making a PDF/A…'), async () => {
    const [{ toPdfA }] = await Promise.all([import('./pdfa')]);
    const made = await exportWithOverride(target, undefined, { requireCleanUp: true });
    return made ? toPdfA(made.bytes, target.name.replace(/\.pdf$/i, '')) : null;
  });
  if (!result) return;
  const path = await api.saveCopy(result.bytes, `${target.name.replace(/\.pdf$/i, '')} (PDF-A).pdf`, 'pdf');
  if (!path) return;
  if (result.warnings.length) {
    await modal({
      title: t('Saved as PDF/A, with notes'),
      body: h('div', {}, h('p', { class: 'modal-text' }, t('The file was saved. A few things in it may not meet the standard strictly:')),
        h('ul', { class: 'modal-list' }, ...result.warnings.map((w) => h('li', {}, w)))),
    });
  } else {
    toast(result.fontsEmbedded
      ? t('{count, plural, one {Saved as PDF/A, with # font built in.} other {Saved as PDF/A, with # fonts built in.}}', { count: result.fontsEmbedded })
      : t('Saved as PDF/A.'), 'success');
  }
}

async function webToPdf() {
  const address = h('input', { class: 'field-input', type: 'url', placeholder: 'https://example.com/page', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const error = h('p', { class: 'field-error' });
  const choice = await modal({
    title: t('Web page to PDF'),
    body: h('div', {},
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('Web address')), address,
        h('span', { class: 'field-hint' }, t('The page loads privately, without your logins or cookies, and is printed onto A4 pages.'))),
      error,
      h('p', { class: 'field-hint' }, t('Have an .html file instead? Use Convert to PDF.'))),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Make PDF'), value: 'ok', primary: true }],
    validate: (value) => {
      if (value !== 'ok') return true;
      if (!address.value.trim()) {
        error.textContent = t('Type or paste a web address.');
        return false;
      }
      return true;
    },
  });
  if (choice !== 'ok') return;
  const { pdf, title } = await withBusy(t('Loading the page…'), () => api.urlToPdf(address.value.trim()));
  const safe = title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || t('Web page');
  const opened = await EditorDoc.open(pdf, `${safe}.pdf`, null);
  opened.markUnsaved();
  addTab(opened);
}

async function scanToPdf() {
  const { scanDialog } = await import('./scan');
  const scanned = await scanDialog();
  if (!scanned) return;
  const bytes = await withBusy(t('Making the PDF…'), () => scanned.make(progress));
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const opened = await EditorDoc.open(bytes, `Scan ${stamp}.pdf`, null);
  opened.markUnsaved();
  addTab(opened);
  if (scanned.ocr) await tool(t('Text recognition didn’t work'), () => runOcr(opened));
}

const REPAIR_NOTES: Record<'rebuilt' | 'reread' | 'redrawn', string> = {
  rebuilt: msg('Repaired. The file’s index was rebuilt, and everything in it was kept.'),
  reread: msg('Repaired. InkLeaf PDF read back everything it could; give the pages a quick check.'),
  redrawn: msg('Repaired by redrawing each page. The text can’t be selected any more: run Recognise Text (OCR) to bring that back.'),
};

/** Repairs a damaged PDF (picked now, or one that just failed to open) into a new tab. */
async function repairFile(file?: { name: string; data?: Uint8Array; path?: string | null }) {
  if (!file) {
    [file] = await api.pickPdfs(t('Choose a damaged PDF to repair'));
    if (!file) return;
  }
  const data = file.data ?? (file.path ? await readOpenedFile({ ...file, path: file.path }) : null);
  if (!data) return;
  const { repairPdf } = await import('./repair');
  const result = await withBusy(t('Repairing…'), () => repairPdf(data, progress));
  const opened = await EditorDoc.open(result.bytes, file.name.replace(/(\.pdf)?$/i, ' (repaired).pdf'), null);
  opened.markUnsaved();
  addTab(opened);
  toast(`${t(REPAIR_NOTES[result.method])} ${t('{count, plural, one {# page recovered.} other {# pages recovered.}}', { count: result.pages })}`, 'success', 9000);
}

/** Saves a copy of a password-protected PDF without its password. */
async function unlockFile() {
  const [file] = await api.pickPdfs(t('Choose a protected PDF to unlock'));
  if (!file) return;
  const done = await withUnlocked(file.data!, file.name, async (bytes, wasProtected) => {
    if (!wasProtected) {
      await modal({ title: t('Nothing to unlock'), body: t('“{name}” doesn’t have a password or any restrictions.', { name: file.name }) });
      return 'none' as const;
    }
    const opened = await EditorDoc.open(bytes, file.name, null);
    const plain = await withBusy(t('Unlocking…'), () => exportWithOverride(opened));
    opened.destroy();
    if (!plain) return 'none' as const;
    const path = await api.saveCopy(plain.bytes, file.name.replace(/(\.pdf)?$/i, ' (unlocked).pdf'), 'pdf');
    return path ? ('saved' as const) : ('none' as const);
  });
  if (done === 'saved') toast(t('Saved an unlocked copy. The original still has its password.'), 'success');
}

let aiModule: Promise<typeof import('./ai-tools')> | null = null;
const aiTools = () => (aiModule ??= import('./ai-tools'));
const aiHost = {
  withBusy,
  progress,
  openDoc: (opened: EditorDoc) => addTab(opened),
  currentPageId: () => viewer.currentPageId,
};

let askLoaded: Promise<typeof import('./ask')> | null = null;
const askModule = () => (askLoaded ??= import('./ask'));
const askHost = {
  doc: () => doc,
  goToPage: (target: EditorDoc, index: number) => {
    const page = target.pages[index];
    if (target === doc && page) viewer.scrollToPage(page.id);
  },
  aiSettings: async () => (await aiTools()).aiSettings(),
};

// --- terms and privacy ---------------------------------------------------------------------

/** The interface language: the computer's, or one picked from the list. */
async function chooseLanguage() {
  const [{ UI_LANGUAGES }, { LANGUAGES }] = await Promise.all([import('../shared/i18n'), import('../shared/languages')]);
  const current = await api.languageChoice();
  let chosen = current;
  const option = (value: string, title: string, sub?: string, lang?: string) => {
    const input = h('input', { type: 'radio', name: 'ui-language', value, checked: value === current });
    input.addEventListener('change', () => (chosen = value));
    return h('label', { class: 'lang-option' }, input,
      h('span', {}, h('strong', { lang: lang ?? '' }, title), sub ? h('span', {}, sub) : ''));
  };
  const english = (code: string) => {
    try {
      return new Intl.DisplayNames([currentLocale()], { type: 'language' }).of(code) ?? code;
    } catch {
      return code;
    }
  };
  const list = h('div', { class: 'lang-grid', role: 'radiogroup' },
    option('system', t('Match my computer'), t('Uses your system’s language when InkLeaf PDF has it')),
    ...UI_LANGUAGES.map((code) => {
      const lang = LANGUAGES.find((l) => l.code === code);
      const native = lang?.native ?? code;
      const local = english(code);
      return option(code, native, local !== native ? local : undefined, code);
    }));
  const go = await modal({
    title: t('Language'),
    size: 'md',
    body: h('div', {}, h('p', { class: 'modal-text' }, t('The language for InkLeaf PDF’s menus and messages. InkLeaf PDF restarts to switch; you’ll be asked to save any changes first.')), list),
    buttons: [{ label: t('Cancel'), value: 'cancel' }, { label: t('Restart in this language'), value: 'ok', primary: true }],
  });
  if (go !== 'ok' || chosen === current) return;
  await api.setLanguage(chosen);
}

async function legalHtml(kind: 'terms' | 'privacy') {
  const [{ marked }, text] = await Promise.all([import('marked'), fetch(`./legal/${kind}.md`).then((r) => r.text())]);
  const body = h('div', { class: 'legal-doc' });
  // our own file, but treated like any Markdown: no raw HTML
  body.innerHTML = await marked.parse(text.replace(/</g, '&lt;'), { gfm: true });
  body.querySelectorAll('a').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (/^https:\/\//.test(a.href)) api.openExternal(a.href);
    });
  });
  // the document's own heading becomes the dialog title
  const title = body.querySelector('h1');
  title?.remove();
  return { body, title: title?.textContent ?? '' };
}

async function showLegal(kind: 'terms' | 'privacy') {
  const { body, title } = await legalHtml(kind);
  await modal({ title, size: 'md', body, buttons: [{ label: t('Close'), value: 'ok', primary: true }] });
}

/** First start of a build without an installer page: agree to the terms or quit. */
async function askForAgreement() {
  const read = (kind: 'terms' | 'privacy', label: string) => {
    const link = h('button', { class: 'link-button' }, label);
    link.addEventListener('click', () => void showLegal(kind));
    return link;
  };
  const choice = await modal({
    title: t('Welcome to InkLeaf PDF'),
    body: h('div', {},
      h('p', { class: 'modal-text' }, t('InkLeaf PDF is free and open source, and it never collects your files or anything about you.')),
      h('p', { class: 'modal-text' }, ...richText(t('Before you start, please read and agree to the {terms} and {privacy}. InkLeaf PDF is provided as is, without any warranty, and you use it at your own risk.'), {
        terms: read('terms', t('Terms of Use')), privacy: read('privacy', t('Privacy Policy')),
      }))),
    buttons: [{ label: t('Quit'), value: 'quit' }, { label: t('I agree'), value: 'agree', primary: true }],
    dismissValue: 'quit',
  });
  if (choice === 'agree') return api.agreeToTerms();
  api.windowCommand('quit');
}

async function openAllTools() {
  const { allTools } = await import('./all-tools');
  const picked = await allTools(!!doc);
  if (!picked) return;
  if (!picked.standalone && !doc) {
    await run('open');
    if (!doc) return;
  }
  return runHubTool(picked.command);
}

/** Runs one tool from the All tools list (also used by the phone app's Tools tab). */
async function runHubTool(command: string) {
  switch (command) {
    case 'organize':
      showSide('pages');
      thumbs.selectAll();
      return toast(t('Drag the pages in the sidebar to put them in a new order.'), 'info');
    case 'pdf-to-pptx': return tool(t('Couldn’t convert this PDF'), () => convertFromPdf(doc!, 'pptx'));
    case 'pdf-to-xlsx': return tool(t('Couldn’t convert this PDF'), () => convertFromPdf(doc!, 'xlsx'));
    case 'pdf-to-md': return tool(t('Couldn’t convert this PDF'), () => convertFromPdf(doc!, 'md'));
    case 'edit-text':
      editor.setTool('edit-text');
      return toast(t('Click any text on the page to change it.'), 'info');
    case 'redact':
      editor.setTool('redact');
      return toast(t('Drag over anything private. It’s removed for good when you save.'), 'info');
    case 'sign': return startSign();
    default: return run(command as Command);
  }
}

async function exportWord(target: EditorDoc) {
  if (xfaOf(target)) return toast(t('This is an XFA form. Save it as a regular PDF first.'), 'info', 7000);
  const bytes = await withBusy(t('Reading the document…'), async () => {
    const [{ pdfToWord }, { loadPdf }] = await Promise.all([import('./word'), import('./pdf')]);
    const made = await exportWithOverride(target);
    if (!made) return null;
    const pdf = await loadPdf(made.bytes);
    try {
      return await pdfToWord(pdf, (n, total) => progress(t('Converting page {n} of {total}…', { n, total })));
    } finally {
      void pdf.loadingTask.destroy();
    }
  });
  if (!bytes) return;
  const path = await api.saveCopy(bytes, `${target.name.replace(/\.pdf$/i, '')}.docx`, 'docx');
  if (path) toast(t('Saved the Word document.'), 'success');
}

async function runOcr(target: EditorDoc) {
  const { recognise } = await import('./ocr');
  const result = await recognise(target, viewer.currentPageId, progress, withBusy);
  if (!result) return;
  viewer.invalidate();
  thumbs.sync();
  findBar.reset();
  if (!result.pages) {
    await modal({ title: t('No text found'), body: t('InkLeaf PDF couldn’t find any words on those pages. Check the language, or try a clearer scan.') });
    return;
  }
  toast(t('Found {words, plural, one {# word} other {# words}} on {pages, plural, one {# page} other {# pages}}. You can now search, copy and edit them.', { words: result.words, pages: result.pages }), 'success', 7000);
}

async function compareWith(target: EditorDoc) {
  const files = await api.pickPdfs();
  const other = files[0];
  if (!other) return;
  const { showComparison } = await import('./compare');
  const { exportPdf } = await import('./exporter');
  let comparison: Promise<void> | null = null;
  let settled = false;
  await withBusy(t('Comparing…'), async () => {
    const mine = (await exportPdf(target)).bytes;
    const unlocked = await withUnlocked(other.data, other.name, async (bytes) => bytes);
    if (!unlocked) return;
    comparison = showComparison({ name: other.name, bytes: unlocked }, { name: target.name, bytes: mine }, progress);
    comparison.then(() => (settled = true), () => (settled = true));
    // the busy indicator stays until the comparison is on screen
    await waitFor(() => settled || !!document.querySelector('.compare-view .cmp-page'), 120_000);
  });
  if (comparison) await comparison;
}

function waitFor(test: () => boolean, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => (test() || performance.now() - started > ms ? resolve() : setTimeout(tick, 50));
    tick();
  });
}

// --- crop ------------------------------------------------------------------------------------

editor.addEventListener('crop', async (event) => {
  const { pageId, box, el } = (event as CustomEvent<{ pageId: string; box: Box; el: HTMLElement }>).detail;
  // the box dragged on the page is the crop: the window opens on it, with the
  // pages picked in the thumbnails already offered as the pages to crop
  el.remove();
  if (!doc) return;
  // the pages to crop are the ones picked, when this page is one of them;
  // otherwise it is this page alone, which is what a box dragged on a page means
  const pickedIds = thumbs.selectedPages();
  const numbers = pickedIds.map((id) => doc!.pages.findIndex((p) => p.id === id) + 1).filter((n) => n > 0).sort((x, y) => x - y);
  const here = doc!.pages.findIndex((p) => p.id === pageId) + 1;
  const picked = numbers.includes(here) ? numbers : [here];
  editor.setTool('select');
  const { openCropWindow } = await import('./crop-window');
  await openCropWindow(doc, { pageId, box, picked });
});


// --- links: made, and followed -----------------------------------------------------------------

editor.addEventListener('link-created', async (event) => {
  const { pageId, box } = (event as CustomEvent<{ pageId: string; box: Box }>).detail;
  if (!doc) return;
  const choice = await createLinkDialog({
    title: t('Add Link'),
    target: null,
    border: { color: '#1a73e8', width: 1, style: 'solid', highlight: 'invert' },
    pages: doc.pages.map((p, i) => ({ id: p.id, label: String(i + 1) })),
    named: await namedDestinationsIn(doc.sources.get(doc.mainSource)!.pdf),
    where: { pageId, down: 0 },
    onPageId: pageId,
  });
  if (!choice) return;
  const link: LinkAnnot = { id: newId('link'), type: 'link', ...box, target: choice.target, border: choice.border, fileRef: undefined };
  doc.addAnnot(pageId, link);
  editor.select({ pageId, id: link.id });
});

editor.addEventListener('link-open', (event) => {
  const { pageId, id } = (event as CustomEvent<{ pageId: string; id: string }>).detail;
  const current = doc;
  const link = current?.annots(pageId).find((a) => a.id === id);
  if (!current || link?.type !== 'link') return;
  const target = link.target;
  if (target.kind === 'url') {
    api.openExternal(target.url);
    return;
  }
  if (target.kind === 'email') {
    api.openExternal(mailtoUri(target));
    return;
  }
  const page = target.pageId;
  if (!page || current.pageIndex(page) < 0) {
    toast(t('That page is no longer here.'), 'error');
    return;
  }
  viewer.scrollToPage(page, true, target.down ?? 0);
});

// --- sidebar: pages, bookmarks, comments ---------------------------------------------------------

type SidePane = 'pages' | 'bookmarks' | 'comments' | 'search' | 'fields' | 'a11y';
let sidePane: SidePane = 'pages';

function showSide(pane: SidePane) {
  sidePane = pane;
  const app = $('#app');
  if (app.classList.contains('sidebar-hidden')) {
    app.classList.remove('sidebar-hidden');
    if (isMobile()) app.classList.add('inspector-hidden');
    updatePanelButtons();
    viewer.layout();
  }
  renderSide();
}

function renderSide() {
  $('#sidebar').dataset.pane = sidePane;
  document.querySelectorAll<HTMLElement>('.side-tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.side === sidePane)));
  if (sidePane === 'search') {
    const host = $('#search-pane');
    if (host && searchPanel.el.parentElement !== host) host.replaceChildren(searchPanel.el);
  }
  if (sidePane === 'bookmarks') void bookmarks.render();
  if (sidePane === 'comments') comments.render();
  if (sidePane === 'fields' || sidePane === 'a11y') void renderReadingPane(sidePane);
  sideBadges();
}

function sideBadges() {
  const n = comments.count();
  $('#comment-count').textContent = n ? String(n) : '';
  if (sidePane === 'comments') comments.render();
}

// --- the field inspector and the accessibility check --------------------------------------------
// Two panels that read the document and list what they find: the fields a form
// carries and their values, and what a screen reader would make of the tags.
// Both are read-only - nothing here edits the file - and both read the bytes
// the document would save, so they see what a reader would get.
const paneKeys: Partial<Record<'fields' | 'a11y', unknown>> = {};

async function renderReadingPane(pane: 'fields' | 'a11y') {
  const doc = getDoc();
  const host = $(`#${pane}`);
  if (!host) return;
  if (!doc) {
    host.replaceChildren();
    return;
  }
  const key = doc.version().snapshot;
  if (paneKeys[pane] === key) return;
  paneKeys[pane] = key;
  try {
    const [{ exportPdf }, panel] = await Promise.all([
      import('./exporter'),
      pane === 'fields' ? import('./field-inspector') : import('./a11y-check'),
    ]);
    const bytes = (await exportPdf(doc, undefined, { allowUnsearchableText: true })).bytes;
    host.replaceChildren();
    if (pane === 'fields') await (panel as typeof import('./field-inspector')).openFieldInspector({ bytes, container: host });
    else await (panel as typeof import('./a11y-check')).openA11yCheck({ bytes, container: host });
  } catch (err) {
    paneKeys[pane] = undefined;
    logCaught('app.ts renderReadingPane', err);
    host.replaceChildren(h('p', { class: 'panel-empty' }, t('Couldn’t read the document.')));
  }
}

document.querySelectorAll<HTMLElement>('.side-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    sidePane = tab.dataset.side as SidePane;
    renderSide();
  });
});
editor.addEventListener('selectionchange', () => sidePane === 'comments' && comments.render());

// --- updates -----------------------------------------------------------------------------------

let updateVersion = '';
/** What the updater last said, or null. The chip beside the save state shows it. */
let update: UpdateState | null = null;
/** The version this window is running. */
let runningVersion = '';

/**
 * The quiet chip beside the save state: the version you are running, the
 * update while it downloads, and a restart when it is ready. It never opens by
 * itself and never takes the pointer, so a drag or a keystroke is never
 * interrupted by an update; it is there whenever he looks.
 */
/** Bytes as the megabytes a person thinks in, one decimal under 10 MB. */
const mb = (bytes: number) => (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0);

function renderUpdateBar() {
  const bar = $('#update-bar');
  const i = bar.firstElementChild as HTMLElement | null;
  const downloading = update?.state === 'downloading';
  bar.hidden = !downloading;
  if (downloading && i) {
    const percent = update?.state === 'downloading' ? update.percent : 0;
    i.style.width = `${Math.max(4, Math.min(100, percent))}%`;
  }
}

/** The version whose bar he pressed "later" on: it stays down until the next one. */
let stripDismissed = '';

/**
 * The bar across the bottom of the window: the download while it runs, then a
 * restart he presses. It is the loud one; the chip in the command bar is the
 * quiet one that is always there.
 */
function renderUpdateStrip() {
  const strip = $('#update-strip');
  const dl = update?.state === 'downloading' ? update : null;
  const version = (update && 'version' in update && update.version) || updateVersion;
  const ready = update?.state === 'ready' && version !== stripDismissed;
  // The chip that carries the offer lives in the command bar, and that bar is
  // hidden with no document open and in the ribbon layout. When the chip
  // cannot be seen the offer comes down here instead: an update nobody can
  // see is an update nobody can take, and that is how a copy sat three
  // versions behind with nothing on screen to explain it.
  const chipHidden = $('#update-state').offsetParent === null;
  const offered = update?.state === 'offered' && chipHidden ? update : null;
  const failed = update?.state === 'check-failed' && chipHidden ? update : null;
  strip.hidden = !dl && !ready && !offered && !failed;
  if (strip.hidden) return;
  strip.dataset.state = dl ? 'downloading' : ready ? 'ready' : offered ? 'offered' : 'failed';
  const text = $('#update-strip-text');
  const track = $('#update-strip-track');
  const fill = $('#update-strip-fill');
  const actions = $('#update-strip-actions');
  text.replaceChildren();
  actions.replaceChildren();
  track.hidden = !dl;
  if (dl) {
    const of = dl.total ? t(' of {size} MB', { size: mb(dl.total) }) : '';
    const full = dl.full ? t(' · the whole file') : '';
    text.append(t('Updating to {version} · {percent}%{of}{full}', { version, percent: dl.percent, of, full }));
    fill.style.width = `${Math.max(3, Math.min(100, dl.percent))}%`;
    return;
  }
  if (failed) {
    // the same calm line the chip carries, where the chip cannot be seen
    text.append(t('Couldn’t check for updates'));
    // the same words the chip uses: what a person can do about it, not the
    // updater's own error text, which is in the debug log
    strip.title = t('Checking needs an internet connection. If you are online, a firewall or this network may be blocking it. Click to try again.');
    const again = h('button', { type: 'button' }, t('Try again'));
    again.addEventListener('click', (e) => {
      e.stopPropagation();
      api.checkForUpdates();
    });
    actions.append(again);
    return;
  }
  if (offered) {
    // the same words and the same two answers as the chip, in the one place
    // that is on screen whatever the window is showing
    const patched = offered.sizeKind === 'differential' && offered.size;
    const size = patched
      ? t(' · about {size} MB', { size: mb(offered.size!) })
      : offered.size ? t(' · {size} MB', { size: mb(offered.size) }) : '';
    text.append(t('Update {version} is available{size}', { version: offered.version, size }));
    const get = h('button', { class: 'primary', type: 'button' }, t('Download'));
    get.addEventListener('click', (e) => {
      e.stopPropagation();
      api.downloadUpdate();
    });
    const later = h('button', { type: 'button' }, t('Not now'));
    later.addEventListener('click', (e) => {
      e.stopPropagation();
      api.dismissUpdate();
    });
    actions.append(get, later);
    return;
  }
  // ready: it says so, and it waits for him
  text.append(t('InkLeaf PDF {version} is ready to install.', { version }));
  const install = h('button', { class: 'primary', type: 'button' }, t('Restart now'));
  install.addEventListener('click', (e) => {
    e.stopPropagation();
    // a restart with unsaved work asks first, exactly like closing the window
    void saveAllBeforeClose().then((ok) => ok && api.installUpdate());
  });
  const later = h('button', { type: 'button' }, t('Later'));
  later.addEventListener('click', (e) => {
    e.stopPropagation();
    stripDismissed = version;
    renderUpdateStrip();
  });
  actions.append(install, later);
}

function renderUpdate() {
  renderUpdateBar();
  renderUpdateChip();
  // after the chip: the strip has to know whether the chip can be seen at all
  renderUpdateStrip();
}

function renderUpdateChip() {
  const el = $('#update-state');
  const state = update?.state;
  el.dataset.state = state === 'downloading' || state === 'ready' || state === 'error' || state === 'offered' ? state : 'idle';
  el.replaceChildren();
  if (update?.state === 'offered') {
    // The one place a download can start, and the only thing that starts it.
    // The size is the feed's own number, and it is left out rather than
    // guessed when the feed does not give one.
    const version = update.version;
    // A patched update fetches a fraction of the installer, and that is the
    // number he will pay for: it is marked as approximate, because the patch
    // can fail and fall back to the whole file.
    const patched = update.sizeKind === 'differential' && update.size;
    const size = patched
      ? t(' · about {size} MB', { size: mb(update.size!) })
      : update.size ? t(' · {size} MB', { size: mb(update.size) }) : '';
    el.append(t('Update {version} is available{size}', { version, size }));
    const get = h('button', { class: 'update-answer primary' }, t('Download'));
    get.addEventListener('click', (e) => {
      e.stopPropagation();
      api.downloadUpdate();
    });
    const later = h('button', { class: 'update-answer' }, t('Not now'));
    later.addEventListener('click', (e) => {
      e.stopPropagation();
      api.dismissUpdate();
    });
    el.append(get, later);
    el.title = patched && update.fullSize
      ? t('InkLeaf PDF {version} patches the copy already on this computer: about {size} MB. If the patch can’t be applied it downloads the whole {full} MB instead.', { version, size: mb(update.size!), full: mb(update.fullSize) })
      : t('InkLeaf PDF {version} is ready to download. Nothing is downloaded until you choose Download.', { version });
    return;
  }
  if (update?.state === 'ready') {
    const version = update.version || updateVersion;
    el.append(t('Restart to update {version}', { version }));
    el.title = t('InkLeaf PDF {version} is downloaded. Click to restart into it, or it installs the next time you quit.', { version });
    return;
  }
  if (update?.state === 'check-failed') {
    // calm: the check did not go through, and pressing the chip tries again.
    // The tooltip says what a person can do about it; the updater's own error
    // text is in the debug log, not in his face.
    el.append(t('Couldn’t check for updates'));
    el.title = t('Checking needs an internet connection. If you are online, a firewall or this network may be blocking it. Click to try again.');
    return;
  }
  if (update?.state === 'error') {
    el.append(t('Update failed'));
    // the details are in the window the click opens, not in the hover
    el.title = t('The update didn’t finish. Click to see what happened and to try again.');
    return;
  }
  if (update?.state === 'downloading') {
    const version = update.version || updateVersion;
    // the real total from the transfer, so the bar has a real denominator and
    // he can see what he is spending; a differential download reports the
    // smaller number it is actually fetching
    const of = update.total ? t(' of {size} MB', { size: mb(update.total) }) : '';
    // the patch gave up and the whole installer is coming instead
    const full = update.full ? t(' · the whole file') : '';
    el.append(t('Updating to {version} · {percent}%{of}{full}', { version, percent: update.percent, of, full }));
    el.title = t('Downloading InkLeaf PDF {version}…', { version });
    const fill = h('i', {});
    fill.style.width = `${Math.max(3, Math.min(100, update.percent))}%`;
    el.append(h('span', { class: 'update-bar' }, fill));
    return;
  }
  el.append(runningVersion ? `v${runningVersion}` : '');
  el.title = t('InkLeaf PDF {version}. Click to see the version and check for updates.', { version: runningVersion });
}

$('#update-state').addEventListener('click', () => {
  if (update?.state === 'ready') {
    void saveAllBeforeClose().then((ok) => ok && api.installUpdate());
    return;
  }
  if (update?.state === 'check-failed') {
    api.checkForUpdates();
    return;
  }
  if (update?.state === 'error') {
    const message = update.message;
    void modal({
      title: t('The update didn’t finish'),
      // the truth matters on a metered connection: a half-finished download is
      // thrown away and a retry starts the transfer again from the beginning
      body: t('{message} Trying again starts the download over; it does not carry on from where it stopped.', { message }),
      buttons: [{ label: t('Close'), value: 'close' }, { label: t('Try again'), value: 'retry', primary: true }],
    }).then((choice) => {
      if (choice === 'retry') api.checkForUpdates();
    });
    return;
  }
  void showAbout();
});

// Same shape as window.__inkleaf.gestureLog: the chip can be drawn on demand,
// so a screenshot or a person at the console can see each state without
// waiting for a release.
(window as unknown as { __inkleafUpdate?: (state: UpdateState) => void }).__inkleafUpdate = (state) => onUpdate(state);

function onUpdate(state: UpdateState) {
  update = state;
  if ((state.state === 'downloading' || state.state === 'ready') && state.version) updateVersion = state.version;
  switch (state.state) {
    case 'checking':
      toast(t('Checking for updates…'), 'info', 2500);
      break;
    case 'none':
      toast(t('InkLeaf PDF is up to date.'), 'success');
      break;
    case 'ready': {
      // The bar at the bottom of the window says it is done and holds the
      // restart, which happens when he presses it and not before. There is no
      // dialog: one over a page he is editing is the app taking itself away.
      const version = state.version || updateVersion;
      if (version && version !== stripDismissed) stripDismissed = '';
      break;
    }
    case 'downloading':
      break;
    case 'error':
      // the chip says so and holds the message; a modal only when he asked
      if (!updateVersion) toast(t('The update didn’t finish'), 'error', 8000);
      break;
    case 'unavailable':
      void modal({ title: t('Updates'), body: state.reason });
      break;
    case 'available':
      // phones: download the new APK, and Android installs it over this one
      void modal({
        title: t('InkLeaf PDF {version} is out', { version: state.version }),
        body: t('Download it and open the file to install it. Your documents and settings stay as they are.'),
        buttons: [{ label: t('What’s new'), value: 'notes' }, { label: t('Later'), value: 'later' }, { label: t('Download'), value: 'get', primary: true }],
      }).then((choice) => {
        if (choice === 'get') api.openExternal(state.url);
        if (choice === 'notes') api.openExternal(state.page);
      });
      break;
  }
  renderUpdate();
}

/** Phones keep backups inside the app: a list to open them from. */
async function backupsDialog() {
  const list = await api.listBackups!();
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let picked: string | null = null;
  const body = list.length
    ? h('div', { class: 'backup-list' }, ...list.map((b) => {
      const row = h('button', { class: 'backup-row', type: 'button' },
        icon('file-text'),
        h('span', {}, h('strong', {}, b.name), h('span', {}, `${when.format(b.savedAt)} · ${Math.max(1, Math.round(b.size / 1024)).toLocaleString()} KB`)));
      row.addEventListener('click', () => {
        picked = b.id;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      return row;
    }))
    : h('p', { class: 'modal-text' }, t('No backups yet. Before a document is first saved over, InkLeaf PDF keeps a copy of how it was, here.'));
  await modal({
    title: t('Backups'),
    body: h('div', {}, list.length ? h('p', { class: 'modal-text' }, t('Copies of documents from before they were saved over. Opening one makes a new document; nothing is changed.')) : '', body),
    buttons: [{ label: t('Close'), value: 'close', primary: true }],
  });
  if (!picked) return;
  try {
    await openFile(await api.openBackup!(picked));
  } catch (err) {
    toast(String((err as Error)?.message ?? err), 'error');
  }
}

type ThemeSetting = 'system' | 'light' | 'dark';
let currentTheme: ThemeSetting = 'system';

/** Puts the chosen palette on the page: light and dark are named outright,
    "system" leaves it to the stylesheet's prefers-color-scheme block. */
function paintTheme() {
  const root = document.documentElement;
  if (currentTheme === 'system') delete root.dataset.theme;
  else root.dataset.theme = currentTheme;
}

/** Switches the palette: on the page straight away, and in the settings file
    so the next launch opens in it. The native title bar follows from main. */
function setTheme(next: ThemeSetting) {
  currentTheme = next;
  // The palette is chosen here as well as in main: the attribute is what the
  // stylesheet reads, so the window changes under the pointer instead of
  // waiting for the operating system's colour scheme to come round.
  paintTheme();
  api.setTheme(currentTheme);
}

function updatePanelButtons() {
  const app = $('#app');
  const inspectorShown = narrowWindow() ? app.classList.contains('inspector-over') : !app.classList.contains('inspector-hidden');
  document.querySelectorAll('[data-command="toggle-sidebar"]').forEach((b) => b.setAttribute('aria-pressed', String(!app.classList.contains('sidebar-hidden'))));
  document.querySelectorAll('[data-command="toggle-inspector"]').forEach((b) => b.setAttribute('aria-pressed', String(inspectorShown)));
}

// --- the properties panel in a narrow window ----------------------------------------------------
//
// Under 1100px wide there's no room for the panel beside the page (styles.css),
// so it slides in over it. Without this, a shape's colour, outline and fill
// had no way to be changed at all in a smaller window. It opens from its
// button, and by itself when something with styles is selected or a text box
// is being typed in; if it opened by itself, it goes again when that's done.

const NARROW = matchMedia('(max-width: 1100px)');
let panelOpenedForSelection = false;

function narrowWindow(): boolean {
  return NARROW.matches && !isMobile() && !api.engine;
}

function setPanelOver(open: boolean) {
  $('#app').classList.toggle('inspector-over', open);
  updatePanelButtons();
}

/** Types that have something to set in the panel (a comment has its own pop-up). */
const STYLED = new Set<string>(['text', 'replace', 'rect', 'ellipse', 'line', 'arrow', 'ink', 'highlight', 'whiteout', 'stamp', 'field', 'cloud', 'poly', 'callout']);

editor.addEventListener('selectionchange', () => {
  if (!narrowWindow()) return;
  const active = editor.activeAnnot();
  const open = $('#app').classList.contains('inspector-over');
  if (active && STYLED.has(active.annot.type)) {
    if (!open) {
      setPanelOver(true);
      panelOpenedForSelection = true;
    }
  } else if (!active && open && panelOpenedForSelection) {
    setPanelOver(false);
    panelOpenedForSelection = false;
  }
});

NARROW.addEventListener('change', () => {
  // back to a wide window: the panel goes back to its own column (or stays hidden, as chosen)
  if (!NARROW.matches) {
    $('#app').classList.remove('inspector-over');
    panelOpenedForSelection = false;
  }
  updatePanelButtons();
});

// --- the ribbon ---------------------------------------------------------------------------------
//
// Two layouts: the ribbon (tabs of labelled groups, Word-style, with page
// and zoom in a status bar at the bottom) and the classic one (the tool rail
// on the left and the command bar). Switching moves the shared controls
// (pager, zoom, panel toggles) between the command bar and the status bar,
// so each keeps its one set of event handlers.

const LAYOUT_KEY = 'inkleaf.layout';
let ribbon: Ribbon | null = null;
let statusBar: HTMLElement | null = null;
/** Where each moved control came from, to put it back for the classic layout. */
const moved: { el: HTMLElement; parent: HTMLElement; next: Node | null }[] = [];

const usingRibbon = () => $('#app').classList.contains('ribbon');

/** The layout to start with: what was chosen, or the ribbon for people new to Inkleaf. */
function savedLayout(): { ribbon: boolean; chosen: boolean } {
  try {
    const saved = localStorage.getItem(LAYOUT_KEY);
    if (saved) return { ribbon: saved === 'ribbon', chosen: true };
    // anything else of Inkleaf's in storage means it's been used before this version
    const returning = Object.keys(localStorage).some((k) => k.startsWith('inkleaf.'));
    return { ribbon: !returning, chosen: false };
  } catch (err) {
    logCaught('app.ts savedLayout', err);
    return { ribbon: true, chosen: false };
  }
}

function setLayout(useRibbon: boolean, remember: boolean) {
  if (isMobile()) return;
  const app = $('#app');
  if (useRibbon && !ribbon) {
    ribbon = createRibbon(supports, () => {
      updateRibbon();
      viewer.layout();
    });
    // the ribbon draws its buttons afresh on every tab and every relabel, so it
    // is told how to mark them each time rather than being marked once
    ribbon.setPainter(updateRibbon);
    ribbon.el.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-tool]');
      if (button && !(button as HTMLButtonElement).disabled) chooseTool(button.dataset.tool as Tool);
    });
  }
  // only the layout in use is in the page, so each control exists once
  if (useRibbon && ribbon && !ribbon.el.isConnected) $('#titlebar').after(ribbon.el);
  if (!useRibbon) ribbon?.el.remove();
  statusBar ??= h('footer', { id: 'statusbar', class: 'statusbar needs-doc' },
    h('div', { class: 'sb-start' }), h('div', { class: 'sb-middle' }), h('div', { class: 'sb-end' }));
  const status = statusBar;
  if (useRibbon && !status.isConnected) $('#workspace').after(status);
  if (useRibbon && !moved.length) {
    const take = (el: HTMLElement | null, into: Element) => {
      if (!el) return;
      moved.push({ el, parent: el.parentElement!, next: el.nextSibling });
      into.append(el);
    };
    const [start, middle, end] = [...status.children];
    take(document.querySelector('#commandbar .pager'), start);
    take($('#save-state'), middle);
    take($('#update-state'), middle);
    take($('#send-to-device'), end);
    take($('#enhance-toggle'), end);
    take($('#toggle-pages'), end);
    take($('#toggle-inspector'), end);
    take(document.querySelector('#commandbar .zoom'), end);
  } else if (!useRibbon && moved.length) {
    for (const { el, parent, next } of moved.reverse()) parent.insertBefore(el, next && next.parentNode === parent ? next : null);
    moved.length = 0;
  }
  if (!useRibbon) status.remove();
  app.classList.toggle('ribbon', useRibbon);
  // the chip lives in the command bar, which the ribbon hides
  renderUpdateStrip();
  textToolbar.dock(useRibbon && ribbon ? ribbon.fontSlot : null);
  if (remember) {
    try { localStorage.setItem(LAYOUT_KEY, useRibbon ? 'ribbon' : 'classic'); } catch (err) {
      logCaught('app.ts setLayout', err); /* fine: chosen again next time */ }
  }
  updatePanelButtons();
  updateChrome();
  updateToolButtons();
  renderQat($('#qat'));
  // the bar's buttons may have gone to the status bar and come back
  watchCommandBar();
  updateCommandBar();
  if (doc) requestAnimationFrame(() => viewer.layout());
}

/**
 * Why a command that needs a document still cannot run on this one, in the
 * words its button shows while it is greyed out. Empty when there is no reason
 * beyond the document itself.
 */
function disabledReason(command: Command): string {
  if (!doc || doc.pages.length >= 2) return '';
  // the commands that change the order of the pages have nothing to do in a
  // document of one page, and each one says so on its own greyed button
  if (command === 'rearrange-pages') return t('This document has one page, so there is nothing to rearrange.');
  if (command === 'reverse-pages') return t('This document has one page, so there is nothing to reverse.');
  if (command === 'move-pages') return t('This document has one page, so there is nothing to move.');
  if (command === 'swap-pages') return t('This document has one page, so there is nothing to swap.');
  return '';
}

/** Greys out what needs a document, and shows which tool, mode and theme are on. */
function updateRibbon() {
  if (!ribbon) return;
  const root = ribbon.el;
  root.querySelectorAll<HTMLButtonElement>('[data-command]').forEach((b) => {
    const command = b.dataset.command as Command;
    let disabled = !doc && !NO_DOC_NEEDED.has(command);
    if (command === 'undo') disabled = !doc?.canUndo;
    if (command === 'redo') disabled = !doc?.canRedo;
    if (command === 'uncrop-all') disabled = !doc?.pages.some((p) => p.crop);
    // an order change needs something to change: two pages, in a document
    // with at least two of them
    if (command === 'reverse-pages' || command === 'move-pages' || command === 'swap-pages') disabled = disabled || (doc?.pages.length ?? 0) < 2;
    if (FORM_DATA.has(command)) disabled = !xfaOf(doc);
    // a greyed-out button whose reason is the document's own says so in its card
    const why = disabled ? disabledReason(command) : '';
    if (why) {
      b.dataset.tip = why;
      b.dataset.tipWhy = '1';
    } else if (b.dataset.tipWhy) {
      delete b.dataset.tipWhy;
    }
    b.disabled = disabled;
    const on = command === `mode-${viewer.mode}` || (command === 'reading-rtl' && viewer.rtl) || command === `theme-${currentTheme}`
      || (command === 'read-mode' && readMode.active)
      || (command === 'text-viewer' && textView.open)
      || (command === 'ruler' && ruler.shown)
      || (command === 'toggle-sidebar' && !$('#app').classList.contains('sidebar-hidden'))
      || (command === 'toggle-inspector' && !$('#app').classList.contains('inspector-hidden'))
      || (command.startsWith('object-filter-') && !!doc && editor.tool === 'object' && command === `object-filter-${editor.objectFilter}`);
    if (on) b.setAttribute('aria-pressed', 'true');
    else b.removeAttribute('aria-pressed');
  });
  root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => {
    b.disabled = !doc;
    b.setAttribute('aria-pressed', String(!!doc && b.dataset.tool === editor.tool));
  });
}

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

function nextZoom(direction: 1 | -1) {
  const s = viewer.scale;
  if (direction > 0) return ZOOM_STEPS.find((z) => z > s + 0.001) ?? 5;
  return [...ZOOM_STEPS].reverse().find((z) => z < s - 0.001) ?? 0.25;
}

// --- popover menus ----------------------------------------------------------------------

interface MenuItem {
  label: string;
  /** The command it runs, so menus can leave out what this device can't do. */
  command?: string;
  icon?: string;
  hint?: string;
  action?: () => void;
  checked?: boolean;
  disabled?: boolean;
  submenu?: () => (MenuItem | 'separator')[];
}

const openMenus: HTMLElement[] = [];

function closeMenu(level = 0) {
  while (openMenus.length > level) openMenus.pop()!.remove();
  if (level === 0) {
    // the buttons a menu hangs off: the menus themselves, and the rail's Shapes
    // gallery, which is one button with seven tools behind it
    document.querySelectorAll('[data-menu][aria-expanded="true"], [data-shapes][aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  }
}

/** Leaves out what this device can't do, and the separators that leaves dangling. */
function available(items: (MenuItem | 'separator')[]): (MenuItem | 'separator')[] {
  const kept = items.filter((item) => item === 'separator' || !item.command || supports(item.command));
  return kept.filter((item, i) => item !== 'separator' || (i > 0 && i < kept.length - 1 && kept[i - 1] !== 'separator'));
}

function buildMenu(items: (MenuItem | 'separator')[], level: number): HTMLElement {
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const item of available(items)) {
    if (item === 'separator') {
      menu.append(h('div', { class: 'menu-separator' }));
      continue;
    }
    const trailing = item.submenu ? icon('chevron-right')
      : item.checked ? icon('check')
          : item.hint ? h('span', { class: 'menu-hint' }, item.hint) : null;
    const b = h('button', { class: `menu-item${item.submenu ? ' has-sub' : ''}`, role: 'menuitem', disabled: !!item.disabled, 'data-command': item.command },
      item.icon ? icon(item.icon) : h('span', { class: 'icon' }),
      h('span', { class: 'menu-label' }, item.label),
      trailing,
    );
    const openSub = () => {
      closeMenu(level + 1);
      menu.querySelectorAll('.menu-item.open').forEach((x) => x.classList.remove('open'));
      if (!item.submenu) return;
      b.classList.add('open');
      const sub = buildMenu(item.submenu(), level + 1);
      $('#menus').append(sub);
      openMenus.push(sub);
      const r = b.getBoundingClientRect();
      // submenus open towards the end of the line: right, or left in Arabic and Hebrew
      const towardsLeft = isRtl() ? r.left - sub.offsetWidth - 4 >= 8 : r.right + 4 + sub.offsetWidth > window.innerWidth;
      const left = towardsLeft ? r.left - sub.offsetWidth - 4 : r.right + 4;
      sub.style.left = `${Math.max(8, left)}px`;
      // a long submenu scrolls rather than running off the bottom (or top) of the window
      sub.style.maxHeight = `${window.innerHeight - 16}px`;
      sub.style.top = `${Math.max(8, Math.min(r.top - 5, window.innerHeight - sub.offsetHeight - 8))}px`;
    };
    b.addEventListener('pointerenter', openSub);
    b.addEventListener('click', () => {
      if (item.submenu) return openSub();
      closeMenu();
      item.action?.();
    });
    menu.append(b);
  }
  return menu;
}

/** `at` opens the menu at a point on screen instead of under a button (a right-click). */
function showMenu(anchor: HTMLElement | null, items: (MenuItem | 'separator')[], at?: { x: number; y: number }) {
  const wasOpen = !!anchor && anchor.getAttribute('aria-expanded') === 'true';
  closeMenu();
  if (wasOpen) return;
  const menu = buildMenu(items, 0);
  $('#menus').append(menu);
  openMenus.push(menu);
  const r = at
    ? { left: at.x, right: at.x, top: at.y, bottom: at.y }
    : anchor!.getBoundingClientRect();
  // lines up with the button's starting edge
  const left = isRtl() ? r.right - menu.offsetWidth : Math.min(r.left, window.innerWidth - menu.offsetWidth - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  // open below the button, or above it when there's more room there; scroll if it still doesn't fit
  const below = window.innerHeight - r.bottom - 14, above = r.top - 14;
  const upwards = menu.offsetHeight > below && above > below;
  menu.style.maxHeight = `${Math.max(120, upwards ? above : below)}px`;
  menu.style.top = upwards ? `${Math.max(8, r.top - 6 - menu.offsetHeight)}px` : `${r.bottom + 6}px`;
  anchor?.setAttribute('aria-expanded', 'true');
  menu.querySelector<HTMLElement>('.menu-item')?.focus();
}

// --- the command bar at a narrow window ------------------------------------------------
// Its three groups stop fitting somewhere under 1100px. Left alone, the far end
// simply slides off the window, and in Arabic the far end is the left edge: that
// is where Organize and Tools went, with nothing on screen to say they existed.
// So the buttons that no longer fit fold into one » at that end, and the same
// commands wait inside it.

/** The buttons that give up their place, first to last. */
const FOLD_ORDER = [
  'tools', 'pages', 'find', 'send-to-device', 'print', 'undo', 'redo',
  'toggle-pages', 'toggle-inspector', 'save', 'open',
];
const FOLDED = 'is-folded';
let cmdMore: HTMLButtonElement | null = null;
let foldFrame = 0;
let watchingBar = false;

/** The bar's foldable buttons, in the order they fold. */
function foldable(): HTMLElement[] {
  const bar = document.getElementById('commandbar');
  if (!bar) return [];
  return FOLD_ORDER
    .map((key) => bar.querySelector<HTMLElement>(`#${CSS.escape(key)}, [data-command="${key}"], [data-menu="${key}"]`))
    .filter((el): el is HTMLElement => !!el && !el.classList.contains('cmd-more'));
}

/** Folds what doesn't fit into the », or unfolds everything when it does. */
function updateCommandBar(): void {
  cancelAnimationFrame(foldFrame);
  // a frame's wait: at boot the window is still settling, and a width measured
  // now would fold buttons that fit a moment later
  foldFrame = requestAnimationFrame(() => {
    const bar = document.getElementById('commandbar');
    const end = bar?.querySelector<HTMLElement>('.cmd-right');
    if (!bar || !end) return;
    const buttons = foldable();
    for (const b of buttons) b.classList.remove(FOLDED);
    if (cmdMore) cmdMore.hidden = true;
    // the ribbon takes the bar out of the page; there is nothing to measure
    if (!bar.offsetParent) return;
    if (bar.scrollWidth <= bar.clientWidth) return;
    if (!cmdMore) {
      cmdMore = h('button', {
        class: 'cmd cmd-more', type: 'button', id: 'cmd-more',
        'data-menu': 'folded', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        title: t('More'), 'aria-label': t('More'),
      }, icon('ellipsis'));
    }
    // the far end of the bar, whichever side the mirror puts it on
    end.append(cmdMore);
    cmdMore.hidden = false;
    for (const b of buttons) {
      if (bar.scrollWidth <= bar.clientWidth) break;
      b.classList.add(FOLDED);
    }
  });
}

/** The » menu: what the bar put away, with the same commands in the same words. */
function foldedMenu(): MenuItems {
  const items: MenuItems = [];
  for (const b of foldable()) {
    if (!b.classList.contains(FOLDED)) continue;
    const words = (b.querySelector('span')?.textContent ?? b.title ?? '').trim();
    const named = /^(.*?)\s*\(([^()]{1,24})\)$/.exec(words);
    const label = (named ? named[1] : words) || t('More');
    const common = {
      label,
      icon: b.querySelector('svg.icon')?.getAttribute('data-icon') ?? undefined,
      hint: named ? named[2] : undefined,
      disabled: (b as HTMLButtonElement).disabled,
    };
    const menu = b.dataset.menu;
    const command = b.dataset.command;
    // a menu button keeps its own menu; a command button runs its command
    const list = menu ? menus[menu]() : null;
    if (list && !Array.isArray(list)) {
      items.push({ ...common, action: () => { void (list as Promise<MenuItems>).then((later) => cmdMore && showMenu(cmdMore, later)); } });
    } else if (list) {
      items.push({ ...common, submenu: () => list as MenuItems });
    } else {
      items.push({ ...common, command, action: () => { if (command) void run(command as Command); } });
    }
  }
  return items;
}

function watchCommandBar(): void {
  if (watchingBar) return;
  watchingBar = true;
  window.addEventListener('resize', updateCommandBar);
  const bar = document.getElementById('commandbar');
  if (bar && typeof ResizeObserver !== 'undefined') new ResizeObserver(updateCommandBar).observe(bar);
}

document.addEventListener('pointerdown', (e) => {
  const target = e.target as HTMLElement;
  if (openMenus.length && !target.closest('.menu') && !target.closest('[data-menu]')) closeMenu();
});

// Clicking away from a form field finishes that answer. The page doesn't take
// the focus itself, so without this the field kept it: the caret stayed in it
// and the value never reached the document until something else did.
document.addEventListener('pointerdown', (e) => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.classList.contains('form-field')) return;
  const target = e.target as Node | null;
  if (!target || active === target || active.contains(target)) return;
  active.blur();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openMenus.length) {
    e.stopPropagation();
    closeMenu();
  }
}, true);

const THEME_ICONS: Record<string, string> = { 'theme-system': 'monitor', 'theme-light': 'sun', 'theme-dark': 'moon' };

function menuFromTable(entries: MenuEntry[]): (MenuItem | 'separator')[] {
  const shown = entries
    .filter((entry) => entry === 'separator' || !(entry.devOnly && packaged))
    // a command this device cannot do is not offered: an item that is clicked
    // and does nothing reads as the app being broken
    .filter((entry) => entry === 'separator' || supports(entry.command))
    // and taking one out must not leave two lines where it used to be
    .filter((entry, i, all) => entry !== 'separator' || (i > 0 && i < all.length - 1 && all[i - 1] !== 'separator'));
  return shown
    .map((entry) => {
      if (entry === 'separator') return 'separator' as const;
      const key = commandKey(entry.command);
      return {
        label: t(isMobile() && entry.mobileLabel ? entry.mobileLabel : entry.label),
        icon: THEME_ICONS[entry.command],
        hint: key ? displayShortcut(key, isMac) : undefined,
        checked: entry.command.startsWith('theme-') ? entry.command === `theme-${currentTheme}`
          : entry.command === 'toggle-autosave' ? autosave.enabled
            : entry.command === 'toggle-ribbon' ? usingRibbon() : undefined,
        disabled: (!doc && !NO_DOC_NEEDED.has(entry.command)) || (FORM_DATA.has(entry.command) && !xfaOf(doc)),
        command: entry.command,
        action: () => run(entry.command),
      };
    });
}

type MenuItems = (MenuItem | 'separator')[];

/** The open button's menu: opening, recent files, and the ways of making a new PDF. */
async function openMenu(): Promise<MenuItems> {
  const recent: RecentFile[] = await api.recentFiles().catch((err) => { logCaught('app.ts openMenu', err); return []; });
  const recentItems = (): MenuItems => recent.slice(0, 12).map((r) => ({
    label: r.name.replace(/\.pdf$/i, ''),
    icon: 'file-text',
    hint: folderOf(r.path),
    action: () => void api.openRecent(r.path).then(openFile).catch((err) => showError(t('Couldn’t open this file'), err)),
  }));
  return [
    { label: t('Open…'), icon: 'folder-open', hint: displayShortcut('Mod+O', isMac), command: 'open', action: () => run('open') },
    { label: t('Recent files'), icon: 'clock', disabled: !recent.length, submenu: recent.length ? recentItems : undefined },
    'separator',
    { label: t('New blank PDF'), icon: 'file-plus-2', hint: displayShortcut('Mod+N', isMac), command: 'new', action: () => run('new') },
    { label: t('New window'), icon: 'panel-left-open', hint: displayShortcut('Mod+Shift+N', isMac), command: 'new-window', action: () => run('new-window') },
    'separator',
    { label: t('Combine files into one PDF…'), icon: 'files', command: 'combine-files', action: () => run('combine-files') },
    { label: t('Convert to PDF…'), icon: 'file-input', hint: t('Word, Excel, PowerPoint…'), command: 'convert-to-pdf', action: () => run('convert-to-pdf') },
    { label: t('Combine pictures into one PDF…'), icon: 'images', command: 'images-to-pdf', action: () => run('images-to-pdf') },
    { label: t('Scan to PDF…'), icon: 'scan-line', command: 'scan-to-pdf', action: () => run('scan-to-pdf') },
    { label: t('Web page to PDF…'), icon: 'globe', command: 'web-to-pdf', action: () => run('web-to-pdf') },
  ];
}

const menus: Record<string, () => MenuItems | Promise<MenuItems>> = {
  open: openMenu,
  folded: foldedMenu,
  autosave: () => [
    { label: t('Auto-save'), icon: 'refresh-cw', checked: autosave.enabled, command: 'toggle-autosave', action: () => run('toggle-autosave') },
    { label: t('Save now'), icon: 'save', hint: displayShortcut('Mod+S', isMac), command: 'save', action: () => run('save') },
    'separator',
    { label: t('Open backups folder'), icon: 'folder-open', command: 'open-backups', action: () => run('open-backups') },
  ],
  app: () => MENU.map((section) => ({ label: t(section.label), submenu: () => menuFromTable(section.items) })),
  tools: () => [
    { label: t('Recognise text (OCR)…'), icon: 'scan-text', command: 'ocr', action: () => run('ocr') },
    { label: t('Compress…'), icon: 'file-archive', command: 'compress', action: () => run('compress') },
    { label: t('Prepare to send…'), icon: 'send', command: 'prepare-to-send', action: () => run('prepare-to-send') },
    { label: t('Run a macro…'), icon: 'list-ordered', command: 'macros', action: () => run('macros') },
    { label: t('Password protect…'), icon: 'shield-check', command: 'protect', action: () => run('protect') },
    { label: t('Share securely…'), icon: 'qr-code', command: 'secure-share', action: () => run('secure-share') },
    { label: t('Add watermark…'), icon: 'droplets', command: 'watermark', action: () => run('watermark') },
    { label: t('Add background…'), icon: 'image', command: 'background', action: () => run('background') },
    { label: t('Page numbers, headers & footers…'), icon: 'list-ordered', command: 'decor', action: () => run('decor') },
    { label: t('Add form fields'), icon: 'text-cursor', command: 'form-builder', action: () => run('form-builder') },
    { label: t('Compare with another PDF…'), icon: 'git-compare', command: 'compare', action: () => run('compare') },
    'separator',
    { label: t('Convert to PDF…'), icon: 'file-input', hint: t('Word, Excel, PowerPoint…'), command: 'convert-to-pdf', action: () => run('convert-to-pdf') },
    { label: t('Convert PDF to…'), icon: 'file-output', hint: t('Word, Excel, PowerPoint…'), command: 'convert-from-pdf', action: () => run('convert-from-pdf') },
    { label: t('Web page to PDF…'), icon: 'globe', command: 'web-to-pdf', action: () => run('web-to-pdf') },
    { label: t('Scan to PDF…'), icon: 'scan-line', command: 'scan-to-pdf', action: () => run('scan-to-pdf') },
    { label: t('Combine pictures into one PDF…'), icon: 'images', command: 'images-to-pdf', action: () => run('images-to-pdf') },
    { label: t('Save as PDF/A…'), icon: 'archive', hint: t('For archiving'), command: 'pdf-to-pdfa', action: () => run('pdf-to-pdfa') },
    { label: t('Repair a damaged PDF…'), icon: 'wrench', command: 'repair', action: () => run('repair') },
    'separator',
    { label: t('AI Summarizer…'), icon: 'sparkles', command: 'ai-summarize', action: () => run('ai-summarize') },
    { label: t('Translate PDF…'), icon: 'languages', command: 'ai-translate', action: () => run('ai-translate') },
    { label: t('Ask this PDF…'), icon: 'message-circle-question', command: 'ai-ask', action: () => run('ai-ask') },
    { label: t('AI settings…'), icon: 'wrench', command: 'ai-settings', action: () => run('ai-settings') },
    'separator',
    { label: isMobile() ? t('Send to Computer…') : t('Send to Phone…'), icon: isMobile() ? 'monitor' : 'smartphone', command: 'link-send', action: () => run('link-send') },
    { label: isMobile() ? t('Connect to a Computer…') : t('Connect a Phone…'), icon: 'qr-code', command: 'link-pair', action: () => run('link-pair') },
    'separator',
    { label: t('All tools'), icon: 'layout-grid', hint: displayShortcut('Mod+K', isMac), command: 'all-tools', action: () => run('all-tools') },
  ],
  zoom: () => [
    ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((z) => ({
      label: `${z * 100}%`, checked: Math.abs(viewer.scale - z) < 0.005, action: () => viewer.setScale(z),
    })),
    'separator' as const,
    { label: t('Fit width'), icon: 'maximize-2', hint: displayShortcut('Mod+1', isMac), action: () => viewer.fitWidth() },
    { label: t('Fit page'), icon: 'file-text', hint: displayShortcut('Mod+2', isMac), action: () => viewer.fitPage() },
    'separator' as const,
    { label: t('Continuous scroll'), icon: 'rectangle-vertical', checked: viewer.mode === 'continuous', command: 'mode-continuous', action: () => run('mode-continuous') },
    { label: t('Two pages side by side'), icon: 'columns-2', checked: viewer.mode === 'spread', command: 'mode-spread', action: () => run('mode-spread') },
    { label: t('One page at a time'), icon: 'book-open', checked: viewer.mode === 'single', command: 'mode-single', action: () => run('mode-single') },
    'separator' as const,
    { label: t('Read right to left'), icon: 'arrow-right-left', checked: viewer.rtl, disabled: !doc, command: 'reading-rtl', action: () => run('reading-rtl') },
  ],
};

// --- toolbar wiring -------------------------------------------------------------------------

/** The rail's Shapes button keeps the last shape you drew with on it (shape-menu.ts). */
function updateToolButtons() {
  const tool = editor.tool;
  if (SHAPE_TOOLS.has(tool)) rememberShape(tool);
  paintShapeButton($('[data-shapes]'));
  document.querySelectorAll<HTMLElement>('#rail [data-tool], #qat [data-tool]').forEach((b) => {
    const pressed = b.hasAttribute('data-shapes') ? SHAPE_TOOLS.has(tool) : b.dataset.tool === tool;
    b.setAttribute('aria-pressed', String(pressed));
  });
  updateRibbon();
}

/** A tool button, from the rail or the ribbon. */
function chooseTool(tool: Tool) {
  // Snapshot is a one-shot tool of its own: picking a tool leaves it
  if (snapshot.active) snapshot.set(false);
  if (tool === 'sign') void startSign();
  else if (tool === 'image') void startImage();
  else editor.setTool(tool);
}

// --- a right-click on a mark -------------------------------------------------------------
// Foxit's object menu, with only what this app can actually do: the four
// clipboard commands and Delete are the same ones the keys run, the two
// stacking commands move the mark in the page's own drawing order, and
// Properties points at the panel where a mark's colour, width and text live.

/** Puts the selected mark at the front or the back of its page, as one undo step. */
function stackMark(where: 'front' | 'back') {
  const d = doc;
  const at = editor.selection;
  if (!d || !at) return;
  if (where === 'front') d.bringToFront(at.pageId, at.id);
  else d.sendToBack(at.pageId, at.id);
  d.commit();
}

/** Opens the properties panel, where the selected mark's own settings are, and shows the eye where it is. */
function showMarkProperties() {
  const panel = $('#inspector');
  if (getComputedStyle(panel).visibility === 'hidden') void run('toggle-inspector');
  requestAnimationFrame(() => {
    panel.classList.remove('props-flash');
    void panel.offsetWidth;
    panel.classList.add('props-flash');
    window.setTimeout(() => panel.classList.remove('props-flash'), 1400);
  });
}

editor.addEventListener('mark-menu', (event) => {
  const { clientX, clientY } = (event as CustomEvent<{ pageId: string; id: string; clientX: number; clientY: number }>).detail;
  const mark = editor.selection && doc ? doc.findAnnot(editor.selection.id)?.annot ?? null : null;
  // another app's mark is drawn by the file: it can be deleted, not copied
  const foreign = !mark || mark.type === 'other';
  const hint = (command: AppCommand) => {
    const key = commandKey(command);
    return key ? displayShortcut(key, isMac) : undefined;
  };
  showMenu(null, [
    { label: t('Cut'), icon: 'scissors', hint: hint('cut'), action: () => run('cut'), disabled: foreign },
    { label: t('Copy'), icon: 'copy', hint: hint('copy'), action: () => run('copy'), disabled: foreign },
    { label: t('Paste'), icon: 'clipboard-paste', hint: hint('paste'), action: () => run('paste'), disabled: !editor.canPaste },
    { label: t('Duplicate'), icon: 'layers', hint: hint('duplicate'), action: () => run('duplicate'), disabled: foreign },
    { label: t('Delete'), icon: 'trash-2', hint: t('Del'), action: () => run('delete') },
    'separator',
    { label: t('Bring to front'), icon: 'arrow-up', action: () => stackMark('front') },
    { label: t('Send to back'), icon: 'arrow-down', action: () => stackMark('back') },
    'separator',
    { label: t('Properties…'), icon: 'sliders-horizontal', action: () => showMarkProperties() },
  ], { x: clientX, y: clientY });
});

editor.addEventListener('toolchange', updateToolButtons);
// the ribbon's object-filter chips follow the filter the inspector shows
editor.addEventListener('objectfilter', updateRibbon);

/** The gallery behind the rail's Shapes button: every shape, with its own letter. */
function shapeMenuItems(button: HTMLElement): MenuItems {
  const now = editor.tool;
  const showing = SHAPE_TOOLS.has(now) ? now : button.dataset.tool;
  return SHAPES.map((shape) => {
    const key = toolKey(shape.tool);
    return {
      label: t(shape.label),
      icon: shape.icon,
      hint: key ? showKey(key) : undefined,
      checked: shape.tool === showing,
      action: () => chooseTool(shape.tool),
    };
  });
}

$('#rail').addEventListener('click', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLElement>('[data-tool]');
  if (!button) return;
  // One button, a gallery behind it (the ribbon and the letters still pick one
  // shape directly, and the button keeps showing the last one you used). The
  // first click arms the shape it is showing, so a click and then a drag draws
  // it; clicking it again, once that shape is the tool, opens the gallery.
  if (button.hasAttribute('data-shapes')) {
    const shape = (button.dataset.tool || 'rect') as Tool;
    if (editor.tool !== shape) return chooseTool(shape);
    return showMenu(button, shapeMenuItems(button));
  }
  chooseTool(button.dataset.tool as Tool);
});

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (target.closest('.menu')) return;
  const qatTool = target.closest<HTMLElement>('#qat [data-tool]');
  if (qatTool) {
    if (!(qatTool as HTMLButtonElement).disabled) chooseTool(qatTool.dataset.tool as Tool);
    return;
  }
  const menuButton = target.closest<HTMLElement>('[data-menu]');
  if (menuButton) {
    const items = menus[menuButton.dataset.menu!]();
    if (items instanceof Promise) void items.then((list) => showMenu(menuButton, list));
    else showMenu(menuButton, items);
    return;
  }
  const button = target.closest<HTMLElement>('[data-command]');
  if (button && !(button as HTMLButtonElement).disabled) void run(button.dataset.command as Command);
});

// One context menu for every toolbar button: pin it to the Quick Access
// Toolbar, or take it off. A QAT button also offers Customize.
document.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement;
  if (target.closest('.menu')) return;
  const own = target.closest<HTMLElement>('#qat [data-command], #qat [data-tool], #qat [data-menu]');
  const button = own ?? target.closest<HTMLElement>('button[data-command], button[data-tool], button[data-menu]');
  const item = itemOf(button);
  if (!button || !item) return;
  e.preventDefault();
  const pinnedItem: QatItem = item;
  const pinned = own ? true : isPinned(pinnedItem);
  showMenu(button, [
    {
      label: pinned ? t('Remove from Quick Access Toolbar') : t('Add to Quick Access Toolbar'),
      icon: pinned ? 'x' : 'plus',
      action: () => {
        togglePinned(pinnedItem);
        renderQat($('#qat'));
      },
    },
    { label: t('Customize Quick Access Toolbar…'), icon: 'settings-2', action: () => openCustomize() },
  ]);
});

const pageInput = $<HTMLInputElement>('#page-input');
pageInput.addEventListener('change', () => {
  const n = Number(pageInput.value);
  const target = doc?.pages[n - 1];
  if (target) viewer.scrollToPage(target.id);
  else updatePager();
  pageInput.blur();
});
pageInput.addEventListener('keydown', (e) => e.key === 'Enter' && pageInput.blur());

viewer.addEventListener('pagechange', () => {
  updatePager();
  // the text panel and the ruler both show the page you are on
  textView.refresh();
  ruler.schedule();
});
// a file can come back in the view it was left in, and Read right to left turns
// the two-page view on: the ribbon's mark follows whichever way it went
viewer.addEventListener('modechange', () => updateRibbon());
viewer.addEventListener('zoom', () => {
  $('#zoom-label').textContent = `${Math.round(viewer.scale * 100)}%`;
  if (editor.text.active) editor.text.layout();
  ruler.schedule();
});

// Read Mode gives the screen to the page; Esc gives it back, without asking.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !readMode.active || isModalOpen()) return;
  e.preventDefault();
  readMode.set(false);
});

// --- keyboard shortcuts ---------------------------------------------------------------------
// The keys come from shortcuts.ts, which knows the usual ones and any you've
// changed. On Windows and Linux there's no menu bar, so every key is matched
// here. On a Mac the menu bar matches the menu commands' keys (it's told
// about changed ones), and the keys for tools and style shortcuts are matched
// here.

const TEXT_COMMANDS = new Set<Command>(['undo', 'redo', 'cut', 'copy', 'paste', 'duplicate', 'delete', 'select-all']);

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  const action = actionFor(keyOf(e));
  if (!action) return;
  if (action.kind === 'command') {
    if (isMac || isModalOpen()) return;
    // a key without Ctrl or Alt types a letter in a box, so it's left for the box
    const plain = !/(^|\+)(Mod|Ctrl|Alt)\+/.test(keyOf(e)) && !/^(Shift\+)?F\d+$/.test(keyOf(e));
    // undo and redo in a box the app owns (the page number, the find box) are
    // for the document, not for that box
    const forDocument = (action.command === 'undo' || action.command === 'redo') && !isTypingWords();
    if ((TEXT_COMMANDS.has(action.command) || plain) && isTyping() && !forDocument) return;
    e.preventDefault();
    void run(action.command);
    return;
  }
  // tools and style shortcuts are for the page, not for a box being typed into
  if (isModalOpen() || isTyping() || !doc) return;
  e.preventDefault();
  if (action.kind === 'tool') chooseTool(action.tool);
  else markWithStyle(action.style);
});

/** Underline, Strike and Squiggly: a line on the words that are selected now. */
function markSelectedWords(kind: 'underline' | 'strike' | 'squiggly') {
  if (!pageTextSelection()) {
    toast(t('Select some words on the page first, then press the shortcut.'), 'info');
    return;
  }
  if (!editor.markSelectedText(kind)) toast(t('Those words can’t be marked here.'), 'info');
}

/** A style shortcut: marks the selected words in its own colour, leaving the tools and their colours as they were. */
function markWithStyle(style: StyleShortcut) {
  if (!pageTextSelection()) {
    toast(t('Select some words on the page first, then press the shortcut.'), 'info');
    return;
  }
  if (!editor.markSelectedText(style.mark, style.color)) toast(t('Those words can’t be marked here.'), 'info');
}

// the Mac's menu bar shows (and answers to) the keys you've chosen
const tellMenuBar = () => api.setMenuShortcuts?.(menuOverrides());
if (isMac) tellMenuBar();
onShortcutsChanged(() => {
  if (isMac) tellMenuBar();
});

// Keys that aren't menu items.
window.addEventListener('keydown', (e) => {
  if (isModalOpen() || isTyping() || !doc) return;
  if (e.key === 'PageDown' || e.key === 'PageUp') {
    e.preventDefault();
    void run(e.key === 'PageDown' ? 'next-page' : 'prev-page');
  }
});

// --- welcome screen -----------------------------------------------------------------------------

function timeAgo(ms: number) {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return t('Just now');
  // the browser knows how to say "5 minutes ago" in every language
  const rtf = new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto', style: 'short' });
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  const days = Math.round(hours / 24);
  if (days < 7) return rtf.format(-days, 'day');
  return new Date(ms).toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

function folderOf(path: string) {
  const sep = path.includes('\\') ? '\\' : '/';
  const parts = path.split(sep);
  parts.pop();
  return parts.slice(-2).join(sep) || path;
}

// --- "Make Inkleaf my default PDF app" -----------------------------------------------------------

/** Set while Windows Settings is open for this, so coming back to the window checks again. */
let defaultPending = false;

async function offerDefaultApp(slot: HTMLElement) {
  const { state, dismissed } = await api.defaultAppState().catch(() => ({ state: 'unsupported' as const, dismissed: true }));
  if (state !== 'not-default' || (dismissed && !defaultPending)) return;

  const text = h('p', {}, defaultPending
    ? t('In Settings, choose InkLeaf PDF for .pdf files. This message goes away once it’s set.')
    : t('Make InkLeaf PDF the app that opens PDFs when you double-click them.'));
  const make = h('button', { class: 'btn btn-primary' }, t('Make it the default'));
  const later = h('button', { class: 'btn' }, t('Not now'));
  make.addEventListener('click', () => void makeDefault(slot));
  later.addEventListener('click', () => {
    api.dismissDefaultApp();
    defaultPending = false;
    slot.replaceChildren();
  });
  slot.replaceChildren(
    h('div', { class: 'default-offer' },
      h('span', { class: 'default-offer-icon' }, icon('file-text')),
      h('div', { class: 'default-offer-text' }, h('strong', {}, t('Open PDFs with InkLeaf PDF?')), text),
      h('div', { class: 'default-offer-actions' }, make, later),
    ),
  );
}

async function makeDefault(slot: HTMLElement | null) {
  const result = await api.makeDefaultApp().catch(() => 'failed' as const);
  if (result === 'done') {
    toast(t('InkLeaf PDF now opens your PDFs.'), 'success');
    slot?.replaceChildren();
  } else if (result === 'settings') {
    defaultPending = true;
    if (slot) void offerDefaultApp(slot);
    else toast(t('Windows Settings is open. Choose InkLeaf PDF for .pdf files there.'));
  } else if (result === 'unsupported') {
    toast(t('This copy of InkLeaf PDF isn’t installed, so it can’t be your default PDF app. Install it from the website or the Microsoft Store first.'), 'info', 7000);
  } else {
    toast(t('Couldn’t change the default app. You can set it in your system settings instead.'), 'error');
  }
}

async function makeDefaultFromMenu() {
  const { state } = await api.defaultAppState().catch(() => ({ state: 'unsupported' as const }));
  if (state === 'default') return toast(t('InkLeaf PDF is already your default PDF app.'), 'success');
  return makeDefault(doc ? null : document.querySelector<HTMLElement>('#welcome .default-slot'));
}

// back from Windows Settings (or anywhere the default was changed): see
// whether Inkleaf opens PDFs now, and if so put the offer away
window.addEventListener('focus', async () => {
  const offer = document.querySelector('#welcome .default-offer');
  if (!defaultPending && !offer) return;
  const { state } = await api.defaultAppState().catch(() => ({ state: 'unsupported' as const }));
  if (state !== 'default') return;
  if (defaultPending) toast(t('InkLeaf PDF now opens your PDFs.'), 'success');
  defaultPending = false;
  document.querySelector('#welcome .default-slot')?.replaceChildren();
});

async function renderWelcome() {
  if (doc) return;
  const recent: RecentFile[] = await api.recentFiles().catch((err) => { logCaught('app.ts renderWelcome', err); return []; });
  const root = $('#welcome');

  const card = (r: RecentFile) => {
    const remove = h('span', { class: 'recent-remove', role: 'button', title: t('Remove from this list') }, icon('x'));
    remove.addEventListener('click', async (e) => {
      e.stopPropagation();
      await api.forgetRecent(r.path);
      void renderWelcome();
    });
    const el = h('button', { class: 'recent-card', title: r.path },
      h('div', { class: 'recent-thumb' }, r.thumb ? h('img', { src: r.thumb, alt: '' }) : icon('file-text')),
      h('div', { class: 'recent-meta' },
        h('span', { class: 'recent-name', dir: 'auto' }, r.name.replace(/\.pdf$/i, '')),
        h('span', { class: 'recent-sub', dir: 'auto' }, timeAgo(r.openedAt)),
        h('span', { class: 'recent-sub', dir: 'auto' }, folderOf(r.path)),
      ),
      remove,
    );
    el.addEventListener('click', async () => {
      try {
        await openFile(await api.openRecent(r.path));
      } catch (err) {
        showError(t('Couldn’t open this file'), err);
        void renderWelcome();
      }
    });
    return el;
  };

  // The name the button is known by: the label, then the line under it. Without
  // this the two runs of text sit in the markup with nothing between them, so
  // anything that reads the button's name gets "New blank PDFCtrl+N".
  const action = (iconName: string, title: string, sub: string, command: Command, primary = false) =>
    h('button', {
      class: `start-action${primary ? ' primary' : ''}`,
      'data-command': command,
      title: `${title}: ${sub}`,
      'aria-label': `${title}: ${sub}`,
    },
      h('span', { class: 'start-icon' }, icon(iconName)),
      h('span', { class: 'start-text' }, h('strong', {}, title), h('span', {}, sub)),
    );

  const phone = isMobile();
  const defaultSlot = h('div', { class: 'default-slot' });
  void offerDefaultApp(defaultSlot);
  root.replaceChildren(
    h('div', { class: 'home' },
      h('div', { class: 'home-intro' },
        h('h1', {}, t('Open a PDF to get started')),
        h('p', {}, phone
          ? t('Edit, sign, fill and organise PDFs. Everything stays on this phone.')
          : t('Edit, sign, fill and organise PDFs. Everything stays on this computer.')),
      ),
      h('div', { class: 'start-actions' },
        action('folder-open', t('Open file'), phone ? t('From your phone or cloud storage') : displayShortcut('Mod+O', isMac), 'open', true),
        action('file-text', t('New blank PDF'), phone ? t('Start from an empty page') : displayShortcut('Mod+N', isMac), 'new'),
        action('file-input', t('Convert to PDF'), t('Word, Excel, PowerPoint, pictures…'), 'convert-to-pdf'),
        action('layout-grid', t('All tools'), t('Merge, scan, compress, translate…'), 'all-tools'),
        phone ? action('monitor', t('Connect to a computer'), t('Send PDFs back and forth over your Wi-Fi'), 'link-pair') : null,
      ),
      defaultSlot,
      h('section', { class: 'recent' },
        h('h2', {}, t('Recent files')),
        recent.length
          ? h('div', { class: 'recent-grid' }, ...recent.map(card))
          : h('div', { class: 'recent-empty' },
              icon('clock'),
              h('p', {}, phone
                ? t('Files you open will show up here, along with PDFs you share to InkLeaf PDF from other apps or send from your computer.')
                : t('Files you open will show up here. You can also drop a PDF (or a Word file, spreadsheet, slides or picture to convert) anywhere in this window.'))),
      ),
      h('footer', { class: 'home-foot' },
        h('span', {}, ...richText(t('Built by {name}, free and open source'), { name: h('strong', {}, 'EPD') })),
        // the version, on the screen he sees most, and it is the shortest way
        // to ask about a new one: pressing it checks, and the answer comes in
        // the same words the chip and the strip use
        h('button', {
          class: 'coffee-link',
          'data-command': 'check-updates',
          title: t('Version {version}. Press to check for updates.', { version: runningVersion }),
        }, runningVersion ? `v${runningVersion}` : ''),
        h('button', { class: 'coffee-link', 'data-command': 'donate' }, icon('coffee'), t('Buy me a coffee')),
      ),
    ),
  );
}

// --- drag and drop files onto the window -------------------------------------------------------

let dragDepth = 0;
const overlay = $('#drop-overlay');

function hasFiles(e: DragEvent) {
  return e.dataTransfer?.types.includes('Files') && !e.dataTransfer.types.includes('application/x-inkleaf-pages');
}

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  $('#drop-overlay-text').textContent = doc ? t('Drop to open or insert') : t('Drop to open');
  if (!(e.target as HTMLElement).closest('#sidebar')) overlay.hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) overlay.hidden = true;
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  overlay.hidden = !!(e.target as HTMLElement).closest('#sidebar');
});
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  overlay.hidden = true;

  const files = [...(e.dataTransfer?.files ?? [])].filter((f) => {
    const ext = f.name.toLowerCase().split('.').pop() ?? '';
    return ext === 'pdf' || CONVERTIBLE.includes(ext);
  });
  if (!files.length) {
    toast(t('InkLeaf PDF can’t open that kind of file.'), 'error');
    return;
  }

  const readDropped = async (file: File): Promise<OpenedFile> => {
    const path = api.pathForFile(file);
    if (path) {
      try {
        return await api.openPath(path);
      } catch (err) {
        logCaught('app.ts openPathFallback', err);
        // fall through and read it ourselves
      }
    }
    return { path: null, name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
  };

  if (doc) {
    const choice = await modal({
      title: files.length === 1 ? t('What should happen with “{name}”?', { name: files[0].name }) : t('What should happen with these {count} files?', { count: files.length }),
      buttons: [
        { label: t('Cancel'), value: 'cancel' },
        { label: files.length === 1 ? t('Open in a new tab') : t('Open each in a tab'), value: 'open' },
        { label: t('Insert pages here'), value: 'insert', primary: true },
      ],
    });
    if (choice === 'insert') {
      const target = doc!;
      const { convertToPdf } = await import('./to-pdf');
      const picked: { name: string; data: Uint8Array }[] = [];
      for (const f of files) {
        const data = new Uint8Array(await f.arrayBuffer());
        try {
          // other kinds of file are turned into PDF pages first
          picked.push(/\.pdf$/i.test(f.name) ? { name: f.name, data } : { name: f.name, data: (await withBusy(t('Converting “{name}”…', { name: f.name }), () => convertToPdf({ name: f.name, data }, progress))).bytes });
        } catch (err) {
          showError(t('Couldn’t convert “{name}”', { name: f.name }), err);
        }
      }
      if (picked.length) await withBusy(t('Inserting pages…'), () => insertPdfFiles(target, picked, afterCurrentIndex()));
      return;
    }
    if (choice !== 'open') return;
  }

  for (const file of files) await openFile(await readDropped(file));
});

// --- about & shortcuts -----------------------------------------------------------------------------

async function showAbout() {
  const info = await api.info();
  void modal({
    title: 'InkLeaf PDF',
    body: h('div', { class: 'about' },
      h('p', {}, t('Version {version}', { version: info.version })),
      h('p', {}, isMobile()
        ? t('A free, open-source PDF editor. Everything happens on this phone; no files are uploaded anywhere.')
        : t('A free, open-source PDF editor. Everything happens on this computer; no files are uploaded anywhere.')),
      h('p', { class: 'muted' }, t('Built by EPD (Priyansh Das). Licensed under the GNU GPL, version 3 or later: you’re free to use, study, share and change it.')),
      communityLinks(),
      h('p', { class: 'muted small' },
        t('Built with pdf.js (Apache 2.0), pdf-lib (MIT), lopdf (MIT), Tesseract OCR (Apache 2.0), docx (MIT), Instrument Sans and DejaVu fonts (OFL / Bitstream Vera), Lucide icons (ISC). '),
        t('Electron {electron}.', { electron: info.electron })),
    ),
    buttons: [
      { label: t('Source code'), value: 'code' },
      { label: DONATE_URL ? t('Buy me a coffee') : t('Star on GitHub'), value: 'support' },
      { label: t('Close'), value: 'close', primary: true },
    ],
  }).then((choice) => {
    if (choice === 'code') api.openExternal(REPO_URL);
    if (choice === 'support') api.openExternal(DONATE_URL || REPO_URL);
  });
}

/** GitHub, Discord and Reddit, for the About box. Brand names, so not translated. */
function communityLinks() {
  const link = (label: string, iconName: string, url: string) => {
    const a = h('a', { href: url, class: 'about-link' }, icon(iconName), label);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      api.openExternal(url);
    });
    return a;
  };
  return h('p', { class: 'about-links' },
    link('GitHub', 'git-branch', REPO_URL),
    link('Discord', 'message-circle', DISCORD_URL),
    link('Reddit', 'messages-square', REDDIT_URL),
  );
}

function showShortcuts() {
  void import('./shortcuts-dialog').then(({ shortcutsDialog }) => shortcutsDialog());
}
// from Settings
window.addEventListener('inkleaf-shortcuts', showShortcuts);

// --- start up ------------------------------------------------------------------------------------

/** On a phone the page list and properties are drawers that start closed. */
function setUpPhoneLayout() {
  document.documentElement.classList.add('mobile');
  const app = $('#app');
  app.classList.add('sidebar-hidden', 'inspector-hidden');
  const closeDrawers = () => {
    if (app.classList.contains('sidebar-hidden') && app.classList.contains('inspector-hidden')) return;
    app.classList.add('sidebar-hidden', 'inspector-hidden');
    updatePanelButtons();
  };
  const scrim = h('div', { class: 'scrim', 'aria-hidden': 'true' });
  scrim.addEventListener('click', closeDrawers);
  $('#workspace').append(scrim);
  // picking a page, bookmark or comment takes you there, so get the drawer out of the way
  $('#sidebar').addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('.thumb, .bm-title, .comment-item')) {
      setTimeout(closeDrawers, 120);
    }
  });
  // the phone's back button closes a drawer before anything else
  window.addEventListener('inkleaf-back', (e) => {
    if (!app.classList.contains('sidebar-hidden') || !app.classList.contains('inspector-hidden')) {
      closeDrawers();
      e.preventDefault();
    }
  });
}

async function start() {
  localizeStatic();
  // buttons for things this device can't do (on a phone: new windows, updates…)
  document.querySelectorAll<HTMLElement>('[data-command]').forEach((el) => {
    if (!supports(el.dataset.command!)) el.hidden = true;
  });
  if (isMobile()) setUpPhoneLayout();
  if (isMobile()) {
    // on a phone, the paired device is a computer
    const send = $('#send-to-device');
    send.title = t('Send to computer');
    send.querySelector('[data-icon]')?.setAttribute('data-icon', 'monitor');
  }
  hydrateIcons();
  setupRail();
  if (!isMobile() && !api.engine) {
    const layout = savedLayout();
    setLayout(layout.ribbon, false);
    // someone who knows the classic layout hears about the ribbon once
    if (!layout.chosen && !layout.ribbon) {
      try { localStorage.setItem(LAYOUT_KEY, 'classic'); } catch (err) {
        logCaught('app.ts rememberLayout', err); /* fine */ }
      setTimeout(() => toast(t('New: a ribbon toolbar, like Word’s. Try it from the menu: {path}.', { path: `${t('View')} › ${t('Ribbon Toolbar')}` }), 'info', 9000), 2500);
    }
  }
  // Settings (or another window's choice) can switch layouts
  window.addEventListener('inkleaf-layout', (e) => setLayout((e as CustomEvent<boolean>).detail, true));
  // Settings offers the palette too; it is a dialog, so it cannot run the
  // command (a modal swallows commands) and asks for the switch directly
  window.addEventListener('inkleaf-theme', (e) => {
    const want = (e as CustomEvent<string>).detail;
    if (want === 'system' || want === 'light' || want === 'dark') setTheme(want);
  });
  if (!isMobile()) sidebarResizer($('#app'), $('#sidebar'), $('#workspace'));
  try {
    if (!isMobile() && localStorage.getItem('inkleaf.sidebar-hidden')) $('#app').classList.add('sidebar-hidden');
    if (!isMobile() && localStorage.getItem('inkleaf.inspector-hidden')) $('#app').classList.add('inspector-hidden');
  } catch (err) {
    logCaught('app.ts restorePanelHidden', err);
    // ignore
  }
  bootPhase('start');
  const [theme, info] = await Promise.all([api.theme(), api.info()]);
  bootPhase('settings');
  currentTheme = theme;
  paintTheme();
  packaged = info.packaged;
  userName = info.userName;
  try {
    // comments are signed with the computer's account name until you change it
    if (localStorage.getItem('inkleaf.author') === null && userName) localStorage.setItem('inkleaf.author', userName);
    const mode = localStorage.getItem('inkleaf.mode') as ReadingMode | null;
    if (mode === 'spread' || mode === 'single') viewer.setMode(mode);
  } catch (err) {
    logCaught('app.ts restoreStartSettings', err);
    // storage unavailable: defaults are fine
  }
  api.onUpdate(onUpdate);
  // a failure is said loudly; a line about something already dealt with (last
  // session's file that is gone, say) is said quietly and left up a little longer
  api.onNotice?.((notice) => notice.kind === 'info'
    ? toast(notice.message, 'info', 8000)
    : toast(notice.message, 'error', 9000));
  // a window that opens after the download finished still says so
  void api.info().then((info) => {
    runningVersion = info.version;
    renderUpdate();
  });
  void api.updateState().then((state) => {
    if (!state || state.state === 'checking' || state.state === 'none') return;
    update = state;
    if ((state.state === 'downloading' || state.state === 'ready') && state.version) updateVersion = state.version;
    renderUpdate();
  });
  void import('./link-ui').then((m) => m.watchLink());
  // language packs download in the background the first time they're needed
  api.onPackProgress(({ received, total }) => {
    if (!total) return;
    const mb = (n: number) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
    liveStatus(received >= total ? null : t('Downloading a language pack… {done} of {total} MB', { done: mb(received), total: mb(total) }));
    if (received >= total) toast(t('Language pack downloaded. It works offline from now on.'), 'success');
  });
  updateToolButtons();
  updatePanelButtons();
  updateChrome();
  // a window that was handed a file goes straight to it: painting the home
  // screen first puts a second of "open a PDF" in front of the document the
  // person already double-clicked
  if (!info.pendingFiles) void renderWelcome();
  // in engine mode the phone app asks itself, on its own welcome screen
  if (info.needsAgreement && !api.engine) await askForAgreement();
  // the first time, offer the built-in AI (installed builds only: the
  // Windows installer may already have asked, and then this stays away)
  if (info.packaged && !isMobile() && !api.engine) {
    setTimeout(() => void import('./get-started').then((m) => m.maybeGetStarted(api, !!info.store)).catch((err) => { logCaught('app.ts (anon)', err); }), 1500);
  }

  // exact font widths and the PDF writer aren't needed until you edit, so
  // fetch them once the window is showing
  const warmUp = () => {
    void loadFontMetrics().then(() => viewer.redraw());
    import('./exporter').catch(() => {}); // so the first save doesn't wait for it
  };
  if ('requestIdleCallback' in window) requestIdleCallback(warmUp, { timeout: 1500 });
  else setTimeout(warmUp, 300);

  api.onMenu((command: MenuCommand) => run(command));
  api.onSaveBeforeClose(() => saveAllBeforeClose());
  api.onCloseConfirm?.((info) => { void askBeforeClose(info); });
  api.onCombine?.((request) => void combineFiles(request));
  api.onShellJob?.((request) => queueShellJob(request));
  // one after another, so several files (last session's, say) keep their order
  let opened = Promise.resolve();
  api.onOpenFile((file) => {
    // a file that cannot be opened says why in the console, rather than
    // vanishing: a headless run has no other way to see it
    opened = opened.then(() => openFile(file)).catch((e) => console.error('could not open the file main sent', e));
  });
  // which files are open here, for next time: on every change, and now and then for the page
  if (api.reportSession) setInterval(reportSession, 3000);
  // closing the window (or the app) keeps each file's page too
  addEventListener('pagehide', () => tabs.forEach(rememberReadingPlace));
  void offerRecovery();

  if (api.engine) await startEngineMode();

  // for automated tests only: exposes internals without touching the UI
  (window as unknown as { __inkleaf: unknown }).__inkleaf = {
    getDoc, viewer, editor, exportPdf, autosave, t, tabCount: () => tabs.length, run: (c: Command) => run(c),
    // every string the window asked for in a language that had no line for it
    i18nMisses,
    // the shared page-range control, so a test can stand it up in a window of its own
    pageRange: (options?: Parameters<typeof pageRange>[0]) => pageRange(options),
    // the picture drawn under the pointer while a page picture is moved
    dragComposite: { state: () => editor.dragComposite.state(), canvas: () => editor.dragComposite.element() },
    allDocs: () => tabs.map((t) => t.doc),
    openFile: (file: OpenedFile) => openFile(file),
    exportBatch: async (d: EditorDoc, groups: string[][]) => (await import('./exporter')).exportBatch(d, groups),
    core: async () => (await import('./core')).core,
    xfaScripts: () => scriptsOf(xfaOf(doc)),
    /** The text runs of any page, read the way Find, Compare and Edit text read them. */
    pageRuns: async (page: PDFPageProxy) => (await import('./text-finder')).pageRuns(page),
    /** Opens a PDF the way the app does, without showing it: a proxy whose pages were never drawn. */
    openPdf: async (bytes: Uint8Array) => (await import('./pdf')).loadPdf(bytes),
    /** A translated line, laid over the one it replaces, as Translate builds it. */
    overlayFor: async (run: unknown, text: string) => {
      const { measureText } = await import('./fonts');
      const annot = (await import('./ai-tools')).overlay(run as never, text);
      return { annot, block: measureText(annot) };
    },
    /** What the AI tools hand a model: a PDF's page text, read the way they read it. */
    aiPageTexts: async (bytes: Uint8Array) => (await import('./ai-tools')).pageTexts(await (await import('./pdf')).loadPdf(bytes)),
    /** The parts of a document Ask this PDF would send with a question. */
    askExcerpts: async (pages: string[], question: string, budget: number) => (await import('./ask')).excerpts(pages, question, budget),
    /** A summary's body, built the way the Summarizer builds it. */
    summaryBody: async (text: string) => (await import('./ai-tools')).summaryBody(text),
    /** How an answer's not-found token is taken out, so a test can read it. */
    askWithoutToken: async (answer: string) => (await import('./ask')).withoutToken(answer),
    /** The lines Translate hands its model, read the way Translate reads them. */
    translateLines: async (bytes: Uint8Array) => {
      const pdf = await (await import('./pdf')).loadPdf(bytes);
      try { return (await (await import('./ai-tools')).pageLines(pdf)).flat().map((r) => r.str); }
      finally { void pdf.loadingTask.destroy(); }
    },
    /** What a document says its language is, read the way opening reads it. */
    docLanguage: async (bytes: Uint8Array) => {
      const { EditorDoc } = await import('./document');
      return (await EditorDoc.open(bytes, 'language.pdf', null)).lang;
    },
    /** A folder search without the dialog, for tests: list it, show the pane, search. */
    searchFolder: async (folder: string, words: string) => {
      const listed = await api.scanFolder(folder);
      showSide('search');
      searchPanel.openFolder(listed.folder, listed.files, listed.exists !== false);
      searchPanel.searchFor(words);
      return listed.files.length;
    },
    searchState: () => searchPanel.description,
    /** A macro run without the builder, for tests: the real pipeline over a folder. */
    macros: {
      /** The panel and its Stop, over a macro and a folder, without the builder. */
      panel: (macro: import('./macros').Macro, folder: string) => runMacroPanel(macro, folder),
      run: async (macro: import('./macros').Macro, folder: string, options?: { stopAfter?: number }) => {
        const { runMacro, defaultOutputDir } = await import('./macros-run');
        const { EditorDoc } = await import('./document');
        const { core } = await import('./core');
        const { exportPdf: exportDoc } = await import('./exporter');
        let seen = 0;
        const listed = await api.scanFolder(folder);
        return runMacro(macro, listed.folder, listed.files, {
          read: async (path) => new Uint8Array(await (await fetch(`app://inkleaf/@open?path=${encodeURIComponent(path)}`)).arrayBuffer()),
          open: (bytes, name) => EditorDoc.open(bytes, name, null),
          export: async (d) => (await exportDoc(d)).bytes,
          finish: async (kind, bytes, step) => {
            if (kind === 'compress') {
              const out = await core.compress(bytes, String(step.settings.level ?? 'balanced') as never);
              return { bytes: out.pdf, note: out.report.before > out.report.after ? 'smaller' : 'already compact' };
            }
            const { prepare } = await import('./prepare-to-send');
            const out = await prepare(bytes, { keepFormFillable: step.settings.keepFormFillable !== false } as never);
            // only what prepare actually did: it removes a password only when the
      // file had one, and the runner says so itself from the file's own state
      const notes = [out.report.kept.signatures ? 'signature no longer holds' : ''].filter(Boolean);
            return { bytes: out.bytes, note: notes.join(', ') };
          },
          convert: async (kind, bytes, d) => {
            // An XFA form's pages read as blank to a conversion: its words are
            // in the form's own packet, not on the page. Written out anyway,
            // the row said "done" and the file was an empty Word document -
            // the quietest way to hand someone nothing. The two Convert
            // commands turn it away by name; a batch says the same sentence
            // in the row instead.
            if (xfaOf(d)) throw new Error(t('This is an XFA form. Save it as a regular PDF first.'));
            const { loadPdf } = await import('./pdf');
            const loaded = await loadPdf(bytes);
            const progress = (_page: number, _total: number) => undefined;
            if (kind === 'word') {
              const { pdfToWord } = await import('./word');
              return { bytes: await pdfToWord(loaded, progress), name: d.name.replace(/\.pdf$/i, '.docx') };
            }
            const formats = await import('./export-formats');
            const out = kind === 'html' ? await formats.pdfToHtml(loaded, d.name, progress) : await formats.pdfToMarkdown(loaded, progress);
            return { bytes: new TextEncoder().encode(out), name: d.name.replace(/\.pdf$/i, kind === 'html' ? '.html' : '.md') };
          },
          apply: async (d, step) => {
            const { applyDocumentStep } = await import('./macros-apply');
            await applyDocumentStep(d, step);
          },
          inspect: async (bytes) => core.inspect(bytes),
          write: (dir, name, bytes, inputs) => api.writeMacroOutput(dir, name, bytes, inputs),
          outputDir: defaultOutputDir,
        }, {
          stopped: () => options?.stopAfter !== undefined && seen >= options.stopAfter,
          row: () => { seen++; },
        });
      },
    },
    debug: {
      /** The comparison itself, without the file dialog: before and after, as the window would show them. */
      compare: async (before: { name: string; bytes: Uint8Array }, after: { name: string; bytes: Uint8Array }) =>
        (await import('./compare')).showComparison(before, after, () => undefined),
      /** The text pieces of a page, the way the Word, HTML, Markdown and Excel exports read them. */
      pieces: async (page: PDFPageProxy) => (await import('./pdf-structure')).pieces(page),
      boxLines: (a: TextAnnot) => boxLines(a),
      /** A page's text as Find reads it, with its folded form and where each run starts. */
      pageText: async (page: PDFPageProxy) => (await import('./text-finder')).pageText(page),
      /** How wide each drawn line really is, measured with the font it is drawn in. */
      lineWidths: (a: TextAnnot) => boxLines(a).map((line) => lineWidth(a, line, a.size)),
      /** How wide a whole run of text is in one unbroken line, at this mark's style. */
      textWidth: (a: TextAnnot, bold?: boolean) => lineWidth({ ...a, bold: bold ?? a.bold }, (a.text || '').replace(/\n/g, ' '), a.size),
      /** How wide any run of text would be in this mark's style. */
      measure: (a: TextAnnot, text: string) => lineWidth(a, text, a.size),
      /** The lines a text or replacement mark lays itself out in, as drawn. */
      textLines: (a: { text: string; size: number; wrap?: number; font: string; bold?: boolean; italic?: boolean }) =>
        (a.wrap ? boxLines(a as unknown as TextAnnot) : (a.text || '').split('\n')),
      /** Where a text box's middle and its two ends are on the screen. */
      textEnds: (a: TextAnnot) => {
        const page = doc!.pages.find((p) => doc!.annots(p.id).some((x) => x.id === a.id))!;
        const view = viewer.viewAt(document.querySelector(`.page[data-page-id="${page.id}"]`))!;
        const r = view.el.getBoundingClientRect();
        const screen = ([x, y]: [number, number]) => { const [lx, ly] = viewer.toLocal(view, x, y); return [r.left + lx, r.top + ly]; };
        const [start, end] = handlesFor(a);
        return { start: screen(start), end: screen(end), middle: screen([(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]) };
      },
    },
  };
}

/** Hands the editor to the native Android screens (see engine.ts). */
async function startEngineMode() {
  engine = await import('./engine');
  toastHook.send = engine.sendToast;
  engine.startEngine({
    docs: () => tabs.map((tab) => ({ id: tab.id, doc: tab.doc })),
    active: () => (activeTab ? { id: activeTab.id, doc: activeTab.doc } : null),
    activate: (id) => {
      const tab = tabs.find((t) => t.id === id);
      if (tab) activate(tab);
    },
    close: async (id, discard) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) return true;
      // the app has already asked about unsaved changes
      if (discard) tab.doc.markSaved(tab.doc.name, tab.doc.path);
      return closeTab(tab);
    },
    openPath: async (path) => openFile(await api.openRecent(path)),
    run: (command) => run(command as Command),
    startSign: () => startSign(),
    hubTool: (command) => runHubTool(command),
    startImage: () => startImage(),
    save: () => save(),
    autosave,
    editor,
    viewer,
  });
}

void start();

