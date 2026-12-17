import { Platform } from 'react-native';
import { createAuthClient } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { passkeyClient } from '@better-auth/passkey/client';

/**
 * Same-origin on Cloudflare Pages web builds (routed through functions/api/[[path]].ts
 * Service Binding to the Worker so HttpOnly session cookies stay first-party).
 * Set EXPO_PUBLIC_API_BASE_URL=http://localhost:8787 in .env.development.local for local dev.
 */
export const API_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL ||
  (Platform.OS === 'web' ? '' : 'https://aildata-web.pages.dev');

function resolveAuthBaseUrl(): string {
  if (API_URL) {
    return API_URL.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://aildata-web.pages.dev';
}

export const authClient = createAuthClient({
  baseURL: resolveAuthBaseUrl(),
  basePath: '/api/auth',
  fetchOptions: {
    credentials: 'include',
  },
  plugins: [twoFactorClient(), passkeyClient()],
});

export function isWebAuthnSupported(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined'
  );
}
