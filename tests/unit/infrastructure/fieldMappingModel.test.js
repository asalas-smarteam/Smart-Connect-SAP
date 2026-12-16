import mongoose from 'mongoose';
import { fieldMappingSchema } from '../../../src/infrastructure/database/models/tenant/FieldMapping.js';

describe('FieldMapping schema — excludeValues', () => {
  const Model = mongoose.models.FieldMappingExcludeTest
    || mongoose.model('FieldMappingExcludeTest', fieldMappingSchema);

  it('declares the optional excludeValues path', () => {
    expect(fieldMappingSchema.path('excludeValues')).toBeDefined();
  });

  it('keeps excludeValues undefined when it is not set', () => {
    const doc = new Model({ sourceField: 'a', targetField: 'b' });

    expect(doc.excludeValues).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(doc.toObject(), 'excludeValues')).toBe(false);
  });

  it('stores the configured values', () => {
    const doc = new Model({ sourceField: 'a', targetField: 'b', excludeValues: ['ROLE_X'] });

    expect(Array.from(doc.excludeValues)).toEqual(['ROLE_X']);
  });
});
