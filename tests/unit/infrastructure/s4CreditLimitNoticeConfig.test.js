import { jest } from '@jest/globals';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

async function readConfig(value) {
  const Configuration = {
    findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ value }) }),
  };

  return new S4SalesDocumentConfigRepository().getSalesDocumentConfig({ tenantModels: { Configuration } });
}

describe('s4SalesDocument.creditLimitNotice normalization', () => {
  it('is absent by default', async () => {
    const config = await readConfig({ quotationType: 'AGN' });

    expect(config).not.toHaveProperty('creditLimitNotice');
  });

  it('turns on only with a literal true and trims the segment', async () => {
    const config = await readConfig({ creditLimitNotice: { enabled: true, creditSegment: '  SEG1 ' } });

    expect(config.creditLimitNotice).toEqual({ enabled: true, creditSegment: 'SEG1' });
  });

  it.each(['true', 1, 'yes', null, undefined, {}])('stays off for enabled=%j', async (enabled) => {
    const config = await readConfig({ creditLimitNotice: { enabled, creditSegment: 'SEG1' } });

    expect(config).not.toHaveProperty('creditLimitNotice');
  });

  it('keeps the option on with a null segment when none is configured', async () => {
    const config = await readConfig({ creditLimitNotice: { enabled: true } });

    expect(config.creditLimitNotice).toEqual({ enabled: true, creditSegment: null });
  });

  it('ignores a segment that is not a string', async () => {
    const config = await readConfig({ creditLimitNotice: { enabled: true, creditSegment: 123 } });

    expect(config.creditLimitNotice).toEqual({ enabled: true, creditSegment: null });
  });

  it('ignores a malformed block', async () => {
    const config = await readConfig({ creditLimitNotice: 'on' });

    expect(config).not.toHaveProperty('creditLimitNotice');
  });
});
