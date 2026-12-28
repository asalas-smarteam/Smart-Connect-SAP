import { resolveS4PriceForMaterial } from '#domain/prices/s4-price-resolution.service.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

function describeError(error) {
  return toNonEmptyString(error?.message) ?? String(error);
}

// Finds the unit a quotation line must be priced and quantified in: the ConditionQuantityUnit of
// the ZPR0 condition record SAP would use for the automatic price. It does NOT select records on
// its own: it reads them with S4PriceListClient and picks one with resolveS4PriceForMaterial, the
// same code the price sync uses (customer price list, then the area default list, then the product
// default), so the unit always belongs to the record the price came from. A record whose currency
// differs from the deal currency still gives its unit.
//
// It never throws and never invents a unit: anything that goes wrong becomes a warning and the
// material simply has no entry, so the quotation is sent as it was before the unit options existed.
export class S4QuotationUnitResolver {
  constructor({ priceListClient, priceListConfigRepository, now = () => new Date() }) {
    if (!priceListClient) {
      throw new Error('priceListClient is required for S4QuotationUnitResolver');
    }
    if (!priceListConfigRepository) {
      throw new Error('priceListConfigRepository is required for S4QuotationUnitResolver');
    }

    this.priceListClient = priceListClient;
    this.priceListConfigRepository = priceListConfigRepository;
    this.now = now;
  }

  async resolveUnits({
    tenantModels,
    customer,
    salesOrganization,
    distributionChannel,
    dealCurrency = null,
    conditionType = null,
    materials = [],
  }) {
    const unitsByMaterial = {};
    const warnings = [];
    const uniqueMaterials = [...new Set((Array.isArray(materials) ? materials : []).filter(Boolean))];

    if (uniqueMaterials.length === 0) {
      return { unitsByMaterial, warnings };
    }

    let context;
    try {
      context = await this.readContext({ tenantModels, customer, salesOrganization, distributionChannel });
    } catch (error) {
      warnings.push({
        code: 'unit_lookup_failed',
        message: `Could not read the price list data needed to find the unit: ${describeError(error)}`,
      });
      return { unitsByMaterial, warnings };
    }

    const date = this.now();

    for (const material of uniqueMaterials) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const { resolved } = await this.lookupPrice({
          context, material, customer, dealCurrency, conditionType, date,
        });
        const unit = toNonEmptyString(resolved?.conditionQuantityUnit);

        if (unit) {
          unitsByMaterial[material] = unit;
        } else {
          warnings.push({
            code: 'unit_not_found',
            material,
            message: resolved
              ? `The price condition record selected for material ${material} has no unit`
              : `No applicable price condition record found for material ${material}: no unit to send`,
          });
        }
      } catch (error) {
        warnings.push({
          code: 'unit_lookup_failed',
          material,
          message: `Could not read the price condition of material ${material}: ${describeError(error)}`,
        });
      }
    }

    return { unitsByMaterial, warnings };
  }

  // SAP list price of each material, for the price floor notice. Same record selection as the unit
  // lookup (lookupPrice), read-only, and it never throws: a failed read becomes a warning and the
  // material simply has no entry. `price` is the price of ONE unit (rate / ConditionQuantity);
  // `conditionQuantity` is the quantity the record prices per, so a caller that sent a rate without
  // its own quantity can turn it into a unit price the same way. The currency is returned as it is:
  // comparing or converting it is the caller's decision (this method never converts).
  async resolveListPrices({
    tenantModels,
    customer,
    salesOrganization,
    distributionChannel,
    dealCurrency = null,
    conditionType = null,
    materials = [],
  }) {
    const listPricesByMaterial = {};
    const warnings = [];
    const uniqueMaterials = [...new Set((Array.isArray(materials) ? materials : []).filter(Boolean))];

    if (uniqueMaterials.length === 0) {
      return { listPricesByMaterial, warnings };
    }

    let context;
    try {
      context = await this.readContext({ tenantModels, customer, salesOrganization, distributionChannel });
    } catch (error) {
      warnings.push({
        code: 'list_price_lookup_failed',
        message: `Could not read the price list data needed to find the list price: ${describeError(error)}`,
      });
      return { listPricesByMaterial, warnings };
    }

    const date = this.now();
    // The price sync options (`s4PriceList`) that change which price the line was sent with. Off,
    // the entries and the result keep exactly the shape they had before the options existed.
    const quantityScales = context.config.quantityScales?.enabled === true;
    const currencyConversion = context.config.currencyConversion?.enabled === true
      ? context.config.currencyConversion
      : null;

    for (const material of uniqueMaterials) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const { resolved, candidates } = await this.lookupPrice({
          context, material, customer, dealCurrency, conditionType, date,
        });

        if (resolved) {
          const record = (Array.isArray(candidates) ? candidates : [])
            .find((candidate) => resolved.conditionRecord && candidate?.conditionRecord === resolved.conditionRecord);

          listPricesByMaterial[material] = {
            price: resolved.price,
            currency: resolved.currency,
            conditionQuantity: record?.conditionQuantity ?? null,
            conditionQuantityUnit: resolved.conditionQuantityUnit,
            source: resolved.source,
          };

          if (quantityScales) {
            // eslint-disable-next-line no-await-in-loop
            Object.assign(listPricesByMaterial[material], await this.readScale({
              conditionRecord: resolved.conditionRecord, material, warnings,
            }));
          }
        }
      } catch (error) {
        warnings.push({
          code: 'list_price_lookup_failed',
          material,
          message: `Could not read the list price of material ${material}: ${describeError(error)}`,
        });
      }
    }

    return {
      listPricesByMaterial,
      warnings,
      ...(quantityScales || currencyConversion
        ? { priceListOptions: { quantityScales, currencyConversion } }
        : {}),
    };
  }

  // Quantity scale of the selected record (only with `s4PriceList.quantityScales`). Never throws: a
  // failed read is a `scaleReason` (and a warning) and the caller keeps the header price.
  async readScale({ conditionRecord, material, warnings }) {
    try {
      if (typeof this.priceListClient.fetchScale !== 'function') {
        throw new Error('the price list client cannot read quantity scales');
      }

      const scale = await this.priceListClient.fetchScale({ conditionRecord });

      return scale
        ? { conditionRecord, scale }
        : { conditionRecord, scaleReason: 'scale_record_not_found' };
    } catch (error) {
      warnings.push({
        code: 'scale_read_failed',
        material,
        message: `Could not read the quantity scale of material ${material}: ${describeError(error)}`,
      });

      return { conditionRecord, scaleReason: 'scale_read_failed' };
    }
  }

  // One material: the condition records in force and the one SAP would price with.
  async lookupPrice({ context, material, customer, dealCurrency, conditionType, date }) {
    const { config, salesArea, customerPriceListType, defaultPriceListType } = context;
    const candidates = await this.priceListClient.fetchConditionCandidates({
      conditionType: toNonEmptyString(conditionType) ?? config.conditionType,
      material,
      salesArea,
      date,
    });
    const resolved = resolveS4PriceForMaterial({
      candidates,
      customer,
      customerPriceListType,
      defaultPriceListType,
      dealCurrency,
      customerPrice: config.customerPrice === true,
    });

    return { resolved, candidates };
  }

  async readContext({ tenantModels, customer, salesOrganization, distributionChannel }) {
    const config = await this.priceListConfigRepository.resolveS4PriceListConfig({ tenantModels });
    const organization = toNonEmptyString(salesOrganization)?.toUpperCase() ?? null;
    const channel = toNonEmptyString(distributionChannel);
    const rows = await this.priceListClient.fetchCustomerSalesAreas(customer, {
      salesOrganization: organization,
      distributionChannel: channel,
    });
    // Exactly one row identifies the customer in the area; with several the list is ambiguous and
    // only the area default list is used.
    const customerPriceListType = Array.isArray(rows) && rows.length === 1
      ? toNonEmptyString(rows[0]?.PriceListType)?.toUpperCase() ?? null
      : null;

    return {
      config,
      salesArea: { salesOrganization: organization, distributionChannel: channel, division: null },
      customerPriceListType,
      defaultPriceListType: config.defaultPriceListBySalesArea?.[`${organization}/${channel}`]
        ?? config.defaultPriceListType,
    };
  }
}

export default S4QuotationUnitResolver;
