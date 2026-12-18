import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { createTeamspace } from '@/lib/workspace/server/teamspaces';
import { teamspaceCreateSchema } from '@/lib/workspace/shared/schemas';

/** POST /api/ws/teamspaces: create a teamspace (the creator becomes its owner). */
export async function POST(request: Request) {
  return handle('teamspaces.create', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => teamspaceCreateSchema.parse(d));
    return NextResponse.json({ teamspace: await createTeamspace(ctx, input) }, { status: 201 });
  });
}
