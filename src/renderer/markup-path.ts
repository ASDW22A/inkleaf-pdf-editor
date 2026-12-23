// SPDX-License-Identifier: GPL-3.0-or-later
// The geometry of a text mark's line: the vector it runs along and the path it
// is drawn on, for the screen and for the saved file. Apart from geometry.ts so
// that a module which only needs these (own-marks.ts, writing the mark's
// appearance into a PDF) doesn't pull in the text measuring that module needs.

import type { Box, MarkupKind } from './types';

export type Point = [number, number];

const RAD = Math.PI / 180;

/** Rotates a vector counter-clockwise (y up) by `deg`. */
export function rotateVec(x: number, y: number, deg: number): Point {
  const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
  return [x * c - y * s, x * s + y * c];
}

/**
 * Where a text mark's line goes on one line of words, in user space: under
 * them for an underline, through their middle for a strike-out. "Down" is
 * down as the words read, which on a turned page isn't down the page.
 */
export function markupStroke(line: Box, kind: 'underline' | 'strike', angle: number): { from: Point; to: Point; width: number } {
  const sideways = angle % 180 !== 0;
  const along = sideways ? line.h : line.w;
  const across = sideways ? line.w : line.h;
  const [rx, ry] = rotateVec(1, 0, angle);
  const [dx, dy] = rotateVec(0, -1, angle);
  const cx = line.x + line.w / 2, cy = line.y + line.h / 2;
  // a line of words is boxed with room for descenders: the strike sits a
  // little above the middle, the underline just above the bottom
  const down = kind === 'underline' ? across * 0.4 : -across * 0.08;
  const mx = cx + dx * down, my = cy + dy * down;
  return {
    from: [mx - (rx * along) / 2, my - (ry * along) / 2],
    to: [mx + (rx * along) / 2, my + (ry * along) / 2],
    width: Math.max(0.6, across * 0.07),
  };
}

/**
 * The path a text mark is drawn along, in user space: two points for an
 * underline or a strike-out, a zigzag for a squiggly underline. Draw it as a
 * polyline so the screen and the saved PDF use the same points.
 */
export function markupPath(line: Box, kind: MarkupKind, angle: number): { points: Point[]; width: number } {
  // a highlight is a filled box, not a stroke, so it never reaches here: the
  // two that do draw a line, and a squiggly draws a wavy one
  const stroke = markupStroke(line, kind === 'strike' ? 'strike' : 'underline', angle);
  if (kind !== 'squiggly') return { points: [stroke.from, stroke.to], width: stroke.width };
  const [ax, ay] = stroke.from;
  const [bx, by] = stroke.to;
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 1) return { points: [stroke.from, stroke.to], width: stroke.width };
  // the waves are as tall as the line is thick, and never finer than 2 points
  const amplitude = Math.max(0.7, stroke.width * 1.4);
  const steps = Math.max(4, Math.round(length / Math.max(2, amplitude * 1.6)));
  const nx = -(by - ay) / length, ny = (bx - ax) / length;
  const points: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // the two ends sit on the line, so the mark starts and stops where the words do
    const off = i === 0 || i === steps ? 0 : (i % 2 ? amplitude : -amplitude);
    points.push([ax + (bx - ax) * t + nx * off, ay + (by - ay) * t + ny * off]);
  }
  return { points, width: Math.max(0.5, stroke.width * 0.85) };
}
