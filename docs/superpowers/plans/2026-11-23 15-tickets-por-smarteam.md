# 15. Tickets creados por Smarteam a nombre del cliente (P1 a P6)

Pedido del front, plan 5d (`docs/plans/2026-11-23-panel-tickets-por-smarteam.md`). Reglas comunes
en [`00-reglas-generales.md`](00-reglas-generales.md). Extiende [`02-soporte.md`](02-soporte.md).

Para qué: hay clientes que no usan el panel y piden soporte por WhatsApp, correo o llamada. Hoy
Smarteam tenía que entrar con un usuario "cliente" propio en cada empresa para registrar el
ticket. Con esto, **cualquier cuenta Smarteam crea el ticket a nombre de la empresa** desde la
Bandeja.

## P1. Endpoint

`POST /staff/tenants/:tenantKey/tickets`

- Permiso: **`staff.tickets`** (lo tienen todas las cuentas Smarteam; no hay permiso nuevo).
- Solo cuentas Smarteam; una cuenta de cliente → 403 `forbidden`.
- `tenantKey` inexistente → 404 `not_found` (igual que el resto de `/staff/tenants/:tenantKey`).
  Una empresa suspendida sí se acepta.
- Exige `X-Panel-Request: 1`.
- **Multipart**, igual que `POST /tickets` del cliente (D6): `title`, `description`, `category`,
  `contextType?`, `contextId?`, imágenes en `images` (repetido), más:

| Campo         | Reglas                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------- |
| `requestedBy` | Opcional. Texto libre, recortado, **máx. 120**. Vacío → `null`. Quién lo pidió y por dónde ("María López, por WhatsApp"). |

- Mismas validaciones y errores que el del cliente (título, descripción, categoría, imágenes).
- **Contexto** (`contextType` + `contextId`): se busca en el tenant **de la ruta**; si no está
  ahí → 404 `not_found`, igual que hoy.
- Respuesta **201** con el **detalle de Smarteam** del ticket (la misma vista de
  `GET /staff/tenants/:tenantKey/tickets/:id`). El front solo usa `id` y `code`.

Forma sugerida: `StaffTickets.create({ user, tenantKey, fields, images })` reutilizando la
validación y el guardado de `ClientTickets.create` (extraer lo común a `ticketCommon.js`).

## P2. Cómo se guarda

Es un ticket normal **de la empresa**: mismo contador y mismo código (`DISTELSA-0004`), misma
colección `Tickets` del tenant. Diferencias con uno creado por el cliente:

| Campo                  | Valor                                                                          |
| ---------------------- | ------------------------------------------------------------------------------ |
| `createdBy`            | `{ userId, name, role: null, accountType: 'smarteam' }` (la cuenta Smarteam).  |
| `requestedBy`          | El texto de P1 o `null`.                                                       |
| `status`               | `abierto`.                                                                     |
| `statusHistory[0]`     | `{ from: null, to: 'abierto', byType: 'smarteam', byName, at }`.               |
| `firstResponseAt`      | **`openedAt`**: la primera respuesta queda cumplida al crear (P4).             |
| `lastPublicAuthorType` | `smarteam` → el cliente lo ve **con novedad** (`hasNews: true` de su lado).    |
| `staffLastSeenAt`      | `openedAt` (para Smarteam no es novedad).                                      |
| `clientLastSeenAt`     | `null`.                                                                        |

Después se comporta como cualquier ticket: el cliente puede responder y reabrir; Smarteam
responde, cambia estado y resuelve. (Al abrir el detalle en `abierto`, el front lo pasa a
`en_progreso`, como ya hace.)

## P3. Vistas: dos campos nuevos

En **todas** las vistas de ticket (lista y detalle, del cliente y de Smarteam):

```json
{
  "createdBy": { "name": "Deiver Acuña", "role": null, "accountType": "smarteam" },
  "requestedBy": "María López, por WhatsApp"
}
```

- `createdBy.accountType`: `"cliente"` o `"smarteam"`. Los tickets ya guardados (sin el campo)
  salen como **`"cliente"`**.
- `requestedBy`: texto o `null`. El cliente también lo ve (es información de su empresa).
- El front muestra "Abierto por Deiver Acuña (Smarteam) · Solicitado por María López, por
  WhatsApp" y no manda avisos de "ticket nuevo" al resto de Smarteam por estos tickets.

## P4. Métricas y SLA

- **Mediana de primera respuesta** (`totals.medianFirstResponseSeconds` y
  `byTenant[].medianFirstResponseSeconds`): **excluir** los tickets con
  `createdBy.accountType === 'smarteam'`. Nacen con 0 s y bajarían la mediana artificialmente.
- `openWithoutFirstResponse`: no los cuenta (ya tienen `firstResponseAt`).
- Todo lo demás (resueltos, tiempos de resolución, rangos, por categoría, por empresa,
  reabiertos, abiertos) los incluye **como cualquier ticket**.
- SLA del front: como `firstResponseAt` viene con valor, solo corre la meta de resolución.

## P5. Auditoría

Acción nueva en `PanelAuditLogs`: `ticket.created_by_staff`, con el actor (cuenta Smarteam) y
`details` = `{ tenantKey, ticketId, code, hasRequestedBy }`. Sin el título, la descripción ni el
texto de `requestedBy`.

## P6. Pruebas que esperamos

- Cuenta Smarteam crea en la empresa de la ruta: código y contador de esa empresa, `createdBy`
  con `accountType: 'smarteam'`, `firstResponseAt === openedAt`, `hasNews` verdadero para el
  cliente y falso para Smarteam.
- Cuenta de cliente → 403; `tenantKey` inexistente → 404; contexto de otra empresa → 404.
- `requestedBy`: opcional, recortado, vacío → `null`, más de 120 → 400.
- Vistas: `createdBy.accountType` y `requestedBy` en lista y detalle de ambos lados; tickets
  viejos → `"cliente"` y `null`.
- Métricas: un ticket creado por Smarteam no cambia la mediana de primera respuesta y sí cuenta
  en resueltos y abiertos.
- Queda la entrada `ticket.created_by_staff` en la auditoría.

## Despliegue

Front y backend juntos: el botón "Nuevo ticket" de la Bandeja depende de P1.

## Ejecución (backend, plan 13)

Archivos:

- Dominio: `src/domain/panel/tickets.js` (`TICKET_LIMITS.REQUESTED_BY_MAX` y `checkRequestedBy`),
  `src/domain/panel/auditActions.js` (`ticket.created_by_staff` y sus claves de `details`),
  `src/domain/panel/ticketMetrics.js` (la mediana de primera respuesta de `metricsRow` excluye
  `createdBy.accountType === 'smarteam'`).
- Aplicación: `ticketCommon.js` (nuevas `readTicketContext`, `validateNewTicket` y
  `saveNewTicket`), `ClientTickets.js` (`create` usa las dos últimas; se quitó `readContext`),
  `StaffTickets.js` (`create`, `findTenant`; recibe `contextReader`, `tenantDbPrefix` y `auditLog`),
  `ticketView.js` (`createdBy.accountType` y `requestedBy` en `baseItem`, que usan las cuatro vistas
  y la bandeja).
- Infraestructura: `models/panel/Ticket.js` (`createdBy.accountType` con enum y sin default,
  `requestedBy`), `MongooseTicketRepository.js` (`toTicket`, `LIST_PROJECTION`, `listForMetrics`).
- HTTP y composición: `panelStaffTickets.controller.js` (`create`), `panelPlugin.js` (ruta con
  `[requireStaffAccount, requirePermission(P.STAFF_TICKETS)]`), `panel.composition.js`
  (`buildPanelTicketUseCases` recibe `auditLog`, por defecto `MongoosePanelAuditLog`).
- Pruebas: `staffTickets.test.js`, `clientTickets.test.js` (solo la forma de `createdBy`),
  `ticketMetrics.test.js`, `panelSummaries.test.js`, `panelTickets.test.js` (dominio),
  `ticketFakes.js` (`listForMetrics` trae `createdBy.accountType`), `panelTicketsApi.test.js`,
  `routeAuthWiring.test.js` e integración `tests/integration/panelTickets.test.js`.
- Docs: `docs/contrato-backend/15-tickets-por-smarteam.md` (copia con nota) y README sección 20.

Decisiones:

- Lo común se extrajo en dos funciones en vez de una: `validateNewTicket` (mismo orden y mensajes
  que antes) y `saveNewTicket` (sube imágenes, crea con el contador del tenant y borra las imágenes
  si el insert falla). Lo que cambia según quién abre va en `opening`. `ClientTickets.create` se
  comporta igual que antes; solo agrega `accountType: 'cliente'` al `createdBy` guardado.
- `hasNewsFor` no se tocó: ya daba `true` para el cliente (`clientLastSeenAt: null`) y `false`
  para Smarteam (el último autor público es Smarteam).
- `requestedBy` se valida antes que los campos comunes (es barato y no lee nada); un valor que no
  es texto también es 400.
- La auditoría se registra después de guardar, best effort, con el `at` del ticket y la IP del
  request; `details.code` (no `ticketCode`, como pide P5).
- Las rutas de staff existentes de tickets siguen solo con `requirePermission`; la nueva lleva
  además `requireStaffAccount`, como pide el plan.
