import { jest } from '@jest/globals';

const mockHubspotGet = jest.fn();

jest.unstable_mockModule('../../../src/infrastructure/hubspot/hubspotClient.js', () => ({
  hubspotGet: mockHubspotGet,
}));

const { getDealPipelineAndStage, getPipelineStageOrder } = await import(
  '../../../src/infrastructure/hubspot/dealStageInfo.client.js'
);

describe('dealStageInfo.client', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reads the pipeline and stage of a deal', async () => {
    mockHubspotGet.mockResolvedValue({ properties: { pipeline: 'p1', dealstage: 's2' } });

    const result = await getDealPipelineAndStage('tok', '123');

    expect(mockHubspotGet).toHaveBeenCalledWith('tok', '/crm/v3/objects/deals/123', {
      properties: 'pipeline,dealstage',
    });
    expect(result).toEqual({ pipelineId: 'p1', stageId: 's2' });
  });

  it('returns nulls when the deal has no pipeline data', async () => {
    mockHubspotGet.mockResolvedValue({});
    expect(await getDealPipelineAndStage('tok', '1')).toEqual({ pipelineId: null, stageId: null });
  });

  it('maps stage ids to display order', async () => {
    // A single pipeline response carries its stages under `stages` (not `results`).
    mockHubspotGet.mockResolvedValue({
      id: 'p1',
      stages: [
        { id: 'a', displayOrder: 0 },
        { id: 'b', displayOrder: 1 },
        { id: 'c' },
      ],
    });

    const order = await getPipelineStageOrder('tok', 'p1');

    expect(mockHubspotGet).toHaveBeenCalledWith('tok', '/crm/v3/pipelines/deals/p1');
    expect(order).toEqual({ a: 0, b: 1 });
  });

  it('caches per pipeline so a run makes one call per pipeline', async () => {
    mockHubspotGet.mockResolvedValue({ stages: [{ id: 'a', displayOrder: 0 }] });
    const cache = new Map();

    const first = await getPipelineStageOrder('tok', 'p1', cache);
    const second = await getPipelineStageOrder('tok', 'p1', cache);
    await getPipelineStageOrder('tok', 'p2', cache);

    expect(second).toBe(first);
    expect(mockHubspotGet).toHaveBeenCalledTimes(2);
  });

  it('returns an empty map for an empty pipeline response', async () => {
    mockHubspotGet.mockResolvedValue({});
    expect(await getPipelineStageOrder('tok', 'p1')).toEqual({});
  });
});
