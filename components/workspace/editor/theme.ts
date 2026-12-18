import type { Theme } from '@blocknote/mantine';

/** Brand theme: the CRM's flat dark tokens (globals.css), no gradients. */
export const MUSTARD_THEME: Theme = {
  textColor: { primary: '#e8eaef', placeholder: '#6b7283', menu: '#e8eaef', tooltip: '#e8eaef', hovered: '#e8eaef', selected: '#ffffff', disabled: '#6b7283', muted: '#969dae', secondary: '#969dae' },
  backgroundColor: { editor: 'transparent', menu: '#171a21', tooltip: '#1e222b', hovered: '#1e222b', selected: '#3b82f6', disabled: '#111419', muted: '#111419' },
  border: { color: '#242833', colorStrong: '#333948' },
  focusRing: { color: 'rgba(59, 130, 246, 0.6)' },
  fontFamily: { default: 'var(--font-inter), system-ui, -apple-system, Segoe UI, Roboto, sans-serif' },
  radius: { small: '6px', medium: '8px', large: '12px' },
  shadow: { default: '0 12px 32px -8px rgba(0, 0, 0, 0.6)', subtle: '0 4px 12px -4px rgba(0,0,0,0.4)' },
  accent: { color: '#3b82f6' },
};
