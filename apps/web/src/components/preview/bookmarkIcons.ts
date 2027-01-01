import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";

async function loadSql() {
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
    import("sql.js"),
    import("sql.js/dist/sql-wasm.wasm?url"),
  ]);
  return initSqlJs({ locateFile: () => wasmUrl });
}

// The standard text file reader truncates at 1 MiB. This uses the local T3
// file service, without navigating to the bookmark or downloading a file to disk.
export async function readBookmarkIcons(
  assetUrl: string,
  urls: readonly string[],
  signal: AbortSignal,
) {
  const response = await fetch(assetUrl, {
    signal,
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok || response.status === 206) throw new Error("Incomplete browser icon file");
  const bytes = new Uint8Array(await response.arrayBuffer());
  signal.throwIfAborted();
  return bookmarkIcons(bytes, urls);
}

// Consult Chrome only for exact bookmark URLs. Never retain the database.
export async function bookmarkIcons(bytes: Uint8Array, urls: readonly string[]) {
  const sql = await loadSql();
  const db = new sql.Database(bytes);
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

const iconSchema = Schema.Record(Schema.String, Schema.String);

// Keep only small PNGs. Hash the key so no second list of private URLs or query
// strings has to be stored. Old icons remain until a new image actually decodes.
export async function bookmarkIconCache(host: string, urls: readonly string[]) {
  const key = `t3code:bookmark-icons:v1:${host}`;
  const encoder = new TextEncoder();
  const keys = new Map(
    await Promise.all(
      urls.map(async (url) => {
        const digest = await crypto.subtle.digest("SHA-256", encoder.encode(url));
        return [url, btoa(String.fromCharCode(...new Uint8Array(digest)))] as const;
      }),
    ),
  );
  const read = () => readLocalStorageValue(key, {}, iconSchema);
  const current = () => {
    const saved = read();
    const icons = new Map<string, string>();
    for (const [url, id] of keys) {
      const src = saved[id];
      if (src?.startsWith("data:image/png;base64,")) icons.set(url, src);
    }
    return icons;
  };
  const update = async (candidates: ReadonlyMap<string, string>, signal: AbortSignal) => {
    const accepted = new Map<string, string>();
    const saved = read();
    await Promise.all(
      [...candidates].map(async ([url, src]) => {
        const id = keys.get(url);
        if (!id || src === saved[id] || !src.startsWith("data:image/png;base64,")) return;
        const image = new Image();
        image.src = src;
        try {
          await image.decode();
          if (image.naturalWidth && image.naturalHeight) accepted.set(id, src);
        } catch {
          // Chrome may be partway through an icon update. Use the previous PNG.
        }
      }),
    );
    signal.throwIfAborted();
    if (accepted.size) {
      writeLocalStorageValue(
        key,
        (previous) => ({ ...previous, ...Object.fromEntries(accepted) }),
        {},
        iconSchema,
        { keepRejected: true },
      );
    }
    return current();
  };
  return { current, update };
}
