import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { deleteChat, loadChat } from '@/lib/workspace/server/ai/chats';

type Params = { params: Promise<{ chatId: string }> };

/** GET: one of my conversations with its messages. */
export async function GET(request: Request, { params }: Params) {
  return handle('ai.chats.get', async () => {
    const { chatId } = await params;
    const ctx = await getWsContext(request);
    return NextResponse.json({ chat: await loadChat(ctx, chatId) });
  });
}

/** DELETE: forget a conversation. */
export async function DELETE(request: Request, { params }: Params) {
  return handle('ai.chats.delete', async () => {
    const { chatId } = await params;
    const ctx = await getWsContext(request);
    await deleteChat(ctx, chatId);
    return NextResponse.json({ ok: true });
  });
}
