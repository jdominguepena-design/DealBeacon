import { NEBRASKAMAP_PARCEL_CONFIG } from './config';
import { NebraskaMapFeature, NebraskaMapPageResult } from './types';

export interface FetchNebraskaMapPageParams {
  afterObjectId?: number;
  pageSize?: number;
  countyId?: string;
  outFields?: readonly string[];
  timeoutMs?: number;
  maxRetries?: number;
}

/**
 * Enforces strict Douglas County (`County_ID = '055'`) query scoping.
 */
export function buildDouglasCountyWhereClause(
  afterObjectId = 0,
  countyId: string = NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId
): string {
  if (countyId !== NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId) {
    throw new Error(
      `NebraskaMAP query safety violation: countyId "${countyId}" is not authorized. Only Douglas County ("${NEBRASKAMAP_PARCEL_CONFIG.douglasCountyId}") is permitted.`
    );
  }
  const safeCursor = Number.isFinite(afterObjectId) && afterObjectId > 0 ? Math.floor(afterObjectId) : 0;
  return safeCursor > 0
    ? `County_ID='${countyId}' AND OBJECTID>${safeCursor}`
    : `County_ID='${countyId}'`;
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'DealBeacon-NebraskaMAP-Client/1.0 (+public-parcel-enrichment)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      const bodySnippet = (await res.text()).slice(0, 240);
      const err = new Error(`NebraskaMAP HTTP ${res.status}: ${bodySnippet}`);
      (err as any).statusCode = res.status;
      throw err;
    }
    const json = await res.json();
    if (json?.error) {
      throw new Error(`NebraskaMAP ArcGIS API error: ${JSON.stringify(json.error)}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Queries the total authoritative record count for Douglas County (`County_ID = '055'`).
 */
export async function fetchNebraskaMapDouglasCount(
  timeoutMs = NEBRASKAMAP_PARCEL_CONFIG.requestTimeoutMs
): Promise<number> {
  const where = buildDouglasCountyWhereClause(0);
  const url = `${NEBRASKAMAP_PARCEL_CONFIG.endpoint}?where=${encodeURIComponent(where)}&returnCountOnly=true&f=json`;
  const json = await fetchJsonWithTimeout(url, timeoutMs);
  if (typeof json?.count !== 'number') {
    throw new Error('NebraskaMAP returnCountOnly response missing numeric count.');
  }
  return json.count;
}

/**
 * Fetches one keyset-paginated attribute page (`returnGeometry=false`) from NebraskaMAP
 * with bounded page size, timeout protection, and exponential-backoff retries.
 */
export async function fetchNebraskaMapDouglasPage(
  params: FetchNebraskaMapPageParams = {}
): Promise<NebraskaMapPageResult> {
  const afterObjectId = params.afterObjectId ?? 0;
  const pageSize = Math.max(
    1,
    Math.min(params.pageSize ?? NEBRASKAMAP_PARCEL_CONFIG.defaultPageSize, NEBRASKAMAP_PARCEL_CONFIG.maxPageSize)
  );
  const timeoutMs = params.timeoutMs ?? NEBRASKAMAP_PARCEL_CONFIG.requestTimeoutMs;
  const maxRetries = params.maxRetries ?? NEBRASKAMAP_PARCEL_CONFIG.maxRetries;
  const outFields = (params.outFields ?? NEBRASKAMAP_PARCEL_CONFIG.outFields).join(',');
  const where = buildDouglasCountyWhereClause(afterObjectId, params.countyId);

  const url =
    `${NEBRASKAMAP_PARCEL_CONFIG.endpoint}?where=${encodeURIComponent(where)}` +
    `&outFields=${encodeURIComponent(outFields)}` +
    `&orderByFields=OBJECTID+ASC&returnGeometry=false&resultRecordCount=${pageSize}&f=json`;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const json = await fetchJsonWithTimeout(url, timeoutMs);
      const features: NebraskaMapFeature[] = Array.isArray(json.features) ? json.features : [];
      const lastFeature = features[features.length - 1];
      const maxObjectId =
        lastFeature && typeof lastFeature.attributes?.OBJECTID === 'number'
          ? lastFeature.attributes.OBJECTID
          : null;

      return {
        features,
        exceededTransferLimit: Boolean(json.exceededTransferLimit),
        maxObjectId,
      };
    } catch (err: any) {
      lastErr = err;
      const status = err?.statusCode;
      const isRetryable = !status || status === 429 || status >= 500 || err?.name === 'AbortError';
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      const backoffMs = NEBRASKAMAP_PARCEL_CONFIG.baseRetryDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('NebraskaMAP page fetch failed.');
}

/**
 * Streams all Douglas County attribute features via resumable keyset pagination
 * with polite inter-page pacing and non-advancing cursor protection.
 */
export async function fetchAllNebraskaMapDouglasFeatures(options: {
  startAfterObjectId?: number;
  pageSize?: number;
  maxRecords?: number;
  delayBetweenPagesMs?: number;
  onPage?: (pageNum: number, fetchedTotal: number, lastObjectId: number) => void;
} = {}): Promise<NebraskaMapFeature[]> {
  const pageSize = Math.max(
    1,
    Math.min(options.pageSize ?? NEBRASKAMAP_PARCEL_CONFIG.defaultPageSize, NEBRASKAMAP_PARCEL_CONFIG.maxPageSize)
  );
  const delayMs = options.delayBetweenPagesMs ?? NEBRASKAMAP_PARCEL_CONFIG.minDelayBetweenPagesMs;
  const maxRecords = options.maxRecords;

  const all: NebraskaMapFeature[] = [];
  let cursor = options.startAfterObjectId ?? 0;
  let pageNum = 0;

  while (true) {
    if (maxRecords !== undefined && all.length >= maxRecords) break;
    const remaining = maxRecords !== undefined ? maxRecords - all.length : pageSize;
    const requestCount = Math.min(pageSize, remaining);

    pageNum++;
    const page = await fetchNebraskaMapDouglasPage({
      afterObjectId: cursor,
      pageSize: requestCount,
    });

    if (page.features.length === 0) break;

    all.push(...page.features);

    if (page.maxObjectId === null || page.maxObjectId <= cursor) {
      throw new Error(
        `NebraskaMAP pagination cursor did not advance at page ${pageNum} (maxObjectId=${page.maxObjectId}, cursor=${cursor}).`
      );
    }
    cursor = page.maxObjectId;
    options.onPage?.(pageNum, all.length, cursor);

    if (page.features.length < requestCount) break;
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  return all;
}
