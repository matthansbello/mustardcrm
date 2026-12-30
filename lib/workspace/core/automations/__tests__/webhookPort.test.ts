import { describe, expect, it } from 'vitest';
import { isBlockedAddress, postWebhook, webhookUrlProblem } from '../../../server/ports/webhook';

describe('outbound webhook guard', () => {
  it('blocks private, loopback, link-local, metadata and reserved addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::1', 'ff02::1']) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });

  it('requires https and a public host', () => {
    expect(webhookUrlProblem('http://example.com/x')).toMatch(/https/);
    expect(webhookUrlProblem('https://user:pw@example.com/')).toMatch(/username/);
    expect(webhookUrlProblem('https://localhost/x')).toMatch(/private/);
    expect(webhookUrlProblem('https://metadata.google.internal/computeMetadata/v1/')).toMatch(/private/);
    expect(webhookUrlProblem('https://127.0.0.1/')).toMatch(/private/);
    expect(webhookUrlProblem('https://[::1]:8443/')).toMatch(/private/);
    expect(webhookUrlProblem('https://169.254.169.254/latest/meta-data')).toMatch(/private/);
    expect(webhookUrlProblem('not a url')).toMatch(/full URL/);
    expect(webhookUrlProblem('https://hooks.zapier.com/hooks/catch/1/abc')).toBeNull();
  });

  it('refuses before connecting', async () => {
    await expect(postWebhook('https://10.0.0.5/hook', {})).rejects.toThrow(/private/);
    await expect(postWebhook('http://example.com', {})).rejects.toThrow(/https/);
    await expect(postWebhook('https://example.com', { big: 'x'.repeat(300 * 1024) })).rejects.toThrow(/too large/);
  });
});
