/**
 * Google Workspace directory autocomplete (People API searchDirectoryPeople,
 * directory.readonly scope) for inviting people. Framework-free.
 */
import { googleJson } from './http';

export interface DirectoryPerson {
  name: string;
  email: string;
  photoUrl: string | null;
}

interface RawPerson {
  names?: { displayName?: string; metadata?: { primary?: boolean } }[];
  emailAddresses?: { value?: string; metadata?: { primary?: boolean } }[];
  photos?: { url?: string; default?: boolean }[];
}

export function mapDirectoryPeople(people: RawPerson[] | undefined): DirectoryPerson[] {
  const out: DirectoryPerson[] = [];
  for (const p of people || []) {
    const email = (p.emailAddresses?.find((e) => e.metadata?.primary) || p.emailAddresses?.[0])?.value;
    if (!email) continue;
    const name = (p.names?.find((n) => n.metadata?.primary) || p.names?.[0])?.displayName || email;
    const photo = p.photos?.find((ph) => !ph.default)?.url || null;
    out.push({ name, email: email.toLowerCase(), photoUrl: photo });
  }
  return out;
}

export async function searchDirectory(token: string, query: string, pageSize = 10): Promise<DirectoryPerson[]> {
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return [];
  const res = await googleJson<{ people?: RawPerson[] }>('https://people.googleapis.com/v1/people:searchDirectoryPeople', {
    token,
    query: {
      query: q,
      readMask: 'names,emailAddresses,photos',
      sources: 'DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE',
      pageSize: Math.min(Math.max(pageSize, 1), 25),
    },
  });
  return mapDirectoryPeople(res.people);
}
