
Detalle: 
Cuando un cliente quiere que sus errores se muestren en hubspot y si requiere que se retorne a otra etapa 
{ key: 'requireMessageHS', value: { requireMessageHS: false, requiereReturnStage: false, stageToReturned: null } }

Optional `sellerFailureNotes: { "enabled": true }` inside the same value (off by default; with it off the note is the raw error text, exactly as before). On, and only for S/4 quotations, the note of a failed customer creation/extension or quotation is written in plain Spanish for the seller: what happened, what to fix, whether the customer exists in SAP and that the quotation was not created. Covered: country written in words or missing, empty language, region that does not exist for the country, invalid email, missing tax number type, missing incoterm location, material not enabled for the company/channel, order type not enabled for the sales area, undetermined sales area, missing price condition, price 0 (only when a sent line really had price 0), missing customer required fields, customer that cannot be extended, and SAP not reachable. Any other SAP error gets a general sentence plus SAP's own message. Our own clear messages (tax id, incoterm, date, salesperson, duplicate name...) are never rewritten. The customer state comes from where the failure happened: quotation step failed (customer created now, or already existing), customer found but its extension failed (existing), failure right after creating it (created), anything else (not created). The full technical text stays in the event (`lastError`, `sapAudit`).

Detalle: bypassSapErrors
Qué errores de SAP se indultan en vez de tumbar el documento. Por default NINGUNO: si SAP rechaza un ContactEmployee (p.ej. `Value too long in property 'Title'` porque el jobtitle de HubSpot pasa el largo de `OCPR.Title`), el webhook falla como permanente ANTES de crear la orden/oferta/traslado, el evento queda en `errored` y el negocio no se sincroniza — para que la data se corrija en HubSpot y se reenvíe. Los ContactEmployees que sí entraron quedan en SAP (el Service Layer no tiene rollback entre llamadas), pero el reenvío los reencuentra por email/nombre/InternalCode en vez de duplicarlos.
Con `contactEmployee: true` se vuelve a la conducta anterior: el documento se crea igual, el evento queda `completed`, y el fallo solo se registra (log, `sapAudit.responseSap.contactEmployeeErrors` y — si `requireMessageHS` está activo — una nota en el deal, sin revertir la etapa).
La forma es namespaced a propósito: agregar otra área indultable en el futuro es sumar una llave más a este mismo value.
{ key: 'bypassSapErrors', value: { contactEmployee: false } }

Detalle:
Cuando un cliente quiere que, al procesar un webhook de deal (order/quotation/inventoryTransfer) y el BusinessPartner/ContactEmployee ya exista en SAP, se actualice con la data actual de HubSpot en vez de solo tomar el CardCode. fieldsUpdated_BP/fieldsUpdated_CE son nombres de campo SAP (no de HubSpot); cada uno puede ir null/[] para dejar esa entidad sin actualizar. Solo se envía el PATCH si algún campo difiere entre HubSpot y SAP.
{ key: 'upsertDataSAP', value: { required: true, fieldsUpdated_BP: ['EmailAddress', 'CardName'], fieldsUpdated_CE: ['Name', 'E_Mail'] } }

Detalle: businessPartnerCreation
Controla cómo se arma el payload de creación del BusinessPartner en SAP B1 desde un webhook de deal. `payloadStrategy: 'legacyWhitelist'` (el default) manda los nueve campos históricos; `'fullMapped'` manda todo lo que esté mapeado más los defaults, las direcciones y los contactos. `contactEmployeeSource: 'dealContact'` (default) toma el contact del deal como ContactEmployee; `'payloadArray'` toma `payload.contactEmployees` que envía el workflow de HubSpot e ignora el contact del deal. En `addresses`, las llaves de `byName` se comparan contra el `AddressName` de cada entrada de `payload.bpAddress` normalizado a minúsculas sin espacios, y aportan los valores fijos (`AddressType`, `Country`); el valor que venga del payload siempre gana sobre la config. `required` lista los `AddressName` obligatorios: si falta alguno, el webhook falla antes de escribir en SAP (vacío o ausente = no valida). `defaults.BPAddress` aplica a todas las direcciones. Solo aplica a SAP B1.
{ 
  "key": "businessPartnerCreation", 
  "value": { 
    "payloadStrategy": "fullMapped", 
    "contactEmployeeSource": "payloadArray", 
    "defaults": { 
      "BusinessPartner": { 
        "CardType": "cCustomer", 
        "PayTermsGrpCode": "13", 
        "Series": "59", 
        "PriceListNum": "1" 
      }, 
      "ContactEmployee": {
        "Active": "tYES" 
      }, 
      "BPAddress": { 
        "TaxCode": "IVA"
      } 
    }, 
    "addresses": { 
      "strategy": "payloadArray", 
      "byName": { 
        "factura": { 
          "AddressType": "bo_BillTo", 
          "Country": "GT" 
          
        }, 
        "entrega": { 
          "AddressType": "bo_ShipTo", 
          "Country": "GT" 
        } 
      }, 
      "required": ["factura", "entrega"] 
    } 
  }  
}

Detalle: propertiesFlags
SAP B1 expone 64 campos booleanos `Properties1` .. `Properties64`. Esta clave los conecta con UNA propiedad multi-select de HubSpot cuyos valores internos son los números 1..64: si el cliente tiene seleccionados 1, 2 y 55, se envían `Properties1`, `Properties2` y `Properties55` en `tYES` y las demás se omiten. En sentido inverso (SAP → HubSpot) se seleccionan en la lista las que estén en `tYES`. No puede expresarse como FieldMapping porque es una propiedad de HubSpot hacia N campos de SAP. `strategy: 'none'` (o la clave ausente) lo deja apagado, que es lo que necesitan los tenants que no usan estos campos. Los valores no numéricos o fuera de `[min, max]` se ignoran con un warning y nunca tumban el webhook.

{ "key": "propertiesFlags", 
    "value": { 
        "strategy": "numberedMultiSelect", 
        "hubspotProperty": "groupname", 
        "min": 1, 
        "max": 64, 
        "trueValue": "tYES" 
    } 
}

Detalle: requireAddress
Lleva la dirección de un BusinessPartner de SAP B1 a propiedades de la company y del contact en HubSpot (solo SAP -> HubSpot). Un BusinessPartner tiene N filas en `BPAddresses`, así que no cabe en un FieldMapping (que copia un campo de SAP a una propiedad): `addresses` es un array de reglas y **cada regla es UNA propiedad de HubSpot**. `required: true` enciende la sincronización; con `false`, o sin la clave, el tenant sigue enviando solo sus propiedades mapeadas. Cada regla trae `AddressType` (`bo_ShipTo` entrega, `bo_BillTo` fiscal) y/o `AddressName` para elegir la fila, `sourceField` (el campo de esa fila, como `Street`, `City` o `State`) y `targetField` (la propiedad de HubSpot, con su nombre interno). La fila se busca por esos criterios y se toma la primera que coincida, **nunca por posición**; varias reglas pueden compartir la misma fila (por ejemplo `Street` y `City` de la dirección de entrega, son dos reglas). Una regla sin ninguno de los dos criterios, con un `sourceField` que no sea un identificador de SAP o sin `targetField` se descarta. AMC solo lleva la calle: dos reglas, `direccion_entrega` y `direccion_fiscal`. Si se agregan `State`, llega como el código que tenga SAP (en Guatemala, el código del departamento, no el nombre). Solo se escribe lo que SAP trae con valor: un campo vacío o `null` no se envía y nunca borra lo que ya hay en HubSpot. Si una propiedad también está en un FieldMapping, gana la dirección de SAP. Una regla inválida, o que repite el `targetField` de una anterior (se queda la primera), se deja fuera y se registra una sola vez en el log sin frenar las demás; si `required` es `true` y ninguna regla sirve, cada corrida registra el warning `ADDRESS_SYNC_MISCONFIGURED` y sigue sin direcciones. Solo aplica a SAP B1: en otro flavor `addresses` se ignora. Aplica a company y a contact; el contact solo si su sync está activo.

Para que SAP escriba la dirección en un registro que ya existe en HubSpot, las propiedades tienen que estar también en `hubspotUpdateFields` (`{ company: [...], contact: [...] }`). Sin eso, una actualización solo manda `idsap` e `internalcode`, y un cambio de dirección por sí solo ni siquiera dispara la actualización. Con ellas, SAP pisa en cada corrida FULL lo que se haya corregido a mano en HubSpot. Las propiedades tienen que existir en el portal antes del primer sync, y si se quieren como dropdown deben crearse como tal (ver `dropdownOptionsSync`). El `$select` pide `BPAddresses` solo; si el `.env` ya trae `COMPANY_ADD_FIELDS_URL_SAP=ContactEmployees,BPAddresses`, en company ya venía incluido y no se duplica. La dirección HubSpot -> SAP no usa esta clave: esa va por el array `bpAddress` del payload del webhook y se configura en `businessPartnerCreation`.

{ 
    "key": "requireAddress", 
    "value": { 
        "required": true, 
        "addresses": [ 
            { "AddressType": "bo_ShipTo", "sourceField": "Street", "targetField": "direccion_entrega" }, 
            { "AddressType": "bo_BillTo", "sourceField": "Street", "targetField": "direccion_fiscal" } 
        ] 
    } 
}

Detalle: batchExpiryStrategy
Lleva los lotes y sus fechas de caducidad de SAP a propiedades del producto en HubSpot. `source` decide de dónde salen los lotes: `'none'` (el default, y lo que aplica a todos los tenants B1 actuales) apaga el feature sin hacer ni una llamada a SAP; `'s4_BatchMaster'` lee el maestro `API_BATCH_SRV/Batch` y lo une con el stock por `Material + Batch`. `projection` decide cómo se representan: hoy solo existe `'hs_ProductProperties'`, que escribe las siete propiedades sobre el propio producto (`lotes_detalle`, `lote_proximo_vencer`, `fecha_vencimiento_proxima`, `dias_para_vencer`, `cantidad_por_vencer`, `cantidad_vencida`, `lotes_vigentes`) — hay que crearlas en el portal antes del primer run o `batchCreateProducts` falla el lote de 100 entero. `warehouses` acota el alcance con la misma sintaxis de `valueSAP` que `fieldsWareHouseHS` (`'DPDO/*'` centro completo, `'MQGT/0008'` bodega puntual) y **vacío o ausente significa TODAS las bodegas**, no ninguna; es independiente de `fieldsWareHouseHS` a propósito, para poder tener fechas de vencimiento sin propiedades de stock por bodega. `stockTypes` (default `['01']`, libre utilización) son los tipos de stock que cuentan; el stock especial —consignación, subcontratación, stock de cliente— se descarta siempre sin config. `includeExpired` (default `false`) solo controla si los vencidos salen en `lotes_detalle`: `cantidad_vencida` los cuenta igual, y `lote_proximo_vencer`/`fecha_vencimiento_proxima` nunca apuntan a un lote vencido aunque esté en `true`. `horizonDays` (default 90) es la ventana de "por vencer", con borde inclusivo. Un producto sin gestión de lotes queda con las siete propiedades vacías, no en cero. Solo aplica a SAP S/4HANA.
{ key: 'batchExpiryStrategy', value: { source: 's4_BatchMaster', projection: 'hs_ProductProperties', warehouses: [], stockTypes: ['01'], includeExpired: false, horizonDays: 90 } }

Detalle: fieldsWareHouseHS
Qué bodegas de SAP se llevan a propiedades numéricas del producto en HubSpot, y qué número va en cada una. **Cada entrada de la lista es UNA propiedad**: `value` es el nombre interno de la propiedad en HubSpot y `valueSAP` es el código de bodega en SAP (si falta `valueSAP`, se deduce del nombre de la propiedad, pero sólo si termina en `_stock`: `a01_stock` → `A01`; cualquier otro nombre se descarta). `metric` decide el número, y **sólo aplica a SAP Business One**: `'available'` (el default, y lo que aplica a toda config que no declare `metric`) es la fórmula de `warehouseAvailableFormula` (por defecto `InStock - Committed + Ordered`, o sea que cuenta lo pedido a proveedor como disponible); `'inStock'`, `'committed'` y `'ordered'` son el campo crudo de `ItemWarehouseInfoCollection` sin aritmética. Se compara sin distinguir mayúsculas, así que `'InStock'` e `'instock'` son lo mismo. Para tener tres columnas de la misma bodega se ponen tres entradas con el mismo `valueSAP` y `value` distintos. Una `metric` que no existe (un typo como `'inStok'`) **descarta esa entrada y escribe un documento en la colección `SyncWarnings`** con `code: 'warehouse_metric_invalid'`, atado al `syncLogId` de la corrida: la propiedad queda sin escribir en vez de recibir un número equivocado, que en una columna de inventario nadie detecta mirando. Una bodega listada en `excludedWarehouses` sale en `0` en cualquier métrica, aunque SAP reporte existencias. Una bodega configurada que no aparece en el producto también sale en `0`. Las propiedades tienen que existir en el portal **antes** del primer sync, y tienen que crearse en **producto y en line item**: la misma config alimenta también el sync de precios de line items (`SyncLineItemPrices.js` → `TenantLineItemPriceConfigRepository.getHubspotWarehouseStockPropertiesForTenant` → `HubspotLineItemPriceClient`, que derrama el resultado dentro de `properties` de cada line item y también del producto). Si falta en producto, una propiedad inexistente hace fallar el lote de 100 completo en `batchCreateProducts`; si falta en line item, el siguiente webhook de precios manda esas propiedades dentro de cada line item y HubSpot responde 400, con lo que el lote entero de actualización de precios falla y el negocio queda con el precio viejo. En SAP S/4HANA `metric` no se lee; el eje equivalente es `stockType`. **Una entrada con `valueSAP: "*"` no es una bodega: es el total.** Suma la `metric` que declare esa entrada sobre **las bodegas declaradas en esta misma config**, no sobre todo lo que reporte `ItemWarehouseInfoCollection`: así el total siempre cuadra con la suma de las columnas que se ven en HubSpot y un vendedor puede verificarlo a mano; una bodega que SAP reporta pero que nadie configuró no entra. Una bodega repetida en varias entradas (una por métrica) aporta al total **una sola vez**, y una bodega en `excludedWarehouses` sale en `0` en su columna y tampoco entra al total. Se pueden tener varios totales a la vez (uno `inStock` y uno `available`, por ejemplo) con varias entradas `*` y `value` distintos. El total es el único número que **se redondea a 3 decimales**, porque sumar decenas de cantidades que SAP manda como texto arrastra ruido de punto flotante y una propiedad que cambia sola en cada corrida hace ver movido un inventario quieto; las columnas por bodega siguen sin redondear. Un total con `metric: "available"` y una `warehouseAvailableFormula` inválida **no se escribe**, igual que las columnas `available`. Un total sin ninguna bodega declarada da `0`. Existe porque HubSpot no permite propiedades calculadas ni workflows sobre productos, así que la suma no puede resolverse del lado del portal. Sólo aplica a SAP Business One.
{
  "key": "fieldsWareHouseHS",
  "value": [
    { "label": "A01 En stock",     "value": "a01_instock",   "valueSAP": "A01", "metric": "inStock" },
    { "label": "A01 Comprometido", "value": "a01_committed", "valueSAP": "A01", "metric": "committed" },
    { "label": "A01 Solicitado",   "value": "a01_ordered",   "valueSAP": "A01", "metric": "ordered" },
    { "label": "Bodega B09",       "value": "b09_stock",     "valueSAP": "B09" },
    { "label": "Total en stock",   "value": "total_onhand",  "valueSAP": "*",   "metric": "inStock" }
  ]
}

Detalle: warehouseAvailableFormula
Qué significa la métrica `available` de `fieldsWareHouseHS` en SAP Business One: la suma de los campos de `add` menos la suma de los campos de `subtract`, leídos de la bodega tal como vienen en `ItemWarehouseInfoCollection`. Los únicos campos válidos son `InStock`, `Committed` y `Ordered` (se comparan sin distinguir mayúsculas y se guardan en esa forma); cualquier otro nombre invalida la config. **Ausente = `InStock - Committed + Ordered`**, que es el cálculo histórico y con el que nace todo tenant nuevo (`ensureTenantConfigurations` la siembra). Sólo define `available`: las métricas crudas `inStock`, `committed` y `ordered` no la leen. Es **por tenant**, no por bodega. Una fórmula inválida (un campo desconocido, el mismo campo en `add` y en `subtract`, las dos listas vacías, o un `value` que no es objeto) hace que en esa corrida las entradas `available` **no se escriban** —HubSpot conserva el último valor—; nunca cae al default, porque escribiría un número plausible pero distinto del que el tenant pidió. Esto **sólo escribe un documento en `SyncWarnings`** (`code: 'warehouse_available_formula_invalid'`, motivo en `details.reason`) cuando la formula invalida se detecta en el sync de productos; en el camino de precios de line items una fórmula inválida se loguea y las entradas `available` se omiten igual, pero **sin ningún registro en `SyncWarnings`**. Una bodega en `excludedWarehouses` sale en `0` con cualquier fórmula, pero sólo en el sync de productos: el camino de precios de line items no aplica `excludedWarehouses` (comportamiento previo a esta config, no introducido por ella). Sólo aplica a SAP Business One; en S/4HANA el eje equivalente es `stockType`. Tanto el sync de productos (`buildPreprocessContext` en `product.handler.js`) como el camino de precios de line items leen la clave con `getValue`, así que el documento se auto-crea con el default en **todo tenant** desde la primera corrida programada después del deploy —incluyendo tenants S/4, que nunca la leen— casi seguro antes de que nadie toque el camino de line items. Por eso editar la fórmula de un tenant es un **update** del documento existente, no un insert: un `insertOne` chocaría con el índice único sobre `key`.
{ key: 'warehouseAvailableFormula', value: { add: ['InStock', 'Ordered'], subtract: ['Committed'] } }
{ key: 'warehouseAvailableFormula', value: { add: ['InStock'], subtract: ['Committed'] } }

Detalle: s4PriceList
Precios de line items para tenants S/4 (`sapFlavor: "S4"`). Solo la usa el webhook `POST /webhooks/hubspot/line-items/prices/s4`; el flujo de B1 no la lee.

- `skipFinalRedelivery`: `true` para que HubSpot no reenvíe un evento cuyo resultado es definitivo (el negocio no trae área de ventas, el cliente no está en ella o SAP no tiene precio). Opcional, apagado por defecto. Las fallas técnicas se siguen reenviando.
- `sellerNotes`: `{ "enabled": true }` cambia las notas de precios del negocio a la versión para el vendedor. Opcional, apagado por defecto: sin la opción las notas son exactamente las de siempre. Encendida: (1) no se repite la nota si es igual a la última nota de precios del negocio (mismas líneas sin precio y motivos, mismo cliente, área de ventas y lista; también cuenta la cantidad de líneas actualizadas). Sale de nuevo si algo cambia, si el problema se resolvió y vuelve, o si la nota anterior no llegó a crearse; (2) los motivos salen en español claro, sin voseo ni códigos internos (por ejemplo "SAP no tiene un precio vigente para este producto"); (3) en una falla técnica la nota dice solo "No se pudo conectar con SAP.", "No se pudo guardar el resultado en HubSpot." o un aviso a soporte, sin servidor, dirección ni error interno: el texto técnico completo queda en la auditoría del evento (`fatalError`, `calls`), y la categoría en `rounds[0].priceNote.category`; (4) las líneas que comparten motivo van en un solo renglón con sus códigos. Respeta `requireMessageHS`. El registro de cada nota (`rounds[0].priceNote`: `kind`, `signature`, `noteWritten`) es lo que lee el evento siguiente del negocio. Si no se puede leer, la nota se escribe (mejor repetida que perdida). Con `s4SelectedWarehouseStock.stockNotices.unavailable` encendida, el párrafo de inventario de la caída total de SAP se conserva en la misma nota y su regla de no repetir no cambia.
- `currencyConversion`: `{ "enabled": true, "maxRateAgeDays": 7 }` converts a SAP price that is listed in another currency than the deal to the deal currency, instead of leaving the line without price. Optional and **off by default**: only a literal `enabled: true` turns it on (any other value, or a missing key, leaves it off). Off, a line whose price is in another currency is skipped and the deal gets the usual note, exactly as before. S/4 only: the B1 flow does not read it. On: (1) the rate is the latest SAP exchange rate of type M (`FAC_CURRENCY_EXCHANGE_RATE_SRV/C_CrcyExchangeRateTrend`), the same read the credit limit notice uses. Assumption (verified for DOP, GTQ and CRC only): SAP keeps one rate per currency against USD, in units of that currency per 1 USD, so USD to X multiplies by the rate, X to USD divides by it, and X to Y goes through USD (two rates). (2) The unit price is converted (the price per ONE unit, so quantity and the pricing unit of the condition keep their meaning) and rounded to 2 decimals like any other SAP price; the line currency property gets the deal currency. The quotation is then built from that line price and already sends the deal currency (`TransactionCurrency` and `ConditionCurrency`), so nothing changes in `s4SalesDocument`; editing a quotation works the same way because it reads the same line price. (3) The deal gets ONE note, in plain Spanish, with the original price, the converted price, the rate and its date, for example: "El precio de SAP de este producto está en USD y el negocio está en DOP, así que se convirtió con la tasa de cambio de SAP: 1 USD = 60.25 DOP, vigente al 2026-12-24." followed by one line per product. It is not written again when the previous price note of the deal says the same (same lines, prices, rate and date). For that, turning the option on also switches the price notes to the seller version, as `sellerNotes` does. (4) With no usable rate (SAP has none, it is zero, negative or not a number, the read fails, or it is older than `maxRateAgeDays`) the line behaves as with the option off: no price and the existing note. A failed rate read never fails the event. (5) A price the seller typed is never changed: the line keeps it under the same rule as any other line (`sapPriceProperty`), and the converted SAP price is what is stored there for the next comparison. `maxRateAgeDays` is optional: a number of calendar days (0 or more); a rate older than that is treated as no rate. Missing or invalid means no limit. The audit of the event records the rate read (`calls`) and, per line, `currencyConversion` (`fromCurrency`, `toCurrency`, `originalPrice`, `convertedPrice`, `multiplier`, `rateDate`). Turn on: `db.getSiblingDB("<db>").Configurations.updateOne({ key: "s4PriceList" }, { $set: { "value.currencyConversion": { enabled: true, maxRateAgeDays: 7 } } })`. Turn off: `db.getSiblingDB("<db>").Configurations.updateOne({ key: "s4PriceList" }, { $unset: { "value.currencyConversion": "" } })`.
- `quantityScales`: `{ "enabled": true }` prices a line with the quantity tier of the SAP condition record instead of the record header price. Optional and **off by default**: only a literal `enabled: true` turns it on. Off, no scale is read (zero extra SAP calls) and nothing changes. S/4 only. On: (1) The record is NOT chosen differently: the sync picks the ZPR0 record exactly as before (customer price list, area default list, product default) and then reads that record's scale (`A_SlsPrcgCndnRecordScale`, plus the scale header fields of `A_SlsPrcgConditionRecord`), at most once per record and event. (2) "From" scale: the price is the rate of the highest tier whose threshold is at or below the line quantity, divided by the record's `ConditionQuantity` like the header price (so the price stays per ONE unit). A quantity below the first tier keeps the header price. Rows are ordered by quantity, never by line number. (3) Tier first, currency conversion second: with `currencyConversion` on, the tier price is the one converted. (4) The quantity-change webhook already recalculates every line of the deal, so editing the quantity recomputes the tier; a price typed by the seller is kept under the same `sapPriceProperty` rule and the tier price is what is stored as the SAP price. (5) A scale is accepted only when `PricingScaleType` is `A`, `PricingScaleBasis` is `C`, every row has a quantity above 0, the same non-empty unit as the header AND as the record's `ConditionQuantityUnit` (no unit conversion), a scale amount of 0 with no scale amount currency, a rate above 0 in the record currency, one condition sequence, and the quantities are strictly increasing. Anything else (value scale, to-scale, other basis, other unit, invalid rows, failed read) keeps today's header price and logs a reason code: `scale_type_unsupported`, `scale_basis_unsupported`, `scale_value_based`, `scale_unit_mismatch`, `scale_currency_mismatch`, `scale_invalid_row`, `scale_thresholds_not_increasing`, `scale_read_failed`, `scale_record_not_found`, `scale_header_missing`; `below_first_tier` and `tier_applied` are info, `no_scale` (the normal case: no rows) is debug. A failed read never fails the event. NOT verified: the official meaning of the letter codes (the rule above is based on the data seen on a quality system, where every record with rows has type A, basis C, amounts 0 and one unit) and the behaviour with several tiers (only single-tier records existed). The audit records, per line, `quantityScale` (`applied`, `reason`, `thresholdQuantity`, `unit`, `rate`, `unitPrice`). The quotation is built from the line price, so it carries the tier price; editing a quotation reads the same line price. Turn on: `db.getSiblingDB("<db>").Configurations.updateOne({ key: "s4PriceList" }, { $set: { "value.quantityScales": { enabled: true } } })`. Turn off: `db.getSiblingDB("<db>").Configurations.updateOne({ key: "s4PriceList" }, { $unset: { "value.quantityScales": "" } })`.
- `conditionType`: condición de precio de venta en SAP. En Multiquímica es `ZPR0`. Default `ZPR0`.
- `defaultPriceListType`: lista de precios a usar cuando el cliente no tiene una asignada en su área de ventas, o cuando la suya no tiene tarifa vigente para ese material. Obligatoria. Es el ÚLTIMO recurso: primero se busca la combinación del negocio en `defaultPriceListBySalesArea`.
- `defaultPriceListBySalesArea`: lista por defecto para cada área de ventas, con la clave `"ORG/CANAL"`. Opcional (sin ella todo cae a `defaultPriceListType`). Es por área y no global porque la lista mayoritaria cambia según la combinación: sobre las 16 que existen en Multiquímica, un default global acierta en 5. La clave se normaliza a mayúsculas y se le quitan los espacios, pero el canal NO se re-normaliza — SAP devuelve `"01"`, así que `"1"` no matchea nunca (equipararlos esconde una config mal cargada). Una entrada con la clave mal escrita, o con el valor vacío, se descarta con un warning en el log y esa combinación cae a `defaultPriceListType`; no se cae toda la config por un typo.

  **El área de ventas ya NO se configura acá: la declara el negocio de HubSpot.** Los tenants S/4 necesitan dos propiedades obligatorias en el objeto Negocio, `sales_organization` (→ `SalesOrganization`) y `distribution_channel` (→ `DistributionChannel`), más la nativa `deal_currency_code`. Con esas dos, `A_CustomerSalesArea` devuelve una sola fila del cliente y de ahí sale su lista. Si el negocio no las trae, el evento falla y se deja una nota pidiéndolas, sin tocar los precios. Si el cliente no está registrado en esa área, los precios de las líneas se ponen en 0 y la nota lista las áreas que el cliente sí tiene. La clave `salesArea` de versiones anteriores ya no se lee; puede quedar en el documento sin efecto.
- `priceListProperty`: propiedad del line item donde se escribe la lista efectivamente usada. Opcional. Se escribe SIEMPRE que esté configurada: cuando el precio salió del default del producto (tablas 501/504, sin lista) se escribe el literal `PRODUCT_DEFAULT`, para no dejar la etiqueta de la corrida anterior al lado de un precio de otra procedencia. Si la propiedad del portal es un desplegable, hay que agregarle la opción `PRODUCT_DEFAULT` además de las listas.
- `currencyProperty`: propiedad del line item donde se escribe la moneda de la tarifa de SAP. Opcional pero muy recomendada: la tarifa no se convierte, viene en la moneda de la condición. Si falta, cada corrida deja un warning en el log, porque sin ella la moneda no queda registrada en ninguna parte del CRM.
- `newCustomerPriceListProperty`: propiedad de la empresa de HubSpot con la lista de precios elegida (p.ej., `ZA`). Opcional, apagada por defecto. Solo se usa cuando la empresa todavía no tiene `idsap`: su primera cotización sale con esa lista. Si la propiedad está vacía, o esa lista no tiene precio del material, se sigue con la lista por defecto del área, como antes. Un cliente que ya existe en SAP siempre usa la lista de SAP. No aplica a personas físicas.
- `priceSourceProperty`: propiedad del line item donde se escribe el ORIGEN del precio: `customerPriceList` (la lista del área de ventas del cliente), `defaultPriceList` (`defaultPriceListType`) o `productDefault` (tablas 501/504). Opcional. Distingue los tres casos que la etiqueta de lista sola no separa, porque la lista del cliente y la de config pueden ser la misma.
- `sapPriceProperty`: propiedad numérica del line item donde se guarda el último precio que puso SAP. Opcional. Con ella, un precio escrito a mano se conserva cuando la línea se recalcula: si el precio actual es mayor que 0 y distinto al guardado, es manual y no se toca. Para volver al precio de SAP hay que dejar el precio vacío o en 0 y cambiar la cantidad. La primera vez que se valoriza una línea siempre gana SAP. Si la propiedad no existe en el portal, queda un warning y todo funciona como antes.

- `customerPrice`: precio por cliente. Opcional y **apagado por defecto**: solo `{ "enabled": true }` lo enciende (cualquier otro valor, o la clave ausente, lo deja apagado). Apagado, los precios se resuelven exactamente como antes de que existiera la opción: se ignora a quién pertenece cada registro de condición y, ante empate, gana el `ConditionRecord` menor. Encendido: (1) el precio propio del cliente (registro de condición con ese cliente, en cualquier tabla) gana sobre cualquier lista; (2) después la lista del cliente, la lista por defecto y el precio general (sin cliente); (3) el precio de OTRO cliente no se usa nunca, de modo que un cliente sin precio propio, de lista ni general queda sin precio; (4) entre dos precios vigentes en la misma moneda gana el que empezó después (`ConditionValidityStartDate`) y luego el `ConditionRecord` menor, y este criterio aplica a todos los niveles, no solo al precio por cliente. Con la opción encendida, `priceSourceProperty` puede traer además el valor `customerPrice`. Es por tenant: no cambia nada en los demás. Para apagarla, poner `enabled` en `false` o quitar la clave.

```json
{ "key": "s4PriceList", "value": {
    "conditionType": "ZPR0",
    "defaultPriceListType": "ZC",
    "customerPrice": { "enabled": true }
}}
```

Nota sobre el `amount` del negocio: si las líneas valorizadas quedan con tarifas en más de una moneda, el `amount` del deal NO se escribe (sumar USD con DOP no da un número correcto en ninguna de las dos). Las líneas sí se actualizan, queda un warning con el detalle y la respuesta trae `meta.dealUpdated: false` con el motivo.

Nota sobre la moneda de la línea: el campo `price` del line item no lleva moneda propia, hereda la del negocio. Si la condición de SAP está en otra moneda que `deal_currency_code`, la línea se **saltea** (escribir ahí una tarifa en DOP dentro de un negocio en USD es un precio silenciosamente equivocado) y el motivo queda en la nota. Cuando un material tiene condiciones en varias monedas, gana la que coincide con la del negocio; si ninguna coincide, gana el `ConditionRecord` menor, para que el resultado sea reproducible entre corridas.

Opción `preserveQuantity` (cantidad del vendedor): opcional y **apagada por defecto**; solo `{ "enabled": true }` la enciende (cualquier otro valor, o la clave ausente, la deja apagada). Apagada, el recálculo escribe la cantidad como siempre: una cantidad de 0, negativa o vacía se convierte en 1. Encendida, el recálculo **no escribe la cantidad** del line item: la deja como la puso el vendedor, de modo que un 0 llegue al envío y lo rechace el error "Cantidad inválida" que ya existe al armar la oferta. El total del negocio no cuenta cantidades negativas. Solo aplica a este flujo S/4: el de SAP B1 no cambia. Para apagarla, poner `enabled` en `false` o quitar la clave. Ejemplo: `"preserveQuantity": { "enabled": true }` dentro de `s4PriceList`.

```json
{ "key": "s4PriceList", "value": {
    "conditionType": "ZPR0",
    "defaultPriceListType": "ZC",
    "defaultPriceListBySalesArea": {
      "DPDO/01": "ZC", "DPDO/02": "ZD",
      "CPDO/01": "ZD", "CPDO/02": "ZD",
      "GPDO/01": "ZC", "GPDO/02": "ZA",
      "MQDO/01": "ZD", "MQDO/02": "ZD",
      "TMDO/01": "ZC", "TMDO/02": "ZB",
      "MQGT/01": "ZC", "MQGT/02": "ZA",
      "HFDO/01": "ZD", "MPDO/01": "ZA",
      "MKDO/01": "ZD", "MKDO/02": "ZD"
    },
    "priceListProperty": "lista_de_precios_sap",
    "currencyProperty": "moneda_precio_sap",
    "priceSourceProperty": "origen_precio_sap"
}}
```

El mapa de arriba son las listas **mayoritarias** de cada combinación en el S/4 de Multiquímica al 2026-08-24, calculadas de los datos y cargadas para que el desarrollo y las pruebas funcionen. Están pendientes de que el cliente las confirme; el impacto es acotado porque el default sólo aplica a los clientes cuya `PriceListType` viene vacía (391 en todo el sistema).
Detalle: phoneNormalization
Qué propiedades de HubSpot son teléfonos y con qué código de país completarlos. Existe porque **el fieldMapping no sabe cuál de sus `targetField` es un teléfono** —solo conoce nombres de propiedad, no tipos— y porque el código de país correcto es del **tenant**, no del connector: el mismo `3192 3094` es `+50231923094` en Guatemala y `+50631923094` en Costa Rica. Aplica en sentido **SAP → HubSpot**, en el único punto por donde pasan tanto el sync programado como los webhooks (`buildMappedProperties`), así que cubre contactos, compañías, productos y asociaciones sin tocar cada flujo.

- `targetFields`: nombres internos de las propiedades de HubSpot (el `targetField` del mapeo, no el campo de SAP) que se tratan como teléfono. Pueden ser varias (`phone`, `mobilephone`, una propiedad custom del portal). Se comparan **sin distinguir mayúsculas**. Ausente, vacía o toda inválida = `['phone']`, que es la lista histórica: una lista vacía **no apaga** la limpieza, porque dejaría pasar texto libre a HubSpot y volvería el 400 que esto evita. Una propiedad que no esté en la lista **no se toca nunca**: tocarla sería pérdida de dato silenciosa.
- `enabled`: prende el agregado del código de país. `false`, ausente o cualquier valor que no sea exactamente `true` deja la conducta histórica: se limpia lo cosmético de un número que **ya trae su país** (`'+506 3192 3094'` → `'+50631923094'`) y todo lo demás se va en `null`.
- `defaultCountryCode`: `'+502'`, `'+506'`. Se acepta sin el `+` (`'502'`) y se guarda con él.
- `nationalNumberLengths`: largos válidos del número **local**, sin código de país (Guatemala y Costa Rica: `8`). Se acepta un número suelto además del array. Se descarta el largo que sumado al país pase de los 15 dígitos de E.164.

**`enabled: true` exige los otros dos**: sin el largo no se puede distinguir un número local de uno que ya trae el país pegado sin `+` (`'50231923094'`), y prefijar a ciegas produce un número que HubSpot acepta pero está equivocado, y eso no lo detecta nadie mirando una ficha. Si falta alguno, el `enabled` se **ignora**, queda la conducta histórica y se escribe un warning en el log diciendo qué falta.

Cómo decide, con `'+502'` y `[8]`: `'3192 3094'` (8 dígitos = largo local) → `'+50231923094'`; `'50259877130'` (11 dígitos, 11 − 3 = 8) → `'+50259877130'`, o sea que solo se le agrega el `+`. **Se prueba primero el largo local**, así que un local que por casualidad empieza con los dígitos del país (`'50212345'`) sigue siendo local → `'+50250212345'`. Los separadores (espacios, `()`, `-`, `.`) no cuentan y la extensión se conserva (`'3192 3094 ext 12'` → `'+50231923094 ext 12'`).

Lo que **no** calza con lo declarado sigue yéndose en `null` a propósito: `'8888 9999 / 2222 1111'`, `'no tiene'`, un largo que no está en la lista. Es lo que evita el `400 INVALID_PHONE_NUMBER` con el que se pierde el registro **completo** —nombre, email, cédula—, no solo el teléfono. El `null` además libera el siguiente eslabón de la cadena de `mappingFallback`, si hay varias filas apuntando a la misma propiedad. Un campo vacío en SAP (`''`) viaja tal cual: es un hueco, no un teléfono inválido.

Todo tenant nuevo nace con el documento **apagado y sin código de país** (`ensureTenantConfigurations` lo siembra) para que se vea en el admin y solo haya que editarlo; sembrar un `+502` le escribiría a los demás tenants un prefijo que no es el suyo. Editarlo es un **update** del documento existente, no un insert: un `insertOne` chocaría con el índice único sobre `key`.

{ "key": "phoneNormalization", "value": {
    "enabled": true,
    "defaultCountryCode": "+502",
    "nationalNumberLengths": [8],
    "targetFields": ["phone", "mobilephone"]
}}
{ "key": "phoneNormalization", "value": {
    "enabled": true,
    "defaultCountryCode": "+506",
    "nationalNumberLengths": [8],
    "targetFields": ["phone"]
}}

Detalle: hubspotUpdateFields
Qué propiedades de HubSpot se **sobreescriben** cuando el registro ya existe. Sin esta clave, el update de company y de contact manda **únicamente `idsap` e `internalcode`** (`buildIdentifierOnlyPayload`): todo lo demás que traiga el mapeo se descarta antes de salir, así que un cambio de teléfono, de moneda o de subgrupo en SAP no llegaba nunca a HubSpot aunque el mapeo existiera. Eso no era un bug suelto sino una postura —el asesor edita la ficha en HubSpot y pisarla en cada corrida le borra el trabajo—, y esta config invierte quién decide: el tenant **nombra** las propiedades que sí son del lado SAP y acepta que se pisen. Lo que no está en la lista se sigue sin tocar.

- Las listas son por `objectType` (`company`, `contact`) porque las propiedades no se llaman igual en los dos lados (`name` vs `firstname`/`lastname`) y casi nunca se quiere pisar lo mismo en ambos. Configurar `company` **no** prende nada en `contact`. También se acepta un array suelto, que aplica a los dos.
- Los nombres son los de **HubSpot** (el `targetField` del mapeo), no los campos de SAP. Se comparan sin distinguir mayúsculas, pero se conserva la forma escrita porque tiene que coincidir con el `targetField`. Un nombre que no esté en las propiedades mapeadas simplemente no aparece en el PATCH.
- `idsap` e `internalcode` **viajan siempre**, estén o no en la lista: son la llave con la que el connector reencuentra el registro, no dato editable del asesor.
- Un campo configurado que viene **vacío de SAP** (`''`, `null`) se **omite** en vez de mandarse en blanco: borrar en HubSpot un dato que el asesor cargó a mano, porque en SAP nadie lo llenó, es pérdida de dato que no se detecta hasta que alguien busca el teléfono y no está. La consecuencia es que esta config **no sirve para vaciar** una propiedad.
- La lista también alimenta la **decisión de actualizar**. Antes, `shouldUpdateByKeyFields` sólo miraba `name`/`firstname`, `phone` y el id de SAP: si esos tres coincidían, el registro se salteaba y ningún otro cambio salía. Ahora un cambio en cualquier campo configurado también dispara el PATCH. Si no cambió nada de lo que se va a escribir, se sigue salteando, que es lo que evita gastar la cuota de la API en updates vacíos.
- Con la lista configurada, un registro **sin `idsap`** igual se actualiza. Antes se salteaba entero, con lo que la config no habría servido para los registros que todavía no tienen el identificador escrito.

Ausente o con las listas vacías = la conducta histórica, y así nace todo tenant nuevo (`ensureTenantConfigurations` la siembra vacía). Aplica en los tres caminos: el sync secuencial (`SendMappedItemsToHubspot`), el batch de company/contact (`ProcessCrmObjectBatches`) y el de contactos hijos de compañía (`SyncCompanyContactsInBatches`); en los dos batch se lee **una vez por corrida**, no por registro. Sólo tiene efecto cuando `mainDataInUpdate` deja que HubSpot se actualice: con la clave en `SAP`, company y contact escriben hacia SAP y este payload no se arma.

Dos condiciones del portal: la propiedad tiene que **existir y ser escribible** en HubSpot. En el camino batch, las que no estén en el catálogo de propiedades escribibles se filtran silenciosamente antes de enviar; en el secuencial, una propiedad inexistente hace que HubSpot responda 400 para ese registro.

{ "key": "hubspotUpdateFields", "value": {
    "company": ["u_subgrupo", "mobile_phone", "cardcurrency", "phone"],
    "contact": ["firstname", "lastname", "phone"]
}}

Detalle: s4SalesDocument
Datos de cabecera que SAP S/4HANA exige en toda oferta de venta. Cada uno de los primeros cuatro campos puede venir también del mapeo del negocio desde HubSpot; esta configuración proporciona los valores por defecto cuando el negocio no los trae. Los valores de `quotationType`, `salesOrganization`, `distributionChannel` y `division` los define el equipo funcional de SAP del cliente, no la integración.

- `quotationType`: Clase de documento SAP para la oferta de venta (p.ej., `"AGN"` para oferta sin referencia obligatoria a documento de origen, o `"ZOFV"` para oferta de venta estándar). Los valores válidos dependen del catálogo de tipos de documento en el S/4 del cliente.
- `salesOrganization`: Código de la organización de ventas en S/4 (p.ej., `"1000"`, `"DPDO"`). Forma parte de la clave de área de ventas.
- `distributionChannel`: Canal de distribución (p.ej., `"10"` venta directa, `"20"` distribuidor). Forma parte de la clave de área de ventas.
- `division`: División de productos (p.ej., `"00"` todas, `"01"` línea A). Forma parte de la clave de área de ventas. Combinados con `salesOrganization` y `distributionChannel` definen el área de ventas en S/4.
- `salesPersonPartnerFunction`: Función de interlocutor (partner function) con la que viaja el vendedor en la oferta. Típicamente `"VE"` (vendedor / Account Executive). Su valor depende de cómo el cliente haya configurado sus roles en S/4.
- `priceConditionType`: Tipo de condición de precio SAP. Normalmente `null`: si se deja nulo, S/4 valorizará la oferta con sus propios registros de condición de precios en lugar de que la integración le imponga un precio fijo.
- `quotationTypeBySalesArea`: Tabla opcional con la clase de documento según el área de ventas, para tenants cuya clase cambia por sociedad o canal. Las claves son `"ORG/CANAL"` (p.ej. `"1000/20"`) o solo `"CANAL"` (p.ej. `"20"`), y el valor es la clase. Se normaliza quitando espacios y pasando la clave a mayúsculas; el canal NO se re-normaliza, así que `"2"` nunca coincide con `"02"`. Las entradas con clave o valor vacío se descartan. **Orden de resolución:** (1) la clase que traiga el mapeo del negocio (`SalesQuotationType`); (2) la entrada `"ORG/CANAL"`; (3) la entrada `"CANAL"`; (4) `quotationType`. La organización y el canal que se buscan son los del mismo negocio (mapeo primero, después esta configuración). **Ausente o vacía, todo queda como antes** (solo cuenta el mapeo del negocio y `quotationType`), por lo que no cambia ningún otro tenant. Solo se usa al **crear** la oferta: editarla (`updateQuotation`) no envía la clase, porque no se puede cambiar. Los códigos son del cliente y salen de su catálogo de clases de SAP, no de la integración. Para apagarla, quitar la clave.

Solo aplica a SAP S/4HANA.

{ "key": "s4SalesDocument", "value": {
    "quotationType": "AGN",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "division": "00",
    "salesPersonPartnerFunction": "VE",
    "priceConditionType": null
}}

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "division": "00",
    "quotationTypeBySalesArea": { "1000/20": "ZQ02", "2000/10": "ZQ03", "20": "ZQ04" }
}}

Opción `incotermCheck` (incoterm obligatorio en exportación): opcional y **apagada por defecto**; solo `"enabled": true` la enciende. Con ella encendida, una cotización cuyo canal esté en `distributionChannels` y cuya organización de ventas no esté en `exceptSalesOrganizations` se rechaza si no trae incoterm, **antes** de crear o extender el cliente y antes de llamar a SAP por la cotización: el vendedor recibe una nota clara y no se genera número de SAP. El incoterm se lee del campo mapeado `IncotermsClassification` del mapeo deal/orders-quotations, así que ese mapeo tiene que existir. `distributionChannels` (por defecto `["02"]`) se compara tal como se escribe: SAP devuelve `"02"`, así que `"2"` nunca coincide. `exceptSalesOrganizations` (por defecto vacía) se pasa a mayúsculas. La organización y el canal son los mismos que usa la cabecera (mapeo del negocio primero, después esta configuración, y `quotationTypeBySalesArea` no interviene). Solo aplica a la **creación** de la cotización. Para apagarla, quitar la clave o poner `enabled` en `false`. Ejemplo (códigos inventados):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "division": "00",
    "incotermCheck": { "enabled": true, "distributionChannels": ["20"], "exceptSalesOrganizations": ["2000", "3000"] }
}}

Option `salesPersonCheck` (salesperson required): optional and **off by default**; only `"enabled": true` turns it on. With it on, creating a quotation is rejected, with a clear note on the deal and no retries, when the deal has no owner or when the owner has no SAP personnel number (no OwnerMapping, or an OwnerMapping without `sapOwnerId`). The check runs next to the validity and incoterm checks, **before** the customer is created or extended and before any call to SAP. When the OwnerMapping already carries the owner name (`hubspotOwnerName`), the message includes it; no extra call is made for it. A failure while reading the OwnerMapping is not a rejection: it is a technical error and the event is retried. Off or absent, a quotation without a resolvable salesperson goes out without one, as before. It only applies to quotation **creation** (editing is unchanged) and to S/4. To turn it off, remove the key or set `enabled` to `false`. Example (invented values):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "division": "00",
    "salesPersonCheck": { "enabled": true }
}}

Opción `headerDates` (fechas de cabecera de la cotización): opcional y **apagada por defecto**; solo `"enabled": true` la enciende. Con ella encendida, al **crear** la cotización se envían además `SalesQuotationDate`, `PricingDate`, `BindingPeriodValidityStartDate` y `CustomerPurchaseOrderDate` con la fecha del día (formato `AAAA-MM-DDT00:00:00`). Algunos esquemas de precios de SAP no determinan la condición de precio de una cotización cuando esas fechas faltan. La fecha del día es la del calendario en la zona horaria `timeZone` (nombre IANA, p. ej. `"America/Costa_Rica"`), no la de UTC, que en la noche ya es la del día siguiente. `timeZone` es obligatoria y no tiene valor por defecto: si falta o no es válida, el evento falla con un mensaje claro en vez de mandar una fecha equivocada. Un valor que el mapeo del negocio ya traiga para alguno de esos campos se respeta. La fecha de entrega (`RequestedDeliveryDate`) y el fin de validez (`BindingPeriodValidityEndDate`) no cambian: siguen saliendo del mapeo del negocio (fecha de cierre). La **edición** de la cotización no usa esta opción. Con la clave apagada o ausente el cuerpo es idéntico al de siempre. Para apagarla, quitar la clave o poner `enabled` en `false`. Ejemplo (valores inventados):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "division": "00",
    "headerDates": { "enabled": true, "timeZone": "America/Costa_Rica" }
}}

Options `priceUnit` and `quantityUnit` (units of the quotation lines): two independent, optional options, both **off by default**; only a literal `"enabled": true` turns each one on. Without them SAP defaults the manual price condition to the pricing unit of the automatic price record (for example per 1000 KG) and the line to the material's sales unit (for example a box of 22.68 kg), so a rate of 1.02 meant for one kilo is priced as 1.02 per 1000 KG on one box and the net value is wrong.
- `priceUnit`: the price condition (`priceConditionType`) is sent with `ConditionQuantity: "1"` and `ConditionQuantityUnit: <unit>`, so the rate is per ONE unit.
- `quantityUnit`: the item is sent with `RequestedQuantityUnit: <unit>`, so the quantity is expressed in that same unit.

The unit is never configured and never hard-coded: it is the `ConditionQuantityUnit` of the price condition record (the `s4PriceList.conditionType` condition, `ZPR0` by default, or `priceConditionType` when set) that SAP uses for the automatic price of that material. The record is chosen with the same rules as the line item price sync (the customer's price list, then the default list of the sales area from `s4PriceList`, then the product default; with `s4PriceList.customerPrice` on, the customer's own price first), for the sales organization, distribution channel and customer of the quotation. A record whose currency differs from the deal currency still provides its unit. It is read once per deal, only when at least one option is on (the customer sales area plus two reads per distinct material); with both off no extra call is made and the body sent to SAP is identical to before.

Fallback: when no applicable record exists, the record has no unit, a read fails or `s4PriceList` is not configured, that line is sent exactly as before (no unit is invented), a warning is logged and it is stored in the event's `sapAudit.responseSap.warnings`. A failed lookup never fails the quotation.

Editing a quotation: with `priceUnit` on, the price PATCH also sends `ConditionQuantity` and `ConditionQuantityUnit`, and the comparison with what SAP holds includes the pricing unit (1.02 per 1000 KG is not 1.02 per 1 KG, so it is patched even if the amount is equal). With `quantityUnit` on, the item PATCH also sends `RequestedQuantityUnit`, and a different unit on the item is also patched. Lines added while editing carry the same units as on creation. With `priceUnit` on, the price element compared and edited (and the one the stored link prices are read from) is the manual one (`ConditionIsManuallyChanged`) when the item has an automatic and a manual one of the same condition type, even if no unit was found for the material; it falls back to the first element when none is flagged manual. With `priceUnit` off the first element of the condition type is used, exactly as before these options existed (`quantityUnit` alone does not change this). If SAP refuses to change a unit on an existing item, that SAP error fails the event as any other SAP error. To turn an option off, remove its key or set `enabled` to `false`. Example (invented values):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "division": "00",
    "priceConditionType": "ZPR0",
    "priceUnit": { "enabled": true },
    "quantityUnit": { "enabled": true }
}}

Opción `deleteQuotation` (eliminar la cotización de un negocio): opcional y **apagada por defecto**; solo `"enabled": true` la enciende. Habilita el evento `deleteQuotation` (ruta `POST /webhooks/hubspot/deleteQuotation`, mismo payload de negocio que `updateQuotation`). Con la opción apagada o ausente la ruta responde 404 y no se guarda ni se encola nada; Business One no la tiene.
- Elimina **solo** la cotización enlazada al negocio en `SapDocumentLinks` (tipo `quotation`); nunca un número que mande HubSpot. Si SAP la eliminó, o ya no existía, se libera el enlace, el evento `createQuotation` completado del negocio pasa a `released` (queda como historial, con el número y la fecha en `payload.quotationDeleted`, y deja de ocupar el cupo de deduplicación, así que el negocio puede crear otra cotización) y se vacían en el negocio las propiedades que reciben `DocEntry` y `DocNum` (las del mapeo del negocio, las mismas que escribe la creación).
- "Ya no existía" es **solo** un 404 de OData sobre la propia cotización; cualquier otro 404 (por ejemplo una ruta de servicio equivocada) es un fallo y no toca el enlace.
- Si SAP rechaza el borrado, o no responde, no se toca el enlace ni las propiedades. Solo se reintentan las caídas (timeout, error de conexión, 5xx) con la maquinaria de reintentos de siempre; un rechazo (4xx) es permanente. Un 412 (la cotización cambió entre la lectura y el borrado) se reintenta leyendo de nuevo; nunca se fuerza con `If-Match: *`.
- No se solapa con una creación o actualización del mismo negocio que siga en curso (más antigua y en `waiting`, `inprocess` o `sap_order_created`): el borrado espera como un reintento.
- Notas en el negocio (una por resultado final; los reintentos intermedios no escriben nada), con las mismas reglas de `requireMessageHS` que el resto de notas (si está apagado no se escribe ninguna) y sin devolver la etapa del negocio ni publicar el estado de integración: éxito ("La cotización N se eliminó en SAP. Para crear otra, vuelve a enviar el negocio."), negocio sin cotización ("Este negocio no tiene una cotización creada en SAP, no hay nada que eliminar."), rechazo ("SAP no permitió eliminar la cotización N. La cotización sigue activa en SAP." más "Mensaje de SAP: ..."), SAP sin respuesta tras agotar los reintentos ("SAP no respondió. La cotización sigue activa en SAP. Intenta eliminarla más tarde.").
- **No verificado contra SAP:** el `$metadata` de `A_SalesQuotation` permite el DELETE y la propiedad `LastChangeDateTime` exige `If-Match` con el ETag débil (se lee con un GET justo antes), pero **no se ejecutó ningún DELETE real**. Por eso los textos de error de SAP al borrar (por ejemplo cuando la cotización ya tiene un pedido u otro documento posterior) no se conocen y no se interpretan: el rechazo se muestra con el mensaje de SAP tal cual. Tampoco está comprobado el código de error OData exacto de una cotización inexistente (se exige un 404 con cuerpo de error OData).

Example (invented values):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "deleteQuotation": { "enabled": true }
}}

Opción `creditLimitNotice` (aviso de crédito al crear una cotización): opcional y **apagada por defecto**; solo `"enabled": true` la enciende. Solo aplica a SAP S/4HANA (Business One no cambia). Con la opción apagada o ausente no se hace ninguna llamada extra a SAP ni se escribe nada en el negocio.
- `creditSegment`: segmento de crédito de SAP contra el que se compara (por ejemplo `"ZGMQ000"`). Es configuración, nunca va en el código. Con la opción encendida y sin segmento no se revisa nada y se registra un aviso.
- Qué hace: después de crear la cotización **y** de guardar su enlace, compara el monto con el crédito DISPONIBLE del cliente (`CreditLimitAmount - StaticCreditExposureAmount - DynamicCreditExposureAmount`, de `CreditExposure`). Si el monto es mayor que 0 y **mayor** que lo disponible, deja UNA nota de aviso en el negocio. Nunca bloquea: la cotización se crea igual. Igual al disponible no avisa; un límite de 0 sí avisa. Un cliente sin cuenta de crédito en ese segmento no recibe nota. Se compara en centavos. No se considera si la cuenta está bloqueada.
- Moneda: los importes de crédito vienen en la moneda del segmento. Si la cotización está en otra moneda se convierte con la última tasa de tipo `M` de SAP (`C_CrcyExchangeRateTrend`), y la nota muestra la tasa y su fecha. Sin tasa válida (no hay fila, o no es un número mayor que 0) no se calcula, no hay nota y queda en el log y en la auditoría. La dirección de la tasa (`monto en moneda del segmento = monto / tasa`) solo está verificada para DOP, GTQ y CRC hacia USD.
- **Monto sin impuestos:** se compara `TotalNetAmount` de la cotización, el valor NETO de SAP (antes de impuestos). Solo se verificó en una cotización sin impuestos; con IVA el total real es mayor que lo comparado. La nota dice "sin impuestos". No se intenta sumar el impuesto.
- Llamadas extra a SAP por cotización: 1 lectura de `CreditExposure`; +1 de tasa de cambio si la moneda del documento difiere de la del segmento; +1 lectura de la cotización (`$select=TotalNetAmount,TransactionCurrency,TotalCreditCheckStatus`) solo si la respuesta de la creación no trae el monto o la moneda (no verificado que la traiga). Un cliente sin cuenta de crédito cuesta solo la primera.
- La nota sigue las reglas de `requireMessageHS` (apagado: no se escribe). Una sola por cotización: un reintento del evento encuentra el enlace ya guardado y no repite nada. Si algo falla (lectura de SAP, tasa, nota) la cotización queda válida, el evento no se reintenta ni se marca fallido, y el fallo queda en el log y en `sapAudit.responseSap.creditLimitNotice` (`outcome`, importes, y `totalCreditCheckStatus` con su origen, para saber si SAP hace su propia revisión de crédito).
- No aplica a la edición (`updateQuotation`).

Example (invented values):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "creditLimitNotice": { "enabled": true, "creditSegment": "ZGMQ000" }
}}

Option `priceFloorNotice` (minimum price warning when creating a quotation): optional and **off by default** (the key is absent); only `"enabled": true` turns it on. S/4HANA only (Business One does not change). Off or absent: no extra SAP call and nothing is written on the deal.
- Settings (configuration, never code): `maxDiscountPercent` (general) and, optionally, `maxDiscountPercentBySalesOrganization` (`{ "ORG": percent }`, keys compared upper-cased). A percentage must be a finite number from 0 to 100 (0 is valid: nothing below list); anything else is treated as not configured, and an invalid per-organization entry is dropped. The key is the SAP **sales organization** of the quotation (deal mapping first, then the config default, the same resolution `quotationTypeBySalesArea` and the header use); it is the only company-level key known when the quotation is built. An organization without an entry uses `maxDiscountPercent`.
- Enabled but no usable percentage (neither general nor for the organization): nothing is checked, no SAP read is made, and a warning is logged (`outcome: skipped_no_percent` in the audit).
- What it does: after the quotation is created **and** its link is saved (before the HubSpot write-back), each line is compared with `SAP list price * (1 - percent / 100)`. A line is flagged only when its final price is strictly **below** that minimum (equal does not warn). All flagged lines go in ONE note on the deal with, per line, the product, the price, the minimum and the difference. It never blocks: the quotation is created anyway.
- Prices: the "final price" is the manual price condition actually sent on the item; the "list price" is the one `resolveS4PriceForMaterial` selects (the same record selection the price sync and the unit lookup use). Both are compared as the price of ONE unit: with `priceUnit` on the item carries `ConditionQuantity 1`, so the rate is the unit price; without it SAP prices the rate per the pricing unit of the list record, so the rate is divided by that record's quantity.
- Skipped lines (no warning): no price sent (SAP priced it), no SAP list price, a non-positive list price, or a list price in a currency different from the line currency (never converted; the line currency is the item's `ConditionCurrency`, else the quotation `TransactionCurrency`, and an unknown one is not compared).
- Extra SAP calls per quotation: one read of the customer sales area plus, per distinct priced material, the same two condition-record reads the unit lookup makes. The note follows `requireMessageHS` (off: not written). If anything fails (SAP read, note) the quotation stays valid, the event is not retried or failed, and the detail is in the log and in `sapAudit.responseSap.priceFloorNotice` (`outcome`, `belowMinimum`, warnings).
- With `s4PriceList.currencyConversion` and/or `s4PriceList.quantityScales` on, the list price is adjusted the same way the price sync priced the line, in this order: (1) quantity tier (the tier of the line quantity, from the scale of the same record; any fallback keeps the record list price), (2) conversion to the line currency with the SAP rate and `maxRateAgeDays`, (3) the maximum discount percentage. Without a usable conversion rate (missing, invalid, stale or the read fails) the line is not compared and no warning is written, exactly as when the option is off, and the reason is logged (`no_usable_exchange_rate`, `exchange_rate_reader_missing`, plus the scale reason codes of `quantityScales`). With both options off nothing changes: no extra read and a list price in another currency is skipped. Extra SAP calls only with the options on: one scale read per distinct material (`quantityScales`) and one rate read per needed currency (`currencyConversion`). The audit (`priceFloorNotice.listPriceAdjustments`) records the scale reason and the conversion per material.
- Does not apply to editing (`updateQuotation`).

Example (invented values):

{ "key": "s4SalesDocument", "value": {
    "quotationType": "ZQ01",
    "salesOrganization": "1000",
    "distributionChannel": "10",
    "priceConditionType": "ZPR0",
    "priceFloorNotice": {
        "enabled": true,
        "maxDiscountPercent": 10,
        "maxDiscountPercentBySalesOrganization": { "2000": 15 }
    }
}}

Detalle: s4BusinessPartnerCreation
Controla cómo se arma el payload de creación del cliente (BusinessPartner, Customer) en SAP S/4HANA cuando el cliente no existe en el sistema. Los códigos de grupo, rol, sociedad, grupo de cuentas y lista de precios los define el equipo funcional de SAP del cliente, no la integración. Solo aplica a SAP S/4HANA.

- `findFallbackField`: Campo de SAP por el que se busca al cliente si el campo primario (`defaultFindSAP`) no da resultado. Acepta la notación con punto de las navegaciones de OData. El caso típico es la identificación fiscal: `"to_BusinessPartnerTax.BPTaxLongNumber"`, que es la tabla de números fiscales del socio de negocio. Ojo: `to_Customer.BPTaxLongNumber` NO existe en este servicio (la entidad de cliente solo ofrece `TaxNumber1` a `TaxNumber5`).
- `duplicateCheck.rejectLinkedElsewhere`: Opcional, apagado por defecto. Solo actúa con `duplicateCheck.byTaxNumber: true`. Cuando el número fiscal de una empresa sin `idsap` pertenece a un cliente de SAP que otra empresa de HubSpot ya tiene en `idsap`, la oferta se rechaza con el nombre de esa empresa, antes de escribir en SAP. Si nadie más lo tiene, se vincula como siempre. En ofertas de persona física busca entre contactos. Sin la clave, las dos empresas quedan vinculadas al mismo cliente, como antes.
- `creditTermsCheck`: Opcional, apagado por defecto. Rechaza a un cliente cuya condición de pago es a crédito y que no tiene en SAP el rol que marca el crédito aprobado. Son dos opciones independientes; solo un `true` literal enciende cada una, y sin ellas ningún tenant cambia de comportamiento:
  - `cashTerms`: Lista de condiciones de pago de CONTADO (p.ej. `["ZV01"]`). Cualquier condición que no esté en la lista se considera a crédito. Se compara sin espacios ni mayúsculas. Nunca va en el código. Si una opción está encendida y la lista falta o está vacía, la validación NO se aplica (nunca se rechaza a todos) y se registra un aviso.
  - `creditRole`: Rol de socio de negocio que marca el crédito aprobado. Por defecto `"UKM000"`.
  - `newCustomers.enabled`: Opción 1. Antes de crear un cliente nuevo mira la condición de pago (`CustomerPaymentTerms` del área de ventas) y los roles del payload ya armado. Sin llamadas extra a SAP; si rechaza, no se crea ni el cliente ni la cotización. Las personas (`personDefaults`) siguen la misma lista: si su condición por defecto no está en `cashTerms` y sus roles no incluyen `creditRole`, TODA persona nueva se rechaza; agrega esa condición a `cashTerms` si es de contado.
  - `existingCustomers.enabled`: Opción 2. Con un cliente que ya existe, toma su condición de pago en el área de ventas del documento de los datos que ya lee `extendExisting` (no agrega ninguna consulta de área de ventas), así que **requiere `extendExisting.enabled`**; sin esos datos no se valida, se registra un aviso y la marca `creditTermsCheck: skipped` queda en la auditoría. Solo si la condición es a crédito hace UNA consulta a `A_BusinessPartnerRole` por el rol; sin fila se rechaza antes de extender al cliente y de crear la cotización.
  - Condición de pago vacía: no se rechaza (no hay nada que evaluar y la integración nunca inventa una).
  - Fallo de la consulta de rol (opción 2): nunca se interpreta como "sin rol". Se falla cerrado: no se crea la cotización y el error se relanza sin cambios, de modo que las caídas de SAP (timeout, conexión, 5xx) se reintentan por lote y, agotados los reintentos, aparece la nota de fallo normal; otros errores (403, 4xx) son permanentes con la nota de fallo normal. El mensaje de "sin crédito" solo sale cuando SAP respondió y no hay fila.
  - La nota para el vendedor es el propio mensaje del rechazo y se escribe una sola vez, en el fallo final.

- `defaults`: Sub-objeto con valores por defecto para cada entidad del alta:
  - `BusinessPartner`: Campos comunes del socio de negocios (p.ej., `"BusinessPartnerCategory"` — `"2"` es organización —, `"BusinessPartnerGrouping"`, que determina el rango de numeración del cliente).
  - `BusinessPartnerRole`: Lista de códigos de rol a asignar (p.ej., `["FLCU00", "FLCU01"]`: `FLCU00` es interlocutor comercial de finanzas y `FLCU01` cliente de ventas).
  - `Customer`: Datos específicos del cliente como cliente (p.ej., `"CustomerAccountGroup"`, `"CustomerClassification"`).
  - `CustomerCompany`: Datos a nivel de sociedad (p.ej., `"CompanyCode"`, `"ReconciliationAccount"`). Define cómo el cliente se asocia a la estructura financiera de SAP.
  - `CustomerSalesArea`: Datos del cliente en la combinación de área de ventas (p.ej., `"Currency"`, `"PriceListType"`). La organización de ventas, el canal y la división NO se ponen acá: salen del área de ventas del documento que se está creando.

{ "key": "s4BusinessPartnerCreation", "value": {
    "findFallbackField": "to_BusinessPartnerTax.BPTaxLongNumber",
    "defaults": {
      "BusinessPartner": {
        "BusinessPartnerCategory": "2",
        "BusinessPartnerGrouping": "ZC01"
      },
      "BusinessPartnerRole": ["FLCU00", "FLCU01"],
      "Customer": {
        "CustomerAccountGroup": "ZC01"
      },
      "CustomerCompany": {
        "CompanyCode": "1000",
        "ReconciliationAccount": "0000110000"
      },
      "CustomerSalesArea": {
        "Currency": "GTQ",
        "PriceListType": "ZC"
      }
    }
}}

Detalle: defaultFindSAP
Campo de SAP por el que se busca al cliente de forma primaria. Si la búsqueda por este campo no devuelve un cliente, se reintenta con el campo definido en `findFallbackField` de `s4BusinessPartnerCreation` (solo en S/4). El valor por defecto es `"EmailAddress"` y aplica a SAP Business One; para tenants de SAP S/4HANA el campo debe corresponder a la estructura de datos del socio de negocio en ese sistema (p.ej., `"BusinessPartner"` para buscar por código de cliente, `"OrganizationBPName1"` para buscar por razón social). Un tenant de S/4HANA que se quede con el `"EmailAddress"` heredado no busca nada: ese campo no existe en el socio de negocio, así que toda oferta cae al campo de respaldo o crea un cliente nuevo.

{ "key": "defaultFindSAP", "value": "BusinessPartner" }

Detalle: dropdownOptionsSync
Qué listas desplegables de HubSpot se llenan con datos maestros de SAP B1, y de dónde salen. Solo B1: en un tenant S/4 la tarea se salta con un warning. La corre una ClientConfig con `taskType: "DROPDOWN_OPTIONS"` (no toca ningún registro del CRM, solo la definición de la propiedad). Cada entrada de `sources` lee una colección del Service Layer y arma una lista de opciones; `fields` NO son propiedades de HubSpot sino campos de SAP: la tarea busca los FieldMappings activos de esa credencial cuyo `sourceField` coincida, y escribe las opciones en el `targetField` de cada uno, en todos los objectType donde esté mapeado. Un campo sin FieldMapping queda con warning `DROPDOWN_FIELD_WITHOUT_MAPPING` y no escribe nada.
`valueField` es el valor interno de la opción (tiene que ser el mismo que el sync manda al CRM) y la etiqueta sale de `labelField` (un campo) o de `labelFields` (varios campos unidos por `labelSeparator`, que por default es un espacio; las partes vacías se descartan). Sin etiqueta la opción se muestra con su propio valor. HubSpot no tiene "agregar una opción": el PATCH reemplaza la lista completa, así que las opciones que SAP ya no devuelve se conservan con `hidden: true` (los registros históricos siguen leyéndose, pero nadie puede volver a elegirlas) y el límite duro son 1000 opciones por propiedad. `enabled: false` apaga todo sin borrar la configuración.

{ "key": "dropdownOptionsSync", "value": {
    "enabled": true,
    "sources": [
      {
        "serviceLayerPath": "/SalesPersons",
        "query": { "$filter": "Active eq 'tYES'" },
        "valueField": "SalesEmployeeCode",
        "labelField": "SalesEmployeeName",
        "fields": ["SalesPersonCode"]
      },
      {
        "serviceLayerPath": "/EmployeesInfo",
        "query": {
          "$filter": "Active eq 'tYES'",
          "$select": "EmployeeID,FirstName,MiddleName,LastName"
        },
        "valueField": "EmployeeID",
        "labelFields": ["FirstName", "MiddleName", "LastName"],
        "fields": ["DocumentsOwner"]
      }
    ]
}}

Detalle: selectedWarehouseStock
Muestra en una sola propiedad del line item el stock (`InStock` crudo de SAP B1, sin sumar ni transformar) de la bodega que el asesor elige en una lista desplegable. Solo B1. Cuando cambia la propiedad `selectedWarehouseProperty` desde la interfaz de HubSpot, el webhook consulta el item en SAP y escribe el número en `stockProperty`; si se borra la selección, la propiedad se limpia (nunca se escribe 0). Es un evento que la estrategia de precios descarta como no soportado, así que los flujos de precios no cambian. Si SAP falla, el webhook responde error para que HubSpot reintente, se limpia `stockProperty` y se deja una nota en el negocio (respeta `requireMessageHS`). Apagado (`isActive` distinto de `true`), ausente o con una propiedad vacía: no hay llamadas extra a SAP ni escrituras. Si el asesor elige la bodega en el formulario de creación, el valor nace con el line item y no hay cambio de propiedad: por eso también se atiende `line_item.creation` (lee el line item y, solo si la propiedad selectora trae valor, escribe el stock; si está vacía no hace nada). Las suscripciones `line_item.propertyChange` de la propiedad selectora y `line_item.creation` se crean en la app de HubSpot después de desplegar y antes de activar. Las opciones de la lista salen de `dropdownOptionsSync` (fuente `/Warehouses`).

{ "key": "selectedWarehouseStock", "value": {
    "isActive": true,
    "selectedWarehouseProperty": "bodega_seleccionada",
    "stockProperty": "stock"
}}

Detail: s4SelectedWarehouseStock.autoStock (S/4 line item prices flow)
Opt-in mode (off by default) of the existing `s4SelectedWarehouseStock` document: the advisor does not pick a warehouse. With `autoStock.isActive` set to the boolean `true`, every line item of the deal gets (a) ONE total number in `totalProperty` (default `stock_total`) and (b) a text in `batchDetailProperty` (default `lotes_detalle`) with one line per plant / warehouse / batch, sorted by earliest expiry (undated batches last): `P100 - W01 - B-001 - vence 2028-12-01 - 26,000` (`sin fecha` when the batch has no expiry date; quantities with comma thousands and up to 3 decimals). While the block is on, the selection flow (`selectedWarehouseProperty` / `stockProperty` / `batchExpiry`) is not used, and those two properties become optional in the document. Rules: the plant is the deal's sales organization uppercased as is (`plantBySalesOrganization` does NOT apply and any warehouse chosen on the line is ignored); only storage locations listed in `allowedWarehousesByPlant[plant]` count, a plant without a list counts all of them, and a stock row with an empty storage location only counts when the plant has no list; only free-use stock (type `01`) counts, never quality, blocked or special stock, and rows with quantity <= 0 are ignored; no stock writes `0` and an empty detail; a product without batches gets its total and an empty detail. `batchFilterByPlant` (optional, per plant) restricts the batches: `include` keeps only those, `exclude` drops those, if both are given `include` is applied first and then `exclude`; names are compared case-insensitively and trimmed; it applies to total and detail, and rows without a batch are never filtered. `includeExpired` (default `false`): expired batches (expiry before today) are hidden from the detail AND left out of the total, so both always match; with `true` they are printed as `P100 - W01 - B-000 - VENCIDO 2024-01-31 - 100` and summed. Lines the price sync skips (no SAP price condition, or a price currency that differs from the deal currency) also get the total and the batch detail, as long as they have an id and an `hs_sku`, even when no line of the deal has a price; on those lines ONLY these two properties are written (price, quantity, currency, the deal amount and the price note are not touched), in a separate HubSpot update after the price write, and a failure of that write is logged and audited without changing the price result. If S/4 does not answer, nothing is written and the existing HubSpot values are kept. Both properties must exist and be writable on line items; a missing one is skipped with a warning in the audit. Only S/4.

{ "key": "s4SelectedWarehouseStock", "value": {
    "isActive": true,
    "allowedWarehousesByPlant": { "P100": ["W01"] },
    "autoStock": {
      "isActive": true,
      "totalProperty": "stock_total",
      "batchDetailProperty": "lotes_detalle",
      "includeExpired": false,
      "batchFilterByPlant": { "P100": { "exclude": ["B-999"] } }
    }
}}

Detail: s4SelectedWarehouseStock.stockNotices (S/4 line item prices flow, autoStock mode)
Two opt-in notices (both off by default) written as a HubSpot note on the deal, in the seller's words (no codes, no technical text). They sit in the same `s4SelectedWarehouseStock` document, next to `autoStock`, and only work while `autoStock` is active; each switch is on only with the literal boolean `true` under `enabled`. Without the block, or with any other value, nothing changes for the tenant: no note, no extra read, same audit.
- `noStock` (INV-09, "sin stock"): SAP answered and the product has NO available stock in the allowed warehouses of the plant (total 0, empty detail, exactly as autoStock already writes it). The note says which products and which company (the plant, = the deal's sales organization). Counts what autoStock counts: free-use stock, allowed warehouses, no expired batches (unless `includeExpired`).
- `unavailable` (INV-10, "inventario no disponible por el momento"): the stock read failed with a timeout, a connection error or a 5xx reply. The price is written as always, the quotation is not blocked, and the stock properties are neither cleared nor written as 0 (the previous values stay). The note says the stock shown may not be up to date. A 4xx reply, or any error that is not a SAP communication failure, does not count as "SAP did not answer" and gets no note.
Both are ONE note per event, however many lines are affected, listing each product once (up to 15, then "y N más"). They reuse the price-note notifier, so they need `requireMessageHS` on, like the price notes. The same notice is not written again when the previous price event of the deal already wrote it (same kind, plant and set of products); it is written again when the set changes, when it went away and came back, or when the previous note was not really created. A failed note is logged and audited (`selectedWarehouseStock.stockNotice.noteWritten`) and never fails the price or the stock. If SAP is down so completely that the price cannot be read either, the run fails before the stock is read. With `unavailable` on, and only when the cause is that SAP did not answer (timeout, connection error or 5xx on a recorded SAP call; never a 4xx, a code error or a HubSpot failure), the existing price failure note gets one more paragraph saying SAP did not respond, the inventory could not be checked and the stock shown may be out of date: still ONE note, not two. The failure itself is unchanged (same error, same audit, no price or stock write, HubSpot still redelivers). Because HubSpot redelivers a failed event, the repeats of that same outage are not written again once the note was really created (the price failure note included, for that tenant only); it is written again after a successful event or if the previous note failed. With the option off the price failure note is exactly what it was.

{ "key": "s4SelectedWarehouseStock", "value": {
    "isActive": true,
    "autoStock": { "isActive": true },
    "stockNotices": {
      "noStock": { "enabled": true },
      "unavailable": { "enabled": true }
    }
}}
