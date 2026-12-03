import {createHmac} from 'node:crypto';

import {EMAIL_UTM_DOMAINS} from '../app/constants.js';

export interface EmailUtmContext {
  /** Campaign or workflow name; becomes `utm_campaign`. */
  campaign: string | null | undefined;
  /** Template name; becomes `utm_content`. */
  content?: string | null;
  /** Signed `pk_e` token of the recipient (see `emailLinkToken`). */
  emailToken?: string | null;
}

/**
 * `pk_e` token the shop module (plunkconnect) verifies to identify the visitor:
 * `base64url(email).hex(HMAC-SHA256(key, email))`, key = HMAC-SHA256(project secret, "plunkconnect:pk_e").
 */
export function emailLinkToken(email: string, projectSecret: string): string {
  const address = email.trim().toLowerCase();
  const key = createHmac('sha256', projectSecret).update('plunkconnect:pk_e').digest('hex');
  return `${Buffer.from(address).toString('base64url')}.${createHmac('sha256', key).update(address).digest('hex')}`;
}

/** Parses `EMAIL_UTM_DOMAINS` (`shop.com,other.lt`) into lowercase domains. */
export function parseUtmDomains(raw: string): string[] {
  return raw
    .split(',')
    .map(d =>
      d
        .trim()
        .toLowerCase()
        .replace(/^\.+|\.+$/g, ''),
    )
    .filter(Boolean);
}

/** Lowercase ASCII slug: "Paliktas krepšelis (C1)" -> "paliktas-krepselis-c1". */
export function utmSlug(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

function hostMatches(host: string, domains: string[]): boolean {
  const h = host.toLowerCase();
  return domains.some(d => h === d || h.endsWith(`.${d}`));
}

const HREF_RE = /(<a\b[^>]*?\shref\s*=\s*)(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/gi;

/**
 * Adds `utm_source=plunk&utm_medium=email&utm_campaign=…&utm_content=…` to every link in
 * the HTML that points at one of `domains`, so the shop's analytics can credit the visit
 * and purchase to the email. Links that already carry `utm_source` are left as they are,
 * so hand-written UTM tags win.
 */
export function addUtmParams(
  html: string,
  context: EmailUtmContext,
  domains: string[] = parseUtmDomains(EMAIL_UTM_DOMAINS),
): string {
  const campaign = context.campaign ? utmSlug(context.campaign) : '';
  const token = context.emailToken || '';
  if (domains.length === 0 || (!campaign && !token)) {
    return html;
  }
  const content = context.content ? utmSlug(context.content) : '';

  return html.replace(HREF_RE, (match, prefix: string, dq: string | undefined, sq: string | undefined) => {
    const quote = dq !== undefined ? '"' : "'";
    const href = (dq ?? sq) as string;
    const decoded = href.replace(/&(?:amp|#38|#x26);/gi, '&');
    if (/&(?:[a-z][a-z0-9]*|#\d+|#x[0-9a-f]+);/i.test(decoded)) {
      return match;
    }
    let url: URL;
    try {
      url = new URL(decoded);
    } catch {
      return match;
    }
    if (!hostMatches(url.hostname, domains)) {
      return match;
    }
    const addUtm = !!campaign && !url.searchParams.has('utm_source');
    const addToken = !!token && url.protocol === 'https:' && !url.searchParams.has('pk_e');
    if (!addUtm && !addToken) {
      return match;
    }
    if (addToken) {
      url.searchParams.set('pk_e', token);
    }
    if (addUtm) {
      url.searchParams.set('utm_source', 'plunk');
      url.searchParams.set('utm_medium', 'email');
      url.searchParams.set('utm_campaign', campaign);
      if (content) {
        url.searchParams.set('utm_content', content);
      }
    }
    const tagged = url.toString().replace(/&/g, '&amp;');
    return `${prefix}${quote}${quote === "'" ? tagged.replace(/'/g, '%27') : tagged}${quote}`;
  });
}
