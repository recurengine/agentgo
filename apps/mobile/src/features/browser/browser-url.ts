import { Linking } from 'react-native';

/** Only plain http(s) URLs are opened inside the embedded browser. */
export function isHttpUrl(href: string): boolean {
  return /^https?:\/\//i.test(href.trim());
}

/**
 * Host shown in the browser AppBar. Hand-rolled instead of `new URL()` because
 * Hermes' URL support is not consistent across hosts.
 */
export function urlHost(href: string): string {
  const value = href.trim();
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(value);
  const authority =
    match?.[1] ?? value.replace(/^[a-z][a-z0-9+.-]*:/i, '').split(/[/?#]/, 1)[0] ?? '';
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  return host.length > 0 ? host : value;
}

/** Hands a URL to the system browser / mail app; failures are ignored like before. */
export function openInSystemBrowser(url: string): void {
  void Linking.openURL(url).catch(() => undefined);
}
