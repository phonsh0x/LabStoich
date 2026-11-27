import type { Compound } from '../chemistry/types';
import { duplicateKey } from '../import/preview-index';
import type { InventorySnapshot } from '../import/preview-types';
import type { InventoryDataField, InventoryItem } from './types';

type TextField = 'originalImportName' | 'laboratoryId' | 'bottleNumber' | 'batchNumber' | 'brand' | 'supplier' | 'specification' | 'notes';
export type BottleFields = Partial<Record<TextField, string | null>> & Pick<InventoryItem, 'location' | 'purity'>;

export function setBottleArchived(item: InventoryItem, archived: boolean): InventoryItem {
  if (archived) return { ...item, archived: true };
  const { archived: _, ...active } = item;
  return active;
}

const normalize = (value: string | null | undefined) => (value ?? '').normalize('NFKC').trim().toLowerCase();

export function findBottleDuplicate(snapshot: InventorySnapshot, item: InventoryItem, identity: Compound | null): InventoryItem | undefined {
  const compounds = new Map(snapshot.compounds.map(compound => [compound.compoundId, compound]));
  const key = duplicateKey(item, identity);
  const label = normalize(item.bottleNumber);
  return snapshot.items.find(other => {
    if (other.inventoryItemId === item.inventoryItemId) return false;
    if (label && normalize(other.bottleNumber) === label
      && (!item.laboratoryId || !other.laboratoryId || normalize(item.laboratoryId) === normalize(other.laboratoryId))) return true;
    const compound = other.compoundId ? compounds.get(other.compoundId) ?? null : null;
    return key !== null && duplicateKey(other, compound)?.key === key.key;
  });
}

export function manualBottle(id: string, prior: InventoryItem | undefined, compoundId: string | null,
  fields: BottleFields, reason: string, sourceId: string): InventoryItem {
  const added: [InventoryDataField, ...InventoryDataField[]] = ['inventoryItemId'];
  if (compoundId) added.push('compoundId');
  for (const [key, field] of Object.entries(fields)) {
    if (field !== null) added.push(key as keyof BottleFields);
  }
  return {
    ...prior, inventoryItemId: id, compoundId, laboratoryId: prior?.laboratoryId ?? null, ...fields,
    verificationStatus: 'user-input',
    dataSources: [{
      sourceId, kind: 'user-input', fields: added,
      reference: reason ? '手工维护 · 独立库存确认 ' + reason : '手工维护',
    }, ...(prior?.dataSources ?? [])],
  };
}

const csvHeaders = ['试剂名称', 'CAS', '分子量', '瓶号', '批号', '实验室标识', '位置', '房间', '存储区域',
  '品牌', '供应商', '规格', '纯度(%)', '纯度类型', '纯度方法', '备注'];

function csvCell(value: string | number | null | undefined): string {
  const text = String(value ?? '');
  const protectedText = /^[\t\r\n]|^[\s\u200b\u200c\u200d\u2060]*[=+\-@]/u.test(text.normalize('NFKC')) ? "'" + text : text;
  return '"' + protectedText.replaceAll('"', '""') + '"';
}

/** 表格交换使用 CSV。带历史、密度绑定与来源的无损备份仍走完整备份。 */
export function inventoryCsv(snapshot: InventorySnapshot): string {
  const compounds = new Map(snapshot.compounds.map(compound => [compound.compoundId, compound]));
  const lines = [csvHeaders.map(csvCell).join(',')];
  for (const item of snapshot.items) {
    if (item.archived) continue;
    const compound = item.compoundId ? compounds.get(item.compoundId) : undefined;
    const purity = item.purity;
    lines.push([
      compound?.preferredName ?? item.originalImportName, compound?.cas, compound?.averageMolarMass?.value,
      item.bottleNumber, item.batchNumber, item.laboratoryId, item.location?.rawText, item.location?.room,
      item.location?.storage, item.brand, item.supplier, item.specification,
      purity && purity.kind !== 'other' ? purity.value : null, purity?.kind,
      purity ? purity.kind === 'other' ? purity.description : purity.method : null, item.notes,
    ].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
