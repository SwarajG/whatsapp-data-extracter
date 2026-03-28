/**
 * Child process for media file parsing.
 * Runs ALL media parsers (PDF, DOCX, XLSX, images) in a separate OS process
 * so CPU-bound hangs can be killed via SIGKILL without blocking the parent event loop.
 *
 * Input:  process.argv[2] = filePath
 * Output: process.send(MediaParseOutcome)
 */
import { parseMediaFile } from './mediaParser';
import * as path from 'path';

async function run() {
  const filePath = process.argv[2];
  if (!filePath) {
    process.send!({ ok: false, error: { filePath: '', fileName: '', error: 'No file path provided' } });
    process.exit(1);
  }

  try {
    const result = await parseMediaFile(filePath);
    process.send!(result);
  } catch (err: unknown) {
    const fileName = path.basename(filePath);
    const msg = err instanceof Error ? err.message : String(err);
    process.send!({ ok: false, error: { filePath, fileName, error: `Parse crashed: ${msg}` } });
  }
}

run().then(() => process.exit(0)).catch(() => process.exit(1));
