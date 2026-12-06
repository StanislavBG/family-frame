import type { Express, Request, Response } from "express";
import { asyncHandler } from "./middleware";

// OpenStreetMap tile proxy: browsers never contact the tile server directly (privacy, like
// self-hosted fonts). OSM's tile policy requires an identifying User-Agent and caching.
const UPSTREAM = "https://tile.openstreetmap.org";
const USER_AGENT = "FamilyFrame/1.0 (household wall display; tile proxy)";
const MAX_TILES = 500;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 8000;
const MAX_ZOOM = 18;
const INT = /^(0|[1-9]\d*)$/;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47];

export interface MapTileDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

function parseTile(p: Record<string, string>): { z: number; x: number; y: number } | null {
  const { z, x, y } = p;
  if (![z, x, y].every((v) => typeof v === "string" && INT.test(v))) return null;
  const zn = Number(z), xn = Number(x), yn = Number(y);
  if (zn > MAX_ZOOM) return null;
  const max = 2 ** zn - 1;
  if (xn > max || yn > max) return null;
  return { z: zn, x: xn, y: yn };
}

async function readCapped(res: globalThis.Response): Promise<Buffer | null> {
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function registerMapTileRoutes(app: Express, deps: MapTileDeps = {}) {
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { buffer: Buffer; fetchedAt: number }>();
  const inFlight = new Map<string, Promise<Buffer | null>>();

  async function fetchTile(z: number, x: number, y: number): Promise<Buffer | null> {
    try {
      const res = await doFetch(`${UPSTREAM}/${z}/${x}/${y}.png`, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const buf = await readCapped(res);
      if (!buf || buf.length > MAX_BYTES || buf.length < 4) return null;
      if (!PNG_SIG.every((b, i) => buf[i] === b)) return null;
      return buf;
    } catch {
      return null;
    }
  }

  app.get("/api/map-tiles/:z/:x/:y.png", asyncHandler(async (req: Request, res: Response) => {
    if (!req.headers["x-clerk-user-id"]) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const tile = parseTile(req.params as Record<string, string>);
    if (!tile) {
      res.status(400).json({ error: "Invalid tile" });
      return;
    }
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    let buffer: Buffer | null = null;
    const hit = cache.get(key);
    if (hit && now() - hit.fetchedAt < TTL_MS) {
      cache.delete(key);
      cache.set(key, hit);
      buffer = hit.buffer;
    } else {
      if (hit) cache.delete(key);
      let pending = inFlight.get(key);
      if (!pending) {
        pending = fetchTile(tile.z, tile.x, tile.y).then((buf) => {
          inFlight.delete(key);
          if (buf) {
            cache.set(key, { buffer: buf, fetchedAt: now() });
            while (cache.size > MAX_TILES) cache.delete(cache.keys().next().value as string);
          }
          return buf;
        });
        inFlight.set(key, pending);
      }
      buffer = await pending;
    }
    if (!buffer) {
      res.set("Cache-Control", "no-store").status(502).json({ error: "Tile unavailable" });
      return;
    }
    res.set("Content-Type", "image/png");
    res.set("Cache-Control", "private, max-age=604800");
    res.send(buffer);
  }));
}
