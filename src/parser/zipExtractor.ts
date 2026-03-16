import * as yauzl from 'yauzl';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { config } from '../config';

/** Result of extracting a WhatsApp export ZIP */
export interface ZipExtractionResult {
  /** Path to the extracted .txt chat file */
  chatFilePath: string;
  /** Paths to all extracted media files (PDFs, images, docs, sheets) */
  mediaFiles: string[];
  /** Temp directory containing all extracted files — caller must clean up */
  tempDir: string;
}

/** File extensions we parse for content */
const PARSEABLE_EXTENSIONS = new Set([
  '.pdf', '.docx', '.xlsx', '.xls',
  '.jpg', '.jpeg', '.png', '.webp',
]);

/** File extensions to always skip */
const SKIP_EXTENSIONS = new Set([
  '.vcf', '.opus', '.mp3', '.ogg', '.mp4', '.3gp', '.nomedia',
]);

/** Magic bytes for supported file types */
const MAGIC_BYTES: Array<{ ext: string[]; bytes: number[] }> = [
  { ext: ['.pdf'], bytes: [0x25, 0x50, 0x44, 0x46] },                  // %PDF
  { ext: ['.docx', '.xlsx', '.xls'], bytes: [0x50, 0x4B, 0x03, 0x04] }, // PK (ZIP-based Office)
  { ext: ['.jpg', '.jpeg'], bytes: [0xFF, 0xD8, 0xFF] },               // JPEG
  { ext: ['.png'], bytes: [0x89, 0x50, 0x4E, 0x47] },                  // PNG
  { ext: ['.webp'], bytes: [0x52, 0x49, 0x46, 0x46] },                 // RIFF (WebP)
];

/**
 * Validate that a file's magic bytes match its extension.
 * Returns false if extension claims one type but bytes say another.
 */
function validateMagicBytes(filePath: string, ext: string): boolean {
  const entry = MAGIC_BYTES.find((m) => m.ext.includes(ext));
  if (!entry) return true; // No magic byte check for unknown extensions

  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(entry.bytes.length);
    fs.readSync(fd, buf, 0, entry.bytes.length, 0);
    fs.closeSync(fd);
    return entry.bytes.every((b, i) => buf[i] === b);
  } catch {
    return false;
  }
}

/**
 * Securely extract a WhatsApp export ZIP file.
 *
 * Security measures:
 * - yauzl.validateFileName() rejects path traversal in entry names
 * - Canonical path.resolve prefix check as defense-in-depth
 * - Incremental size tracking against MAX_UNZIP_SIZE_MB
 * - Nested ZIP rejection
 * - Magic byte validation for parsed files
 * - File count cap via MAX_MEDIA_FILES
 */
export function extractZip(zipPath: string): Promise<ZipExtractionResult> {
  return new Promise((resolve, reject) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-media-'));
    const maxBytes = config.maxUnzipSizeMb * 1024 * 1024;
    let totalBytes = 0;
    let chatFilePath: string | null = null;
    const mediaFiles: string[] = [];
    let fileCount = 0;

    yauzl.open(zipPath, { lazyEntries: true, validateEntrySizes: true }, (err, zipfile) => {
      if (err) {
        cleanupOnError(tempDir);
        return reject(new Error(`Failed to open ZIP: ${err.message}`));
      }

      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        // yauzl.validateFileName rejects path traversal attempts
        const validated = yauzl.validateFileName(entry.fileName);
        if (validated) {
          console.warn(`[ZIP] Rejected unsafe entry: ${entry.fileName}`);
          return zipfile.readEntry();
        }

        // Skip directories
        if (/\/$/.test(entry.fileName)) {
          return zipfile.readEntry();
        }

        // Flatten to basename — ignore nested folder structure
        const baseName = path.basename(entry.fileName);
        const destPath = path.join(tempDir, baseName);

        // Defense-in-depth: canonical path must be under tempDir
        const resolvedDest = path.resolve(destPath);
        if (!resolvedDest.startsWith(path.resolve(tempDir) + path.sep) && resolvedDest !== path.resolve(tempDir)) {
          console.warn(`[ZIP] Path traversal blocked: ${entry.fileName}`);
          return zipfile.readEntry();
        }

        const ext = path.extname(baseName).toLowerCase();

        // Reject nested ZIPs
        if (ext === '.zip') {
          console.warn(`[ZIP] Nested ZIP rejected: ${baseName}`);
          return zipfile.readEntry();
        }

        // Determine if this is the chat .txt, a parseable media file, or skip
        const isTxt = ext === '.txt';
        const isParseable = PARSEABLE_EXTENSIONS.has(ext);
        const isSkippable = SKIP_EXTENSIONS.has(ext);

        if (!isTxt && !isParseable) {
          if (!isSkippable) {
            console.log(`[ZIP] Skipping unsupported file: ${baseName}`);
          }
          return zipfile.readEntry();
        }

        // File count cap (media files only)
        if (isParseable) {
          fileCount++;
          if (fileCount > config.maxMediaFiles) {
            console.warn(`[ZIP] Media file limit (${config.maxMediaFiles}) reached, skipping: ${baseName}`);
            return zipfile.readEntry();
          }
        }

        // Size check: will this entry push us over the limit?
        if (totalBytes + entry.uncompressedSize > maxBytes) {
          zipfile.close();
          cleanupOnError(tempDir);
          return reject(new Error(`ZIP exceeds ${config.maxUnzipSizeMb} MB uncompressed size limit`));
        }

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr) {
            console.warn(`[ZIP] Failed to read entry ${baseName}: ${streamErr.message}`);
            return zipfile.readEntry();
          }

          const writeStream = fs.createWriteStream(destPath);
          let entryBytes = 0;

          readStream.on('data', (chunk: Buffer) => {
            entryBytes += chunk.length;
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              readStream.destroy();
              writeStream.destroy();
              zipfile.close();
              cleanupOnError(tempDir);
              reject(new Error(`ZIP exceeds ${config.maxUnzipSizeMb} MB uncompressed size limit`));
            }
          });

          readStream.pipe(writeStream);

          writeStream.on('finish', () => {
            if (isTxt) {
              // Pick the largest .txt as the chat file (some exports split into parts)
              if (!chatFilePath || entryBytes > (getChatFileSize(chatFilePath) ?? 0)) {
                chatFilePath = destPath;
              }
            } else if (isParseable) {
              // Skip tiny files (likely stickers/profile photos <10KB for images)
              const isImage = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext);
              if (isImage && entryBytes < 10 * 1024) {
                fs.unlinkSync(destPath);
              } else if (validateMagicBytes(destPath, ext)) {
                mediaFiles.push(destPath);
              } else {
                console.warn(`[ZIP] Magic byte mismatch for ${baseName} (claimed ${ext}), skipping`);
                fs.unlinkSync(destPath);
              }
            }
            zipfile.readEntry();
          });

          writeStream.on('error', (writeErr) => {
            console.warn(`[ZIP] Write error for ${baseName}: ${writeErr.message}`);
            zipfile.readEntry();
          });
        });
      });

      zipfile.on('end', () => {
        if (!chatFilePath) {
          cleanupOnError(tempDir);
          return reject(new Error('No .txt chat file found in ZIP'));
        }
        resolve({ chatFilePath, mediaFiles, tempDir });
      });

      zipfile.on('error', (zipErr) => {
        cleanupOnError(tempDir);
        reject(new Error(`ZIP read error: ${zipErr.message}`));
      });
    });
  });
}

/** Clean up temp directory on error */
function cleanupOnError(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best effort
  }
}

/** Clean up temp directory after ingest completes */
export function cleanupTempDir(dir: string): void {
  cleanupOnError(dir);
}

/** Get file size, returning null if file doesn't exist */
function getChatFileSize(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}
