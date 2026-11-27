import { defaultLayout, state } from '../../src/ui/model';
import type { FullBackupData } from '../../src/storage/full-backup';
import type { InventoryArchive } from '../../src/storage/inventory-types';
import { archive, bottle, compound, density } from './inventory-fixtures';

export function fullBackupFixture(inventory: InventoryArchive = populatedArchive()): FullBackupData {
  const reagents = structuredClone(state.rows);
  reagents[1]!.purity = null;
  reagents[1]!.rawInputs.purity = '';
  reagents[2]!.rawInputs.mw = '12.';
  reagents[3]!.rawInputs.eq = 'not a number';
  reagents[4]!.actualMassMg = 0;
  return {
    reaction: { schemaVersion: 1, reactionId: 'synthetic-reaction', reactionName: '合成备份草稿', reagents,
      baselineReagentId: state.baseReagentId, updatedAt: '2026-11-20T01:02:03.000Z', revision: 2 },
    layout: { ...defaultLayout(), preset: 'custom' },
    preferences: { searchCollapsed: true },
    inventory,
  };
}

export const emptyArchive: InventoryArchive = {
  schemaVersion: 1, inventoryRevision: 0, compounds: [], items: [], densityReferences: [], densityBindings: [], batches: [], origins: [],
};

export function populatedArchive(): InventoryArchive {
  const data = archive();
  const first = data.compounds[0]!, item = data.items[0]!, batch = data.batches[0]!;
  const primary = { ...compound(first.compoundId, '64-17-5') };
  const other = compound('synthetic-same-cas', '64-17-5');
  const ref = density('synthetic-common-density', primary.compoundId);
  const local = density('synthetic-bottle-density', primary.compoundId);
  return {
    ...data,
    compounds: [primary, other],
    items: [item, bottle('synthetic-bottle-two', primary.compoundId, '合成位置 B'),
      bottle('synthetic-bottle-three', other.compoundId, '合成位置 B'), bottle('synthetic-unlinked', null)],
    densityReferences: [ref],
    densityBindings: [{ inventoryItemId: item.inventoryItemId, referenceIds: [ref.id], bottleDensity: local }],
    batches: [{ ...batch, commit: { sessionId: 'synthetic-session', inventoryRevisionBefore: 0, inventoryRevisionAfter: 1,
      originCount: data.origins.length, issues: [], rows: [{ sheetId: 'sheet-1', rowNumber: 5, action: 'create-item',
        inventoryItemId: item.inventoryItemId, compoundId: primary.compoundId, compoundAction: 'create-compound',
        acknowledgedIssueCodes: [], independentBottleReason: null }] } }],
  };
}
