/**
 * ORBINEX — Single-Service Entity Intelligence Fallback
 *
 * Provides direct ontology resolution inside Next.js when an external `INTEL_URL`
 * sidecar container is not deployed (e.g. unified Render Web Service deployment).
 */

export type EntityType = 'aircraft' | 'vessel' | 'company' | 'person' | 'ip' | 'country';

export interface EntityNode {
  id: string;
  label: string;
  type: string;
  properties: Record<string, string | boolean | number>;
}

export interface EntityLink {
  source: string;
  target: string;
  label: string;
}

export interface EntityFallbackResult {
  nodes: EntityNode[];
  links: EntityLink[];
  degraded: boolean;
  entity: { type: EntityType; id: string };
  source: string;
  fallback: true;
  timestamp: string;
}

const REG_PREFIXES: Record<string, string> = {
  N: 'United States',
  C: 'Canada',
  G: 'United Kingdom',
  F: 'France',
  D: 'Germany',
  I: 'Italy',
  B: 'China',
  JA: 'Japan',
  HL: 'South Korea',
  VH: 'Australia',
  ZK: 'New Zealand',
  VT: 'India',
  PR: 'Brazil',
  PP: 'Brazil',
  XA: 'Mexico',
  RA: 'Russia',
  TC: 'Turkey',
  A6: 'United Arab Emirates',
  A7: 'Qatar',
  '9V': 'Singapore',
  '9M': 'Malaysia',
  HS: 'Thailand',
  PK: 'Pakistan',
  '4X': 'Israel',
  OE: 'Austria',
  HB: 'Switzerland',
  LN: 'Norway',
  SE: 'Sweden',
  EI: 'Ireland',
  EC: 'Spain',
  OO: 'Belgium',
  SP: 'Poland',
};

function dedupGraph(nodes: EntityNode[], links: EntityLink[]): { nodes: EntityNode[]; links: EntityLink[] } {
  const seenN = new Set<string>();
  const uniqNodes = nodes.filter((n) => {
    if (seenN.has(n.id)) return false;
    seenN.add(n.id);
    return true;
  });
  const seenL = new Set<string>();
  const uniqLinks = links.filter((l) => {
    const k = `${l.source}|${l.label}|${l.target}`;
    if (seenL.has(k)) return false;
    seenL.add(k);
    return true;
  });
  return { nodes: uniqNodes, links: uniqLinks };
}

async function resolveWikidataSummary(query: string): Promise<{ label: string; description?: string; qid?: string } | null> {
  const url = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=en&limit=1&format=json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ORBINEX-Intel/2.0 (single-service)' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return null;
  const json = await res.json();
  const hit = json?.search?.[0];
  if (!hit) return null;
  return {
    label: hit.label || query,
    description: hit.description || undefined,
    qid: hit.id || undefined,
  };
}

export async function resolveEntityFallback(
  type: EntityType,
  rawId: string,
  props: { registration?: string; model?: string; icao24?: string } = {},
): Promise<EntityFallbackResult> {
  const id = rawId.trim().slice(0, 200);
  const rootId = `${type}:${id}`;
  const nodes: EntityNode[] = [
    { id: rootId, label: id, type, properties: { source: 'ORBINEX In-Process Resolver' } },
  ];
  const links: EntityLink[] = [];
  let degraded = false;

  if (type === 'aircraft') {
    const reg = (props.registration || id).toUpperCase().trim();
    const prefix2 = reg.slice(0, 2);
    const prefix1 = reg.slice(0, 1);
    const country = REG_PREFIXES[prefix2] || REG_PREFIXES[prefix1];
    if (country) {
      const cid = `country:${country}`;
      nodes.push({ id: cid, label: country, type: 'country', properties: { source: 'ICAO Registration Prefix' } });
      links.push({ source: rootId, target: cid, label: 'REGISTERED IN' });
    }
    if (props.model) {
      const mid = `aircraft:model:${props.model}`;
      nodes.push({ id: mid, label: props.model, type: 'aircraft', properties: { source: 'ADS-B Telemetry' } });
      links.push({ source: rootId, target: mid, label: 'AIRCRAFT TYPE' });
    }
    if (props.icao24) {
      nodes[0].properties.icao24 = props.icao24;
    }
  } else if (type === 'ip') {
    try {
      const res = await fetch(
        `http://ip-api.com/json/${encodeURIComponent(id)}?fields=status,country,regionName,city,isp,org,as,proxy,hosting`,
        { signal: AbortSignal.timeout(5000) },
      );
      if (!res.ok) {
        degraded = true;
      } else {
        const data = await res.json();
        if (data.status === 'success') {
          if (data.isp) {
            const ispId = `company:${data.isp}`;
            nodes.push({ id: ispId, label: data.isp, type: 'company', properties: { org: data.org || '', role: 'ISP', source: 'ip-api.com' } });
            links.push({ source: rootId, target: ispId, label: 'HOSTED BY' });
          }
          if (data.country) {
            const cid = `country:${data.country}`;
            nodes.push({ id: cid, label: data.country, type: 'country', properties: { city: data.city || '', source: 'ip-api.com' } });
            links.push({ source: rootId, target: cid, label: 'LOCATED IN' });
          }
        }
      }
    } catch {
      degraded = true;
    }
  } else {
    try {
      const wd = await resolveWikidataSummary(id);
      if (wd) {
        const wid = `wikidata:${wd.qid || wd.label}`;
        nodes.push({
          id: wid,
          label: wd.label,
          type: type === 'country' ? 'country' : type,
          properties: {
            qid: wd.qid || '',
            description: wd.description || '',
            source: 'Wikidata Open Ontology',
          },
        });
        links.push({ source: rootId, target: wid, label: 'MATCHES ENTITY' });
      }
    } catch {
      degraded = true;
    }
  }

  const graph = dedupGraph(nodes, links);
  return {
    ...graph,
    degraded,
    entity: { type, id },
    source: 'ORBINEX In-Process Intel Fallback',
    fallback: true,
    timestamp: new Date().toISOString(),
  };
}
