import { describe, expect, it } from 'vitest';
import { pickLanAddress } from '../server/lan';

const nic = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal, netmask: '', mac: '', cidr: null });

describe('pickLanAddress', () => {
  it('skips internal and link-local addresses', () => {
    expect(pickLanAddress({ lo: [nic('127.0.0.1', true)], eth0: [nic('169.254.3.4'), nic('192.168.1.20')] })).toBe('192.168.1.20');
  });
  it('prefers physical adapters over virtual ones', () => {
    expect(pickLanAddress({ 'vEthernet (WSL)': [nic('172.20.0.1')], 'Wi-Fi': [nic('192.168.0.5')] })).toBe('192.168.0.5');
  });
  it('returns null when nothing usable exists', () => {
    expect(pickLanAddress({ lo: [nic('127.0.0.1', true)] })).toBeNull();
  });
});
