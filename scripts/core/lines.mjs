// A session's own file, one JSON value a line, read from where the last save stopped. Only the new part of it is read, a
// few megabytes at a time, so a file of any length costs the same.
// The same file in every Geniffy add-on.
import fs from "node:fs";

const CHUNK = 4 * 1024 * 1024;
const LONGEST = 64 * 1024 * 1024;             // a single line longer than this is passed over
export const MOST_UNSEEN = 32 * 1024 * 1024;  // a session no save knows yet starts at most this far from its end

export function sizeOf(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return -1;
  }
}

// Every whole line from a byte on: { text, start, end }. A line still being written (no newline yet) waits for the
// next save.
export function* linesFrom(file, from = 0) {
  const fd = fs.openSync(file, "r");
  try {
    let at = from, start = from, held = 0, parts = [];
    for (;;) {
      const chunk = Buffer.allocUnsafe(CHUNK);
      const n = fs.readSync(fd, chunk, 0, CHUNK, at);
      if (!n) return;
      at += n;
      const buf = chunk.subarray(0, n);
      let s = 0;
      for (let nl = buf.indexOf(10); nl !== -1; nl = buf.indexOf(10, s)) {
        const length = held + nl - s;
        const text = length > LONGEST ? null : Buffer.concat([...parts, buf.subarray(s, nl)]).toString("utf8");
        yield { text, start, end: start + length + 1 };
        start += length + 1;
        s = nl + 1;
        held = 0;
        parts = [];
      }
      if (s < n) {
        held += n - s;
        if (held > LONGEST) parts = [];
        else parts.push(buf.subarray(s));
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

// the start of the first whole line at or after a byte
function lineStart(file, at) {
  if (at <= 0) return 0;
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    for (let pos = at - 1; ;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (!n) return pos;
      const nl = chunk.subarray(0, n).indexOf(10);
      if (nl !== -1) return pos + nl + 1;
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
}

// the byte after so many lines, for a place kept by an add-on from before 0.7 (it counted lines); -1 when the file
// has fewer
function byteAfter(file, lines) {
  if (lines <= 0) return 0;
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    for (let pos = 0, left = lines; ;) {
      const n = fs.readSync(fd, chunk, 0, CHUNK, pos);
      if (!n) return -1;
      const buf = chunk.subarray(0, n);
      for (let nl = buf.indexOf(10); nl !== -1; nl = buf.indexOf(10, nl + 1)) {
        left -= 1;
        if (!left) return pos + nl + 1;
      }
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Where this save starts: { at, since, partly }. since: only what is later than this moment is new (the file was
// written anew, so its old place means nothing). partly: the session's beginning is not read, so its tokens can't be
// counted. A forked session's place is kept from its start at 0: what its file begins with is another session's
// (session-start.mjs).
export function placeOfSave(file, cursor) {
  const size = sizeOf(file);
  const nearEnd = lineStart(file, Math.max(0, size - MOST_UNSEEN));
  if (!cursor) return { at: nearEnd, partly: nearEnd > 0 };
  if (cursor.bytes === 0) return { at: nearEnd };
  const at = Number.isFinite(cursor.bytes) ? cursor.bytes : byteAfter(file, Number(cursor.line) || 0);
  if (at >= 0 && at <= size) return { at: lineStart(file, at) };
  return { at: nearEnd, since: cursor.time || cursor.at };
}
