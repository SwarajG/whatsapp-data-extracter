/**
 * Sandboxed media parser — runs parseMediaFile in a child process
 * with a configurable timeout. If the parser hangs on a malformed file
 * (CPU-bound pdfjs or ExcelJS), the child is killed via SIGKILL.
 */
import { fork, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import type { MediaParseOutcome } from './mediaTypes';

function getScriptPath(): string {
  const tsPath = path.join(__dirname, 'mediaChildProcess.ts');
  const jsPath = path.join(__dirname, 'mediaChildProcess.js');
  return fs.existsSync(jsPath) ? jsPath : tsPath;
}

/**
 * Parse a media file in a sandboxed child process with a hard timeout.
 * Returns MediaParseOutcome — never throws.
 */
export function parseMediaFileSandboxed(filePath: string): Promise<MediaParseOutcome> {
  const fileName = path.basename(filePath);
  const timeoutMs = config.mediaParseTimeoutMs;

  return new Promise((resolve) => {
    const scriptPath = getScriptPath();
    const execArgv = scriptPath.endsWith('.ts')
      ? ['--require', 'ts-node/register/transpile-only']
      : [];

    let resolved = false;
    const done = (result: MediaParseOutcome) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      resolve(result);
    };

    const child: ChildProcess = fork(scriptPath, [filePath], {
      execArgv,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });

    const timer = setTimeout(() => {
      console.warn(`[MediaParser] ${fileName} timed out after ${timeoutMs / 1000}s, killing child process`);
      child.kill('SIGKILL');
      done({ ok: false, error: { filePath, fileName, error: `Parse timed out (${timeoutMs / 1000}s)` } });
    }, timeoutMs);

    child.on('message', (result: MediaParseOutcome) => {
      done(result);
      child.kill(); // Clean up
    });

    child.on('error', (err) => {
      console.warn(`[MediaParser] Child process error for ${fileName}: ${err.message}`);
      done({ ok: false, error: { filePath, fileName, error: `Child process error: ${err.message}` } });
    });

    child.on('exit', (code) => {
      if (code !== 0) {
        done({ ok: false, error: { filePath, fileName, error: `Parser exited with code ${code}` } });
      }
    });
  });
}
