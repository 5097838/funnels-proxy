// Public-domain visitor proxy. This code only uses the new public gateway;
// no old Supabase key, project key, user token or database credential is needed.
const PLATFORM='https://funnels.by';
const HOST=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SLUG=/^[\p{L}\p{M}\p{N}_-]{1,200}$/u;
const noIndex={'X-Robots-Tag':'noindex,nofollow','Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'};
const failure=(status:number,text:string)=>new Response(text,{status,headers:noIndex});
const tableReads=new Set(['landing_pages','catalog_items','catalog_categories','landing_testimonials_public']);
const rpcReads=new Set(['resolve_custom_domain','landing_url_section','landing_owner_suspended','public_landing_canonical','landing_has_bepaid','get_public_basic_document_site']);
const publicPosts=new Set(['create-order','create-catalog-order','submit-lead','hostfly-premium-offer','hostfly-legacy-offer']);
const asset=/^(?:\/assets\/[a-zA-Z0-9._-]+\.(?:js|css|svg|png|jpe?g|woff2?|webp|avif|gif|mp4)|\/(?:favicon\.(?:ico|png)|app-icon\.png|placeholder\.svg|manifest\.webmanifest)|\/(?:book-letter|template-demo)\/[a-zA-Z0-9._-]+\.(?:jpg|jpeg|png|css))$/;
const prefix=(value:unknown)=>typeof value==='string'?(value==='/'?'':value.replace(/\/+$/,'')):'';
const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function isPathSafe(path:string){return path.startsWith('/')&&!path.startsWith('//')&&!/[\\\x00-\x1f\x7f?#]/.test(path)&&!/%(?:2f|5c|00|2e)/i.test(path)&&!path.split('/').some(p=>p==='.'||p==='..')&&path.length<=1500;}
function permitted(path:string,method:string){
  if(method==='GET'||method==='HEAD'){
    const table=/^\/rest\/v1\/([a-z_]+)$/.exec(path);
    if(tableReads.has(table?.[1]||''))return true;
  }
  if(method==='POST'){
    // Hostfly enforces the exact public telemetry envelope and rate limit.
    if(path==='/rest/v1/page_analytics')return true;
    const rpc=/^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(path);
    const fn=/^\/functions\/v1\/([a-z-]+)$/.exec(path);
    return rpcReads.has(rpc?.[1]||'')||publicPosts.has(fn?.[1]||'');
  }
  return false;
}
function headersFor(req:Request){
  const headers=new Headers();
  // Public APIs are already tenant/shape checked at Hostfly. Never pass cookies,
  // authentication or browser API keys from a merchant hostname to platform admin.
  for(const name of ['accept','accept-language','content-type','prefer','range','range-unit','user-agent','sec-fetch-site']){
    const val=req.headers.get(name);if(val)headers.set(name,val);
  }
  return headers;
}
function responseHeaders(upstream:Response){
  const headers=new Headers();
  for(const name of ['content-type','cache-control','content-range','range-unit','preference-applied','content-security-policy','referrer-policy','x-robots-tag','x-funnels-public-html','retry-after','location','content-disposition']){
    const value=upstream.headers.get(name);if(value)headers.set(name,value);
  }
  headers.set('X-Content-Type-Options','nosniff');
  return headers;
}
type DomainRow={landing_page_id?:string;path_prefix?:string;webinar_slug?:string;basic_site?:boolean};
async function json<T>(fetcher:typeof fetch,path:string,init:RequestInit={}):Promise<T>{
  const r=await fetcher(new URL(path,PLATFORM),{...init,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(7000)});
  if(!r.ok)throw Error('lookup');return await r.json() as T;
}
async function domainRows(fetcher:typeof fetch,host:string){
  return await json<DomainRow[]>(fetcher,'/rest/v1/rpc/resolve_custom_domain',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({p_domain:host})});
}
function matched(rows:DomainRow[],path:string){
  const squeeze=path.endsWith('-squeeze')||path.endsWith('/squeeze');
  const matchPath=squeeze?(path.replace(/(?:-squeeze|\/squeeze)$/,'')||'/'):path;
  const ordered=rows.flatMap(row=>{
    const base=prefix(row.path_prefix);
    if(base&&(!isPathSafe(base)||base.endsWith('/')))return [];
    if(row.landing_page_id&&!UUID.test(row.landing_page_id))return [];
    if(!row.landing_page_id&&(!row.webinar_slug||!SLUG.test(row.webinar_slug)))return [];
    return [{row,base}];
  }).filter(({base})=>!base||matchPath===base||matchPath.startsWith(base+'/')).sort((a,b)=>b.base.length-a.base.length);
  if(!ordered.length)return null;
  const {row,base}=ordered[0];
  const tail=matchPath.slice(base.length).replace(/^\/+|\/+$/g,'');
  return {row,base,tail,squeeze};
}
async function boundedBody(req:Request){
  const declared=Number(req.headers.get('content-length')||0);if(declared>256_000)return null;
  const reader=req.body?.getReader();if(!reader)return new Uint8Array();
  const chunks:Uint8Array[]=[];let total=0;
  try {while(true){const {done,value}=await reader.read();if(done)break;if(value){total+=value.byteLength;if(total>256_000){await reader.cancel();return null;}chunks.push(value);}}}finally{reader.releaseLock();}
  const body=new Uint8Array(total);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}return body;
}
async function forward(fetcher:typeof fetch,req:Request,target:URL){
  const headers=headersFor(req),method=req.method;
  let body:Uint8Array|undefined;
  if(method==='POST'){
    // Never use this visitor proxy to make credentialed cross-origin calls.
    const origin=req.headers.get('origin'),host=(req.headers.get('host')||'').toLowerCase();
    if(origin&&origin!=='https://'+host||req.headers.get('sec-fetch-site')==='cross-site')return failure(403,'Forbidden');
    if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return failure(415,'JSON required');
    const bytes=await boundedBody(req);if(bytes===null)return failure(413,'Request too large');body=bytes;
  }
  return await fetcher(target,{method,headers,body:body?body.buffer as ArrayBuffer:undefined,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(15000)});
}
export async function proxyPublicDomain(request:Request,fetcher:typeof fetch=fetch){
  const url=new URL(request.url), host=(request.headers.get('host')||'').toLowerCase();
  if(!HOST.test(host)||host.endsWith('.vercel.app')||['funnels.by','www.funnels.by','studio.funnels.by','crm.funnels.by'].includes(host))return failure(404,'Domain not configured');
  let path=url.searchParams.get('pathname')||'/';const search=url.searchParams.get('search')||'';
  if(!isPathSafe(path)||search.length>3500||(search&&!search.startsWith('?')))return failure(400,'Bad request');
  if(!['GET','HEAD','POST'].includes(request.method))return failure(405,'Method not allowed');
  const target=new URL(PLATFORM);target.search=search;
  try{
    if(permitted(path,request.method)||asset.test(path)&&request.method!=='POST'){
      target.pathname=path;
      const upstream=await forward(fetcher,request,target), headers=responseHeaders(upstream);
      headers.set('X-Robots-Tag','noindex,nofollow');
      return new Response(request.method==='HEAD'?null:upstream.body,{status:upstream.status,headers});
    }
    if(request.method==='POST'||/^\/(?:rest|functions|auth|storage|admin|api|_next|__nextjs|proxy-route)(?:\/|$)/.test(path))return failure(404,'Not found');
    // DNS aliases may still exist after product removal. Do not index or serve
    // a generic homepage/other merchant's landing for an unbound hostname.
    const rows=await domainRows(fetcher,host);
    if(!Array.isArray(rows)||!rows.length)return failure(404,'Domain not configured');
    if(path==='/robots.txt')return new Response(request.method==='HEAD'?null:`User-agent: *\nAllow: /\n\nSitemap: https://${host}/sitemap.xml\n`,{headers:{'content-type':'text/plain; charset=utf-8','cache-control':'public,max-age=60'}});
    if(path==='/sitemap.xml'){
      target.pathname='/functions/v1/public-sitemap';target.search='';target.searchParams.set('domain',host);
      const page=new URLSearchParams(search).get('page');if(page!==null)target.searchParams.set('page',page);
      const upstream=await forward(fetcher,request,target);const headers=responseHeaders(upstream);headers.delete('x-robots-tag');
      return new Response(request.method==='HEAD'?null:upstream.body,{status:upstream.status,headers});
    }
    const match=matched(rows,path);if(!match)return failure(404,'Page not found');
    const {row,tail,squeeze,base}=match;
    if(!row.landing_page_id)return failure(503,'Webinar temporarily unavailable'); // webinar back-end not recovered in Studio
    if(tail&&!row.basic_site)return failure(404,'Page not found');
    if(squeeze&&row.basic_site)return failure(404,'Page not found');
    const l=await json<{slug:string}[]>(fetcher,`/rest/v1/landing_pages?select=slug&id=eq.${encodeURIComponent(row.landing_page_id)}`);
    const slug=l?.[0]?.slug;if(typeof slug!=='string'||!SLUG.test(slug))return failure(404,'Page not found');
    const section=await json<string>(fetcher,'/rest/v1/rpc/landing_url_section',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({p_slug:slug})});
    if(section!=='p'&&section!=='blog')return failure(503,'Page temporarily unavailable');
    target.pathname=`/${section}/${encodeURIComponent(slug)}${squeeze?'-squeeze':''}${tail?'/'+tail:''}`;
    let upstream=await forward(fetcher,request,target);
    // The SSR can redirect a disabled squeeze page back to the exact base
    // landing. Return the merchant hostname/address, not a platform duplicate.
    if(upstream.status>=300&&upstream.status<400&&squeeze){
      const loc=upstream.headers.get('location');if(loc&&new URL(loc,PLATFORM).origin===PLATFORM&&new URL(loc,PLATFORM).pathname===`/${section}/${encodeURIComponent(slug)}`){
        return new Response(null,{status:302,headers:{location:base||'/','X-Robots-Tag':'noindex,nofollow','cache-control':'no-store'}});
      }
    }
    const headers=responseHeaders(upstream);
    if(!upstream.ok||upstream.headers.get('x-funnels-public-html')!=='1'||!upstream.headers.get('content-type')?.includes('text/html')){
      // Do not display a generic app shell as an indexable product.
      headers.set('X-Robots-Tag','noindex,nofollow');
      return new Response(request.method==='HEAD'?null:upstream.body,{status:upstream.ok?503:upstream.status,headers});
    }
    headers.set('cache-control','no-store');
    if(request.method==='HEAD')return new Response(null,{status:upstream.status,headers});
    const html=await upstream.text();
    // Preserve all actual SSR metadata and structured data: the server already
    // computes the owner's canonical URL and honors noindex. The marker opts
    // the visitor application into the same-origin restricted public proxy.
    const hints='<meta name="funnels:public-proxy" content="1">'+(!row.basic_site?`<meta name="funnels:landing-slug" content="${escape(slug+(squeeze?'-squeeze':''))}" data-path="${escape(path)}">`:'');
    return new Response(html.replace(/<\/head>/i,()=>hints+'</head>'),{status:upstream.status,headers});
  }catch{return failure(503,'Page temporarily unavailable');}
}
