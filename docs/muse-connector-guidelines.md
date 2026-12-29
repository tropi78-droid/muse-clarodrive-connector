# Muse Connector Platform — Documentation & Review Pack

This document maps the **Claro drive Connector** to the official Muse Connector Guidelines (`https://platform.muse.ai/docs`) for listing submission and tool review.

> Note: Per Muse brand guidelines (Section 5.1), do **not** use "Muse" or "Meta" in the public Connector listing name. Use a product-specific name such as **"Claro drive Connector"**.

## 1. Endpoints & Authentication

- **Hosted MCP Endpoint (Streamable HTTP)**: `https://<your-domain>/mcp`
- **REST API Base URL**: `https://<your-domain>/api/v1`
- **OpenAPI 3.1 Spec**: `https://<your-domain>/openapi.json`
- **Health Check**: `https://<your-domain>/health`
- **Connector Auth**: `Authorization: Bearer <CONNECTOR_API_KEY>` (API key)
- **Read-Only Access Mode**: Set `READ_ONLY_MODE=true` to expose strictly read-only tools (7 tools) and block all write/sensitive endpoints (`HTTP 403 READ_ONLY_MODE`).
- **Upstream Auth to Claro drive**: Official Nextcloud Login Flow v2 (issues per-app revocable App Passwords, encrypted at rest with AES-256-GCM using `SESSION_SECRET`).

## 2. Tool Classification Matrix (17 / 200 max)

| Tool / `operationId` | REST Endpoint | Muse Classification | Side Effects & Notes |
| --- | --- | --- | --- |
| `claro_status` | `GET /api/v1/status` | **Read** | Reads node `status.php` and non-secret session metadata. |
| `claro_get_account` | `GET /api/v1/account` | **Read** | Reads user profile and storage quota via OCS v2. |
| `claro_list_files` | `GET /api/v1/files` | **Read** | Lists directory children via WebDAV `PROPFIND Depth: 1`. |
| `claro_get_file_info` | `GET /api/v1/files/info` | **Read** | Reads metadata for one path via WebDAV `PROPFIND Depth: 0`. |
| `claro_search_files` | `GET /api/v1/files/search` | **Read** | Searches filenames (WebDAV `SEARCH` with bounded BFS `PROPFIND` fallback). |
| `claro_read_file` | `GET /api/v1/files/content` | **Read** | Downloads file content (`utf8` for text or `base64` for binary, max `MAX_DOWNLOAD_BYTES`). |
| `claro_list_shares` | `GET /api/v1/shares` | **Read** | Lists shares and public links via OCS Sharing API v1. |
| `claro_login_start` | `POST /api/v1/auth/login-v2/start` | **Write** | Creates a temporary 20-minute Login Flow v2 session and returns browser `loginUrl`. |
| `claro_login_poll` | `POST /api/v1/auth/login-v2/poll` | **Write** | Polls Login Flow v2 and stores the resulting encrypted App Password. |
| `claro_create_folder` | `POST /api/v1/folders` | **Write** | Creates folder(s) via WebDAV `MKCOL` (idempotent when `recursive=true`). |
| `claro_upload_file` | `POST /api/v1/files/upload` | **Write** | Creates a file via WebDAV `PUT`. Refuses overwrite unless `overwrite=true` (`HTTP 409`). |
| `claro_move_item` | `POST /api/v1/files/move` | **Write** | Moves/renames a file or folder via WebDAV `MOVE`. Refuses overwrite unless `overwrite=true`. |
| `claro_copy_item` | `POST /api/v1/files/copy` | **Write** | Copies a file or folder via WebDAV `COPY`. Refuses overwrite unless `overwrite=true`. |
| `claro_logout` | `POST /api/v1/auth/logout` | **Sensitive write** | Disconnects account access and deletes persisted encrypted session file. Requires HITL approval. |
| `claro_delete_item` | `DELETE /api/v1/files` | **Sensitive write** | Deletes file/folder via WebDAV `DELETE` (moves to trashbin if enabled by node). Root `/` denied. Requires HITL approval. |
| `claro_create_public_share` | `POST /api/v1/shares` | **Sensitive write** | Exposes file/folder via public URL (defaults to read-only `permissions=1`, supports `password` and `expireDate`). Requires HITL approval. |
| `claro_delete_share` | `DELETE /api/v1/shares/{shareId}` | **Sensitive write** | Immediately revokes a share link. Requires HITL approval. |

## 3. Error Format & Status Handling

All REST errors and MCP `isError: true` payloads return consistent JSON:

```json
{
  "error": "Human-readable description",
  "code": "MACHINE_READABLE_CODE",
  "status": 409,
  "hint": "Actionable next step"
}
```

Key codes: `UNAUTHORIZED` (401), `CLARO_AUTH_REQUIRED` (401), `CLARO_UNAUTHORIZED` (401), `READ_ONLY_MODE` (403), `NOT_FOUND` (404), `FILE_ALREADY_EXISTS` (409), `DESTINATION_EXISTS` (409), `PAYLOAD_TOO_LARGE` / `FILE_TOO_LARGE` (413), `RATE_LIMITED` (429), `SERVICE_UNAVAILABLE` (503), `INSUFFICIENT_STORAGE` (507).

## 4. Rate Limits & Operational Limits

- Default HTTP rate limit: **120 requests / 60 seconds** per IP (configurable via `RATE_LIMIT_WINDOW_MS` and `RATE_LIMIT_MAX_REQUESTS`).
- Default upload limit: **50 MB** (`MAX_UPLOAD_BYTES`).
- Default download limit: **25 MB** (`MAX_DOWNLOAD_BYTES`).
- Upstream request timeout: **30 seconds** (`REQUEST_TIMEOUT_MS`).
- Search fallback bounds: up to 100 results, 20 folders scanned (max 50), max depth 6.

## 5. Security & Data Handling Summary

- **In transit**: HTTPS enforced for all external Claro drive node URLs.
- **At rest**: Persisted App Password session encrypted with **AES-256-GCM** (`0600` file permissions).
- **Secret hygiene**: Passwords, App Passwords, and Bearer tokens are never returned in tool responses, OpenAPI docs, or logs.
- **User deletion**: Calling `claro_logout` / `POST /api/v1/auth/logout` deletes the encrypted session file immediately.
- **Regional / account disclosures**: Requires an active Claro drive account (América Móvil / Telmex / Telcel / Claro). Users whose accounts reside on another Global Scale shard can configure `CLARO_DRIVE_SERVER_URL`.
