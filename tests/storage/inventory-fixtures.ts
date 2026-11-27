import type { Compound, DensityReference } from '../../src/chemistry/types';
import type { InventoryItem } from '../../src/inventory/types';
import type { ImportBatch, ImportRowOrigin, InventoryArchive, InventoryWritePlan } from '../../src/storage/inventory-types';

export function compound(compoundId: string, cas: string | null = null): Compound {
  return {
    compoundId, preferredName: '合成化合物', cas, aliases: [], averageMolarMass: null,
    chemicalForm: { saltForm: null, hydrationState: null },
    verificationStatus: 'unverified',
    dataSources: [{ sourceId: 'source-' + compoundId, kind: 'user-input', reference: '合成测试来源',
      fields: cas ? ['preferredName', 'cas'] : ['preferredName'] }],
  };
}

export function bottle(inventoryItemId: string, compoundId: string | null, room: string | null = null): InventoryItem {
  return {
    inventoryItemId, compoundId, laboratoryId: 'test-lab', originalImportName: '合成库存',
    location: room === null ? null : { rawText: room, room, storage: null },
    verificationStatus: 'unverified',
    dataSources: [{
      sourceId: 'source-' + inventoryItemId, kind: 'user-input', reference: '合成瓶标签',
      fields: ['inventoryItemId', 'compoundId', 'laboratoryId', 'originalImportName', 'location', 'notes'],
    }],
  };
}

export function density(id: string, compoundId: string): DensityReference {
  return {
    id, compoundId, value: 0.8, unit: 'g/mL', referenceTemperatureC: 20,
    dataSources: [{ sourceId: 'source-' + id, kind: 'user-input', reference: '合成密度来源', fields: ['value', 'referenceTemperatureC', 'compositionCondition'] }],
    verificationStatus: 'unverified', compositionCondition: '合成测试组成', applicableTemperatureRangeC: null, notes: null,
  };
}

export function batchPlan(suffix: string, revision: number): InventoryWritePlan & {
  addBatch: ImportBatch; addCompounds: readonly Compound[]; addItems: readonly InventoryItem[]; addOrigins: readonly ImportRowOrigin[];
} {
  const name = 'fixture-' + suffix;
  const batchId = name + '-batch', sheetId = 'sheet-1', sheetName = '合成表', rowNumber = 5;
  const c = compound(name + '-compound');
  const item = bottle(name + '-bottle', c.compoundId, '合成位置');
  const sourcedItem: InventoryItem = { ...item,
    dataSources: [{ ...item.dataSources[0], importOrigin: { batchId, sheetName, rowNumber } }] };
  const fingerprint = Array.from(suffix, char => char.charCodeAt(0).toString(16)).join('').padEnd(64, '0');
  const addBatch: ImportBatch = {
    schemaVersion: 1, batchId, requestId: name + '-request', planFingerprint: fingerprint,
    fileName: '合成测试.xlsx', fileDigest: '0'.repeat(64), format: 'xlsx', csvOptions: null,
    importedAt: '2026-11-18T02:03:00.000Z',
    sheets: [{ sheetName, selection: { sheetId, headerRow: 3, firstDataRow: 5, lastDataRow: 8, laboratoryId: 'test-lab', confirmedLocation: null },
      mapping: { sheetId, columns: [{ target: 'name', columnIndex: 2 }], purityKind: 'unknown', purityScale: null, densityUnit: null } }],
    summary: { createdCompoundIds: [c.compoundId], createdInventoryItemIds: [item.inventoryItemId], linkedCompoundIds: [], skippedRowCount: 0 },
  };
  const common = { batchId, sheetId, sheetName, rowNumber, fields: [{
    target: 'name', columnIndex: 2, raw: ' 合成样品 ', displayText: ' 合成样品 ', sourceValueText: null,
    value: '合成样品', unit: null, decision: 'accepted', reason: null,
  }] } as const;
  return { expectedInventoryRevision: revision, addBatch, addCompounds: [c], addItems: [sourcedItem], addOrigins: [
    { ...common, entityType: 'compound', entityId: c.compoundId, sourceId: c.dataSources[0].sourceId },
    { ...common, entityType: 'inventory-item', entityId: item.inventoryItemId, sourceId: item.dataSources[0].sourceId },
  ] };
}

export function archive(): InventoryArchive {
  const plan = batchPlan('unit', 0);
  return {
    schemaVersion: 1, inventoryRevision: 1, compounds: plan.addCompounds, items: plan.addItems,
    batches: [plan.addBatch], origins: plan.addOrigins, densityReferences: [], densityBindings: [],
  };
}
