import os from 'node:os';

type Interfaces = ReturnType<typeof os.networkInterfaces>;

const VIRTUAL_NAME = /vethernet|wsl|virtualbox|vmware|vbox|docker|hyper-v|loopback|tailscale|zerotier|bluetooth/i;

function rank(name: string, address: string): number {
  let score = VIRTUAL_NAME.test(name) ? 100 : 0;
  if (address.startsWith('192.168.')) score += 0;
  else if (address.startsWith('10.')) score += 1;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) score += 2;
  else score += 3;
  return score;
}

/** Picks the most plausible LAN IPv4 address: not internal, not link-local, physical adapters first. */
export function pickLanAddress(interfaces: Interfaces = os.networkInterfaces()): string | null {
  const candidates: { address: string; score: number }[] = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const info of list ?? []) {
      if (info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue;
      candidates.push({ address: info.address, score: rank(name, info.address) });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0]?.address ?? null;
}
