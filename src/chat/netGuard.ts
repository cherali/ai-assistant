import * as dns from "dns";
import * as net from "net";

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateIp(v.slice(7));
  return (
    v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80")
  );
}

// pass as `lookup` in http(s).request options: the IP that is checked is the IP that is used.
export const guardedLookup: typeof dns.lookup = ((host: string, opts: any, cb: any) => {
  dns.lookup(host, { ...opts, all: true }, (err, addrs: any) => {
    if (err) return cb(err);
    const list = addrs as dns.LookupAddress[];
    if (list.some(a => isPrivateIp(a.address))) return cb(new Error("Blocked: private address"));
    opts?.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}) as any;

export function isPrivateHost(host: string): boolean {
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (net.isIP(h)) return isPrivateIp(h);
  if (h === "localhost" || /\.(localhost|local|internal|lan)$/.test(h) || h.endsWith(".home.arpa"))
    return true;
  return !h.includes("."); // single-label names like "router"
}

// runs before EVERY hop, redirects included.
// with a proxy the proxy resolves the name, so local DNS is not consulted.
// poisoned or fake-IP local DNS (some networks answer 10.x for blocked sites) then cannot cause false blocks.
export async function assertPublicUrl(u: URL, resolveLocally: boolean): Promise<void> {
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new Error("only http and https addresses can be opened.");
  const deny = () => new Error("addresses on this computer or local network are not allowed.");
  if (isPrivateHost(u.hostname)) throw deny();
  if (!resolveLocally) return;
  let found: dns.LookupAddress[];
  try {
    found = await dns.promises.lookup(u.hostname.replace(/^\[|\]$/g, ""), { all: true });
  } catch {
    return; // the request itself reports DNS failures
  }
  if (found.some(a => isPrivateIp(a.address))) throw deny();
}
