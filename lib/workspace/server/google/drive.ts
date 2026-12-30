/**
 * Google Drive v3 (drive.file scope) and Docs v1 over fetch. Framework-free.
 */
import { randomBytes } from 'node:crypto';
import { googleBytes, googleJson, isNotFound } from './http';
import type { GDocDocument } from './docsImport';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

export const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';
export const GOOGLE_SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  iconLink?: string;
  thumbnailLink?: string;
  webViewLink?: string;
  modifiedTime?: string;
  size?: string;
  owners?: { displayName?: string; emailAddress?: string; photoLink?: string }[];
}

const META_FIELDS = 'id,name,mimeType,iconLink,thumbnailLink,webViewLink,modifiedTime,size,owners(displayName,emailAddress,photoLink)';

export function getFileMetadata(token: string, fileId: string): Promise<DriveFileMeta> {
  return googleJson<DriveFileMeta>(`${DRIVE}/files/${encodeURIComponent(fileId)}`, { token, query: { fields: META_FIELDS, supportsAllDrives: true } });
}

/** Multipart (metadata + media) body for files.create. */
export function multipartBody(metadata: Record<string, unknown>, media: Uint8Array | string, mediaType: string): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `ws_${randomBytes(12).toString('hex')}`;
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mediaType}\r\n\r\n`;
  const tail = `\r\n--${boundary}--`;
  const body = Buffer.concat([Buffer.from(head, 'utf8'), typeof media === 'string' ? Buffer.from(media, 'utf8') : Buffer.from(media), Buffer.from(tail, 'utf8')]);
  // A copy backed by a plain ArrayBuffer (what fetch's BodyInit typing wants).
  const out = new Uint8Array(new ArrayBuffer(body.byteLength));
  out.set(body);
  return { body: out, contentType: `multipart/related; boundary=${boundary}` };
}

export async function uploadFile(
  token: string,
  input: { name: string; mimeType?: string; media: Uint8Array | string; mediaType: string; parents?: string[] }
): Promise<DriveFileMeta> {
  const { body, contentType } = multipartBody(
    { name: input.name, ...(input.mimeType ? { mimeType: input.mimeType } : {}), ...(input.parents?.length ? { parents: input.parents } : {}) },
    input.media,
    input.mediaType
  );
  return googleJson<DriveFileMeta>(UPLOAD, {
    method: 'POST',
    token,
    rawBody: body,
    headers: { 'Content-Type': contentType },
    query: { uploadType: 'multipart', fields: META_FIELDS, supportsAllDrives: true },
    timeoutMs: 60_000,
  });
}

/** Upload HTML and let Drive convert it into a Google Doc. */
export function uploadHtmlAsGoogleDoc(token: string, name: string, html: string, parents?: string[]): Promise<DriveFileMeta> {
  return uploadFile(token, { name, mimeType: GOOGLE_DOC_MIME, media: html, mediaType: 'text/html; charset=UTF-8', parents });
}

export function exportFile(token: string, fileId: string, mimeType: string) {
  return googleBytes(`${DRIVE}/files/${encodeURIComponent(fileId)}/export`, { token, query: { mimeType }, timeoutMs: 60_000 });
}

export async function deleteFile(token: string, fileId: string): Promise<void> {
  try {
    await googleJson<void>(`${DRIVE}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', token, query: { supportsAllDrives: true } });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

/** Google Docs API: the full structured document. */
export function getGoogleDoc(token: string, documentId: string): Promise<GDocDocument> {
  return googleJson<GDocDocument>(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`, { token, timeoutMs: 30_000 });
}

/** Download an image from a Docs `contentUri` (short-lived, pre-authorised URL; no token needed). */
export async function downloadContentUri(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (!/^https:\/\/[a-z0-9.-]+\.(googleusercontent|google)\.com\//i.test(url)) return null;
  const out = await googleBytes(url, { timeoutMs: 30_000 });
  if (out.bytes.byteLength > maxBytes || !/^image\//.test(out.contentType)) return null;
  return out;
}
