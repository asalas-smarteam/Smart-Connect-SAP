# Smart-Connect-SAP

## 1. Descripción general
Smart-Connect-SAP es un motor SaaS basado en Fastify que sincroniza datos desde fuentes SAP/BEST hacia HubSpot CRM. La plataforma es multiinquilino: cada configuración de cliente define cómo ingerir datos SAP (llamada API, procedimiento almacenado, script SQL o SAP Business One Service Layer), cómo mapear campos SAP a propiedades de HubSpot y qué credenciales OAuth de HubSpot usar. Un motor de sincronización impulsado por cron se ejecuta en un intervalo fijo (cada minuto) para ingerir registros SAP, transformarlos mediante mapeos administrados en base de datos, enviarlos a HubSpot y, opcionalmente, escribir los IDs de HubSpot de vuelta en SAP. Las conexiones SQL externas (SQL Server/MySQL) son opcionales y quedan fuera de la migración principal a MongoDB.

Capacidades clave:
- **Motor de integración SaaS** con API HTTP en Fastify para configuración, OAuth, mapeos y disparo manual de sincronizaciones.
- **Arquitectura multiinquilino** usando filas de `ClientConfig` por cliente y mapeos compartidos asociados a `hubspotCredentialId`.
- **Opciones de ingesta SAP:** llamada API externa, ejecución de procedimiento almacenado, script SQL crudo contra una base externa o consumo de SAP Business One Service Layer con autenticación de sesión.
- **OAuth de HubSpot por cliente** con pares de `accessToken`/`refreshToken` almacenados.
- **Capa de mapeo** (Field, Pipeline, Stage, Owner) para transformar los datos SAP en propiedades y IDs de HubSpot.
- **Motor de sincronización** con schedules BullMQ por `ClientConfig`; también admite disparo manual.
- **Ventanas de ejecución** para `ClientConfig`: `FULL` puede limitarse por `executionDays`; `INCREMENTAL` puede limitarse con `startTime`/`endTime`.
- **Configuración impulsada por base de datos** para ingesta, mapeo, tokens OAuth y bitácoras de sincronización.

## 2. Arquitectura de alto nivel
La plataforma se compone de las siguientes piezas en tiempo de ejecución:
- **Backend Fastify (`src/app.js`, `src/server.js`)**: expone rutas REST para salud, mapeos, inicio/retorno de OAuth, disparador de sincronización SAP y utilidades de prueba.
- **Programador SAP sync (`src/infrastructure/queue/sapSync.queue.js`)**: registra cada `ClientConfig` activo como job scheduler de BullMQ en la cola `sap-sync`.
- **Capa de ingesta SAP (`src/integrations/sap`)**: selecciona un modo basado en `IntegrationMode` ligado a cada `ClientConfig`:
  - **Modo API (`apiMode.js`)**: realiza un HTTP GET con token Bearer opcional.
  - **Modo Procedimiento almacenado (`spMode.js`)**: ejecuta el procedimiento configurado mediante conexión externa a BD.
  - **Modo Script SQL (`scriptMode.js`)**: ejecuta una consulta SQL arbitraria mediante conexión externa.
- **Capa de mapeo (`mapping.service.js`)**: aplica filas de `FieldMapping` para producir `properties` compatibles con HubSpot; los mapeos de deals usan `DealPipelineMapping`, `DealStageMapping` y `OwnerMapping`.
- **OAuth de HubSpot (`hubspotAuthService.js`)**: administra URL de autorización, intercambio de código, refresco y obtención de token de acceso usando valores almacenados de `accessToken`/`refreshToken`.
- **Cliente de HubSpot (`hubspotClient.js`)**: envuelve las APIs de objetos CRM v3 con utilidades de búsqueda/creación/actualización.
- **SyncService (`syncService.js`)**: ejecución por tarea: ingesta de datos SAP, mapeo de registros, upsert en HubSpot, registro de resultados y actualización de metadatos de corrida.
- **Base de datos MongoDB (Mongoose)**: almacena configuraciones, mapeos, credenciales y bitácoras.
- **Comportamiento multiinquilino**: los mapeos y filas de pipeline/etapa/owner se asocian a `hubspotCredentialId`, permitiendo que múltiples tareas `ClientConfig` compartan un mismo portal de HubSpot sin duplicar mapeos.
- **Pooling de BD SAP (`utils/externalDb.js`)**: mantiene conexiones SQL por `clientConfigId` para los modos SP/script y las actualizaciones de retorno (módulo opcional, fuera de la migración principal a MongoDB).

## 3. Estructura de carpetas
```
src/
  app.js
  config/
    database.js
    env.js
  controllers/
    oauth.controller.js
    dealMapping.controller.js
    ownerMapping.controller.js
    mapping.controller.js
    sapSync.controller.js
    ...
  routes/
    oauth.routes.js
    dealMapping.routes.js
    ownerMapping.routes.js
    mapping.routes.js
    sapSync.routes.js
    ...
  services/
    syncService.js
    hubspotService.js
    hubspotClient.js
    hubspotAuthService.js
    sapUpdateService.js
    mapping.service.js
    objectTypeRouter.js
    dealMappingResolver.js
    ownerMapping.service.js
  integrations/
    sap/
      sapService.js
      modes/
        apiMode.js
        spMode.js
        scriptMode.js
  utils/
    externalDb.js
  db/models/
    ClientConfig.js
    FieldMapping.js
    HubspotCredentials.js
    DealPipelineMapping.js
    DealStageMapping.js
    OwnerMapping.js
    SyncLog.js
    LogEntry.js
    IntegrationMode.js
  tasks/
    sapSyncTask.js
  core/
    logger.js
  server.js
```

## 4. Esquema de base de datos (detallado)
Todos los esquemas principales usan **Mongoose/MongoDB**; los nombres de colección reflejan los modelos. Las conexiones externas SQL a SAP/BEST (SQL Server/MySQL) son opcionales y requieren dependencias adicionales, fuera de la migración principal.

### ClientConfig
- **Propósito:** Define la configuración de ingesta SAP, vínculo de credenciales HubSpot, tipo de objeto y comportamiento de sincronización/backfill de un inquilino.
- **Columnas:** `id` (PK, autoincremento), `clientName`, `integrationModeId`, `apiUrl`, `apiToken`, `storeProcedureName`, `sqlQuery`, `intervalMinutes`, `externalDbHost`, `externalDbPort`, `externalDbUser`, `externalDbPassword`, `externalDbName`, `externalDbDialect`, `hubspotCredentialId`, `objectType`, `active` (bool), `lastRun`, `lastError`, `requireUpdateHubspotID` (bool), `updateMethod`, `updateSpName`, `updateTableName`.
- **Uso en sincronización:** Seleccionado por cron o sync manual; determina modo de ingesta, credencial de HubSpot, tipo de objeto, conexión SAP y si se debe propagar el ID de HubSpot.
- **Racional de PK:** `id` identifica cada tarea/cliente y sirve como llave para los pools externos.
- **Relaciones:** Pertenece a `IntegrationMode`; referenciado por `FieldMapping`, `HubspotCredentials` y `SyncLog`.

### HubspotCredentials
- **Propósito:** Almacena tokens OAuth por portal de HubSpot vinculado a un `ClientConfig`.
- **Columnas:** `id` (PK), `clientConfigId`, `portalId`, `accessToken`, `refreshToken`, `expiresAt`, `scope`.
- **Uso en sincronización:** `hubspotAuthService.getAccessToken()` valida/refresca tokens antes de llamadas a HubSpot; `hubspotCredentialId` en `ClientConfig` referencia esta fila.
- **Racional de PK:** Identifica el set de credenciales y permite su reutilización en mapeos.
- **Relaciones:** Vinculado a `ClientConfig`; referenciado por mapeos mediante `hubspotCredentialId`.

### FieldMapping
- **Propósito:** Define mapeos SAP→HubSpot de propiedades para un tipo de objeto específico (contacto, compañía, deal, producto).
- **Columnas:** `id` (PK), `sourceField`, `targetField`, `objectType`, `clientConfigId`, `hubspotCredentialId`, `isActive`.
- **Uso en sincronización:** `mapping.service.mapRecords()` carga mapeos activos por `hubspotCredentialId` y `objectType` para construir `properties`.
- **Racional de PK:** Distingue cada fila de mapeo; permite habilitar/deshabilitar con `isActive`.
- **Relaciones:** Asociado a un `ClientConfig`; su alcance lógico es `hubspotCredentialId`.

### SyncLog
- **Propósito:** Audita cada ejecución de sincronización por `ClientConfig`.
- **Columnas:** `id` (PK), `clientConfigId`, `status`, `recordsProcessed`, `sent`, `failed`, `errorMessage`, `startedAt`, `finishedAt`.
- **Uso en sincronización:** `syncService.run()` escribe logs de éxito/error con conteos procesados y errores.
- **Racional de PK:** Identifica cada corrida para trazabilidad.

### LogEntry
- **Propósito:** Persiste eventos de log de la aplicación emitidos por Winston.
- **Columnas:** `id` (PK), `type`, `payload` (JSON), `level`, `createdAt`.
- **Uso en sincronización:** Usado por el transporte personalizado `LogEntryTransport` para guardar logs en tiempo de ejecución.

### IntegrationMode
- **Propósito:** Enumera modos de ingesta (`STORE_PROCEDURE`, `SQL_SCRIPT`, `API`, `SERVICE_LAYER`).
- **Columnas:** `id` (PK), `name` (único), `description`.
- **Uso en sincronización:** Unido en `sapService.fetchData()` para seleccionar la estrategia de ejecución.

## 5. Flujo de integración SAP
- **Pooling en externalDb.js:** Mantiene una conexión SQL por `ClientConfig.id` hacia BDs SAP; se reutiliza para reducir sobrecarga (fuera de la migración principal a MongoDB).
- **createExternalConnection vs getConnection:** `getConnection(config)` crea o reutiliza una conexión SQL identificada por `config.id`; `initializeExternalConnections()` precalienta pools para configuraciones activas al inicio de la app.
- **Almacenamiento de credenciales:** Host/puerto/usuario/contraseña/nombre/dialecto de la BD externa se almacenan en `ClientConfig` y se usan para las conexiones SQL opcionales.
- **Modos:**
  - **Modo API:** `apiMode.execute()` realiza GET a `apiUrl` con `Authorization: Bearer {apiToken}` opcional y devuelve JSON.
  - **Modo Service Layer:** `serviceLayer.service.execute()` autentica sesión en `POST {serviceLayerBaseUrl}/b1s/v2/Login`, construye una URL segura mediante `buildServiceLayerUrl(clientConfig, mappings)` y ejecuta un `GET` con `$select` dinámico derivado de los mappings activos del `clientConfigId`.
  - **Modo Procedimiento almacenado:** `spMode.execute()` ejecuta `EXEC {storeProcedureName}` mediante la conexión externa.
  - **Modo Script:** `scriptMode.execute()` ejecuta `sqlQuery` con semántica `SELECT`.
- **Punto de entrada del mapeo:** `sapService.fetchData()` carga el `ClientConfig` con `IntegrationMode` y llama el modo adecuado; los resultados se envían a `mapping.service.mapRecords()`.
- **Nota sobre SQL externo:** Para habilitar conexiones SQL externas instala dependencias opcionales (`sequelize` y el driver SQL correspondiente) y configura los campos `externalDb*`; este módulo queda fuera de la migración principal a MongoDB.

## 6. Motor de mapeo (SAP → HubSpot)
- **mapRecords():** Carga filas activas de `FieldMapping` por `hubspotCredentialId` y `objectType`, luego proyecta cada registro SAP a `{ properties: { targetField: value } }` preservando el orden del mapeo.
- **Almacenamiento:** Las filas de `FieldMapping` guardan `sourceField` (columna/clave SAP) a `targetField` (propiedad HubSpot) por `objectType` (`contact`, `company`, `deal`, `product`).
- **Lógica multiinquilino:** Los mapeos se obtienen por `hubspotCredentialId`; los mismos mapeos sirven a cualquier `ClientConfig` ligado a esa credencial, habilitando la reutilización.
- **Enriquecimiento de deals:** Durante el procesamiento de deals, los IDs de pipeline, etapa y owner se resuelven mediante `DealPipelineMapping`, `DealStageMapping` y `OwnerMapping` antes del upsert en HubSpot.
- **Propiedades dinámicas:** Cualquier campo SAP mapeado se convierte en propiedad de HubSpot en el payload saliente; los campos no mapeados se omiten.

## 7. Flujo OAuth de HubSpot
1. **Endpoint de inicio:** `POST /oauth/hubspot/init` (header `x-internal-key`, body `{ "tenantId", "portalId" }`) registra el portal del tenant y devuelve `oauthUrl`. El `state` de esa URL va firmado con HMAC (`HUBSPOT_CLIENT_SECRET`), incluye `clientConfigId`, `tenantKey` y `portalId`, y vence a los 15 minutos.
2. **Consentimiento en HubSpot:** El usuario aprueba los scopes.
   - El callback rechaza (400) cualquier `state` sin firma válida o vencido, y rechaza (403) sin guardar tokens si HubSpot autorizó un portal distinto al registrado en el paso 1. Un link generado hace más de 15 minutos hay que volver a pedirlo.
3. **Endpoint de callback:** `GET /oauth/hubspot/callback?code=...&state=...` intercambia el código por tokens.
4. **Intercambio de código:** `hubspotAuthService.exchangeCodeForTokens()` hace POST a `https://api.hubapi.com/oauth/v1/token` con `grant_type=authorization_code`, guardando `accessToken`, `refreshToken`, `expiresAt` y `portalId` en `HubspotCredentials` (inserta o actualiza por `clientConfigId`).
5. **Ciclo de refresco:** `hubspotAuthService.getAccessToken()` revisa `expiresAt`; si expiró, `refreshAccessToken()` intercambia el refresh token por un nuevo access token (y actualiza `refreshToken` si HubSpot entrega uno nuevo).
6. **Almacenamiento:** Los tokens persisten en la tabla `HubspotCredentials`; `clientConfig.hubspotCredentialId` vincula las tareas de sincronización con estas credenciales.

## 8. Motor de sincronización con HubSpot (hubspotService)
### processSingleItem()
- **Buscar/crear/actualizar:** Para cada elemento mapeado, selecciona manejadores por `objectType`:
  - **contact:** busca por email; actualiza si existe o crea si no.
  - **company:** busca por dominio; actualiza si existe o crea si no.
  - **deal:** el preproceso resuelve mapeos de pipeline/etapa/owner; busca por `dealname`; actualiza o crea según corresponda.
  - **product:** busca por `hs_sku`; actualiza o crea.
- **Mapeo de owner/pipeline/etapa:** El preproceso de deals sustituye IDs de HubSpot antes de llamar a la API.
- **Propagación a SAP:** En creación, invoca `sapUpdateService.updateHubspotIdInSap()` para escribir el nuevo ID de HubSpot en SAP cuando está habilitado.
- **Manejo de errores:** Se capturan excepciones; se registran en consola y se retorna `{ ok: false }` para contabilizar fallas.

### sendToHubSpot()
- Obtiene un access token vía el servicio OAuth.
- Valida el tipo de objeto soportado mediante `objectTypeRouter`.
- Itera registros mapeados llamando a `processSingleItem()` por registro.
- Cuenta `sent` vs `failed` y retorna estadísticas agregadas.

## 9. Flujo de actualización SAP (propagación de ID)
- **Bandera:** `ClientConfig.requireUpdateHubspotID` habilita actualizaciones en SAP después de crear objetos en HubSpot.
- **Modo:** Usa la misma conexión externa de BD con:
  - **Procedimiento almacenado:** `updateMethod === 'sp'` ejecuta `updateSpName` con parámetros `@idSap` y `@idHubspot`.
  - **Script:** `updateMethod === 'script'` actualiza `updateTableName` estableciendo el campo SAP mapeado a `hs_object_id` usando el identificador SAP mapeado a `idsap`.
- **Dependencia de mapeo:** `sapUpdateService` revisa entradas de `FieldMapping` para `hs_object_id` y `idsap` a fin de ubicar campos de origen SAP.
- **Caso de uso:** Después de crear un registro en HubSpot, el nuevo ID de objeto se escribe en SAP/BEST.

## 10. Ciclo de ejecución de syncService
1. **Disparo:** Cron (`sapSyncTask`) o POST manual `/sap-sync/run` llama `runSapSyncOnce()`.
2. **Carga de configuraciones:** Obtiene todas las filas activas de `ClientConfig`.
3. **Ingesta SAP:** Para cada config, `sapService.fetchData()` ejecuta el modo configurado y devuelve registros SAP.
4. **Mapeo:** `mapping.service.mapRecords()` convierte registros SAP en payloads de HubSpot basados en `hubspotCredentialId` y `objectType`.
5. **Upsert en HubSpot:** `hubspotService.sendToHubSpot()` realiza upsert de cada registro; preprocesa deals; opcionalmente regresa el ID de HubSpot a SAP.
6. **Registro:** `SyncLog` guarda estado, conteos, errores y tiempos; `ClientConfig.lastRun`/`lastError` se actualizan acorde.

## 11. Comportamiento multiinquilino
- **Credenciales por cliente:** Cada `ClientConfig` referencia un `hubspotCredentialId`; los tokens OAuth se almacenan en `HubspotCredentials`.
- **Tarea por ingesta:** Múltiples filas `ClientConfig` pueden apuntar a diferentes fuentes/modos SAP compartiendo credenciales de HubSpot.
- **Ámbito de mapeo:** Todos los mapeos (campo/pipeline/etapa/owner) se asocian a `hubspotCredentialId`, no a `clientConfigId`, evitando duplicación entre tareas que usan el mismo portal de HubSpot.

## 12. Manejo de errores
- **Errores de ingesta SAP:** Los ejecutores de modo capturan y registran errores, devolviendo arreglos vacíos para evitar caídas.
- **Errores de API HubSpot:** `hubspotClient` envuelve las solicitudes y registra metadatos detallados; los errores se propagan a servicios que contabilizan fallos.
- **Registro de sincronización:** `syncService` escribe entradas `SyncLog` con `status='error'` y `errorMessage`; `lastError` se guarda en `ClientConfig`.
- **Mapeos faltantes:** El preproceso de deals lanza errores cuando no existen mapeos de pipeline/etapa, haciendo que el elemento se cuente como fallido.

## 13. Variables de entorno

### Resumen
- `HUBSPOT_CLIENT_ID` – ID de cliente de la app HubSpot para OAuth.
- `HUBSPOT_CLIENT_SECRET` – Secreto de cliente de la app HubSpot para OAuth.
- `HUBSPOT_REDIRECT_URI` – URI de redirección usada en la URL de autorización e intercambio de token.
- `HUBSPOT_SCOPES` – Scopes opcionales separados por coma/espacio agregados a la URL de autorización.
- `MONGODB_URI` – Cadena de conexión MongoDB para metadatos de la aplicación.
- `SAP_SYNC_CRON_ENABLED` – Si es `false`, desactiva el cron; el disparo manual sigue disponible.
- `WEBHOOK_PROCESSOR_CRON_ENABLED` – Si es `true`, habilita el dispatcher cron que encola procesamiento de webhooks por tenant; por defecto permanece apagado.
- Las credenciales de BD externa SAP se guardan por `ClientConfig` (`externalDbHost`, `externalDbPort`, `externalDbUser`, `externalDbPassword`, `externalDbName`, `externalDbDialect`) y solo aplican si se habilitan conexiones SQL externas.
- `PORT` – Puerto del servidor HTTP (por defecto 3000).
- `PANEL_JWT_SECRET` – Secreto de la sesión del panel de soporte (`/panel/api`); sin él el panel queda apagado (ver sección 20).

### Tabla `.env`
| Variable | Descripción |
| --- | --- |
| `HUBSPOT_CLIENT_ID` | ID de cliente de la aplicación de HubSpot para el flujo OAuth. |
| `HUBSPOT_CLIENT_SECRET` | Secreto de cliente de la aplicación de HubSpot para el flujo OAuth. |
| `HUBSPOT_REDIRECT_URI` | URI de redirección registrada en HubSpot usada en init/callback. |
| `HUBSPOT_SCOPES` | Lista opcional de scopes separados por coma o espacio para la URL de autorización. |
| `MONGODB_URI` | URI de MongoDB que almacena configuraciones, mapeos, credenciales y logs. |
| `SAP_SYNC_CRON_ENABLED` | Si está en `false`, evita que el cron arranque; permite solo disparo manual. |
| `WEBHOOK_PROCESSOR_CRON_ENABLED` | Si está en `true`, habilita el cron que encola jobs en `webhook-events`; por defecto no arranca. |
| `PORT` | Puerto en el que se levanta Fastify (3000 por defecto). |
| `PANEL_JWT_SECRET` | Firma la cookie de sesión del panel de soporte. Distinta de `JWT_SECRET`; sin ella `/panel/api` no se registra. |

## 14. Migraciones de base de datos (MongoDB)
La aplicación **no ejecuta migraciones Sequelize** (se eliminaron los stubs de `src/db/migrations`). Todas las migraciones de esquema/semilla para MongoDB se administran con **migrate-mongo** en `scripts/migrations`.

### Comandos disponibles
- Crear migración: `npm run migrate:create -- <nombre>`
- Ver estado: `npm run migrate:status`
- Aplicar migraciones: `npm run migrate:up`
- Revertir la última migración: `npm run migrate:down`

> Asegúrate de exportar `MONGODB_URI` antes de ejecutar los comandos. Las migraciones son módulos ESM (`export async function up/down`).

## 15. Futuras funcionalidades (roadmap)
- Frontend Next.js con autenticación y botón de conexión a HubSpot.
- UI para configurar objetos, campos y pipelines por inquilino.
- UI para gestión de mapeo de owners de deals.
- Tablero para logs y analítica.
- Sincronización bidireccional (HubSpot → SAP).
- Sincronización masiva y colas de reintento.
- Ingesta vía webhooks para actualizaciones casi en tiempo real.
- Colas de error mejoradas y manejo de dead-letter.
- Publicación en el marketplace de HubSpot.

## 16. Guía de despliegue
- **Requisitos:** Node.js (soporte ESM), instancia MongoDB accesible desde la app, acceso de red a APIs de HubSpot. Acceso a BDs SAP/BEST y dependencias SQL externas solo si se habilitan conexiones SQL opcionales.
- **Configurar `.env`:** Define `MONGODB_URI`, valores OAuth de HubSpot y opcionalmente `SAP_SYNC_CRON_ENABLED`. Las credenciales de BD externa SAP viven en filas de BD, no en `.env`.
- **Instalar e iniciar:**
  ```bash
  npm install
  node src/server.js
  ```
- **Ejecución del cron:** El proceso Fastify inicia el trabajo node-cron automáticamente salvo que esté deshabilitado; no se requiere worker separado.
- **Firewall:** Garantiza acceso saliente a HubSpot y conectividad entrante/saliente a hosts/puertos SQL de SAP definidos en `ClientConfig` si usas conexiones SQL externas.
- **SSL/HTTPS:** Termina TLS con un proxy inverso o ubica Fastify detrás de un terminador HTTPS según necesidad.

## 17. Provisionamiento y pruebas
- **Estrategia de provisioning:** al crear un tenant solo se crean las colecciones MongoDB; no se insertan documentos iniciales para evitar violar `required` en los schemas multi-tenant.
- **Pruebas:** los escenarios de prueba deben crear explícitamente los documentos que usan (por ejemplo `ClientConfig`, `HubspotCredentials`, mapeos y registros de log), sin depender de semillas automáticas.

## 18. Ejemplos de uso
Se asume el servidor en `localhost:3000` y la BD poblada con `ClientConfig` y mapeos.

**Autenticación de rutas.** Hay tres grupos:
- **Administración de un tenant** (`/config/client`, `/config/mode`, `/config/sap-credentials`, `/mapping`, `/mapping/test`, `/admin/mapping`, `/mappings/*`, `/sap-sync/config/:id/*`): headers `x-internal-key` **y** `x-tenant-id` (el `_id` del `SaaSClient`). El tenant solo se toma del header; `tenantId` en query/body o `portalId` ya no sirven en estas rutas.
- **Operación interna** (`/master/config/client`, `/sap-sync/run`, `/sap-sync/runWebHook`, `/sap-sync/jobs/*`, `/oauth/hubspot/init`, `/internal/tenant`): header `x-internal-key`.
- **Webhooks de HubSpot** (`/webhooks/hubspot/*`) y `GET /oauth/hubspot/callback`: sin llave interna, porque los llama HubSpot. Los webhooks siguen resolviendo el tenant por `x-tenant-id` (workflows con custom code) o por el `portalId` del array (suscripciones).

**Secretos en las respuestas.** `/config/client` (`apiToken`, `externalDbPassword`) y `/config/sap-credentials` (`serviceLayerPassword`) nunca devuelven el valor guardado: responden `"********"` si hay uno y `null` si está vacío. En un PATCH, un secreto que llega como `"********"` se ignora y conserva su valor (se puede hacer GET → editar → PATCH del objeto completo sin perder contraseñas); cualquier otro valor lo reemplaza. Para ver un secreto guardado hay que ir a la base.

- **Crear `ClientConfig` en modo `SERVICE_LAYER` (sin `apiUrl` manual):**
  ```bash
  curl -X POST http://localhost:3000/config/client \
       -H "Content-Type: application/json" \
       -H "x-internal-key: <INTERNAL_KEY>" \
       -H "x-tenant-id: <_id del SaaSClient>" \
       -d '{
         "clientName": "Obtener Clientes",
         "integrationModeId": "<integrationModeId SERVICE_LAYER>",
         "objectType": "contact",
         "intervalMinutes": 5,
         "serviceLayerBaseUrl": "https://201.7.208.10:23052",
         "serviceLayerPath": "/BusinessPartners",
         "serviceLayerUsername": "manager",
         "serviceLayerPassword": "secret",
         "serviceLayerCompanyDB": "SBODEMOCL",
         "active": true,
         "hubspotCredentialId": "<hubspotCredentialId>",
         "requireUpdateHubspotID": false
       }'
  ```
  > El backend normaliza y construye internamente `apiUrl = {serviceLayerBaseUrl}/b1s/v2{serviceLayerPath}`.

- **Crear mappings para `$select` dinámico por `clientConfigId`:**
  ```bash
  curl -X POST http://localhost:3000/mapping \
       -H "Content-Type: application/json" \
       -d '{
         "sourceField": "CardName",
         "targetField": "firstname",
         "objectType": "contact",
         "clientConfigId": "<clientConfigId>",
         "hubspotCredentialId": "<hubspotCredentialId>"
       }'
  ```
  > Durante la sincronización, el modo `SERVICE_LAYER` consulta mappings activos del `clientConfigId` y arma automáticamente `?$select=...` eliminando duplicados y rechazando campos inválidos.

- **Ejemplo de URL construida automáticamente por el sistema:**
  - `serviceLayerBaseUrl`: `https://201.7.208.10:23052`
  - `serviceLayerPath`: `/BusinessPartners`

## 19. BullMQ + Worker (fase 1)

### Resumen
- Se agregó una cola global `sap-sync` con BullMQ.
- Cada job representa un `ClientConfig` específico (`tenantKey` + `configId`).
- El worker aplica lock por tenant en Redis (`lock:sap-sync:{tenantKey}`) para impedir ejecuciones simultáneas dentro del mismo tenant.
- `runSapSyncOnce` y el endpoint `POST /sap-sync/run` se mantienen para pruebas/manual.

### Variables de entorno nuevas
- `SAP_SYNC_WORKER_CONCURRENCY` (default `5`)
- `SAP_SYNC_TENANT_LOCK_TTL_MS` (default `600000`)
- `SAP_SYNC_JOB_ATTEMPTS` (default `20`)
- `SAP_SYNC_JOB_BACKOFF_MS` (default `15000`)
- `SAP_SYNC_REMOVE_ON_COMPLETE` (default `100`)
- `SAP_SYNC_REMOVE_ON_FAIL` (default `500`)
- `BULL_BOARD_PATH` (default `/admin/queues`)
- `BULLMQ_REDIS_URL` o `BULLMQ_REDIS_HOST`/`BULLMQ_REDIS_PORT` (si no se define, usa `REDIS_*`)

### Comandos
```bash
# API
npm run start:api

# Worker BullMQ
npm run start:worker
```

### Bull Board
- Ruta: `/admin/queues`
- Protección: header `x-internal-key` (usa la misma clave interna del proyecto).

### APIs de scheduler/jobs
- `GET /sap-sync/jobs` (admin interno)
- `POST /sap-sync/jobs/activate` body: `{ "tenantKey": "...", "configId": "..." }`
- `POST /sap-sync/jobs/deactivate` body: `{ "tenantKey": "...", "configId": "..." }`
- `POST /sap-sync/jobs/run` body: `{ "tenantKey": "...", "configId": "..." }`
- `POST /sap-sync/jobs/resync` (admin interno)
- `DELETE /sap-sync/jobs/tenant/:tenantKey` (admin interno)

### Docker (API + Worker, Redis externo en host)
```bash
docker compose up --build
```

Notas:
- `docker-compose.yml` no levanta Redis.
- API y worker resuelven Redis del host usando `host.docker.internal` + `extra_hosts: host-gateway`.
- Puedes ajustar `REDIS_HOST`/`BULLMQ_REDIS_HOST` en `.env` si usas otra IP/hostname.
  - mappings activos: `CardCode`, `CardName`, `Phone1`, `EmailAddress`
  - URL final de lectura SAP: `https://201.7.208.10:23052/b1s/v2/BusinessPartners?$select=CardCode,CardName,Phone1,EmailAddress`

- **Seguridad OData en Service Layer:**
  - El usuario **no** envía query params OData en `serviceLayerPath`; el backend elimina cualquier `?`/`#` incluido.
  - `$select` se genera únicamente desde `FieldMapping.sourceField` válidos (`[A-Za-z_][A-Za-z0-9_]*`).
  - `$filter` sólo se permite como parámetro interno controlado por backend (`controlledFilter`), con validación estricta de formato.

- **Ejecutar sincronización manual:**
  ```bash
  curl -X POST http://localhost:3000/sap-sync/run \
       -H "x-internal-key: <INTERNAL_KEY>"
  ```

- **Probar conexión SAP (conceptual):** Usa un `ClientConfig` existente para validar credenciales externas invocando los endpoints del modo configurado o agregando una ruta temporal que llame `testExternalConnection()`.

- **Iniciar OAuth de HubSpot:**
  ```bash
  curl -X POST http://localhost:3000/oauth/hubspot/init \
       -H "Content-Type: application/json" \
       -H "x-internal-key: <INTERNAL_KEY>" \
       -d '{ "tenantId": "<_id del SaaSClient>", "portalId": "<portalId de HubSpot>" }'
  # Devuelve { oauthUrl }: abrirla en el navegador antes de 15 minutos. HubSpot redirige a
  # /oauth/hubspot/callback, que solo guarda los tokens si el portal autorizado es portalId.
  ```

- **Probar mapeo:**
  ```bash
  curl -X POST http://localhost:3000/mapping/test \
       -H "Content-Type: application/json" \
       -d '{"data": {"sap_field": "value"}, "hubspotCredentialId": 1, "objectType": "contact"}'
  ```

- **Upsert de mapeo de pipeline de deals:**
  ```bash
  curl -X POST http://localhost:3000/mappings/deals/pipelines/1 \
       -H "Content-Type: application/json" \
       -d '{"sapPipelineKey":"SAP_PIPE","hubspotPipelineId":"default","hubspotPipelineLabel":"Sales"}'
  ```

## 20. Panel de soporte (`/panel/api`)

API del panel de soporte (`smartHubPanel`, repo aparte). Spec: `docs/superpowers/specs/2026-10-12-panel-soporte-design.md`; plan del acceso: `docs/superpowers/plans/2026-10-13-panel-acceso.md`. Es un plugin de Fastify encapsulado: su parser JSON, su cookie, sus hooks y su formato de error (`{ error, message }`) no tocan ninguna otra ruta.

### Configuración
- `PANEL_JWT_SECRET` firma la cookie de sesión. **Sin ella el panel no se registra** (se loguea un `warn`) y el resto de la API arranca igual. Debe ser distinta de `JWT_SECRET`. Generarla con:
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
  ```
- La sesión es la cookie `panel_session` (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api`, 8 h). Por ser `Secure`, fuera de `localhost` exige HTTPS; Chrome y Firefox la aceptan en `http://localhost`, Safari no.
- Las mutaciones exigen el header `X-Panel-Request: 1`.
- Límite de 5 intentos de login por correo cada 15 min, en Redis. Si Redis no responde en 1 s, se usa un contador en memoria del proceso.
- Límite de 30 intentos de login por IP cada 15 min (no se reinicia al acertar). Solo se activa con `PANEL_TRUSTED_PROXIES`: lista de IPs o rangos CIDR de los proxies propios. La IP del cliente se lee de `X-Forwarded-For` solo a través de esos proxies; sin la variable, el límite por IP queda apagado y se avisa en el log.
- Tope global de cálculos de contraseña: 2 a la vez y 32 en espera. Pasado eso, `429 too_many_attempts` con `Retry-After: 5`, para que una ráfaga de logins no frene al resto de la API.
- Cerrar sesión revoca solo esa sesión en el servidor (colección `PanelRevokedSessions`, se limpia sola al vencer). Cambiar o restablecer la contraseña y desactivar al usuario cortan todas sus sesiones.

### Auditoría
La colección `PanelAuditLogs` (master) registra quién creó, editó, desactivó, reactivó o restableció a cada usuario, y los logins buenos, fallidos y bloqueados, los cambios de contraseña y los logout, con la IP. Nunca guarda contraseñas, temporales, tokens ni cookies. Los eventos `auth.*` se borran solos a los 180 días; los `user.*` se conservan. Consultas de ejemplo:
```js
// historial de un usuario
db.PanelAuditLogs.find({ 'target.userId': '<id>' }).sort({ at: -1 })
// restablecimientos de contraseña desde una fecha
db.PanelAuditLogs.find({ action: 'user.password_reset', at: { $gte: ISODate('2026-10-01') } })
// logins bloqueados de las últimas 24 h
db.PanelAuditLogs.find({ action: 'auth.login_blocked', at: { $gte: new Date(Date.now() - 864e5) } })
```

### Primera cuenta de Smarteam
Las demás cuentas se crean desde el panel. La primera, con el script (imprime solo la contraseña temporal; el primer ingreso obliga a cambiarla):
```bash
node --env-file=.env scripts/create-panel-staff.mjs <email> "<nombre>"
# en producción
docker compose exec api node scripts/create-panel-staff.mjs <email> "<nombre>"
```

### Rutas (fase 1, acceso)
| Método y ruta | Acceso |
| --- | --- |
| `POST /panel/api/auth/login` | Pública |
| `POST /panel/api/auth/logout` | Pública (siempre 204) |
| `GET /panel/api/auth/me` | Sesión (responde aunque haya cambio de contraseña pendiente) |
| `POST /panel/api/auth/change-password` | Sesión |
| `GET/POST /panel/api/staff/users` | `staff.users` |
| `PATCH /panel/api/staff/users/:id` | `staff.users` |
| `POST /panel/api/staff/users/:id/reset-password` | `staff.users` |
| `GET /panel/api/staff/tenants` | Cualquier permiso de staff |

### Rutas (fase 1, soporte)
Plan: `docs/superpowers/plans/2026-10-13-panel-soporte.md`. Contrato: `docs/contrato-backend/02-soporte.md`.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/tickets` | `tickets.read` (tenant de la sesión) |
| `POST /panel/api/tickets` (multipart) | `tickets.create` |
| `GET /panel/api/tickets/:id` | `tickets.read` |
| `POST /panel/api/tickets/:id/messages` (multipart) | `tickets.reply` |
| `POST /panel/api/tickets/:id/reopen` | `tickets.reopen` |
| `GET /panel/api/tickets/:id/attachments/:fileId` | `tickets.read` |
| `GET /panel/api/staff/tickets` | `staff.tickets` (bandeja de todos los tenants) |
| `GET /panel/api/staff/tickets/summary` | `staff.tickets` |
| `GET /panel/api/staff/tenants/:tenantKey/tickets/:id` | `staff.tickets` |
| `POST /panel/api/staff/tenants/:tenantKey/tickets/:id/messages` (multipart) | `staff.tickets` |
| `POST /panel/api/staff/tenants/:tenantKey/tickets/:id/status` | `staff.tickets` |
| `POST /panel/api/staff/tenants/:tenantKey/tickets/:id/resolve` (multipart) | `staff.tickets` |
| `PUT /panel/api/staff/tenants/:tenantKey/tickets/:id/internal-resolution` | `staff.tickets` |
| `GET /panel/api/staff/tenants/:tenantKey/tickets/:id/attachments/:fileId` | `staff.tickets` |

- Los tickets viven en la base de cada tenant: colecciones `Tickets` y `TicketCounters`, e imágenes en el bucket GridFS `TicketAttachments`. Se crean con el primer ticket; leer (por ejemplo la bandeja) no crea colecciones ni bases.
- El tenant del cliente sale siempre de la sesión. El `:tenantKey` de las rutas de staff se valida contra `SaaSClients` antes de abrir la base.
- Imágenes: hasta 5 por mensaje, 5 MB cada una, PNG, JPEG o WebP validados por sus bytes. El formulario multipart (`@fastify/multipart`) se acepta solo dentro de `/panel/api`.
- La bandeja consulta todos los tenants en paralelo, con 5 s máximo por tenant; uno caído o lento sale en `warnings`. `page × pageSize` máximo 1000.

### Rutas (fase 1, eventos y syncs)
Plan: `docs/superpowers/plans/2026-10-13-panel-eventos-syncs.md`. Contrato: `docs/contrato-backend/03-eventos-y-syncs.md`. Solo lectura.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/events`, `/events/:id` | `events.read`, cuenta cliente (tenant de la sesión) |
| `GET /panel/api/syncs`, `/syncs/:id`, `/sync-tasks` | `syncs.read`, cuenta cliente |
| `GET /panel/api/staff/tenants/:tenantKey/events`, `.../events/:id` | `events.read`, solo Smarteam; `payload` y `audit` con `staff.events.raw` |
| `GET /panel/api/staff/tenants/:tenantKey/syncs`, `.../syncs/:id`, `.../sync-tasks` | `syncs.read`, solo Smarteam |

- Lee `WebhookEvents`, `SyncLogs` y `ClientConfigs` con el driver nativo: no registra modelos ni crea colecciones, bases o índices. De `ClientConfigs` solo lee el nombre y el tipo de la tarea.
- Cada consulta tiene 5 s como máximo; si se pasa, responde `400 validation_error` pidiendo acotar fechas o filtros.
- Índices para estas listas (opcionales, se crean a mano por tenant, nunca al arrancar):
  ```bash
  # dry run: muestra documentos, tamaño, índices actuales y faltantes
  node --env-file=.env scripts/create-panel-operation-indexes.mjs sap_integration_<tenant>
  # crea solo los que faltan
  node --env-file=.env scripts/create-panel-operation-indexes.mjs sap_integration_<tenant> --apply
  ```

### Tableros, métricas y ajustes (plan 5)
Plan: `docs/superpowers/plans/2026-10-14-panel-tableros-y-ajustes.md`. Contratos: `docs/contrato-backend/05-tableros-y-metricas.md` y `06-ajustes-plan-5.md`.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/dashboard/integration?from=&to=&tz=` | `events.read`, cuenta cliente |
| `GET /panel/api/staff/tenants/:tenantKey/dashboard/integration?…` | `events.read`, solo Smarteam |
| `GET /panel/api/tickets/metrics?from=&to=&tz=` | `tickets.read`, cuenta cliente |
| `GET /panel/api/staff/tickets/metrics?from=&to=&tz=&tenantKey=&category=` | `staff.tickets`, solo Smarteam |

- El core no cambia: los datos se guardan igual. Solo cambia lo que la API del panel entrega a una **cuenta cliente**: `lastError` saneado (sin IPs, hosts, URLs ni correos) con su `cause`, `errorMessage` de corridas resumido y los errores de una corrida reducidos a `{ record, message }`. Smarteam recibe todo crudo.
- Las corridas sin tarea (vueltas del procesador de la cola de webhooks) salen como la tarea `event_queue`; `GET /syncs?hideEmpty=true` oculta las vacías.
- Diagnóstico de solo lectura para afinar el catálogo de causas de error (`src/domain/panel/errorCauses.js`):
  ```bash
  node --env-file=.env scripts/panel-operations-report.mjs sap_integration_<tenant>
  ```

### Intercambio del evento (plan 5c)
- `GET /panel/api/events/:id` y `GET /panel/api/staff/tenants/:tenantKey/events/:id` suman `exchange: { received, sent, response }`: el payload recibido del CRM, `sapAudit.payloadSap` y `sapAudit.responseSap`. Nunca `sapCalls`.
- A una cuenta cliente le llega saneado: sin credenciales a cualquier profundidad (`Password`, `token`, `secret`…), sin rutas ni hosts. Smarteam lo recibe crudo. Detalle en `docs/contrato-backend/07-intercambio-evento.md`.

### Mapeo de campos (plan 6)
Plan: `docs/superpowers/plans/2026-10-16-panel-mapeo-campos.md`. Contrato: `docs/contrato-backend/08-mapeo-campos.md`. Solo lectura.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/field-mappings` | `mappings.read`, cuenta cliente (tenant de la sesión) |
| `GET /panel/api/staff/tenants/:tenantKey/field-mappings` | `mappings.read`, solo Smarteam |

- Devuelve todos los mapeos de `FieldMappings` (activos e inactivos) en `{ items }`, ordenados por `objectType`, `sourceContext` y `sourceField`. Mismo contenido para cliente y Smarteam.
- Lee con el driver nativo y proyección explícita: `clientConfigId` y `hubspotCredentialId` no salen de la base. `includeInServiceLayerSelect` se entrega como `includeInSourceQuery`. Tope de 5000 mapeos y 5 s por consulta.
- No hay edición: la integración, el modelo y las rutas admin de mapeos no cambian.

### Tareas programadas (plan 7)
Plan: `docs/superpowers/plans/2026-10-20-panel-tareas-programadas.md`. Contrato: `docs/contrato-backend/09-tareas-programadas.md`. Solo lectura.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/scheduled-tasks` | `tasks.read`, cuenta cliente (tenant de la sesión) |
| `GET /panel/api/staff/tenants/:tenantKey/scheduled-tasks` | `tasks.read`, solo Smarteam |

- Devuelve todas las `ClientConfigs` (activas primero, después por nombre) con nombres genéricos. Lee con una lista blanca de campos: tokens, URLs, consultas SQL, procedimientos e ids internos no salen de la base.
- `lastError` saneado para cuentas cliente; crudo para Smarteam.
- `nextRunAt` sale de los job schedulers de BullMQ (solo lectura). Si Redis no responde en 1,5 s, la lista sale igual con `nextRunAt: null` y un aviso en el log.

### Métricas de soporte en horario hábil (plan 9)
Plan: `docs/superpowers/plans/2026-11-02-panel-metricas-horario-habil.md`. Contrato: `docs/contrato-backend/11-metricas-horario-habil.md`.

- Los tiempos de `/tickets/metrics` y `/staff/tickets/metrics` (primera respuesta, resolución y sus medianas) cuentan solo de lunes a viernes, de 8:00 a 17:00, hora de Costa Rica, sin feriados. Los rangos de resolución usan días hábiles de 9 h. La forma de la respuesta no cambia.

### Registro de trabajo desde Claude (plan 10)
Plan: `docs/superpowers/plans/2026-11-04-panel-registro-trabajo.md`. Contrato: `docs/contrato-backend/12-registro-trabajo.md`.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/account/api-tokens` | `staff.tickets`, solo Smarteam, solo cookie |
| `POST /panel/api/account/api-tokens` | `staff.tickets`, solo Smarteam, solo cookie (pide `currentPassword`) |
| `DELETE /panel/api/account/api-tokens/:id` | `staff.tickets`, solo Smarteam, solo cookie |
| `GET /panel/api/staff/tickets/by-code/:code` | `staff.tickets`, solo Smarteam; `Bearer spn_…` o cookie |
| `POST /panel/api/staff/tickets/by-code/:code/work-log` | `staff.tickets`, solo Smarteam; `Bearer spn_…` o cookie |

- Token personal `spn_…`: el token en claro sale una sola vez al crearlo; en `PanelApiTokens` solo quedan su SHA-256 y el prefijo. Dura 90 días y cada usuario tiene como máximo 5 activos. Desactivar la cuenta o restablecer su contraseña los revoca.
- Solo las dos rutas `by-code` aceptan `Authorization: Bearer`; con ese header no se exige cookie ni `X-Panel-Request`. En el resto del panel el header se ignora.
- Límites (Redis, con `Retry-After`): 30 pedidos por minuto por token; 5 contraseñas incorrectas cada 15 min al crear un token; 20 tokens inválidos cada 15 min por IP (solo con proxies de confianza).
- La publicación deja un mensaje público y una entrada de horas (`workLog`, solo visible para Smarteam). Con `Idempotency-Key` la misma clave se recuerda 24 h en `PanelIdempotencyKeys` (sin el resumen ni la nota) y no duplica la entrada.

### Mapeo de responsables (plan 11)
Plan: `docs/superpowers/plans/2026-11-19-13-mapeo-responsables.md`. Contrato: `docs/contrato-backend/13-mapeo-responsables.md`. Solo lectura.

| Método y ruta | Acceso |
| --- | --- |
| `GET /panel/api/owner-mappings` | `mappings.read`, cuenta cliente (tenant de la sesión) |
| `GET /panel/api/staff/tenants/:tenantKey/owner-mappings` | `mappings.read`, solo Smarteam |

- Devuelve todos los `OwnerMappings` (activos e inactivos) con nombres genéricos (`crmOwnerId`, `erpOwnerId`, `erpEmployeeId`…). Lee con lista blanca: `hubspotCredentialId` y `__v` no salen de la base.
- Los códigos del ERP van tal cual están guardados: texto, a veces varios separados por coma.

### Edición del mapeo de responsables (plan 12)
Plan: `docs/superpowers/plans/2026-11-20-14-edicion-responsables.md`. Contrato: `docs/contrato-backend/14-edicion-responsables.md`.

| Método y ruta | Acceso |
| --- | --- |
| `PATCH /panel/api/owner-mappings/:id` | `owners.write` (admin del cliente, no `usuario`), cuenta cliente |
| `POST /panel/api/owner-mappings/sync` | `owners.write`, cuenta cliente |
| `PATCH /panel/api/staff/tenants/:tenantKey/owner-mappings/:id` | `owners.write`, solo Smarteam |
| `POST /panel/api/staff/tenants/:tenantKey/owner-mappings/sync` | `owners.write`, solo Smarteam |

- El `PATCH` solo cambia `erpOwnerId` (`sapOwnerId`) y `erpEmployeeId` (`sapOwnerId_2`) con control de versión (`expectedUpdatedAt` contra `updatedAt`, atómico): `stale_update` 409, vendedor repetido por el índice único `erp_owner_taken` 409. Sin cambios reales no escribe nada. No valida contra el ERP.
- `sync` vuelve a traer los responsables del CRM de cada credencial del tenant (mismo `fetchOwners` y renovación de token del núcleo): inserta los que faltan como el seed y refresca nombre y correo sin mover `updatedAt`. Nunca toca códigos, `active` ni `source`, y nunca borra. 1 por minuto por tenant (429 con `Retry-After`); CRM caído o sin credencial → 502 `crm_unavailable`.
- Cada cambio real queda en `OwnerMappingHistory` en la base del tenant (quién, cuándo, `from`/`to`); sin TTL. La API admin `/mappings/owners` no cambia.

### Tickets abiertos por Smarteam (plan 13)
Plan: `docs/superpowers/plans/2026-11-23 15-tickets-por-smarteam.md`. Contrato: `docs/contrato-backend/15-tickets-por-smarteam.md`.

| Método y ruta | Acceso |
| --- | --- |
| `POST /panel/api/staff/tenants/:tenantKey/tickets` (multipart) | `staff.tickets`, solo Smarteam |

- Smarteam abre un ticket a nombre de la empresa de la ruta (suspendida incluida): mismos campos y validaciones que `POST /tickets` más `requestedBy` (opcional, máx. 120). Mismo contador y código del tenant; el contexto se busca en esa empresa.
- Se guarda con `createdBy.accountType: 'smarteam'`, `firstResponseAt = openedAt` y novedad para el cliente. Todas las vistas de ticket traen `createdBy.accountType` (los viejos salen `'cliente'`) y `requestedBy`.
- La mediana de primera respuesta de las métricas excluye estos tickets; todo lo demás los cuenta. Queda `ticket.created_by_staff` en `PanelAuditLogs` (sin título, descripción ni texto de `requestedBy`).

El contrato con el front está en `docs/contrato-backend/`.

## 19. Guía de contribución
- **Estilo de código:** ES Modules; preferir async/await y logging estructurado con Winston.
- **Convenciones de carpetas:** Servicios en `src/services`, integraciones bajo `src/integrations`, modelos Mongoose en `src/db/models`, y rutas/controladores en `src/routes`/`src/controllers`.
- **Agregar nuevos tipos de objeto:** Extiende `objectTypeRouter.js`, agrega manejadores de búsqueda/creación/actualización en `hubspotService.js` y asegúrate de tener entradas `FieldMapping` para el nuevo tipo.
- **Agregar nuevos modos SAP:** Crea un modo en `src/integrations/sap/modes`, regístralo en `sapService.fetchData()` mediante una nueva entrada `IntegrationMode`.
- **Flujo de PR:** Incluye pruebas o pasos reproducibles, sigue las prácticas de logging existentes y documenta nuevas variables de entorno al introducirlas.
