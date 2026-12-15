import { jest } from '@jest/globals';
import {
  DEFAULT_DELIVERY_MAPPINGS,
  DEFAULT_INVOICE_MAPPINGS,
  ensureDefaultDeliveryMappings,
} from '../../../src/application/services/defaultClientConfigMappings.service.js';
import { DefaultClientConfigMappingInitializer } from '../../../src/infrastructure/config/DefaultClientConfigMappingInitializer.js';
import { seedDefaultSapFilters } from '../../../src/infrastructure/database/seeds/defaultSapFilters.seed.js';

function createFieldMapping() {
  return {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({}),
  };
}

const clientConfig = (objectType) => ({
  _id: 'config-1',
  hubspotCredentialId: 'cred-1',
  objectType,
});

describe('default mappings for deliveries', () => {
  it('mirrors the invoice defaults', () => {
    expect(DEFAULT_DELIVERY_MAPPINGS).toEqual(DEFAULT_INVOICE_MAPPINGS);
  });

  it('creates non-editable delivery mappings for a delivery ClientConfig', async () => {
    const FieldMapping = createFieldMapping();

    await ensureDefaultDeliveryMappings({ FieldMapping, clientConfig: clientConfig('delivery') });

    expect(FieldMapping.create).toHaveBeenCalledTimes(DEFAULT_DELIVERY_MAPPINGS.length);
    expect(FieldMapping.create).toHaveBeenCalledWith(
      expect.objectContaining({
        objectType: 'delivery',
        sourceField: 'DocEntry',
        editable: false,
        clientConfigId: 'config-1',
      })
    );
  });

  it('does nothing for other object types', async () => {
    const FieldMapping = createFieldMapping();

    await ensureDefaultDeliveryMappings({ FieldMapping, clientConfig: clientConfig('invoice') });

    expect(FieldMapping.create).not.toHaveBeenCalled();
  });

  it('is part of the initializer without touching the invoice defaults', async () => {
    const FieldMapping = createFieldMapping();

    await new DefaultClientConfigMappingInitializer().ensureAll({
      FieldMapping,
      clientConfig: clientConfig('delivery'),
    });
    expect(FieldMapping.create.mock.calls.every(([doc]) => doc.objectType === 'delivery')).toBe(true);
    expect(FieldMapping.create).toHaveBeenCalled();
  });
});

describe('default SAP filters for deliveries', () => {
  it('seeds the same date/time filters as invoices when delivery is missing', async () => {
    const insertMany = jest.fn().mockResolvedValue([]);
    const connection = {
      models: {
        DefaultSapFilter: {
          find: () => ({ lean: async () => [{ objectType: 'invoice' }] }),
          insertMany,
        },
      },
    };

    await seedDefaultSapFilters(connection);

    const inserted = insertMany.mock.calls[0][0];
    const delivery = inserted.filter((filter) => filter.objectType === 'delivery');
    expect(delivery.map((filter) => [filter.property, filter.dynamicType])).toEqual([
      ['UpdateDate', 'date'],
      ['UpdateTime', 'time'],
    ]);
    expect(delivery.every((filter) => filter.operator === 'ge' && filter.isDynamic)).toBe(true);
  });
});
