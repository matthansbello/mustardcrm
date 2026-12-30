/**
 * OAuth scopes per Google feature (notionprd.md §8.3). Incremental authorisation: the start
 * route asks only for the scopes of the feature being turned on, with
 * `include_granted_scopes=true`, so one token ends up carrying everything granted so far.
 * Pure module (safe for the browser too).
 */
import type { GoogleFeature } from '../../shared/types';

const G = 'https://www.googleapis.com/auth/';

/** Always requested: identifies the Google account (shown in settings). */
export const BASE_SCOPES = ['openid', `${G}userinfo.email`] as const;

export const FEATURE_SCOPES: Record<GoogleFeature, readonly string[]> = {
  calendar: [`${G}calendar.events`, `${G}calendar.readonly`],
  // drive.file (not full Drive): only files picked in Google Picker or created by the app.
  // Google Docs import and Doc/PDF export work through it too.
  drive: [`${G}drive.file`],
  // Sheets import/export. drive.file lets the Picker hand us the spreadsheet.
  sheets: [`${G}spreadsheets`, `${G}drive.file`],
  gmail: [`${G}gmail.send`],
  directory: [`${G}directory.readonly`],
};

export const GOOGLE_FEATURES: GoogleFeature[] = ['calendar', 'drive', 'sheets', 'gmail', 'directory'];

export const FEATURE_LABEL: Record<GoogleFeature, string> = {
  calendar: 'Google Calendar',
  drive: 'Google Drive & Docs',
  sheets: 'Google Sheets',
  gmail: 'Gmail',
  directory: 'Google Directory',
};

export function isGoogleFeature(v: unknown): v is GoogleFeature {
  return typeof v === 'string' && (GOOGLE_FEATURES as string[]).includes(v);
}

/** Google returns `email` / `profile` for the userinfo scopes in some responses. */
function normalise(scope: string): string {
  if (scope === 'email') return `${G}userinfo.email`;
  if (scope === 'profile') return `${G}userinfo.profile`;
  return scope;
}

export function parseScopes(scope: string | string[] | undefined | null): string[] {
  const list = Array.isArray(scope) ? scope : (scope || '').split(/\s+/);
  return [...new Set(list.map((s) => s.trim()).filter(Boolean).map(normalise))].sort();
}

export function scopesForFeature(feature: GoogleFeature): string[] {
  return [...BASE_SCOPES, ...FEATURE_SCOPES[feature]];
}

export function hasFeatureScopes(granted: string[], feature: GoogleFeature): boolean {
  const set = new Set(parseScopes(granted));
  return FEATURE_SCOPES[feature].every((s) => set.has(s));
}

/** Features whose scopes are all present in `granted`. */
export function featuresGranted(granted: string[]): GoogleFeature[] {
  return GOOGLE_FEATURES.filter((f) => hasFeatureScopes(granted, f));
}
