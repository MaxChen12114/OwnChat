// src/net-guard.ts — 网络边界守卫（worker 侧共享）
// ─────────────────────────────────────────────────────────────
// 2026-10-05(A-5): 从 worker.js 提出 —— 原来 isPrivateHost 只护了 /api/fetch,
// 同一 worker 里的 /img/dl、/img/r2/save 接受任意 URL 却没有同样的拦截,
// 防护不一致。提为共享模块,所有"服务端代发任意 URL"的入口统一使用。
//
// 买到什么要说清(原注释保留):生产环境(Cloudflare 边缘)下 127.0.0.1 指边缘自身,
// 意义有限;但 wrangler dev --local 下 worker 就跑在本机,这是一条真实的本地端口
// 探测面。同时挡掉经开放代理发起的内网请求。
// 局限:只覆盖常见主机写法,不做完整 RFC 3986 规范化;DNS 重绑定不在覆盖范围。

/** Private / reserved check on the first two octets of an IPv4 address. Shared by the bare
 * dotted-quad path and the IPv4-mapped IPv6 path, so the two can never drift apart. */
function isPrivateV4(a: number, b: number): boolean {
  return a === 0 || a === 10 || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
    || a >= 224; // multicast / reserved
}

/** Expand an IPv6 literal into its eight 16-bit groups (`::` filled with zeros), or null when the
 * text is not IPv6. A trailing dotted IPv4 (`::ffff:127.0.0.1`) is folded into the last two groups
 * first, so both spellings of an IPv4-mapped address end up in the same shape. */
function ipv6Groups(h: string): number[] | null {
  let text = h;
  const dotted = text.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (dotted) {
    const o0 = Number(dotted[1]), o1 = Number(dotted[2]);
    const o2 = Number(dotted[3]), o3 = Number(dotted[4]);
    if (o0 > 255 || o1 > 255 || o2 > 255 || o3 > 255) return null;
    const hi = (o0 * 256 + o1).toString(16);
    const lo = (o2 * 256 + o3).toString(16);
    text = text.slice(0, text.length - dotted[0].length) + hi + ":" + lo;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const read = (part: string): number[] | null => {
    const out: number[] = [];
    if (part === "") return out;
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = read(halves[0]);
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = read(halves[1]);
  if (tail === null) return null;
  const gap = 8 - head.length - tail.length;
  if (gap < 1) return null;
  const zeros: number[] = [];
  for (let i = 0; i < gap; i++) zeros.push(0);
  return head.concat(zeros, tail);
}

/** IPv4-mapped IPv6 (`::ffff:a.b.c.d`; URL parsers normalize it to `::ffff:7f00:1`, and the fully
 * expanded `0:0:0:0:0:ffff:a.b.c.d` is the same address). Returns the embedded IPv4 octets, or
 * null when the host is not such an address. */
function mappedIpv4(h: string): number[] | null {
  const groups = ipv6Groups(h);
  if (groups === null) return null;
  for (let i = 0; i < 5; i++) if (groups[i] !== 0) return null;
  if (groups[5] !== 0xffff) return null;
  return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
}

/**
 * 主机名是否为私有/保留地址(应拒绝代理)。
 */
export function isPrivateHost(hostname: string): boolean {
  let h = String(hostname || "").toLowerCase().trim();
  if (!h) return true;
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1); // IPv6 方括号
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "::") return true;
  // IPv4-mapped IPv6 would otherwise fall through every branch below and be allowed: the text is
  // not a dotted quad, so /api/fetch, /img/dl and /img/r2/save could reach 127.0.0.1 or 10.x
  // spelled as `::ffff:...`. Unwrap the embedded IPv4 and judge it exactly like a bare quad.
  const mapped = mappedIpv4(h);
  if (mapped !== null) return isPrivateV4(mapped[0], mapped[1]);
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true; // fc00::/7 唯一本地
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true; // fe80::/10 链路本地
  // 非点分写法(十进制 2130706433 / 十六进制 0x7f000001 / 纯整数)一律拒 —— 正常域名不会长这样
  if (/^(0x[0-9a-f]+|\d+)$/.test(h)) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false; // 普通域名放行
  return isPrivateV4(Number(m[1]), Number(m[2])); // 组播/保留见 isPrivateV4
}
