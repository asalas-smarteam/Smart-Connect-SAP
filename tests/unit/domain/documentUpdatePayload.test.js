import {
  buildDealUpdateProperties,
  UPDATE_REASONS,
} from '../../../src/domain/document-stage/document-update.service.js';

const move = { move: true, stageId: 's2', reason: 'stage_resolved', source: 'documentStageSync' };
const noMove = (reason, source = 'documentStageSync') => ({ move: false, stageId: null, reason, source });

const config = {
  documents: {
    invoice: { isRequired: true, stages: { p1: 's2' }, numberProperty: 'invoice_number' },
    delivery: { isRequired: true, stages: { p1: 's2' }, numberProperty: null },
    creditNote: { isRequired: true, stages: { p1: 's9' }, numberProperty: 'credit_note_number' },
    purchaseRequest: { isRequired: false, stages: {}, numberProperty: 'pr_number' },
  },
};

describe('buildDealUpdateProperties', () => {
  it('freezes the reason codes', () => {
    expect(Object.isFrozen(UPDATE_REASONS)).toBe(true);
    expect(UPDATE_REASONS).toEqual({
      UPDATE_REQUIRED: 'update_required',
      NOTHING_TO_UPDATE: 'nothing_to_update',
    });
  });

  it('writes stage and number together', () => {
    const result = buildDealUpdateProperties({
      documentType: 'invoice', sapDocNum: 1234, stageDecision: move, config,
    });
    expect(result).toEqual({
      properties: { dealstage: 's2', invoice_number: '1234' },
      wrote: { stage: true, number: true },
      reason: 'update_required',
    });
  });

  it.each([
    'already_in_target_stage',
    'would_move_backwards',
    'current_stage_unknown_order',
    'pipeline_not_configured',
  ])('writes only the number when the stage did not move (%s)', (reason) => {
    const result = buildDealUpdateProperties({
      documentType: 'invoice', sapDocNum: '77', stageDecision: noMove(reason), config,
    });
    expect(result.properties).toEqual({ invoice_number: '77' });
    expect(result.wrote).toEqual({ stage: false, number: true });
    expect(result.reason).toBe('update_required');
  });

  it('writes only the stage when numberProperty is not configured', () => {
    const result = buildDealUpdateProperties({
      documentType: 'delivery', sapDocNum: 5, stageDecision: move, config,
    });
    expect(result.properties).toEqual({ dealstage: 's2' });
    expect(result.wrote).toEqual({ stage: true, number: false });
  });

  it('writes nothing for a disabled document', () => {
    const result = buildDealUpdateProperties({
      documentType: 'purchaseRequest', sapDocNum: 5, stageDecision: noMove('document_disabled'), config,
    });
    expect(result).toEqual({
      properties: {},
      wrote: { stage: false, number: false },
      reason: 'nothing_to_update',
    });
  });

  it('writes nothing for an unconfigured document', () => {
    const result = buildDealUpdateProperties({
      documentType: 'creditNote', sapDocNum: 5, stageDecision: noMove('document_not_configured', null),
      config: { documents: { invoice: config.documents.invoice } },
    });
    expect(result.properties).toEqual({});
    expect(result.reason).toBe('nothing_to_update');
  });

  it('does not write the number in legacy mode but keeps the legacy stage', () => {
    const legacyMove = { move: true, stageId: 'L1', reason: 'legacy_stage_resolved', source: 'legacy' };
    const result = buildDealUpdateProperties({
      documentType: 'invoice', sapDocNum: 5, stageDecision: legacyMove, config,
    });
    expect(result.properties).toEqual({ dealstage: 'L1' });
    expect(result.wrote).toEqual({ stage: true, number: false });

    const legacyOff = buildDealUpdateProperties({
      documentType: 'invoice', sapDocNum: 5, stageDecision: noMove('legacy_disabled', 'legacy'), config,
    });
    expect(legacyOff.properties).toEqual({});
  });

  it.each([null, undefined, '', '   ', 'abc', 0, '0', NaN, Infinity, {}])(
    'does not write the number for invalid DocNum %p',
    (sapDocNum) => {
      const result = buildDealUpdateProperties({
        documentType: 'invoice', sapDocNum, stageDecision: noMove('already_in_target_stage'), config,
      });
      expect(result.properties).toEqual({});
      expect(result.wrote.number).toBe(false);
      expect(result.reason).toBe('nothing_to_update');
    }
  );

  it('trims string DocNums and stringifies numbers', () => {
    const fromString = buildDealUpdateProperties({
      documentType: 'invoice', sapDocNum: ' 42 ', stageDecision: noMove('already_in_target_stage'), config,
    });
    expect(fromString.properties.invoice_number).toBe('42');
    const fromNumber = buildDealUpdateProperties({
      documentType: 'invoice', sapDocNum: 42, stageDecision: noMove('already_in_target_stage'), config,
    });
    expect(fromNumber.properties.invoice_number).toBe('42');
  });

  it('writes the credit note number to its own property', () => {
    const result = buildDealUpdateProperties({
      documentType: 'creditNote', sapDocNum: 900, stageDecision: { ...move, stageId: 's9' }, config,
    });
    expect(result.properties).toEqual({ dealstage: 's9', credit_note_number: '900' });
  });

  it('handles a missing config or stage decision without throwing', () => {
    expect(buildDealUpdateProperties({ documentType: 'invoice', sapDocNum: 1 })).toEqual({
      properties: {},
      wrote: { stage: false, number: false },
      reason: 'nothing_to_update',
    });
    expect(buildDealUpdateProperties().properties).toEqual({});
  });

  it('does not mutate its inputs', () => {
    const cfg = JSON.parse(JSON.stringify(config));
    const decision = { ...move };
    buildDealUpdateProperties({ documentType: 'invoice', sapDocNum: 1, stageDecision: decision, config: cfg });
    expect(cfg).toEqual(config);
    expect(decision).toEqual(move);
  });
});
