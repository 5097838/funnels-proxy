import {proxyPublicDomain} from '../../lib/public-proxy';
export const dynamic='force-dynamic';
export const revalidate=0;
export async function GET(request:Request){return proxyPublicDomain(request);}
export async function HEAD(request:Request){return proxyPublicDomain(request);}
export async function POST(request:Request){return proxyPublicDomain(request);}
