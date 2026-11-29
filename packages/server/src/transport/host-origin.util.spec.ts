import { describe, expect, it } from 'vitest';
import { validateHostAndOrigin } from './host-origin.util';

describe('validateHostAndOrigin', () => {
  const options = {
    enableDnsRebindingProtection: true,
    allowedHosts: ['api.example.com', 'localhost:3000'],
    allowedOrigins: ['https://app.example.com'],
  };

  it('accepts everything when protection is not enabled', () => {
    expect(validateHostAndOrigin({ host: 'evil.test', origin: 'https://evil.test' }, {})).toBe(
      undefined,
    );
    expect(validateHostAndOrigin({ host: 'evil.test' }, undefined)).toBeUndefined();
    expect(
      validateHostAndOrigin(
        { host: 'evil.test' },
        { ...options, enableDnsRebindingProtection: false },
      ),
    ).toBeUndefined();
  });

  it('accepts a listed host and a listed origin', () => {
    expect(
      validateHostAndOrigin(
        { host: 'api.example.com', origin: 'https://app.example.com' },
        options,
      ),
    ).toBeUndefined();
  });

  it('accepts a request without an Origin header', () => {
    expect(validateHostAndOrigin({ host: 'localhost:3000' }, options)).toBeUndefined();
  });

  it('rejects a host that is not listed, including a different port', () => {
    expect(validateHostAndOrigin({ host: 'evil.test' }, options)).toBe(
      'Invalid Host header: evil.test',
    );
    expect(validateHostAndOrigin({ host: 'localhost:4000' }, options)).toBe(
      'Invalid Host header: localhost:4000',
    );
  });

  it('rejects a missing host when hosts are restricted', () => {
    expect(validateHostAndOrigin({}, options)).toBe('Invalid Host header: undefined');
  });

  it('rejects an origin that is not listed', () => {
    expect(
      validateHostAndOrigin({ host: 'api.example.com', origin: 'https://evil.test' }, options),
    ).toBe('Invalid Origin header: https://evil.test');
  });

  it('checks only what is configured', () => {
    const originOnly = { enableDnsRebindingProtection: true, allowedOrigins: ['https://a.test'] };
    expect(validateHostAndOrigin({ host: 'anything', origin: 'https://a.test' }, originOnly)).toBe(
      undefined,
    );
    expect(validateHostAndOrigin({ host: 'anything', origin: 'https://b.test' }, originOnly)).toBe(
      'Invalid Origin header: https://b.test',
    );
  });

  it('reads the first value of a repeated header', () => {
    expect(validateHostAndOrigin({ host: ['api.example.com', 'evil.test'] }, options)).toBe(
      undefined,
    );
  });
});
