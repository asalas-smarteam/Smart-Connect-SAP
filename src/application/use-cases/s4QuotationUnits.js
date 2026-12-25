import { collectS4Materials } from '#domain/orders/s4-sales-document-builder.service.js';

export function resolveS4UnitOptions(salesDocumentConfig) {
  return {
    priceUnit: salesDocumentConfig?.priceUnit?.enabled === true,
    quantityUnit: salesDocumentConfig?.quantityUnit?.enabled === true,
  };
}

function reportWarnings({ warnings, logger, auditTrail }) {
  if (warnings.length === 0) {
    return;
  }

  for (const warning of warnings) {
    logger?.warn?.({ msg: 'S/4 quotation unit not resolved: the line is sent without it', ...warning });
  }

  // response_SAP is serialized into sapAudit.responseSap, so the warning stays with the event.
  if (auditTrail?.response_SAP) {
    auditTrail.response_SAP.warnings = warnings;
  }
}

// Resolves, once per deal, the unit of every material for the opt-in unit options
// (s4SalesDocument.priceUnit / quantityUnit). Both off: returns null WITHOUT touching SAP, so the
// call count and the payload stay exactly as before. On: returns the context the item builder
// reads; a lookup that fails or finds nothing only produces warnings (log + audit) and the affected
// lines are sent without units, never an invented one.
export async function resolveS4QuotationUnitContext({
  resolver,
  salesDocumentConfig,
  tenantModels,
  customer,
  salesOrganization,
  distributionChannel,
  dealCurrency,
  lineItems,
  productMappings,
  logger,
  auditTrail,
}) {
  const unitOptions = resolveS4UnitOptions(salesDocumentConfig);

  if (!unitOptions.priceUnit && !unitOptions.quantityUnit) {
    return null;
  }

  let unitsByMaterial = {};
  let warnings = [];

  try {
    if (typeof resolver?.resolveUnits !== 'function') {
      throw new Error('this strategy has no quotation unit resolver');
    }

    const result = await resolver.resolveUnits({
      tenantModels,
      customer,
      salesOrganization,
      distributionChannel,
      dealCurrency,
      conditionType: salesDocumentConfig?.priceConditionType ?? null,
      materials: collectS4Materials({ lineItems, productMappings, logger }),
    });

    unitsByMaterial = result?.unitsByMaterial ?? {};
    warnings = Array.isArray(result?.warnings) ? result.warnings : [];
  } catch (error) {
    warnings = [{ code: 'unit_lookup_failed', message: `Could not look up the quotation units: ${error?.message ?? error}` }];
  }

  reportWarnings({ warnings, logger, auditTrail });

  return { unitOptions, unitsByMaterial };
}

export default resolveS4QuotationUnitContext;
