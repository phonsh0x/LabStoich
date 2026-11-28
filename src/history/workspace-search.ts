import type { Compound } from '../chemistry/types';
import { lastModified, type ReactionRecord, type WorkspaceSnapshot } from './workspace';

export interface ReactionSearch {
  query: string;
  project: string;
  series: string;
  status: string;
  dateField: 'created' | 'modified';
  from: string;
  to: string;
  archived: 'exclude' | 'include' | 'only';
  favorites: boolean;
  sort: 'created' | 'modified' | 'recent' | 'name';
}

export const defaultReactionSearch: ReactionSearch = { query: '', project: '', series: '', status: '',
  dateField: 'modified', from: '', to: '', archived: 'exclude', favorites: false, sort: 'modified' };

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
const compareName = new Intl.Collator('zh-CN', { numeric: true });
const localDay = (timestamp: string) => {
  const date = new Date(timestamp);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
};

export function aliasesByIdentity(compounds: readonly Compound[]): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, readonly string[]>();
  for (const item of compounds) {
    const names = [item.preferredName, item.nameZh, item.nameEn, item.abbreviation, ...(item.aliases ?? [])]
      .filter((name): name is string => !!name);
    result.set(item.compoundId, names);
    if (item.cas) result.set('cas:' + item.cas, [...(result.get('cas:' + item.cas) ?? []), ...names]);
  }
  return result;
}

export function findReactions(workspace: WorkspaceSnapshot, search: ReactionSearch, aliases: ReadonlyMap<string, readonly string[]>) {
  const projects = new Map(workspace.head.projects.map(project => [project.id, project]));
  const series = new Map(workspace.head.series.map(item => [item.id, item]));
  const tokens = normalize(search.query).split(' ').filter(Boolean);
  const results: { record: ReactionRecord; location: string; match: string }[] = [];
  for (const record of workspace.records) {
    const project = projects.get(record.projectId)!;
    const archived = record.archived || project.archived;
    if ((search.archived === 'exclude' && archived) || (search.archived === 'only' && !archived)
      || (search.project && record.projectId !== search.project) || (search.series && record.seriesId !== search.series)
      || (search.favorites && !record.favorite) || (search.status && (record.experiment.status ?? '草稿') !== search.status)) continue;
    if (search.from || search.to) {
      const day = localDay(search.dateField === 'created' ? record.createdAt : lastModified(record));
      if (search.from && day < search.from || search.to && day > search.to) continue;
    }
    const seriesName = record.seriesId ? series.get(record.seriesId)!.name : '';
    const location = [project.name, seriesName].filter(Boolean).join(' / ');
    let match = '';
    if (tokens.length) {
      const searchable = [record.draft.reactionName, record.experiment.number, project.name, project.short, seriesName,
        record.experiment.notes, record.experiment.actualNotes, record.experiment.plannedNotes];
      for (const reagent of record.draft.reagents) {
        searchable.push(reagent.name, reagent.cas, reagent.note,
          ...(aliases.get(reagent.compoundReference?.id ?? '') ?? []), ...(aliases.get('cas:' + reagent.cas) ?? []));
      }
      const terms = searchable.filter((term): term is string => !!term).map(text => ({ text, key: normalize(text) }));
      const matches = tokens.map(token => terms.find(term => term.key.includes(token))?.text);
      if (matches.some(text => text === undefined)) continue;
      match = [...new Set(matches)].join(' · ').slice(0, 160);
    }
    results.push({ record, location, match });
  }
  const timestamp = (record: ReactionRecord) => search.sort === 'created' ? record.createdAt
    : search.sort === 'recent' ? record.accessedAt : lastModified(record);
  return results.sort((a, b) => (search.sort === 'name'
    ? compareName.compare(a.record.draft.reactionName, b.record.draft.reactionName)
    : Date.parse(timestamp(b.record)) - Date.parse(timestamp(a.record))) || a.record.id.localeCompare(b.record.id));
}
