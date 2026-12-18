'use client';

import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { storage } from '@/lib/firebase/client';
import { MAX_UPLOAD_BYTES, uploadFolder } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import type { FileValue } from '@/lib/workspace/shared/types';

const BLOCKED = /^(text\/html|image\/svg\+xml|application\/(x-)?javascript|text\/javascript)/;

/** Upload a file into a page's folder (storage.rules checks edit access, size and type). */
export async function uploadPageFile(workspaceId: string, pageId: string, file: File): Promise<FileValue> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(`Files can be up to ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB.`);
  if (BLOCKED.test(file.type)) throw new Error('That file type can’t be uploaded.');
  const safeName = file.name.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'file';
  const path = `${uploadFolder(workspaceId, pageId)}/${newId(12)}-${safeName}`;
  const objectRef = ref(storage, path);
  await uploadBytes(objectRef, file, { contentType: file.type || 'application/octet-stream' });
  const url = await getDownloadURL(objectRef);
  return { name: file.name, url, storagePath: path, size: file.size, contentType: file.type };
}
