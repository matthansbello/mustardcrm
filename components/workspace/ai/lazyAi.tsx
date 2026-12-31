'use client';
/** AI panels are code-split (notionprd.md §9.3): loaded the first time they're opened. */
import dynamic from 'next/dynamic';

export const AiChatPanel = dynamic(() => import('./AiChatPanel').then((m) => m.AiChatPanel), { ssr: false });
