import { createExtension } from '@blocknote/core';
import { CommentMark } from '@blocknote/core/comments';

/**
 * Registers only the inline-comment mark, for editors that don't load the comments extension
 * (viewers, version previews, published pages). Without it the schema has no `comment` mark,
 * and y-prosemirror deletes any text that carries one from the Yjs document as it loads.
 */
export const CommentMarkOnly = createExtension({ key: 'commentMarkOnly', tiptapExtensions: [CommentMark] });
