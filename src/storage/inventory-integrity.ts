import { validateDensityReference } from '../chemistry/density-reference';
import type { Compound, DensityReference } from '../chemistry/types';
import { validateCompound } from '../chemistry/validation';
import { hasSafeData } from '../import/preview-input';
import { validateInventoryDensityBinding, type InventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryItem } from '../inventory/types';
import { validateInventoryItem } from '../inventory/validation';
import { commitOriginsMatch, id, natural, validImportBatch, validImportOrigin } from './inventory-records';
import { InventoryStoreError, type ImportBatch, type ImportEntity, type ImportRowOrigin, type InventoryArchive } from './inventory-types';

export function invalidRecord(path: string): never {
  throw new InventoryStoreError('invalid-record', '库存记录或关联无效', path);
}
export function checkedCompound(value: Compound): Compound {
  if (!id(value?.compoundId)) invalidRecord('compound.compoundId');
  const result = validateCompound(value);
  if (result.status === 'error') invalidRecord(result.errors[0].path);
  return result.compound;
}

export function checkedItem(item: InventoryItem, compounds: ReadonlySet<string>): InventoryItem {
  if (!id(item?.inventoryItemId)) invalidRecord('inventoryItem.inventoryItemId');
  const result = validateInventoryItem(item, compounds);
  if (result.status === 'error') invalidRecord(result.errors[0].path);
  return result.item;
}

export function checkedDensity(reference: DensityReference, compounds: ReadonlySet<string>): DensityReference {
  if (!id(reference?.id) || !compounds.has(reference.compoundId)) invalidRecord('densityReference.compoundId');
  const result = validateDensityReference(reference);
  if (result.status === 'error') invalidRecord(result.errors[0].path);
  return result.densityReference;
}

export function checkedBinding(binding: InventoryDensityBinding, item: InventoryItem | undefined,
  compound: Compound | undefined, references: readonly DensityReference[]): InventoryDensityBinding {
  if (!id(binding?.inventoryItemId) || !item || !compound) invalidRecord('binding.inventoryItemId');
  if (binding.bottleDensity && !id(binding.bottleDensity.id)) invalidRecord('binding.bottleDensity.id');
  const result = validateInventoryDensityBinding(binding, { items: [item], compounds: [compound], references });
  if (result.status === 'error') invalidRecord(result.errors[0].path);
  return result.binding;
}

type Source = (Compound | InventoryItem | DensityReference)['dataSources'][number];
function sourceSignature(source: Source): string {
  const origin = 'importOrigin' in source ? source.importOrigin : undefined;
  return JSON.stringify([source.sourceId, source.kind, source.reference, [...source.fields].sort(),
    origin ? [origin.batchId, origin.sheetName, origin.rowNumber] : null,
    'sourceUrl' in source ? source.sourceUrl ?? null : null]);
}

export function preserveSources(previous: { readonly dataSources: readonly Source[] }, next: { readonly dataSources: readonly Source[] }): void {
  const sources = new Map(next.dataSources.map(source => [source.sourceId, sourceSignature(source)]));
  if (previous.dataSources.some(source => sources.get(source.sourceId) !== sourceSignature(source))) {
    throw new InventoryStoreError('provenance-conflict', '已记录的来源须保留，编辑可追加新来源', 'dataSources');
  }
}

export function originKey(entityType: ImportEntity, entityId: string, sourceId: string): [ImportEntity, string, string] {
  return [entityType, entityId, sourceId];
}

export function checkItemOrigin(item: InventoryItem, origin: ImportRowOrigin | undefined, source: InventoryItem['dataSources'][number]): void {
  const link = source.importOrigin;
  if (!link) return;
  if (!origin || origin.entityType !== 'inventory-item' || origin.entityId !== item.inventoryItemId
    || origin.sourceId !== source.sourceId || origin.batchId !== link.batchId
    || origin.sheetName !== link.sheetName || origin.rowNumber !== link.rowNumber) invalidRecord('inventoryItem.dataSources.importOrigin');
}

export function checkOriginRecord(origin: ImportRowOrigin, batch: ImportBatch, entity: Compound | InventoryItem | DensityReference | undefined): void {
  const source = entity?.dataSources.find(entry => entry.sourceId === origin.sourceId);
  if (!validImportOrigin(origin, batch) || !source) invalidRecord('importOrigin');
  if (origin.entityType === 'inventory-item') {
    if (!('importOrigin' in source) || !source.importOrigin) invalidRecord('inventoryItem.dataSources.importOrigin');
    checkItemOrigin(entity as InventoryItem, origin, source as InventoryItem['dataSources'][number]);
  }
}

function indexBy<T>(records: readonly T[], key: (record: T) => string, path: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const record of records) {
    const value = key(record);
    if (!id(value) || map.has(value)) invalidRecord(path);
    map.set(value, record);
  }
  return map;
}

/** 校验一次一致性读取的全部库存关系，C1 不改变数据库；BACKUP-002 可复用该纯校验。 */
export function validateInventoryArchive(data: InventoryArchive): void {
  if (!hasSafeData(data) || data?.schemaVersion !== 1 || !natural(data.inventoryRevision)
    || !Array.isArray(data.compounds) || !Array.isArray(data.items) || !Array.isArray(data.densityReferences)
    || !Array.isArray(data.densityBindings) || !Array.isArray(data.batches) || !Array.isArray(data.origins)) invalidRecord('inventoryArchive');
  const compounds = indexBy<Compound>(data.compounds, value => checkedCompound(value).compoundId, 'compounds');
  const compoundIds = new Set(compounds.keys());
  const items = indexBy<InventoryItem>(data.items, value => checkedItem(value, compoundIds).inventoryItemId, 'inventoryItems');
  const references = indexBy<DensityReference>(data.densityReferences, value => checkedDensity(value, compoundIds).id, 'densityReferences');
  const bindings = indexBy<InventoryDensityBinding>(data.densityBindings, value => value?.inventoryItemId, 'inventoryDensityBindings');
  const bottleDensities = new Map<string, DensityReference>();
  for (const binding of bindings.values()) {
    const item = items.get(binding.inventoryItemId);
    const bindingRefs = Array.isArray(binding.referenceIds) ? binding.referenceIds.map(ref => references.get(ref)) : [];
    if (bindingRefs.some(ref => ref === undefined)) invalidRecord('binding.referenceIds');
    checkedBinding(binding, item, item?.compoundId ? compounds.get(item.compoundId) : undefined, bindingRefs as DensityReference[]);
    const bottle = binding.bottleDensity;
    if (bottle) {
      if (references.has(bottle.id) || bottleDensities.has(bottle.id)) invalidRecord('binding.bottleDensity.id');
      bottleDensities.set(bottle.id, bottle);
    }
  }
  const batches = indexBy<ImportBatch>(data.batches, value => value?.batchId, 'importBatches');
  const requests = new Set<string>(), plans = new Set<string>();
  const createdCompounds = new Set<string>(), createdItems = new Set<string>();
  for (const batch of batches.values()) {
    if (!validImportBatch(batch) || requests.has(batch.requestId) || plans.has(batch.planFingerprint)) invalidRecord('importBatch');
    requests.add(batch.requestId); plans.add(batch.planFingerprint);
    if ([...batch.summary.createdCompoundIds, ...batch.summary.linkedCompoundIds].some(key => !compounds.has(key))
      || batch.summary.createdInventoryItemIds.some(key => !items.has(key))) invalidRecord('importBatch.summary');
    const linked = new Set(batch.summary.linkedCompoundIds);
    for (const key of batch.summary.createdCompoundIds) {
      if (createdCompounds.has(key) || linked.has(key)) invalidRecord('importBatch.summary.createdCompoundIds');
      createdCompounds.add(key);
    }
    for (const key of batch.summary.createdInventoryItemIds) {
      if (createdItems.has(key)) invalidRecord('importBatch.summary.createdInventoryItemIds');
      createdItems.add(key);
    }
  }
  const origins = new Map<string, ImportRowOrigin>();
  const coordinates = new Set<string>();
  const coveredEntities = new Set<string>();
  const originsByBatch = new Map<string, ImportRowOrigin[]>();
  const entities = { compound: compounds, 'inventory-item': items, 'density-reference': references, 'bottle-density': bottleDensities };
  for (const origin of data.origins as readonly ImportRowOrigin[]) {
    const batch = batches.get(origin?.batchId);
    if (!batch || !validImportOrigin(origin, batch)) invalidRecord('importOrigin.batchId');
    const key = JSON.stringify(originKey(origin.entityType, origin.entityId, origin.sourceId));
    const coord = JSON.stringify([origin.batchId, origin.sheetId, origin.rowNumber, origin.sourceId]);
    if (origins.has(key) || coordinates.has(coord)) invalidRecord('importOrigin.sourceId');
    checkOriginRecord(origin, batch, entities[origin.entityType].get(origin.entityId));
    origins.set(key, origin); coordinates.add(coord);
    coveredEntities.add(JSON.stringify([origin.batchId, origin.entityType, origin.entityId]));
    if (batch.commit) {
      const list = originsByBatch.get(origin.batchId);
      if (list) list.push(origin);
      else originsByBatch.set(origin.batchId, [origin]);
    }
  }
  for (const batch of batches.values()) {
    if (batch.commit && (!commitOriginsMatch(batch, originsByBatch.get(batch.batchId) ?? [])
      || batch.commit.inventoryRevisionAfter > data.inventoryRevision)) invalidRecord('importBatch.commit');
    if (batch.summary.createdCompoundIds.some(key => !coveredEntities.has(JSON.stringify([batch.batchId, 'compound', key])))
      || batch.summary.createdInventoryItemIds.some(key => !coveredEntities.has(JSON.stringify([batch.batchId, 'inventory-item', key])))) {
      invalidRecord('importBatch.origins');
    }
  }
  for (const item of items.values()) for (const source of item.dataSources) {
    checkItemOrigin(item, origins.get(JSON.stringify(originKey('inventory-item', item.inventoryItemId, source.sourceId))), source);
  }
}
