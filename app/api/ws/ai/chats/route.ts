import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listChats } from '@/lib/workspace/server/ai/chats';

/** GET: my recent Ask / agent conversations (newest first). */
export async function GET(request: Request) {
  return handle('ai.chats.list', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json({ chats: await listChats(ctx) });
  });
}
