import {memoryRequest} from '@/server/tomorrow/memoryHttp';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(r,{params}){return memoryRequest(r,'GET',(await params).id);}
export async function PATCH(r,{params}){return memoryRequest(r,'PATCH',(await params).id);}
export async function DELETE(r,{params}){return memoryRequest(r,'DELETE',(await params).id);}
