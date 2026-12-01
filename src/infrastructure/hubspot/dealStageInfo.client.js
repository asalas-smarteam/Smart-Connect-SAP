import { hubspotGet } from './hubspotClient.js';

/** Reads the pipeline and current dealstage of a HubSpot deal. */
export async function getDealPipelineAndStage(token, dealId) {
  const response = await hubspotGet(token, `/crm/v3/objects/deals/${dealId}`, {
    properties: 'pipeline,dealstage',
  });

  return {
    pipelineId: response?.properties?.pipeline ?? null,
    stageId: response?.properties?.dealstage ?? null,
  };
}

/**
 * Returns `{ [stageId]: displayOrder }` for a deal pipeline. Results are cached
 * in the given Map so one run makes a single request per pipeline.
 */
export async function getPipelineStageOrder(token, pipelineId, cache = new Map()) {
  if (cache.has(pipelineId)) return cache.get(pipelineId);

  const response = await hubspotGet(token, `/crm/v3/pipelines/deals/${pipelineId}`);

  const order = {};
  // GET /crm/v3/pipelines/deals/{id} returns one pipeline with its `stages`;
  // `results` only exists on the list endpoint.
  for (const stage of response?.stages ?? []) {
    if (stage?.id !== undefined && Number.isFinite(stage?.displayOrder)) {
      order[stage.id] = stage.displayOrder;
    }
  }

  cache.set(pipelineId, order);
  return order;
}

export default { getDealPipelineAndStage, getPipelineStageOrder };
