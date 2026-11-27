import fs from 'node:fs';

// Preserve the original byte range (including LF or CRLF). Image capabilities
// later seek and hash exactly this record rather than trusting a model ID.
export async function* journalLines(file, { signal, byteBudget = 16 * 1024 * 1024 } = {}) {
  const stream = fs.createReadStream(file, { signal });
  let chunks = [], length = 0, offset = 0;
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      let start = 0;
      while (start < chunk.length) {
        const lf = chunk.indexOf(10, start), end = lf < 0 ? chunk.length : lf + 1;
        const part = chunk.subarray(start, end); chunks.push(part); length += part.length;
        if (offset + length > byteBudget) { yield { budgetExceeded: true }; return; }
        if (lf >= 0) {
          const raw = Buffer.concat(chunks, length);
          yield { raw, offset, bytes: length };
          offset += length; chunks = []; length = 0;
        }
        start = end;
      }
    }
    if (length) yield { raw: Buffer.concat(chunks, length), offset, bytes: length };
  } finally { stream.destroy(); }
}
