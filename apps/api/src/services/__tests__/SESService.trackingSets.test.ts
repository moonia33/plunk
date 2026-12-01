import {describe, expect, it} from 'vitest';

import {SES_CONFIGURATION_SET} from '../../app/constants';
import {parseTrackingConfigurationSets, trackingConfigurationSetFor} from '../SESService';

/**
 * Each sender domain can send through its own tracking configuration set, so its tracked
 * links use that brand's custom redirect domain instead of the shared SES one.
 */
describe('SESService - tracking configuration set per sender domain', () => {
  const sets = parseTrackingConfigurationSets(' info.shop-a.com = set-a ,Shop-B.com=set-b,broken,=x,y=');

  it('parses domain=set pairs and skips malformed entries', () => {
    expect([...sets.entries()]).toEqual([
      ['info.shop-a.com', 'set-a'],
      ['shop-b.com', 'set-b'],
    ]);
  });

  it('uses the set of the sender domain, case-insensitively', () => {
    expect(trackingConfigurationSetFor('news@Info.Shop-A.com', sets)).toBe('set-a');
  });

  it('falls back to the closest listed parent domain', () => {
    expect(trackingConfigurationSetFor('news@mail.info.shop-b.com', sets)).toBe('set-b');
  });

  it('uses the default set for senders that are not listed', () => {
    expect(trackingConfigurationSetFor('news@shop-a.com', sets)).toBe(SES_CONFIGURATION_SET);
    expect(trackingConfigurationSetFor('news@other.com', sets)).toBe(SES_CONFIGURATION_SET);
    expect(trackingConfigurationSetFor('news@other.com', new Map())).toBe(SES_CONFIGURATION_SET);
  });
});
