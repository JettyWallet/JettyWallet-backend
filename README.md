# JettyWallet · Backend

API de JettyWallet, una billetera virtual multimoneda (ARS, COP, EUR y USD) con fondos simulados: depósitos, intercambio entre monedas con cotizaciones reales, transferencias entre usuarios de Jetty, historial de movimientos, mails de aviso y un asistente con IA.

> Proyecto académico del bootcamp Henry. No se mueve dinero real.

El frontend está en [JettyWallet/Jetty-Wallet](https://github.com/JettyWallet/Jetty-Wallet). El contrato entre ambos está en [docs/api.md](docs/api.md).

## Funcionalidades

| Funcionalidad | Endpoints | Detalle |
|---|---|---|
| Autenticación | `POST /api/auth/register`, `/login`, `/logout`, `GET /api/me` | Sesión en cookie `httpOnly` de 1 hora. El registro crea la billetera con 1.000 USD de bienvenida |
| Resumen de la billetera | `GET /api/wallet/summary` | Saldo por moneda y cotizaciones para calcular el total |
| Cotizaciones | `GET /api/rates` | CurrencyFreaks como API principal y Fixer como respaldo. Se guardan en la base y se renuevan cada 1 hora |
| Depósitos | `POST /api/deposits` | Depósito simulado. Máximo por depósito: el equivalente a 1.000.000 USD |
| Intercambio | `POST /api/exchange` | Entre dos monedas con la cotización del momento. Lo recibido se trunca a 2 decimales |
| Transferencias | `GET /api/users/lookup`, `POST /api/transfers` | A otro usuario de Jetty por email, en la misma moneda |
| Historial | `GET /api/transactions` | Paginado por cursor, con filtros por tipo y moneda |
| Mails de aviso | — | Después de cada depósito, intercambio y transferencia (AWS SES) |
| Asistente | `POST /api/chat` | Chatbot con Gemini que responde dudas sobre la app. Sin acceso a datos de usuarios |

Request, response y errores de cada endpoint: [docs/api.md](docs/api.md) o Swagger en `/api-docs`.

## Stack

Node.js 22 · TypeScript · Express 5 · PostgreSQL · node-pg-migrate · Vitest + Supertest · Swagger

## Cómo correrlo

Requisitos: Node.js 22 o superior y PostgreSQL (13 o superior).

```bash
npm install
cp .env.example .env          # completar los valores
npm run migrate:up            # crea las tablas
npm run dev                   # http://localhost:3000
```

- Documentación interactiva: http://localhost:3000/api-docs
- Estado de la API: http://localhost:3000/api/health

### Variables de entorno

| Variable | Para qué |
|---|---|
| `PORT` | Puerto del servidor (por defecto 3000) |
| `DATABASE_URL` | Base de datos de desarrollo |
| `DATABASE_URL_TEST` | Base para los tests. Su nombre **debe terminar en `_test`** porque los tests la vacían |
| `FRONTEND_URL` | Orígenes permitidos por CORS, separados por coma |
| `JWT_SECRET` | Clave para firmar los tokens de sesión |
| `CURRENCY_FREAKS_API_KEY` | API principal de cotizaciones |
| `FIXER_API_KEY` | API de respaldo de cotizaciones |
| `GEMINI_API_KEY` | Clave de Google Gemini para el asistente |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Credenciales de AWS para los mails. Las lee el SDK de AWS directamente |
| `SES_FROM_EMAIL` | Remitente de los mails: una identidad verificada en SES |

`DATABASE_URL` y `JWT_SECRET` son obligatorias: sin ellas el servidor no arranca. El resto es opcional para desarrollar:

- **Cotizaciones:** conviene cargar al menos una de las dos claves (las dos APIs tienen plan gratuito). Las migraciones no cargan cotizaciones iniciales, así que en una base nueva y sin claves, `/api/rates`, el intercambio y los depósitos en monedas que no sean USD responden `503`. Si las APIs fallan más adelante, se usan las últimas cotizaciones guardadas.
- **Sin `GEMINI_API_KEY`**, el asistente responde `503`.
- **Sin las variables de SES**, no salen mails, pero las operaciones funcionan igual: el error queda en la consola.
- **SES en modo sandbox:** solo entrega mails a direcciones verificadas en SES. Las identidades distinguen mayúsculas, y el back guarda los emails en minúsculas: verificalas en minúsculas.

### Scripts

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor de desarrollo con recarga automática |
| `npm run build` | Compila a `dist/` |
| `npm start` | Corre la versión compilada |
| `npm run typecheck` | Revisa tipos (código y tests) |
| `npm test` | Corre los tests una vez |
| `npm run test:watch` | Tests en modo observador |
| `npm run migrate:up` | Aplica las migraciones pendientes |
| `npm run migrate:down` | Revierte la última migración |
| `npm run migrate:create -- nombre` | Crea una migración nueva |

## Estructura

```
migrations/            Migraciones SQL (000_..., 001_..., ...)
src/
├── app.ts             Arma la app de Express (sin escuchar)
├── server.ts          Punto de entrada: valida entorno y base, y escucha
├── auth/              Registro, login, logout, sesión en cookie y límite de intentos
├── wallet/            Resumen de la billetera, saldos iniciales y formato de los movimientos
├── currency/          Cotizaciones: APIs externas, guardado y renovación
├── deposits/          Depósitos
├── exchange/          Intercambio entre monedas
├── transfers/         Transferencias entre usuarios
├── transactions/      Historial de movimientos
├── users/             Búsqueda del destinatario de una transferencia
├── notifications/     Mails de aviso con AWS SES
├── chat/              Asistente con Gemini
├── config/            env.ts (entorno), database.ts (pool de PostgreSQL) y reglas de negocio (wallet.ts)
├── docs/              Configuración de Swagger
├── middlewares/       Sesión (authMiddleware), control de Origin y errorHandler
├── routes/            index.ts (router principal en /api), /health y /me
└── utils/             AppError, transacciones (withTransaction), validaciones y formato
tests/
├── setup/             Preparación de la base y del entorno de test
├── helpers/           Reset de la base, datos de prueba, cotizaciones y sesión
└── **/*.test.ts       Tests, una carpeta por módulo
```

## Modelo de datos

PostgreSQL, con las reglas del dominio como restricciones de la base: aunque el código tuviera un bug, la base no acepta datos inválidos.

| Tabla | Qué guarda | Relaciones y restricciones |
|---|---|---|
| `users` | Usuarios | Email `UNIQUE` y siempre en minúsculas (`CHECK`). Número de cuenta de 8 dígitos, `UNIQUE` |
| `currencies` | Catálogo de monedas | Código de 3 letras mayúsculas (`CHECK`), `is_active` para habilitarlas o no |
| `exchange_rates` | Última cotización de cada moneda contra USD | FK a `currencies` (dos), `rate > 0`, base distinta de la moneda cotizada |
| `wallets` | Una billetera por usuario | FK a `users`, `UNIQUE (user_id)` |
| `balances` | Saldo de cada billetera en cada moneda | FK a `wallets` y a `currencies`, PK compuesta, `CHECK (amount >= 0)`: nunca hay saldo negativo |
| `transactions` | Historial de movimientos | FK a `wallets` y a `currencies`, `type` limitado por `CHECK`, montos y cotización positivos, forma de cada tipo validada por `CHECK` (un depósito no tiene moneda de origen, una transferencia sí tiene contraparte), `reference_id` une las dos filas de una transferencia |
| `savings_goals` | Metas de ahorro | FK a `wallets` y a `currencies`. **La tabla existe, pero la funcionalidad todavía no está implementada** |

Los montos son `NUMERIC`, nunca `FLOAT`. Las migraciones están en [migrations/](migrations/).

## Seguridad

- **Contraseñas** con bcrypt. El login responde el mismo error si el email no existe o si la contraseña es incorrecta, para no revelar qué emails están registrados.
- **Sesión** en una cookie `httpOnly` (JavaScript no la puede leer), `SameSite=Lax` y `Secure` en producción, con vencimiento de 1 hora.
- **CSRF:** además de `SameSite`, los pedidos que modifican datos con un `Origin` no permitido responden `403`.
- **Límites de uso:** 5 intentos fallidos de login cada 15 minutos por email, 20 búsquedas de usuarios y 10 mensajes al asistente por minuto por usuario.
- **Cada usuario solo accede a su billetera:** la billetera sale siempre de la sesión, nunca de un parámetro del request.
- **Dinero:** los débitos verifican el saldo y descuentan en un mismo paso, y las operaciones de varias filas van en una transacción, con bloqueo de filas para que dos operaciones simultáneas no se pisen.
- **Asistente:** a Gemini solo le llegan las instrucciones fijas y el mensaje del usuario, nunca datos de la base. Un prompt injection no tiene datos que filtrar.

## Convenciones

### Módulos

Cada dominio tiene su carpeta en `src/` (`auth/`, `wallet/`, ...) con sus archivos `*.routes.ts`, `*.controller.ts` y `*.service.ts`. El router del módulo se registra en `src/routes/index.ts`.

### Capas de un endpoint

```
routes  ->  controller  ->  service  ->  PostgreSQL
```

- **Route:** declara la URL, el middleware y la anotación `@swagger`.
- **Controller:** lee y valida la petición, llama al servicio y responde. Sin SQL.
- **Service:** reglas de negocio y consultas a la base. No conoce `req` ni `res`.

### Errores

Todas las respuestas de error tienen la forma `{ "message": "..." }`.

- Para un error esperado, lanzá `new AppError("mensaje para el usuario", status)`.
- **No hace falta try/catch en los controladores:** Express 5 envía los errores de las funciones `async` al `errorHandler`.
- Cualquier error que no sea `AppError` responde 500 sin mostrar detalles y se registra en la consola.

### Dinero

- En la base, siempre `NUMERIC`, nunca `REAL` ni `FLOAT`.
- Los débitos se hacen con un `UPDATE` condicionado (`... AND amount >= $monto`) dentro de una transacción. Si no actualiza ninguna fila, el saldo es insuficiente.
- Las operaciones que tocan más de una fila (intercambio, transferencia) van en una única transacción (`BEGIN` / `COMMIT` / `ROLLBACK`).

### Migraciones

- **Nunca se edita una migración que ya está en `dev`.** Para cambiar el esquema, se crea una nueva.
- Se numeran con 3 dígitos (`008_...`). Si dos ramas crean la misma numeración, la que mergea segunda renumera la suya antes del merge.
- Cada migración incluye su `-- Down Migration`.

### Ramas y PRs

- Ramas desde `dev`: `feat/...`, `fix/...`, `chore/...`, `refactor/...`, `docs/...`.
- PRs chicos, hacia `dev`, con revisión del otro integrante antes de mergear.
- El CI corre chequeo de tipos, tests y build en cada PR.
- Todo endpoint nuevo llega con su test, su anotación `@swagger` y su fila en [docs/api.md](docs/api.md).

## Deploy (Railway)

- **API en producción:** https://jettywallet-backend-production.up.railway.app/api
- **Documentación:** https://jettywallet-backend-production.up.railway.app/api-docs

La API y la base PostgreSQL viven en un mismo proyecto de Railway. Cada push a `dev` se deploya solo.

Cómo está configurado el servicio de la API (en el panel de Railway, **Settings → Deploy**):

1. **Build:** `npm run build`. Railway lo detecta solo a partir del `package.json`.
2. **Pre-deploy command:** `npm run migrate:up`. Corre las migraciones pendientes antes de cada deploy. Si una falla, el deploy se cancela y sigue funcionando la versión anterior.
3. **Arranque:** `npm start`, también detectado solo.
4. **Healthcheck path:** `/api/health`. Railway no manda tráfico a la versión nueva hasta que responda.

No se usa `railway.json`: Railway dejó de soportar la configuración en archivo para servicios nuevos.

Variables del servicio de la API en Railway:

| Variable | Valor |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (referencia a la base del proyecto, por la red interna) |
| `JWT_SECRET` | Cadena larga y aleatoria, **distinta** de la de desarrollo |
| `FRONTEND_URL` | URL del front en Vercel (y `http://localhost:5173` si se quiere probar el front local contra producción) |
| `NODE_ENV` | `production` |
| `CURRENCY_FREAKS_API_KEY`, `FIXER_API_KEY` | Claves de las APIs de cotizaciones |
| `GEMINI_API_KEY` | Clave de Gemini para el asistente |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Credenciales de AWS. Conviene que sean de un usuario IAM con permiso solo para enviar mails (`ses:SendEmail`) |
| `SES_FROM_EMAIL` | Remitente verificado en SES |

`PORT` no se carga: la asigna Railway.

## Tests

```bash
npm test
```

- Los tests de integración usan la base de `DATABASE_URL_TEST`. Antes de correr, se borra su schema y se aplican todas las migraciones desde cero.
- **Nunca** tocan la base de desarrollo, y se niegan a correr si el nombre de la base no termina en `_test`.
- Sin `DATABASE_URL_TEST`, los tests que necesitan base se saltean (con un aviso) y el resto corre igual.

Para crear la base de test local, una sola vez:

```sql
CREATE DATABASE jettywallet_test;
```
