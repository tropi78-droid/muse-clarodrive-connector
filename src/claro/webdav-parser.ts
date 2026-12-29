import { XMLParser } from "fast-xml-parser";
import { DriveItem, isRecord } from "../types.js";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
  isArray: (tagName) => tagName === "response" || tagName === "propstat",
});

function asString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (isRecord(value) && "#text" in value) {
    return asString(value["#text"]);
  }
  return null;
}

function asNumber(value: unknown): number | null {
  const str = asString(value);
  if (str === null) {
    return null;
  }
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

function isCollection(prop: Record<string, unknown>): boolean {
  const resourceType = prop["resourcetype"];
  if (!isRecord(resourceType)) {
    return false;
  }
  return "collection" in resourceType;
}

export function extractRelativeDrivePath(
  href: string,
  davPrefix = "/remote.php/webdav"
): string {
  let pathname = href;
  try {
    if (href.startsWith("http://") || href.startsWith("https://")) {
      pathname = new URL(href).pathname;
    }
  } catch {
    pathname = href;
  }

  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // keep raw if malformed percent-encoding
  }

  // Handle both /remote.php/webdav/... and /remote.php/dav/files/<user>/...
  const webdavMarker = davPrefix.replace(/\/+$/, "");
  const idx = decoded.indexOf(webdavMarker);
  let relative = idx >= 0 ? decoded.slice(idx + webdavMarker.length) : decoded;

  if (idx < 0) {
    const davFilesMatch = decoded.match(/\/remote\.php\/dav\/files\/[^/]+(.*)$/);
    if (davFilesMatch) {
      relative = davFilesMatch[1] ?? "";
    }
  }

  relative = relative.replace(/^\/+/, "").replace(/\/+$/, "");
  return relative ? `/${relative}` : "/";
}

export function getDisplayName(relativePath: string): string {
  if (relativePath === "/") {
    return "/";
  }
  const parts = relativePath.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? relativePath;
}

function pickOkProp(propstatRaw: unknown): Record<string, unknown> | null {
  const list = Array.isArray(propstatRaw)
    ? propstatRaw
    : propstatRaw
      ? [propstatRaw]
      : [];

  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const status = asString(entry["status"]) ?? "";
    if (status.includes(" 200") || status === "") {
      const prop = entry["prop"];
      if (isRecord(prop)) {
        return prop;
      }
    }
  }
  return null;
}

export function parseMultistatusXml(
  xmlBody: string,
  davPrefix = "/remote.php/webdav"
): DriveItem[] {
  if (!xmlBody.trim()) {
    return [];
  }

  const parsed = xmlParser.parse(xmlBody) as unknown;
  if (!isRecord(parsed)) {
    return [];
  }

  const multistatus = parsed["multistatus"];
  if (!isRecord(multistatus)) {
    return [];
  }

  const responsesRaw = multistatus["response"];
  const responses = Array.isArray(responsesRaw)
    ? responsesRaw
    : responsesRaw
      ? [responsesRaw]
      : [];

  const items: DriveItem[] = [];

  for (const entry of responses) {
    if (!isRecord(entry)) continue;
    const href = asString(entry["href"]);
    if (!href) continue;

    const prop = pickOkProp(entry["propstat"]);
    if (!prop) continue;

    const relativePath = extractRelativeDrivePath(href, davPrefix);
    const dir = isCollection(prop);
    const sizeRaw = asNumber(prop["getcontentlength"]);
    const favRaw = asString(prop["favorite"]);
    const etagRaw = asString(prop["getetag"]);

    items.push({
      path: relativePath,
      name: getDisplayName(relativePath),
      isDirectory: dir,
      size: sizeRaw ?? (dir ? asNumber(prop["size"]) : null),
      contentType: dir ? "inode/directory" : asString(prop["getcontenttype"]),
      etag: etagRaw ? etagRaw.replace(/^"+|"+$/g, "") : null,
      lastModified: asString(prop["getlastmodified"]),
      fileId: asString(prop["fileid"]),
      permissions: asString(prop["permissions"]),
      isFavorite: favRaw === null ? null : favRaw === "1" || favRaw === "true",
    });
  }

  return items;
}
