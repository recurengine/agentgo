#!/usr/bin/env node
/**
 * Pick the host's LAN IPv4 address for dev tooling.
 *
 * A VPN/proxy tunnel often owns the default route while the real LAN lives on
 * a physical interface (for example utun4 = 198.18.0.1 vs en0 = 192.168.10.20),
 * so route probing is unreliable. Score interfaces by name and private range
 * instead. Set AGENTGO_LAN_IP to override the result.
 */
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';

const VIRTUAL_INTERFACE = /^(utun|tun|tap|ppp|ipsec|docker|br-|bridge|veth|virbr|vmnet|vboxnet|vEthernet|tailscale|wg|zt|awdl|llw|anpi|anri|gif|stf|p2p|lo)/i;
const PHYSICAL_INTERFACE = /^(en\d+|eth\d+|wlan\d+|wlp\w+|ens\w+|enp\w+|Wi-?Fi|Ethernet)$/i;

function ipToInt(ip) {
  return ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0) >>> 0;
}

function inCidr(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipToInt(ip) & mask) === (ipToInt(base) & mask);
}

export function isIPv4(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isUsableAddress(address) {
  if (!isIPv4(address)) return false;
  if (inCidr(address, '127.0.0.0', 8)) return false;
  if (inCidr(address, '169.254.0.0', 16)) return false;
  if (inCidr(address, '198.18.0.0', 15)) return false;
  if (inCidr(address, '0.0.0.0', 8)) return false;
  if (inCidr(address, '224.0.0.0', 4)) return false;
  if (inCidr(address, '240.0.0.0', 4)) return false;
  if (inCidr(address, '192.0.2.0', 24)) return false;
  if (inCidr(address, '198.51.100.0', 24)) return false;
  if (inCidr(address, '203.0.113.0', 24)) return false;
  return true;
}

function addressScore(address) {
  if (inCidr(address, '192.168.0.0', 16)) return 40;
  if (inCidr(address, '10.0.0.0', 8)) return 30;
  if (inCidr(address, '172.16.0.0', 12)) return 30;
  if (inCidr(address, '100.64.0.0', 10)) return 5;
  return 10;
}

function isIPv4Family(family) {
  return family === 'IPv4' || family === 4;
}

/**
 * Pick the best LAN IPv4 from `os.networkInterfaces()`-shaped data.
 * Returns 127.0.0.1 when no usable non-loopback address exists.
 */
export function pickLanIPv4(interfaces) {
  let best = null;
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    if (VIRTUAL_INTERFACE.test(name)) continue;
    const physical = PHYSICAL_INTERFACE.test(name) ? 10 : 0;
    for (const entry of entries ?? []) {
      if (!entry || entry.internal || !isIPv4Family(entry.family)) continue;
      if (!isUsableAddress(entry.address)) continue;
      const score = addressScore(entry.address) + physical;
      if (
        best === null ||
        score > best.score ||
        (score === best.score && `${name}:${entry.address}` < `${best.name}:${best.address}`)
      ) {
        best = { address: entry.address, name, score };
      }
    }
  }
  return best?.address ?? '127.0.0.1';
}

/** Honor AGENTGO_LAN_IP when it is a valid IPv4; otherwise auto-detect. */
export function resolveLanIp(options = {}) {
  const env = options.env ?? process.env;
  const interfaces = options.interfaces ?? networkInterfaces();
  const override = env.AGENTGO_LAN_IP?.trim();
  if (override !== undefined && override.length > 0) {
    if (isIPv4(override)) return override;
    process.stderr.write(
      `warning: AGENTGO_LAN_IP="${override}" is not a valid IPv4 address; auto-detecting\n`,
    );
  }
  return pickLanIPv4(interfaces);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${resolveLanIp()}\n`);
}
