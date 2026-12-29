# Conector Muse ↔ Claro drive

Conector en **Node.js / TypeScript** que integra **Meta Muse** (tanto **Muse Code** vía MCP como la **app de Muse** vía REST/OpenAPI 3.1 y envío a **Muse Connector Platform**) con **Claro drive**.

## Arquitectura real de Claro drive

Se verificó directamente contra el nodo público `https://i0000.clarodrive.com` que **Claro drive** funciona sobre **Nextcloud 33.0.4.1** con **Global Scale**:

- **Estado del nodo**: `GET /status.php`
- **WebDAV**: `/remote.php/webdav/` (HTTP Basic Auth con **Contraseña de Aplicación**)
- **Login Flow v2**: `POST /index.php/login/v2` → permite autenticar en el navegador y recibir una `appPassword` sin exponer la contraseña principal
- **OCS v2**: `/ocs/v2.php/cloud/user`, `/ocs/v2.php/cloud/capabilities` y `/ocs/v2.php/apps/files_sharing/api/v1/shares`
- **Búsqueda resiliente**: intenta `SEARCH` en `/remote.php/dav/` y si el nodo devuelve `503` (como ocurre en nodos Claro drive), cae automáticamente a un recorrido BFS acotado con `PROPFIND` en `/remote.php/webdav/`.

---

## Qué incluye este proyecto

| Ruta | Propósito |
| --- | --- |
| `POST /mcp` | Servidor **MCP Streamable HTTP** (sin estado) con 17 herramientas y anotaciones `readOnlyHint` / `destructiveHint` |
| `stdio` (`npm run start:stdio`) | Servidor MCP local por `stdio` para CLI o pruebas locales |
| `/api/v1/*` | API REST limpia (JSON) para conectores personalizados en la app de Muse |
| `GET /openapi.json` | Especificación **OpenAPI 3.1.0** con `x-muse-permission` (`read`, `write`, `sensitive_write`) |
| `GET /health` | Health check público |

---

## Instalación y ejecución rápida

```bash
npm install
cp .env.example .env
# Edita .env y genera tokens seguros para CONNECTOR_API_KEY y SESSION_SECRET
npm run build
npm start
```

Para desarrollo con recarga automática:

```bash
npm run dev
```

Con Docker:

```bash
cp .env.example .env
docker compose up -d --build
```

---

## Variables de entorno principales (`.env`)

| Variable | Descripción |
| --- | --- |
| `PORT` | Puerto HTTP (por defecto `3000`) |
| `PUBLIC_BASE_URL` | URL pública HTTPS donde se aloja el conector (usada en `/openapi.json`) |
| `CONNECTOR_API_KEY` | Token Bearer requerido para `/mcp` y `/api/v1/*` |
| `SESSION_SECRET` | Clave para cifrar con **AES-256-GCM** la sesión de Login Flow v2 |
| `SESSION_STORE_PATH` | Ruta opcional para persistir la sesión cifrada (`./.claro-session.json`) |
| `CLARO_DRIVE_SERVER_URL` | Nodo Global Scale de Claro drive (por defecto `https://i0000.clarodrive.com`) |
| `CLARO_DRIVE_USERNAME` | *(Opcional)* Usuario si prefieres credencial directa |
| `CLARO_DRIVE_APP_PASSWORD` | *(Opcional)* Contraseña de aplicación (App Password) |
| `READ_ONLY_MODE` | Si es `true`, expone solo las 7 herramientas de lectura y bloquea escrituras (`HTTP 403`) |
| `ALLOW_PER_REQUEST_CREDENTIALS` | Si es `true`, permite cabeceras `X-Claro-Server-Url`, `X-Claro-Username` y `X-Claro-App-Password` |

---

## Autenticación con Claro drive (Login Flow v2)

Recomendado para **no** guardar la contraseña principal:

1. Inicia el flujo:

```bash
curl -X POST http://localhost:3000/api/v1/auth/login-v2/start \
  -H "Authorization: Bearer $CONNECTOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{}'
```

2. Abre la URL `loginUrl` devuelta en tu navegador e inicia sesión en Claro drive para aprobar el acceso.
3. Consulta el estado hasta obtener `"status": "authorized"`:

```bash
curl -X POST http://localhost:3000/api/v1/auth/login-v2/poll \
  -H "Authorization: Bearer $CONNECTOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"flowId":"<FLOW_ID>"}'
```

La contraseña de aplicación emitida se guarda cifrada con AES-256-GCM.

---

## Conectar con Meta Muse

### 1. Muse Code (MCP remoto Streamable HTTP)

En `~/.config/muse/settings.json` (conservando `"schema_version": 1` y tus otros servidores):

```json
{
  "schema_version": 1,
  "mcp_servers": {
    "claro_drive": {
      "transport": "streamable_http",
      "url": "https://tu-dominio.com/mcp",
      "headers": {
        "Authorization": "Bearer TU_CONNECTOR_API_KEY"
      },
      "enabled": true,
      "mode": "optional"
    }
  }
}
```

Reinicia la sesión de `muse` y verifica con `/mcp`.

### 2. App de Muse (conector personalizado REST + OpenAPI 3.1)

1. Despliega el servidor detrás de HTTPS (`PUBLIC_BASE_URL=https://tu-dominio.com`).
2. Pide a Muse crear un conector personalizado apuntando a `https://tu-dominio.com/openapi.json` y configura la autenticación **Bearer** guardando `CONNECTOR_API_KEY` en el *Secure Credentials Store* de Muse (nunca pegues el token en el chat).
3. Prueba con: *"Revisa el estado de mi Claro drive y lista los archivos en la raíz."*

### 3. Muse Connector Platform (`platform.muse.ai`)

Consulta la ficha completa de permisos, efectos secundarios, manejo de errores y límites en [`docs/muse-connector-guidelines.md`](./docs/muse-connector-guidelines.md).

---

## Herramientas incluidas (17)

- **Lectura (7)**: `claro_status`, `claro_get_account`, `claro_list_files`, `claro_get_file_info`, `claro_search_files`, `claro_read_file`, `claro_list_shares`
- **Escritura (6)**: `claro_login_start`, `claro_login_poll`, `claro_create_folder`, `claro_upload_file`, `claro_move_item`, `claro_copy_item`
- **Escritura sensible — requieren confirmación humana (4)**: `claro_logout`, `claro_delete_item`, `claro_create_public_share`, `claro_delete_share`

## Pruebas

```bash
npm run typecheck
npm run build
npm test
```

## Seguridad

- Protección contra *path traversal* (`..`) y bytes nulos.
- Bloqueo explícito de borrado de la raíz (`/`).
- Protección por defecto contra sobrescritura (`overwrite=false` con `If-None-Match: *` y `Overwrite: F`).
- Validación SSRF: solo permite HTTPS hacia nodos externos (`http://` permitido únicamente en `localhost`/`127.0.0.1` o con `ALLOW_INSECURE_HTTP=true`).
- Comparación de `CONNECTOR_API_KEY` en tiempo constante (`timingSafeEqual`).
- Sin registro ni exposición de contraseñas, App Passwords o tokens en respuestas ni logs.
