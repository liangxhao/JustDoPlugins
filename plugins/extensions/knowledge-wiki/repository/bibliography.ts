import { BIBLIOGRAPHY_LIMITS, bibliographyManifestSchema, parseBibliographyUrl } from '../bibliography-contracts';
import { KnowledgeError } from '../contracts';
import { hashBytes } from './objects';

type Membership = { groupId: string; entry: number; groupIndex: number; path: string[]; direct: boolean };
type Group = { id: string; title: string; path: string[]; parentId: string };
type Paper = {
  id: string; title: string; titleEntry: number; aliases: string[]; entries: number[]; memberships: Membership[];
  year?: number; url?: string; doi?: string; arxiv?: string; metadataSourceUrl?: string;
};
type Entry = {
  title: string; aliases: string[]; memberships: Membership[];
  year?: number; url?: string; metadataSourceUrl?: string;
};

const doiHost = new Set(['doi.org', 'dx.doi.org']);
const arxivHost = new Set(['arxiv.org', 'www.arxiv.org', 'export.arxiv.org']);
const doiPattern = /^10\.\d{4,9}\/[^\s\p{Cc}]+$/u;
const arxivPattern = /^(\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7})(?:v[1-9]\d*)?$/;
const ordered = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

function urlPath(url: URL): string {
  try { return decodeURIComponent(url.pathname); }
  catch { return ''; }
}

function doiValue(value: string): string | undefined {
  const normalized = value.replace(/^doi:\s*/i, '').toLowerCase();
  return doiPattern.test(normalized) ? normalized : undefined;
}

function arxivValue(value: string): string | undefined {
  return arxivPattern.exec(value.replace(/^arxiv:\s*/i, '').toLowerCase())?.[1];
}

function doiFromUrl(url: URL): string | undefined {
  return doiHost.has(url.hostname) && !url.port ? doiValue(urlPath(url).slice(1)) : undefined;
}

function arxivFromUrl(url: URL): string | undefined {
  if (!arxivHost.has(url.hostname) || url.port) return undefined;
  const path = /^\/(?:abs|pdf|html)\/(.+)$/.exec(urlPath(url))?.[1];
  return path ? arxivValue(path.replace(/\.pdf$/i, '')) : undefined;
}

function explicitIdentifier(value: string, fromUrl: (url: URL) => string | undefined, fromId: (id: string) => string | undefined): string | undefined {
  const url = parseBibliographyUrl(value);
  return url ? fromUrl(url) : fromId(value);
}

function scopedId(collection: string, kind: 'root' | 'group' | 'paper', key = ''): string {
  const hash = hashBytes(JSON.stringify(['knowledge-bibliography-v1', collection, kind, key]));
  const variant = ((parseInt(hash[16], 16) & 3) | 8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function decode(bytes: Uint8Array) {
  if (bytes.byteLength > BIBLIOGRAPHY_LIMITS.bytes) throw new KnowledgeError('LIMIT_EXCEEDED', 'Bibliography exceeds the 1 MiB archive limit.');
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new KnowledgeError('INVALID_INPUT', 'Use a UTF-8 JSON bibliography manifest.'); }
  const parsed = bibliographyManifestSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const path = parsed.error.issues[0]?.path;
  if (path?.[0] === 'entries' && typeof path[1] === 'number')
    throw new KnowledgeError('INVALID_INPUT', `Bibliography entry ${path[1] + 1} does not match the manifest schema.`);
  throw new KnowledgeError('INVALID_INPUT', 'Bibliography does not match the version 1 manifest schema.');
}

function preferredEntry(record: Entry) {
  return JSON.stringify([record.metadataSourceUrl ? 0 : 1, record.title, record.url ?? '', record.year ?? 0, record.metadataSourceUrl ?? '']);
}

export function planBibliography(bytes: Uint8Array, lookupAlias: (collection: string, key: string) => string | undefined) {
  const manifest = decode(bytes);
  const { collection } = manifest;
  const rootId = scopedId(collection, 'root');
  const groups = new Map<string, Group>();
  const entries = manifest.entries.map((input, entry): Entry => {
    const url = input.url ? new URL(input.url) : undefined;
    const doi = input.doi ? explicitIdentifier(input.doi, doiFromUrl, doiValue) : undefined;
    const arxiv = input.arxiv ? explicitIdentifier(input.arxiv, arxivFromUrl, arxivValue) : undefined;
    if ((input.doi && !doi) || (input.arxiv && !arxiv)) throw new KnowledgeError('INVALID_INPUT', `Bibliography entry ${entry + 1} contains a malformed DOI or arXiv identifier.`);
    const aliases: string[] = [];
    if (doi) aliases.push(`doi:${doi}`);
    if (arxiv) aliases.push(`arxiv:${arxiv}`);
    if (url) {
      const exposedDoi = doiFromUrl(url), exposedArxiv = arxivFromUrl(url);
      if (exposedDoi) aliases.push(`doi:${exposedDoi}`);
      else if (exposedArxiv) aliases.push(`arxiv:${exposedArxiv}`);
      else {
        aliases.push(`url:${url.href}`);
        // Fragment-only links can identify different list entries on one page.
        // Ignore that fragment only when the submitted title also agrees.
        const withoutFragment = new URL(url);
        withoutFragment.hash = '';
        aliases.push(`url-title:${JSON.stringify([withoutFragment.href, input.title.normalize('NFC').toLowerCase()])}`);
      }
    }
    const memberships = (input.groups ?? []).flatMap((labels, groupIndex) => {
      const path = labels.map(label => label.normalize('NFC'));
      let parentId = rootId;
      return path.map((title, index) => {
        const prefix = path.slice(0, index + 1), key = JSON.stringify(prefix);
        let group = groups.get(key);
        if (!group) {
          if (groups.size === BIBLIOGRAPHY_LIMITS.groups) throw new KnowledgeError('LIMIT_EXCEEDED', `Bibliography exceeds its group limit at entry ${entry + 1}.`);
          group = { id: scopedId(collection, 'group', key), title, path: prefix, parentId };
          groups.set(key, group);
        }
        parentId = group.id;
        return { groupId: group.id, entry, groupIndex, path, direct: index === path.length - 1 };
      });
    });
    return { title: input.title.normalize('NFC'), aliases: [...new Set(aliases)], memberships, year: input.year, url: url?.href, metadataSourceUrl: input.metadataSourceUrl ? new URL(input.metadataSourceUrl).href : undefined };
  });

  const parents = entries.map((_, index) => index);
  const find = (index: number) => {
    while (parents[index] !== index) { parents[index] = parents[parents[index]]; index = parents[index]; }
    return index;
  };
  const join = (left: number, right: number) => {
    const first = find(left), second = find(right);
    parents[Math.max(first, second)] = Math.min(first, second);
  };
  const aliasOwners = new Map<string, { entry: number; existing?: string }>();
  const pageOwners = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    for (const key of entry.aliases) {
      const owner = aliasOwners.get(key);
      if (owner) { join(index, owner.entry); continue; }
      const existing = lookupAlias(collection, key);
      aliasOwners.set(key, { entry: index, existing });
      if (existing) {
        const previous = pageOwners.get(existing);
        if (previous === undefined) pageOwners.set(existing, index);
        else join(index, previous);
      }
    }
  }
  const components = new Map<number, number[]>();
  for (const index of entries.keys()) {
    const root = find(index), component = components.get(root);
    if (component) component.push(index);
    else components.set(root, [index]);
  }

  const papers: Paper[] = [...components.values()].map(indices => {
    const rows = indices.map(index => entries[index]);
    const aliases = [...new Set(rows.flatMap(row => row.aliases))].sort(ordered);
    const dois = aliases.filter(key => key.startsWith('doi:'));
    const arxivIds = aliases.filter(key => key.startsWith('arxiv:'));
    const existing = new Set(aliases.map(key => aliasOwners.get(key)?.existing).filter(Boolean));
    if (dois.length > 1 || arxivIds.length > 1 || existing.size > 1)
      throw new KnowledgeError('CONFLICT', `Bibliography has conflicting paper identifiers for the entries starting at entry ${indices[0] + 1}.`);
    const sortedRows = rows.slice().sort((left, right) => ordered(preferredEntry(left), preferredEntry(right)));
    const memberships = new Map<string, Membership>();
    for (const row of rows) for (const membership of row.memberships) {
      const saved = memberships.get(membership.groupId);
      if (!saved || (membership.direct && !saved.direct)) memberships.set(membership.groupId, membership);
    }
    return {
      id: existing.values().next().value ?? scopedId(collection, 'paper', dois[0] ?? arxivIds[0] ?? aliases[0]),
      title: sortedRows[0].title, titleEntry: indices[rows.indexOf(sortedRows[0])], aliases, entries: indices,
      memberships: [...memberships.values()].sort((left, right) => ordered(left.groupId, right.groupId)),
      year: sortedRows.find(row => row.year !== undefined)?.year,
      url: sortedRows.find(row => row.url !== undefined)?.url,
      doi: dois[0]?.slice(4), arxiv: arxivIds[0]?.slice(6), metadataSourceUrl: sortedRows[0].metadataSourceUrl,
    };
  });
  return {
    collection, title: manifest.title.normalize('NFC'), rootId, entries: entries.length, titles: entries.map(entry => entry.title),
    groups: [...groups.entries()].sort(([left], [right]) => ordered(left, right)).map(([, group]) => group),
    papers: papers.sort((left, right) => ordered(left.id, right.id)),
  };
}
