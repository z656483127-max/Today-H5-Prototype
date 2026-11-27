import {memoryRequest} from '@/server/tomorrow/memoryHttp';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const GET=r=>memoryRequest(r,'GET');
export const POST=r=>memoryRequest(r,'POST');
