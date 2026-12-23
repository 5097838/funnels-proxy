import {test} from 'node:test';
import assert from 'node:assert/strict';
import {proxyPublicDomain} from './public-proxy.ts';
const host='energyboom.by',landing='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',second='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const html='<html><head><title>Catalog</title><link rel="canonical" href="https://energyboom.by/"><script type="application/ld+json">{"@type":"CollectionPage"}</script></head><body><h1>Catalog</h1></body></html>';
const create=(pathname,{method='GET',query='',headers={},body}={})=>{
 const url=new URL('https://'+host+'/proxy-route');url.searchParams.set('pathname',pathname);url.searchParams.set('search',query);
 return new Request(url,{method,headers:{host,...headers},body});
};
function fixture(opts={}){
 const calls=[];
 const fetcher=(async(url,init)=>{
  calls.push({url:url.href,origin:url.origin,path:url.pathname,query:url.search,method:init.method,headers:new Headers(init.headers),body:init.body});
  assert.equal(url.origin,'https://funnels.by');
  if(url.pathname==='/rest/v1/rpc/resolve_custom_domain')return Response.json(opts.rows??[{landing_page_id:landing,path_prefix:'',basic_site:false}]);
  if(url.pathname==='/rest/v1/landing_pages'){
   if(url.searchParams.get('select')==='slug')return Response.json([{slug:url.searchParams.get('id')==='eq.'+second?'nested-catalog':'catalog-name'}]);
   return Response.json([{name:'product'}]);
  }
  if(url.pathname==='/rest/v1/rpc/landing_url_section')return Response.json('p');
  if(url.pathname==='/functions/v1/public-sitemap')return new Response('<urlset><url><loc>https://energyboom.by/</loc></url></urlset>',{headers:{'content-type':'application/xml','x-robots-tag':'noindex,nofollow'}});
  if(url.pathname==='/functions/v1/create-catalog-order')return Response.json({success:true});
  if(url.pathname==='/rest/v1/page_analytics')return new Response(null,{status:204});
  if(url.pathname==='/assets/main-aabbccdd.js')return new Response('asset',{headers:{'content-type':'text/javascript','cache-control':'public,max-age=31536000,immutable'}});
  if(url.pathname.startsWith('/p/'))return new Response(html,{status:opts.pageStatus??200,headers:{'content-type':'text/html','x-funnels-public-html':opts.noSSR?'0':'1',...(opts.noIndex?{'x-robots-tag':'noindex,follow'}:{})}});
  throw Error('unexpected '+url.href);
 });
 return {calls,run:(request)=>proxyPublicDomain(request,fetcher)};
}
test('mapped root uses current public resolver and SSR with exact canonical, not old Supabase',async()=>{
 const f=fixture(),r=await f.run(create('/'));assert.equal(r.status,200);const body=await r.text();assert.ok(body.includes('funnels:public-proxy'));assert.ok(body.includes('funnels:landing-slug'));assert.ok(body.includes('https://energyboom.by/'));assert.ok(body.includes('CollectionPage'));assert.ok(body.includes('<h1>Catalog</h1>'));
 assert.equal(f.calls[0].path,'/rest/v1/rpc/resolve_custom_domain');assert.ok(f.calls.some(c=>c.path==='/p/catalog-name'));
});
test('longest path, squeeze, nested BasicSite; inaccessible and unknown routes are never generic home',async()=>{
 const rows=[{landing_page_id:landing,path_prefix:'',basic_site:false},{landing_page_id:second,path_prefix:'/shop',basic_site:true}];
 let f=fixture({rows});let r=await f.run(create('/shop/info',{query:'?utm=x'}));assert.equal(r.status,200);let out=await r.text();assert.ok(!out.includes('funnels:landing-slug'));assert.ok(f.calls.some(c=>c.path==='/p/nested-catalog/info'&&c.query==='?utm=x'));
 f=fixture({rows:[]});r=await f.run(create('/'));assert.equal(r.status,404);assert.equal(r.headers.get('x-robots-tag'),'noindex,nofollow');assert.equal(f.calls.length,1);
 f=fixture();r=await f.run(create('/squeeze'));assert.equal(r.status,200);assert.ok(f.calls.some(c=>c.path==='/p/catalog-name-squeeze'));
 r=await f.run(create('/missing'));assert.equal(r.status,404);
 f=fixture({noSSR:true});r=await f.run(create('/'));assert.equal(r.status,503);assert.equal(r.headers.get('x-robots-tag'),'noindex,nofollow');
 f=fixture({noIndex:true});r=await f.run(create('/'));assert.equal(r.headers.get('x-robots-tag'),'noindex,follow');
});
test('public APIs forward only permitted reads/order calls, strip all authentication and cookies',async()=>{
 const f=fixture();let r=await f.run(create('/functions/v1/create-catalog-order',{method:'POST',headers:{origin:'https://'+host,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer private',cookie:'private=secret',apikey:'secret'},body:'{"items":[]}'}));
 assert.equal(r.status,200);const forwarded=f.calls[0];assert.equal(forwarded.path,'/functions/v1/create-catalog-order');assert.equal(forwarded.headers.get('authorization'),null);assert.equal(forwarded.headers.get('cookie'),null);assert.equal(forwarded.headers.get('apikey'),null);assert.equal(new TextDecoder().decode(forwarded.body),'{"items":[]}');
 for(const path of ['/functions/v1/manage-vercel-domain','/auth/v1/user','/rest/v1/profiles','/rest/v1/orders','/functions/v1/funnels-ai','/admin','//evil.test','/rest/v1/rpc/internal_admin']){const before=f.calls.length;r=await f.run(create(path,{method:path==='/admin'?'GET':'POST',headers:{'content-type':'application/json'},body:path==='/admin'?undefined:'{}'}));assert.ok(r.status>=400);assert.equal(f.calls.length,before,path);}
 const before=f.calls.length;r=await f.run(create('/functions/v1/create-catalog-order',{method:'POST',headers:{origin:'https://evil.test','content-type':'application/json'},body:'{}'}));assert.equal(r.status,403);assert.equal(f.calls.length,before);
});
test('custom host sitemap, assets and robots retain public behavior',async()=>{
 const f=fixture();let r=await f.run(create('/sitemap.xml',{query:'?page=2'}));assert.equal(r.status,200);assert.ok((await r.text()).includes('energyboom.by'));assert.ok(f.calls.some(c=>c.path==='/functions/v1/public-sitemap'&&c.query.includes('page=2')&&c.query.includes('energyboom.by')));
 r=await f.run(create('/robots.txt'));assert.equal(r.status,200);assert.ok((await r.text()).includes('https://energyboom.by/sitemap.xml'));
 r=await f.run(create('/assets/main-aabbccdd.js'));assert.equal(r.status,200);assert.ok(r.headers.get('cache-control')?.includes('immutable'));
});

test('external domain bounded analytics uses only the approved public path',async()=>{
 const f=fixture();let r=await f.run(create('/rest/v1/page_analytics',{method:'POST',headers:{origin:'https://'+host,'content-type':'application/json',authorization:'Bearer private'},body:'{}'}));
 assert.equal(r.status,204);assert.equal(f.calls[0].path,'/rest/v1/page_analytics');assert.equal(f.calls[0].headers.get('authorization'),null);
 const before=f.calls.length;r=await f.run(create('/rest/v1/page_analytics',{method:'GET'}));assert.ok(r.status>=400);assert.equal(f.calls.length,before);
});
