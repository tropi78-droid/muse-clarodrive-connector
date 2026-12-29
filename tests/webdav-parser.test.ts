import { describe, expect, it } from "vitest";
import {
  extractRelativeDrivePath,
  parseMultistatusXml,
} from "../src/claro/webdav-parser.js";

describe("webdav-parser", () => {
  it("extracts and decodes relative paths from WebDAV and DAV hrefs", () => {
    expect(extractRelativeDrivePath("/remote.php/webdav/")).toBe("/");
    expect(
      extractRelativeDrivePath("/remote.php/webdav/Documentos/Mi%20Reporte%202026.pdf")
    ).toBe("/Documentos/Mi Reporte 2026.pdf");
    expect(
      extractRelativeDrivePath(
        "https://i0000.clarodrive.com/remote.php/dav/files/alice/Fotos/verano.jpg",
        "/remote.php/dav/files/alice"
      )
    ).toBe("/Fotos/verano.jpg");
  });

  it("parses namespaced Nextcloud multistatus XML correctly", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/></d:resourcetype>
        <oc:fileid>1</oc:fileid>
        <oc:size>2048</oc:size>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/Notas/</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/></d:resourcetype>
        <d:getlastmodified>Mon, 28 Dec 2026 12:00:00 GMT</d:getlastmodified>
        <d:getetag>"abc123"</d:getetag>
        <oc:fileid>42</oc:fileid>
        <oc:permissions>RDNVCK</oc:permissions>
        <oc:favorite>1</oc:favorite>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/plan%202027.md</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getcontentlength>512</d:getcontentlength>
        <d:getcontenttype>text/markdown</d:getcontenttype>
        <d:getetag>"def456"</d:getetag>
        <oc:fileid>99</oc:fileid>
        <oc:favorite>0</oc:favorite>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><d:quota-used-bytes/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

    const items = parseMultistatusXml(xml);
    expect(items).toHaveLength(3);

    expect(items[0]).toMatchObject({
      path: "/",
      isDirectory: true,
      fileId: "1",
      size: 2048,
    });
    expect(items[1]).toMatchObject({
      path: "/Notas",
      name: "Notas",
      isDirectory: true,
      etag: "abc123",
      isFavorite: true,
    });
    expect(items[2]).toMatchObject({
      path: "/plan 2027.md",
      name: "plan 2027.md",
      isDirectory: false,
      size: 512,
      contentType: "text/markdown",
      etag: "def456",
      isFavorite: false,
    });
  });
});
