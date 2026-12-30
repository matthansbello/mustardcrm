/**
 * AI port for the ai_autofill action. Phase 4 (Gemini through Genkit) replaces this.
 */
import type { AiPort } from '../../core/ports';

export const aiPort: AiPort = {
  async autofill() {
    throw new Error('AI autofill arrives in Phase 4');
  },
};
