/**
 * Mustard Workspace AI core (notionprd.md §9.2). Framework-free; see provider.ts for the model
 * interface, access.ts for the content checks every feature must run, prompts.ts for
 * injection hardening and usage.ts for limits.
 */
import { AiUnavailableError, type AiProvider } from './provider';
import { fakeProvider } from './fakeProvider';
import { genkitProvider } from './genkitProvider';

export * from './provider';
export * from './config';
export * from './prompts';
export * from './access';
export * from './usage';
export { fakeProvider, fakeEmbedding, setFakeAiHandler, type FakeAiHandler } from './fakeProvider';

let override: AiProvider | null = null;

/** Tests: force a provider (usually fakeProvider). Pass null to restore the default. */
export function setAiProviderForTests(p: AiProvider | null) {
  override = p;
}

/** Fake when WS_AI_FAKE=1 (or under Vitest), Gemini when a key is set; otherwise throws. */
export function getAiProvider(): AiProvider {
  if (override) return override;
  if (process.env.WS_AI_FAKE === '1' || process.env.VITEST) return fakeProvider;
  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) return genkitProvider;
  throw new AiUnavailableError();
}
