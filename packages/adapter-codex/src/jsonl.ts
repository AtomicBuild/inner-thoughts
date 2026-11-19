import * as fs from 'node:fs';

export type Json = Record<string, unknown>;
export function object(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
}
export function string(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

// Read incrementally, including metadata headers larger than one buffer. A live
// rollout can end with an incomplete line; it is picked up on the next import.
export function* readRecords(file: string): Generator<{ record: Json; line: number }> {
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(64 * 1024);
  let pending = Buffer.alloc(0);
  let line = 0;
  function parse(bytes: Buffer): Json | null {
    try {
      const value = JSON.parse(bytes.toString('utf8'));
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch { return null; }
  }
  try {
    let size: number;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      pending = Buffer.concat([pending, buffer.subarray(0, size)]);
      let start = 0;
      let end: number;
      while ((end = pending.indexOf(10, start)) !== -1) {
        const record = parse(pending.subarray(start, end));
        line++;
        if (record) yield { record, line };
        start = end + 1;
      }
      pending = Buffer.from(pending.subarray(start));
    }
    if (pending.length) {
      const record = parse(pending);
      if (record) yield { record, line: line + 1 };
    }
  } finally { fs.closeSync(fd); }
}
