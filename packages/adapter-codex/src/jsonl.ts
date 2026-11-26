import * as fs from 'node:fs';

export type Json = Record<string, unknown>;

// Narrowing helpers for untyped Codex records: never throw, fall back to empty.
export function asObject(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

export function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseLine(bytes: Buffer): Json | null {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null; // a partial or corrupt line is skipped, not fatal
  }
}

// Read incrementally, including metadata headers larger than one buffer. A live
// rollout can end with an incomplete line; it is picked up on the next import,
// so only complete, non-blank lines that do not parse are reported to `onInvalid`.
export function* readRecords(
  file: string,
  onInvalid: (line: number) => void = () => {},
): Generator<{ record: Json; line: number }> {
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(64 * 1024);
  let pending = Buffer.alloc(0);
  let line = 0;
  try {
    let size: number;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      pending = Buffer.concat([pending, buffer.subarray(0, size)]);
      let start = 0;
      let end: number;
      while ((end = pending.indexOf(10, start)) !== -1) {
        const bytes = pending.subarray(start, end);
        const record = parseLine(bytes);
        line++;
        if (record) yield { record, line };
        else if (bytes.toString('utf8').trim()) onInvalid(line);
        start = end + 1;
      }
      pending = Buffer.from(pending.subarray(start));
    }
    if (pending.length) {
      const record = parseLine(pending);
      if (record) yield { record, line: line + 1 };
    }
  } finally {
    fs.closeSync(fd);
  }
}
