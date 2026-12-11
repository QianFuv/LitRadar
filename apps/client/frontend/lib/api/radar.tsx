/** Read previously generated, account-scoped recommendation batches. */

import { $api } from '@/lib/api/client';
import { apiQuery } from '@/lib/api/query';
import type { components } from '@/lib/generated/api-schema';

/** A single database's saved selection and delivery receipt. */
export type RecommendationBatch = components['schemas']['RecommendationBatch'];

/** Fetch saved results without initiating model inference or another delivery. */
export function recommendationBatchesQuery() {
  return apiQuery($api.queryOptions('get', '/api/tracking/recommendations'));
}
