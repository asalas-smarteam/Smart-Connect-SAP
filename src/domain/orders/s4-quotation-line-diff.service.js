import { buildS4QuotationItem } from './s4-sales-document-builder.service.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// ASSUMPTION (refine after a real edit against a non-production system): an S/4 quotation is
// editable while its overall processing status is 'A' (not yet processed). Anything else (partly
// or fully processed, rejected) is treated as not editable, and so is any item that must change
// whose own status is not 'A' or that carries a rejection reason. Kept in these two named
// constants/functions so the rule is easy to refine.
const EDITABLE_PROCESS_STATUS = 'A';
const ITEM_NUMBER_STEP = 10;

function isItemEditable(item) {
  return item?.status === EDITABLE_PROCESS_STATUS && !toNonEmptyString(item?.rejectionReason);
}

export function assertS4QuotationIsEditable({ quotationId, header, items, changes }) {
  if (header?.overallStatus !== EDITABLE_PROCESS_STATUS) {
    throw new PermanentWebhookError(
      `S/4 quotation ${quotationId} is not editable (overall status ${header?.overallStatus ?? 'unknown'}); its lines cannot be synced`
    );
  }

  const touched = new Set([
    ...(changes?.updates ?? []).map((update) => update.lineNum),
    ...(changes?.removals ?? []),
  ]);

  for (const item of Array.isArray(items) ? items : []) {
    if (touched.has(item.lineNum) && !isItemEditable(item)) {
      throw new PermanentWebhookError(
        `S/4 quotation ${quotationId} item ${item.lineNum} is not editable (status ${item.status ?? 'unknown'}${item.rejectionReason ? `, rejection reason ${item.rejectionReason}` : ''}); its lines cannot be synced`
      );
    }
  }
}

function resolveLineItemId(lineItem) {
  return toNonEmptyString(lineItem?.hubspot_id || lineItem?.hs_object_id || lineItem?.hubspotLineItemId);
}

// A real quotation can carry two elements of the price condition: the automatic one SAP priced
// (ConditionIsManuallyChanged false) and the manual one this integration sent (true). With
// `preferManual` (only when s4SalesDocument.priceUnit is on) the manual one is chosen, falling back
// to the first element when none is flagged. Without it the first element of the condition type is
// used, exactly as before the unit options existed.
function findPriceElement(item, priceConditionType, { preferManual = false } = {}) {
  const elements = (item?.pricing ?? []).filter((element) => element.conditionType === priceConditionType);

  if (preferManual) {
    return elements.find((element) => element.isManual === true) ?? elements[0] ?? null;
  }

  return elements[0] ?? null;
}

// Compares the deal's CURRENT line items against the quotation as SAP has it now and returns the
// writes needed. Matching is only by HubSpot line item id through the link (no SKU guessing).
//  - mapped line present in both: quantity / price updates (numeric comparison)
//  - same line item but another material: replaced (new item added, old one removed)
//  - line item without a (live) mapping: added, numbered after the highest existing item
//  - mapped line whose line item is gone from the deal: removed
// SAP items the link does not know are left alone: HubSpot never created them.
export function planS4QuotationLineChanges({ linkLines, sapItems, lineItems, itemContext }) {
  const desiredLineItems = Array.isArray(lineItems) ? lineItems : [];
  if (desiredLineItems.length === 0) {
    throw new PermanentWebhookError(
      'At least one line item is required to update the quotation in S/4; an empty deal would leave it without items'
    );
  }

  const sapByLineNum = new Map((Array.isArray(sapItems) ? sapItems : []).map((item) => [item.lineNum, item]));
  const lineNumByLineItemId = new Map();
  for (const line of Array.isArray(linkLines) ? linkLines : []) {
    const id = toNonEmptyString(line?.hubspotLineItemId);
    const lineNum = normalizeNumber(line?.sapLineNum, null);
    if (id && Number.isFinite(lineNum)) {
      lineNumByLineItemId.set(id, lineNum);
    }
  }

  const { priceConditionType } = itemContext;
  const preferManual = itemContext.unitOptions?.priceUnit === true;
  const updates = [];
  const removals = new Set();
  const pendingAdditions = [];
  const desiredIds = new Set();

  for (const lineItem of desiredLineItems) {
    const id = resolveLineItemId(lineItem);
    if (!id) {
      throw new PermanentWebhookError('Every line item needs a HubSpot id (hubspot_id or hs_object_id) to update the S/4 quotation');
    }
    desiredIds.add(id);

    // Built once with a placeholder item number: it validates the line like creation does and
    // yields the material, quantity and price exactly as they would be sent to SAP.
    const built = buildS4QuotationItem({ lineItem, lineNum: 0, ...itemContext });
    const desired = {
      material: built.Material,
      quantity: Number(built.RequestedQuantity),
      price: built.to_PricingElement ? Number(built.to_PricingElement[0].ConditionRateValue) : null,
      // Only present when the unit options are on and a unit was found for the material.
      quantityUnit: built.RequestedQuantityUnit ?? null,
      priceUnit: built.to_PricingElement?.[0]?.ConditionQuantityUnit
        ? {
          quantity: Number(built.to_PricingElement[0].ConditionQuantity),
          unit: built.to_PricingElement[0].ConditionQuantityUnit,
        }
        : null,
    };

    const mappedLineNum = lineNumByLineItemId.get(id);
    const current = mappedLineNum === undefined ? null : sapByLineNum.get(mappedLineNum);

    if (mappedLineNum === undefined) {
      pendingAdditions.push({ lineItem, id });
    } else if (!current) {
      throw new PermanentWebhookError(
        `The link maps HubSpot line item ${id} to S/4 item ${mappedLineNum}, which the quotation does not have; the stored line numbers do not match SAP (legacy link), so the quotation cannot be updated safely`
      );
    } else if (current.material !== desired.material) {
      pendingAdditions.push({ lineItem, id });
      removals.add(current.lineNum);
    } else {
      const update = { lineNum: current.lineNum };

      const quantityUnitChanged = desired.quantityUnit !== null && current.quantityUnit !== desired.quantityUnit;

      if (current.quantity !== desired.quantity || quantityUnitChanged) {
        update.quantity = desired.quantity;
      }

      if (quantityUnitChanged) {
        update.quantityUnit = desired.quantityUnit;
      }

      if (priceConditionType && desired.price !== null) {
        const element = findPriceElement(current, priceConditionType, { preferManual });
        if (!element) {
          throw new PermanentWebhookError(
            `S/4 quotation item ${current.lineNum} has no ${priceConditionType} price condition to update; the price cannot be changed`
          );
        }
        // The same amount per 1000 KG and per 1 KG are different prices, so the pricing unit is
        // compared too (only when the unit option is on and a unit is known).
        const priceUnitChanged = desired.priceUnit !== null
          && (element.quantity !== desired.priceUnit.quantity || element.quantityUnit !== desired.priceUnit.unit);

        if (element.rate !== desired.price || priceUnitChanged) {
          update.price = desired.price;
          update.pricing = { step: element.step, counter: element.counter };
          // With the option on, every pricing patch states the unit it is priced per.
          if (desired.priceUnit !== null) {
            update.priceUnit = desired.priceUnit;
          }
        }
      }

      if (Object.keys(update).length > 1) {
        updates.push(update);
      }
    }
  }

  for (const [id, lineNum] of lineNumByLineItemId) {
    if (!desiredIds.has(id) && sapByLineNum.has(lineNum)) {
      removals.add(lineNum);
    }
  }

  let nextLineNum = Math.max(0, ...sapByLineNum.keys()) + ITEM_NUMBER_STEP;
  const additions = pendingAdditions.map(({ lineItem, id }) => {
    const lineNum = nextLineNum;
    nextLineNum += ITEM_NUMBER_STEP;
    return {
      hubspotLineItemId: id,
      lineNum,
      item: buildS4QuotationItem({ lineItem, lineNum, ...itemContext }),
    };
  });

  if (sapByLineNum.size - removals.size + additions.length < 1) {
    throw new PermanentWebhookError('The update would remove every item of the S/4 quotation');
  }

  return { updates, additions, removals: [...removals] };
}

// Rebuilds link.lines from the quotation as SAP has it after the writes. HubSpot ids survive
// through the previous link (by item number) and the additions just made; items the link never
// knew are kept with a null id so the stored lines still mirror the document.
export function buildS4LinkLinesFromQuotation({
  items,
  previousLines,
  additions,
  lineItems,
  priceConditionType,
  preferManualPrice = false,
}) {
  const idByAddedLineNum = new Map((additions ?? []).map((added) => [added.lineNum, added.hubspotLineItemId]));
  const previousByLineNum = new Map();
  for (const line of Array.isArray(previousLines) ? previousLines : []) {
    previousByLineNum.set(normalizeNumber(line?.sapLineNum, null), line);
  }
  const lineItemById = new Map();
  for (const lineItem of Array.isArray(lineItems) ? lineItems : []) {
    lineItemById.set(resolveLineItemId(lineItem), lineItem);
  }

  return (Array.isArray(items) ? items : []).map((item) => {
    const hubspotLineItemId = idByAddedLineNum.get(item.lineNum)
      ?? toNonEmptyString(previousByLineNum.get(item.lineNum)?.hubspotLineItemId)
      ?? null;
    const lineItem = hubspotLineItemId ? lineItemById.get(hubspotLineItemId) : null;
    const price = priceConditionType ? findPriceElement(item, priceConditionType, { preferManual: preferManualPrice }) : null;

    return {
      hubspotLineItemId,
      hubspotProductId: toNonEmptyString(lineItem?.hs_product_id) ?? null,
      sku: item.material,
      sapLineNum: item.lineNum,
      quantity: item.quantity,
      unitPrice: price?.rate ?? null,
      warehouseCode: item.plant,
    };
  });
}
