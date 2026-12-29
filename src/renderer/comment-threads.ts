// SPDX-License-Identifier: GPL-3.0-or-later
// The comments as a thread: each comment, then the replies to it under it,
// which is how the panel lists them and how a reader shows them. A reply
// knows the comment it answers by that comment's object in the file (/IRT),
// which is what a reply read from a file carries (own-marks.ts noteFromFile).

import { t } from '../shared/i18n';
import type { NoteAnnot } from './types';

/**
 * A comment's review state as the panel names it: the standard's own words,
 * translated, and anything else the file carries exactly as it came.
 */
export function stateLabel(state: string): string {
  switch (state) {
    case 'Accepted': return t('Accepted');
    case 'Rejected': return t('Rejected');
    case 'Cancelled': return t('Cancelled');
    case 'Completed': return t('Completed');
    case 'None': return t('No status');
    case 'Marked': return t('Marked');
    case 'Unmarked': return t('Unmarked');
    default: return state;
  }
}

/** One row of the comments list. */
export interface CommentRow {
  note: NoteAnnot;
  /** 0 for a comment, 1 for a reply, 2 for a reply to a reply. */
  depth: number;
  /** True when the comment it answers is not in this document (its page was dropped, or it was deleted). */
  orphan?: boolean;
}

/**
 * The comments in the order the panel lists them: every comment in the order
 * it was given (page order), with the replies to it directly under it, each
 * one level deeper. A reply that sits on another page still shows under the
 * comment it answers. A reply whose comment is not here is shown as a comment
 * of its own, marked as such, rather than dropped.
 */
export function commentThreads(notes: readonly NoteAnnot[]): CommentRow[] {
  const byFile = new Map<string, NoteAnnot>();
  for (const n of notes) if (n.fileRef) byFile.set(n.fileRef, n);
  const replies = new Map<string, NoteAnnot[]>();
  const orphan = new Set<NoteAnnot>();
  for (const n of notes) {
    if (!n.replyTo) continue;
    const parent = byFile.get(n.replyTo);
    if (!parent || parent === n) {
      orphan.add(n);
      continue;
    }
    const list = replies.get(n.replyTo) ?? [];
    list.push(n);
    replies.set(n.replyTo, list);
  }
  const rows: CommentRow[] = [];
  const seen = new Set<NoteAnnot>();
  const walk = (note: NoteAnnot, depth: number) => {
    if (seen.has(note)) return; // a reply that answers its own descendant would loop
    seen.add(note);
    rows.push({ note, depth });
    for (const child of replies.get(note.fileRef ?? '') ?? []) walk(child, depth + 1);
  };
  for (const n of notes) if (!n.replyTo || orphan.has(n)) walk(n, 0);
  // anything the walk could not reach (a ring of replies) is still listed
  for (const n of notes) if (!seen.has(n)) rows.push({ note: n, depth: 0, orphan: true });
  return rows.map((row) => (orphan.has(row.note) ? { ...row, orphan: true } : row));
}
