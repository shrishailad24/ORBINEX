import { handleSingleWindowGeeRequest } from '@/lib/gee/route-helper';

export const maxDuration = 60;

export async function POST(request: Request) {
  return handleSingleWindowGeeRequest(request, 'composite');
}
