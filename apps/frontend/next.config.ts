import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// 恢复插件：src/i18n/request.ts（getRequestConfig）是 server-side 翻译的注册点，
// 移除插件会报 "Couldn't find next-intl config file"（2026-08-07 实测）。
// layout.tsx 手动加载仅用于客户端 Provider；server 端翻译仍需插件指向 request.ts。
const withNextIntl = createNextIntlPlugin();

/**
 * 2026-12-05 审计 P2-4：补 Content-Security-Policy。
 *
 * 后端已吐 CSP，但页面壳由 Next 出，XSS 的第一现场在这里，只靠 DOMPurify 属单点防御。
 *
 * 设计取舍（避免一加就挂站）：
 *  - script-src 必须留 'unsafe-inline'：Next App Router 靠内联 script 推送 RSC payload，
 *    上 nonce 需把 proxy 改成注入 nonce 的中间件，属于独立改造，本轮不做。
 *  - style-src 留 'unsafe-inline'：Tiptap / react 内联 style 大量存在。
 *  - connect-src 从 NEXT_PUBLIC_API_URL 派生（含 ws/wss），否则跨端口的后端调用会被拦。
 *  - img/media 放 data: 与 blob:：知识库内嵌 base64 图片、上传预览、导出 PDF 预览都依赖。
 * 有价值的收敛仍在：default-src 'self'、object-src 'none'、base-uri 'self'、
 * form-action 'self'、frame-ancestors 'none'——挡住外部脚本注入与点击劫持。
 */
function buildCsp(): string {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || '';
  let apiOrigin = '';
  let wsOrigin = '';
  // 同源部署（便携包：API 用相对路径 /api，前端与后端共用 Caddy 的 6173）：
  // connect-src 'self' 覆盖 HTTP 请求，但 MDN 明确指出部分浏览器不会把 'self'
  // 解析到 WebSocket 协议，Socket.IO / Yjs 协作会被静默拦截。构建期不知道域名，
  // 因此显式放行 wss:（仅同源部署需要；配了绝对地址时仍用精确 origin）。
  let sameOriginWs = false;
  if (!apiUrl || apiUrl.startsWith('/')) {
    sameOriginWs = true;
  } else {
    try {
      const u = new URL(apiUrl);
      apiOrigin = u.origin;
      wsOrigin = `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`;
    } catch {
      // 配置异常时退化为仅同源，不阻断页面加载
    }
  }
  const extra = [apiOrigin, wsOrigin].filter(Boolean).join(' ');
  const connectSrc = ["'self'", sameOriginWs ? 'wss:' : '', extra].filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${extra}`.trim(),
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    'connect-src ' + connectSrc,
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const nextConfig: NextConfig = {
  transpilePackages: ['lucide-react'],
  // 生产瘦身：standalone 输出最小 server + traced node_modules（docker/frontend.Dockerfile prod 层只拷该目录）
  output: 'standalone',
  // P2-18 修复：基础安全响应头（OWASP Secure Headers）
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          // P2-4（2026-12-05 审计）：CSP 纵深防御
          { key: 'Content-Security-Policy', value: buildCsp() },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
