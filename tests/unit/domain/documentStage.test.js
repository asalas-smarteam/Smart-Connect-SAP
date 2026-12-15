import {
  resolveTargetStage,
  STAGE_REASONS,
} from '../../../src/domain/document-stage/document-stage.service.js';

const order = { s1: 1, s2: 2, s3: 3 };
const config = (documents) => ({ documents });
const invoiceCfg = { isRequired: true, stages: { p1: 's2' } };

describe('resolveTargetStage (documentStageSync config)', () => {
  it('resolves the stage configured for the pipeline', () => {
    expect(
      resolveTargetStage({
        documentType: 'invoice',
        pipelineId: 'p1',
        currentStageId: 's1',
        config: config({ invoice: invoiceCfg }),
        stageOrder: order,
      })
    ).toEqual({ move: true, stageId: 's2', reason: STAGE_REASONS.STAGE_RESOLVED, source: 'documentStageSync' });
  });

  it('does not move when the document is disabled', () => {
    const result = resolveTargetStage({
      documentType: 'invoice',
      pipelineId: 'p1',
      currentStageId: 's1',
      config: config({ invoice: { isRequired: false, stages: { p1: 's2' } } }),
      stageOrder: order,
    });
    expect(result).toMatchObject({ move: false, stageId: null, reason: 'document_disabled' });
  });

  it('does not move when the pipeline has no stage', () => {
    const result = resolveTargetStage({
      documentType: 'invoice',
      pipelineId: 'other',
      currentStageId: 's1',
      config: config({ invoice: invoiceCfg }),
      stageOrder: order,
    });
    expect(result).toMatchObject({ move: false, reason: 'pipeline_not_configured' });
  });

  it('does not move when already in the target stage', () => {
    const result = resolveTargetStage({
      documentType: 'invoice',
      pipelineId: 'p1',
      currentStageId: 's2',
      config: config({ invoice: invoiceCfg }),
      stageOrder: order,
    });
    expect(result).toMatchObject({ move: false, reason: 'already_in_target_stage' });
  });

  it('never moves backwards', () => {
    const result = resolveTargetStage({
      documentType: 'invoice',
      pipelineId: 'p1',
      currentStageId: 's3',
      config: config({ invoice: invoiceCfg }),
      stageOrder: order,
    });
    expect(result).toMatchObject({ move: false, reason: 'would_move_backwards' });
  });

  it('does not move when the order of either stage is unknown', () => {
    const base = { documentType: 'invoice', pipelineId: 'p1', config: config({ invoice: invoiceCfg }) };
    expect(
      resolveTargetStage({ ...base, currentStageId: 'zz', stageOrder: order })
    ).toMatchObject({ move: false, reason: 'current_stage_unknown_order' });
    expect(
      resolveTargetStage({ ...base, currentStageId: 's1', stageOrder: { s1: 1 } })
    ).toMatchObject({ move: false, reason: 'current_stage_unknown_order' });
    expect(
      resolveTargetStage({ ...base, currentStageId: 's1' })
    ).toMatchObject({ move: false, reason: 'current_stage_unknown_order' });
  });

  it('lets credit notes move backwards', () => {
    const result = resolveTargetStage({
      documentType: 'creditNote',
      pipelineId: 'p1',
      currentStageId: 's3',
      config: config({ creditNote: { isRequired: 'true', stages: { p1: 's1' } } }),
      stageOrder: order,
    });
    expect(result).toEqual({ move: true, stageId: 's1', reason: 'stage_resolved', source: 'documentStageSync' });
  });

  it('credit notes still respect disabled and already-in-stage', () => {
    const disabled = resolveTargetStage({
      documentType: 'creditNote',
      pipelineId: 'p1',
      currentStageId: 's3',
      config: config({ creditNote: { isRequired: false, stages: { p1: 's1' } } }),
    });
    expect(disabled.reason).toBe('document_disabled');
    const same = resolveTargetStage({
      documentType: 'creditNote',
      pipelineId: 'p1',
      currentStageId: 's1',
      config: config({ creditNote: { isRequired: true, stages: { p1: 's1' } } }),
    });
    expect(same.reason).toBe('already_in_target_stage');
  });

  it('reports document_not_configured for an unconfigured document when other documents are configured', () => {
    const result = resolveTargetStage({
      documentType: 'delivery',
      pipelineId: 'p1',
      currentStageId: 's1',
      config: config({ invoice: invoiceCfg }),
      stageOrder: order,
    });
    expect(result).toMatchObject({ move: false, reason: 'document_not_configured', source: null });
  });

  it('does not use the legacy config once the tenant has a documentStageSync config', () => {
    const result = resolveTargetStage({
      documentType: 'invoice',
      pipelineId: 'p1',
      currentStageId: 's1',
      config: config({ delivery: invoiceCfg }),
      legacyConfig: { isRequired: true, dealstage: 'legacy' },
      stageOrder: order,
    });
    expect(result.reason).toBe('document_not_configured');
  });
});

describe('resolveTargetStage legacy fallback (regression for tenants with only updateDealStage)', () => {
  const legacyConfig = { isRequired: true, dealstage: 'legacyStage' };

  it.each([null, undefined, {}, { documents: {} }])('moves the invoice to the legacy stage when config is %j', (cfg) => {
    expect(
      resolveTargetStage({
        documentType: 'invoice',
        pipelineId: 'anyPipeline',
        currentStageId: 'whatever',
        config: cfg,
        legacyConfig,
      })
    ).toEqual({ move: true, stageId: 'legacyStage', reason: 'legacy_stage_resolved', source: 'legacy' });
  });

  it('ignores pipeline and order (may even move backwards) exactly like the old handler', () => {
    const result = resolveTargetStage({
      documentType: 'invoice',
      pipelineId: undefined,
      currentStageId: 'legacyStage',
      config: null,
      legacyConfig,
      stageOrder: { legacyStage: 1, x: 9 },
    });
    expect(result).toMatchObject({ move: true, stageId: 'legacyStage', source: 'legacy' });
  });

  it('reports legacy_disabled when not required or without dealstage', () => {
    for (const legacy of [
      { isRequired: false, dealstage: 'x' },
      { isRequired: true, dealstage: null },
      undefined,
    ]) {
      expect(
        resolveTargetStage({ documentType: 'invoice', config: null, legacyConfig: legacy })
      ).toMatchObject({ move: false, stageId: null, reason: 'legacy_disabled', source: 'legacy' });
    }
  });

  it.each(['purchaseRequest', 'delivery', 'creditNote'])('does not apply the legacy config to %s', (documentType) => {
    const result = resolveTargetStage({ documentType, pipelineId: 'p', config: null, legacyConfig });
    expect(result).toMatchObject({ move: false, reason: 'document_not_configured', source: null });
  });
});

describe('STAGE_REASONS', () => {
  it('is frozen and lists every stable code', () => {
    expect(Object.isFrozen(STAGE_REASONS)).toBe(true);
    expect(Object.values(STAGE_REASONS).sort()).toEqual(
      [
        'stage_resolved',
        'document_not_configured',
        'document_disabled',
        'pipeline_not_configured',
        'already_in_target_stage',
        'would_move_backwards',
        'current_stage_unknown_order',
        'legacy_stage_resolved',
        'legacy_disabled',
      ].sort()
    );
  });
});
