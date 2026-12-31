/**
 * Safe ZIP reading for imports (pure, no I/O). Guards:
 *  - archive size, entry count, total and per-file uncompressed size are capped *before*
 *    anything is inflated, using the central directory's declared sizes;
 *  - fflate inflates each entry into a buffer of exactly its declared size, and rejects
 *    entries claiming a ratio above deflate's maximum, so a lying header can't expand
 *    past the caps (zip bombs);
 *  - paths are normalised; absolute paths, `..` segments, NULs and drive letters are
 *    rejected (path traversal), and macOS / dot-file metadata is skipped;
 *  - one level of nested ZIPs is opened (Notion wraps large exports in part ZIPs).
 */
import { unzipSync } from 'fflate';

export interface ImportFile {
  /** Normalised path inside the archive ("Folder/Page.md"). */
  path: string;
  bytes: Uint8Array;
}

export interface ZipLimits {
  maxArchiveBytes: number;
  maxEntries: number;
  maxTotalBytes: number;
  maxFileBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxEntries: 3000,
  maxTotalBytes: 250 * 1024 * 1024,
  maxFileBytes: 20 * 1024 * 1024,
};

export class ImportError extends Error {
  constructor(
    message: string,
    public code = 'bad_import',
    public status = 400
  ) {
    super(message);
  }
}

/** Kept extensions; everything else is listed as skipped. */
export const IMPORTABLE = /\.(md|markdown|csv|png|jpe?g|gif|webp|avif|zip)$/i;

/** Normalised archive path, or null when the entry must be skipped / is unsafe. */
export function safeEntryPath(raw: string): string | null {
  const name = raw.replace(/\\/g, '/');
  if (name.endsWith('/')) return null; // directory entry
  if (name.includes('\0') || /^[a-zA-Z]:/.test(name) || name.startsWith('/')) throw new ImportError(`Unsafe path in the ZIP: ${raw.slice(0, 120)}`, 'unsafe_path');
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new ImportError(`Unsafe path in the ZIP: ${raw.slice(0, 120)}`, 'unsafe_path');
  if (!parts.length) return null;
  if (parts[0] === '__MACOSX' || parts.some((p) => p.startsWith('.'))) return null;
  return parts.join('/');
}

function readArchive(bytes: Uint8Array, limits: ZipLimits, budget: { entries: number; total: number }, skipped: string[]): ImportFile[] {
  const files: ImportFile[] = [];
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes, {
      filter: (f) => {
        budget.entries += 1;
        if (budget.entries > limits.maxEntries) throw new ImportError(`The ZIP has more than ${limits.maxEntries} files. Split it into smaller archives.`, 'too_many_files', 413);
        const path = safeEntryPath(f.name);
        if (!path) return false;
        if (!IMPORTABLE.test(path)) {
          skipped.push(path);
          return false;
        }
        if (f.originalSize > limits.maxFileBytes) {
          skipped.push(`${path} (too large)`);
          return false;
        }
        budget.total += f.originalSize;
        if (budget.total > limits.maxTotalBytes) {
          throw new ImportError(`The ZIP expands to more than ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MB. Split it into smaller archives.`, 'too_large', 413);
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError('That file isn’t a valid ZIP archive (or it is damaged).', 'bad_zip');
  }
  for (const [name, data] of Object.entries(unzipped)) {
    const path = safeEntryPath(name);
    if (path) files.push({ path, bytes: data });
  }
  return files;
}

/** Read an archive (and nested part ZIPs, one level deep) into importable files. */
export function readZip(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): { files: ImportFile[]; skipped: string[] } {
  if (bytes.byteLength > limits.maxArchiveBytes) {
    throw new ImportError(`ZIP files can be up to ${Math.round(limits.maxArchiveBytes / 1024 / 1024)} MB.`, 'too_large', 413);
  }
  const budget = { entries: 0, total: 0 };
  const skipped: string[] = [];
  const out: ImportFile[] = [];
  for (const file of readArchive(bytes, limits, budget, skipped)) {
    if (/\.zip$/i.test(file.path)) {
      out.push(...readArchive(file.bytes, limits, budget, skipped));
    } else out.push(file);
  }
  return { files: out, skipped };
}

const decoder = new TextDecoder('utf-8');
/** UTF-8 text without a BOM. */
export const fileText = (bytes: Uint8Array) => decoder.decode(bytes).replace(/^\uFEFF/, '');
