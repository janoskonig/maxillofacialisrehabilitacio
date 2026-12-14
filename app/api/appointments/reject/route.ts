import { apiHandler } from '@/lib/api/route-handler';
import { previewEmailOffer, submitEmailOffer } from '@/lib/appointment-offer-email';

export const dynamic = 'force-dynamic';

export const GET = apiHandler((req) => previewEmailOffer(req, 'reject'));
export const POST = apiHandler((req) => submitEmailOffer(req, 'reject'));
