import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';

const readConfig = (value) => new S4SalesDocumentConfigRepository().getSalesDocumentConfig({
  tenantModels: { Configuration: { findOne: () => ({ lean: async () => ({ value }) }) } },
});

describe.each(['priceUnit', 'quantityUnit'])('s4SalesDocument.%s', (option) => {
  it.each([
    ['absent', {}],
    ['disabled', { [option]: { enabled: false } }],
    ['not a boolean true', { [option]: { enabled: 'true' } }],
    ['not an object', { [option]: true }],
  ])('is left out of the config when it is %s', async (_label, extra) => {
    expect(await readConfig({ quotationType: 'ZQ01', ...extra })).not.toHaveProperty(option);
  });

  it('is kept as { enabled: true } when switched on with a literal true', async () => {
    expect((await readConfig({ [option]: { enabled: true, extra: 1 } }))[option]).toEqual({ enabled: true });
  });

  it('is independent of the other unit option', async () => {
    const other = option === 'priceUnit' ? 'quantityUnit' : 'priceUnit';
    const config = await readConfig({ [option]: { enabled: true } });

    expect(config).not.toHaveProperty(other);
  });
});
