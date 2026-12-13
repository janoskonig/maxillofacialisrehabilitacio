import { neakHandler } from '@/lib/neak-request';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = neakHandler();
export const POST = GET;
