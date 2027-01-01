import { base64Bytes } from "~/lib/base64";

async function loadSql() {
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
    import("sql.js"),
    import("sql.js/dist/sql-wasm.wasm?url"),
  ]);
  return initSqlJs({ locateFile: () => wasmUrl });
}

// Consult the local icon cache only for exact bookmark URLs. No requests to the
// sites, no third-party favicon service, and no history scan or persistent copy.
export async function bookmarkIcons(encoded: string, urls: readonly string[]) {
  const sql = await loadSql();
  const db = new sql.Database(base64Bytes(encoded));
  const icons = new Map<string, string>();
  try {
    db.exec("PRAGMA query_only = ON");
    const lookup = db.prepare(`
      SELECT bitmap.image_data FROM icon_mapping AS page
      JOIN favicon_bitmaps AS bitmap ON bitmap.icon_id = page.icon_id
      WHERE page.page_url = ? AND length(bitmap.image_data) BETWEEN 8 AND 32768
      ORDER BY abs(bitmap.width - 32), bitmap.width DESC LIMIT 1
    `);
    try {
      for (const url of urls) {
        lookup.bind([url]);
        if (lookup.step()) {
          const image = lookup.get()[0];
          if (image instanceof Uint8Array) {
            const png = btoa(String.fromCharCode(...image));
            if (png.startsWith("iVBORw0KGgo")) icons.set(url, `data:image/png;base64,${png}`);
          }
        }
        lookup.reset();
      }
    } finally {
      lookup.free();
    }
    return icons;
  } finally {
    db.close();
  }
}
