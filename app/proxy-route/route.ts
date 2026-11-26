const PLATFORM_URL = 'https://funnels.by';
const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY!;
const FILE_WITH_EXTENSION = /\/[^/]+\.[^/]+$/;
const FALLBACK_ROUTES: Record<string, Record<string, string>> = {
  '1discounter.by': { '/puskovoe': 'puskovoe' },
};

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function normalizePrefix(p: string) {
  if (!p) return '';
  let v = p.trim().toLowerCase();
  if (!v.startsWith('/')) v = '/' + v;
  if (v.length > 1 && v.endsWith('/')) v = v.replace(/\/+$/, '');
  return v === '/' ? '' : v;
}

function timeoutSignal(ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function fetchJson<T>(url: URL, init: RequestInit, deadline: number): Promise<T | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  const timeout = timeoutSignal(Math.min(2500, remaining));
  try {
    const headers = new Headers(init.headers);
    headers.set('apikey', SUPABASE_ANON_KEY);
    headers.set('Authorization', 'Bearer ' + SUPABASE_ANON_KEY);
    const resp = await fetch(url.toString(), {
      ...init,
      headers,
      cache: 'no-store',
      signal: timeout.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch (_error) {
    return null;
  } finally {
    timeout.clear();
  }
}

async function resolveLanding(hostname: string, pathname: string, deadline: number) {
  const domainUrl = new URL('/rest/v1/rpc/resolve_custom_domain', SUPABASE_URL);

  const rows = await fetchJson<Array<{ landing_page_id: string; path_prefix: string | null }>>(domainUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_domain: hostname }),
  }, deadline);
  if (!Array.isArray(rows) || rows.length === 0) return null;

  // Pick longest matching prefix
  const reqPath = pathname || '/';
  let best: { landing_page_id: string; prefix: string } | null = null;
  for (const r of rows) {
    const prefix = normalizePrefix(r.path_prefix || '');
    const matches = prefix === '' || reqPath === prefix || reqPath.startsWith(prefix + '/');
    if (matches && (!best || prefix.length > best.prefix.length)) {
      best = { landing_page_id: r.landing_page_id, prefix };
    }
  }
  if (!best) return null;

  const landingUrl = new URL('/rest/v1/landing_pages', SUPABASE_URL);
  landingUrl.searchParams.set('select', 'slug,is_active,deleted_at,conversion_settings,products(name,description,category,images)');
  landingUrl.searchParams.set('id', 'eq.' + best.landing_page_id);

  type Product = { name?: string; description?: string; category?: string; images?: string[] };
  const landingRows = await fetchJson<Array<{ slug: string; is_active: boolean; deleted_at: string | null; products: Product | null; conversion_settings?: any }>>(landingUrl, {}, deadline);
  const landingData = Array.isArray(landingRows) ? landingRows[0] : null;
  if (!landingData?.slug) return null;
  const publicLandingId = landingData.is_active && landingData.deleted_at === null ? best.landing_page_id : null;
  const seo = (landingData.conversion_settings && landingData.conversion_settings.seo) || {};
  return { slug: landingData.slug, prefix: best.prefix, product: landingData.products, seo, publicLandingId };
}

function buildRequestHeaders(request: Request) {
  const headers = new Headers();
  const passthroughHeaders = ['accept', 'accept-language', 'content-type', 'user-agent'];

  for (const key of passthroughHeaders) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }

  return headers;
}

function buildResponseHeaders(headers: Headers) {
  const nextHeaders = new Headers(headers);
  nextHeaders.delete('content-length');
  nextHeaders.delete('content-encoding');
  nextHeaders.delete('transfer-encoding');
  return nextHeaders;
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHtml(s: string) {
  return s
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function injectMeta(html: string, opts: { title: string; description: string; image?: string; canonical: string }) {
  const t = escapeHtml(opts.title);
  const d = escapeHtml(opts.description);
  const c = escapeHtml(opts.canonical);
  const img = opts.image ? escapeHtml(opts.image) : '';
  const host = (() => { try { return new URL(opts.canonical).hostname; } catch { return ''; } })();
  const siteName = escapeHtml(host);

  let out = html;
  out = out.replace(/<meta\s+(?:property|name)="(?:og:image|og:image:alt|twitter:image|twitter:title|twitter:description|twitter:card|twitter:site)"[^>]*>\s*/gi, '');
  out = out.replace(/<title>[\s\S]*?<\/title>/i, '<title>' + t + '</title>');
  out = out.replace(/<meta\s+name="description"[^>]*>/i, '<meta name="description" content="' + d + '" />');
  out = out.replace(/<meta\s+property="og:title"[^>]*>/i, '<meta property="og:title" content="' + t + '" />');
  out = out.replace(/<meta\s+property="og:description"[^>]*>/i, '<meta property="og:description" content="' + d + '" />');
  out = out.replace(/<meta\s+property="og:site_name"[^>]*>/i, '<meta property="og:site_name" content="' + siteName + '" />');
  out = out.replace(/<meta\s+property="og:type"[^>]*>/i, '<meta property="og:type" content="product" />');
  out = out.replace(/<meta\s+name="author"[^>]*>/i, '<meta name="author" content="' + siteName + '" />');
  out = out.replace(/<meta\s+property="og:url"[^>]*>|<link\s+rel="canonical"[^>]*>/gi, '');
  // Strip default JSON-LD blocks that reference Funnels.by
  out = out.replace(/<script\s+type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi, '');

  const extra: string[] = [];
  extra.push('<meta property="og:url" content="' + c + '" />');
  extra.push('<link rel="canonical" href="' + c + '" />');
  if (img) {
    extra.push('<meta property="og:image" content="' + img + '" />');
    extra.push('<meta property="og:image:alt" content="' + t + '" />');
    extra.push('<meta name="twitter:image" content="' + img + '" />');
  }
  extra.push('<meta name="twitter:card" content="summary_large_image" />');
  extra.push('<meta name="twitter:title" content="' + t + '" />');
  extra.push('<meta name="twitter:description" content="' + d + '" />');
  const structured = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', name: opts.title, description: opts.description, image: opts.image || undefined, url: opts.canonical }).replace(/</g, '\\u003c');
  extra.push('<script type="application/ld+json">' + structured + '</script>');
  out = out.replace(/<\/head>/i, () => extra.join('\n') + '</head>');
  return out;
}

async function proxyRequest(request: Request) {
  const deadline = Date.now() + 18000;
  const url = new URL(request.url);
  const pathname = url.searchParams.get('pathname') || '/';
  const search = url.searchParams.get('search') || '';
  const hostname = (request.headers.get('host') || '').split(':')[0].toLowerCase();
  if (pathname === '/robots.txt' || pathname === '/sitemap.xml') {
    if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(hostname)) return new Response(null, { status: 400 });
    const head = request.method === 'HEAD';
    if (pathname === '/robots.txt') {
      const robots = 'User-agent: *\nAllow: /\n\nSitemap: https://' + hostname + '/sitemap.xml\n';
      return new Response(head ? null : robots, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=60' } });
    }
    const sitemap = new URL('/functions/v1/public-sitemap', SUPABASE_URL);
    sitemap.searchParams.set('domain', hostname);
    const page = new URLSearchParams(search).get('page');
    if (page !== null) sitemap.searchParams.set('page', page);
    try {
      const response = await fetch(sitemap, { method: request.method, signal: AbortSignal.timeout(9000) });
      if (!response.ok && response.status !== 400 && response.status !== 404) return new Response(null, { status: 503 });
      return new Response(head ? null : response.body, { status: response.status, headers: buildResponseHeaders(response.headers) });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  const isAssetRequest = pathname.startsWith('/assets/') || FILE_WITH_EXTENSION.test(pathname);

  let upstreamPath = pathname;
  let landingMatch: Awaited<ReturnType<typeof resolveLanding>> = null;

  if (!isAssetRequest) {
    landingMatch = await resolveLanding(hostname, pathname, deadline);
    if (!landingMatch) {
      const fallbackSlug = FALLBACK_ROUTES[hostname]?.[normalizePrefix(pathname)];
      if (fallbackSlug) {
        landingMatch = { slug: fallbackSlug, prefix: normalizePrefix(pathname), product: null, seo: {}, publicLandingId: null };
      } else {
        return new Response('Domain not configured', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    }

    // Strip the matched path prefix and forward to /p/<slug>
    let rest = pathname;
    if (landingMatch.prefix && (rest === landingMatch.prefix || rest.startsWith(landingMatch.prefix + '/'))) {
      rest = rest.slice(landingMatch.prefix.length) || '/';
    }
    upstreamPath = rest === '/' ? '/p/' + landingMatch.slug : rest;
  }

  const upstreamUrl = new URL(PLATFORM_URL);
  upstreamUrl.pathname = upstreamPath;
  upstreamUrl.search = search;
  const basePage = !!landingMatch && (pathname === (landingMatch.prefix || '/') || pathname === landingMatch.prefix + '/');
  const lookup = {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_landing_id: landingMatch?.publicLandingId }),
  };
  const canonicalRequest = landingMatch?.publicLandingId && landingMatch.product
    ? fetchJson<string>(new URL('/rest/v1/rpc/public_landing_canonical', SUPABASE_URL), lookup, deadline) : null;
  const visibilityRequest = basePage && landingMatch?.publicLandingId && landingMatch.product
    ? fetchJson<boolean>(new URL('/rest/v1/rpc/landing_owner_suspended', SUPABASE_URL), lookup, deadline) : null;
  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamUrl.toString(), {
      method: request.method,
      headers: buildRequestHeaders(request),
      cache: 'no-store',
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.max(1, Math.min(12000, deadline - Date.now()))),
    });
  } catch (_error) {
    return new Response('Upstream unavailable', { status: 502 });
  }

  const contentType = upstreamResponse.headers.get('content-type') || '';
  if (!isAssetRequest && landingMatch && upstreamResponse.headers.get('X-Funnels-Public-HTML') === '1') {
    const headers = buildResponseHeaders(upstreamResponse.headers);
    headers.delete('etag');
    const html = await upstreamResponse.text();
    const hint = '<meta name="funnels:landing-slug" content="' + escapeHtml(landingMatch.slug) + '" data-path="' + escapeHtml(pathname) + '">';
    const body = basePage && landingMatch.publicLandingId && contentType.includes('text/html')
      ? html.replace(/<\/head>/i, () => hint + '</head>') : html;
    return new Response(request.method === 'HEAD' ? null : body, { status: upstreamResponse.status, headers });
  }
  if (!isAssetRequest && landingMatch && landingMatch.product && upstreamResponse.ok &&
      (contentType.includes('text/html') || contentType.includes('text/markdown'))) {
    const html = await upstreamResponse.text();
    const p = landingMatch.product;
    const seo: any = (landingMatch as any).seo || {};
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const name = (p.name || '').trim();
    const category = (p.category || '').trim();
    const title = str(seo.title) || (name && category ? name + ' — ' + category : (name || category || 'Купить онлайн'));
    const rawDesc = stripHtml(p.description || '').replace(/\s+/g, ' ').trim();
    const description = str(seo.description) || (rawDesc.length > 200 ? rawDesc.slice(0, 197) + '...' : (rawDesc || title));
    const image = str(seo.ogImage) || (Array.isArray(p.images) && p.images.length > 0 ? p.images[0] : undefined);
    const preferredUrl = await canonicalRequest;
    const canonical = typeof preferredUrl === 'string' && preferredUrl.startsWith('https://')
      ? preferredUrl : 'https://' + hostname + (landingMatch.prefix || '/');
    const headers = buildResponseHeaders(upstreamResponse.headers);
    headers.delete('etag');
    if (seo.robots === 'noindex' || !landingMatch.publicLandingId) headers.set('X-Robots-Tag', 'noindex, nofollow');
    const markdown = contentType.includes('text/markdown');
    const body = markdown ? html.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim() : '';
    const needsIntro = markdown ? !body : /<div id="root">\s*<\/div>/i.test(html);
    const intro = (rawDesc || str(seo.description)).slice(0, 8000);
    const suspended = await visibilityRequest;
    const exposeIntro = basePage && needsIntro && !!intro && suspended === false;
    if (suspended === true) headers.set('X-Robots-Tag', 'noindex, nofollow');
    if (markdown) {
      const text = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/[<>&]/g, ' ');
      return new Response(exposeIntro ? '# ' + text(name || title) + '\n\n' + text(intro) + '\n' : html, { status: upstreamResponse.status, headers });
    }
    let rewritten = injectMeta(html, { title, description, image, canonical });
    if (basePage && suspended === false) {
      const hint = '<meta name="funnels:landing-slug" content="' + escapeHtml(landingMatch.slug) + '" data-path="' + escapeHtml(pathname) + '">';
      rewritten = rewritten.replace(/<\/head>/i, () => hint + '</head>');
    }
    if (exposeIntro) {
      // Keep a readable no-JS fallback without painting it before React starts.
      const markup = '<div id="root"><noscript><main><h1>' + escapeHtml(name || title) + '</h1><p>' + escapeHtml(intro) + '</p></main></noscript></div>';
      rewritten = rewritten.replace(/<div id="root">\s*<\/div>/i, () => markup);
    }
    headers.set('content-type', 'text/html; charset=utf-8');
    return new Response(rewritten, { status: upstreamResponse.status, headers });
  }

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    headers: buildResponseHeaders(upstreamResponse.headers),
  });
}

export async function GET(request: Request) {
  return proxyRequest(request);
}

export async function HEAD(request: Request) {
  return proxyRequest(request);
}
