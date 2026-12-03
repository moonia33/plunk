import {describe, expect, it} from 'vitest';

import {addUtmParams, emailLinkToken, parseUtmDomains, utmSlug} from '../EmailUtmService';

describe('EmailUtmService', () => {
  const domains = parseUtmDomains(' Shop.lt , .other.com,, ');
  const ctx = {campaign: 'Paliktas krepšelis', content: 'BZ flow C1: Jūsų krepšelis laukia'};

  it('parses the domain list', () => {
    expect(domains).toEqual(['shop.lt', 'other.com']);
  });

  it('slugs names to ASCII', () => {
    expect(utmSlug('Prabudinimas 1: Ar dar žvejojate? (banga 4)')).toBe('prabudinimas-1-ar-dar-zvejojate-banga-4');
  });

  it('tags shop links and keeps the fragment and existing query', () => {
    const html = '<a class="b" href="https://shop.lt/p/1?pk_e=abc&amp;x=1#top">P</a>';
    expect(addUtmParams(html, ctx, domains)).toBe(
      '<a class="b" href="https://shop.lt/p/1?pk_e=abc&amp;x=1&amp;utm_source=plunk&amp;utm_medium=email&amp;utm_campaign=paliktas-krepselis&amp;utm_content=bz-flow-c1-jusu-krepselis-laukia#top">P</a>',
    );
  });

  it('tags subdomains', () => {
    expect(addUtmParams("<a href='https://www.shop.lt/'>x</a>", {campaign: 'News'}, domains)).toBe(
      "<a href='https://www.shop.lt/?utm_source=plunk&amp;utm_medium=email&amp;utm_campaign=news'>x</a>",
    );
  });

  it('decodes numeric &amp; entities, tags href after data-href and URLs with apostrophes', () => {
    expect(addUtmParams('<a href="https://shop.lt/?a=1&#38;b=2">x</a>', {campaign: 'N'}, domains)).toBe(
      '<a href="https://shop.lt/?a=1&amp;b=2&amp;utm_source=plunk&amp;utm_medium=email&amp;utm_campaign=n">x</a>',
    );
    expect(
      addUtmParams('<a data-href="https://x.com/" href="https://shop.lt/it\'s">x</a>', {campaign: 'N'}, domains),
    ).toBe(
      '<a data-href="https://x.com/" href="https://shop.lt/it\'s?utm_source=plunk&amp;utm_medium=email&amp;utm_campaign=n">x</a>',
    );
  });

  it('leaves links with utm_source, other domains and non-http links alone', () => {
    const html = [
      '<a href="https://shop.lt/?utm_source=x&utm_campaign=y">a</a>',
      '<a href="https://notshop.lt/">b</a>',
      '<a href="https://mk.example.com/unsubscribe/1">c</a>',
      '<a href="mailto:info@shop.lt">d</a>',
      '<img src="https://shop.lt/i.png">',
    ].join('');
    expect(addUtmParams(html, ctx, domains)).toBe(html);
  });

  it('leaves links with other HTML entities untouched', () => {
    const html = `<a href="https://shop.lt/search?q=it's &quot;big&quot;&amp;p=2">x</a>`;
    expect(addUtmParams(html, {campaign: 'News'}, domains)).toBe(html);
  });

  it('does nothing without domains or campaign', () => {
    const html = '<a href="https://shop.lt/">a</a>';
    expect(addUtmParams(html, ctx, [])).toBe(html);
    expect(addUtmParams(html, {campaign: null}, domains)).toBe(html);
  });
  it('signs the recipient token like plunkconnect HmacService::forEmailLinks', () => {
    expect(emailLinkToken(' User@Example.com', 'sk_test_123')).toBe(
      'dXNlckBleGFtcGxlLmNvbQ.1183a093d1937050cf0e7e0acb78b0c9999181eaf2d1e32c6b816c3fed7dee20',
    );
  });

  it('adds pk_e to shop links only, also next to hand-written UTM tags and without a campaign', () => {
    const html = '<a href="https://shop.lt/?utm_source=fb">a</a><a href="https://x.com/">b</a>';
    expect(addUtmParams(html, {campaign: null, emailToken: 'e.s'}, domains)).toBe(
      '<a href="https://shop.lt/?utm_source=fb&amp;pk_e=e.s">a</a><a href="https://x.com/">b</a>',
    );
    expect(addUtmParams('<a href="https://shop.lt/?pk_e=old">a</a>', {campaign: null, emailToken: 'e.s'}, domains)).toBe(
      '<a href="https://shop.lt/?pk_e=old">a</a>',
    );
    expect(addUtmParams('<a href="http://shop.lt/">a</a>', {campaign: null, emailToken: 'e.s'}, domains)).toBe(
      '<a href="http://shop.lt/">a</a>',
    );
  });
});
