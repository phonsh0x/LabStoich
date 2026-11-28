import type { CatalogEntry } from './types';
import type { ReagentRow, RowCompoundReference } from '../ui/model';

export function planCatalogFill(row: ReagentRow, entry: CatalogEntry, useDensity: boolean, bottle?: { id: string; number: string | null }) {
  const { compound, record } = entry;
  if (record?.form.kind === 'solution') throw new Error('商品溶液请按实测浓度或试剂标签手工录入投料参数。');
  const source = compound.dataSources.map(item => item.reference).join('；').slice(0, 8192);
  let reference: RowCompoundReference = { id: compound.compoundId, source };
  let patch: Partial<ReagentRow> = { name: compound.preferredName };
  const changes: string[] = [];
  const rawInputs = { ...row.rawInputs };
  if (row.name.trim() && row.name !== compound.preferredName) changes.push('名称：' + row.name + ' → ' + compound.preferredName);
  if (compound.cas) {
    if (row.cas.trim() && row.cas !== compound.cas) changes.push('CAS：' + row.cas + ' → ' + compound.cas);
    patch.cas = compound.cas;
  } else if (row.cas.trim() && row.compoundReference?.id !== compound.compoundId) {
    changes.push('CAS：' + row.cas + ' → 留空（条目无核实 CAS）');
    patch.cas = '';
  }
  const mw = compound.averageMolarMass?.value;
  if (mw != null) {
    const raw = row.rawInputs.mw?.trim();
    if ((row.mw != null && row.mw !== mw) || (raw && Number(raw) !== mw)) changes.push('摩尔质量：' + (raw || row.mw) + ' → ' + mw);
    patch.mw = mw;
    rawInputs.mw = String(mw);
  } else if ((row.mw != null || row.rawInputs.mw?.trim()) && row.compoundReference?.id !== compound.compoundId) {
    changes.push('摩尔质量：' + (row.rawInputs.mw || row.mw) + ' → 留空（条目无已记录值）');
    patch.mw = null;
    delete rawInputs.mw;
  }
  if (bottle || row.inventoryItemId !== null && row.compoundReference?.id !== compound.compoundId) {
    if (row.inventoryItemId !== null && row.inventoryItemId !== bottle?.id) changes.push('原试剂瓶关联会解除。');
    patch = { ...patch, inventoryItemId: bottle?.id ?? null };
    if (row.bottle.trim() && row.bottle !== (bottle?.number ?? '')) changes.push('瓶号：' + row.bottle + ' → ' + (bottle?.number ?? '留空'));
    patch.bottle = bottle?.number ?? '';
    if (row.densitySelection.kind === 'inventory' && row.inventoryItemId !== patch.inventoryItemId) {
      changes.push('原库存密度绑定会解除。');
      patch.densitySelection = { kind: 'manual' };
    }
  }
  if (useDensity) {
    const density = record?.density;
    const evidence = record?.sources.find(value => value.fields.includes('density'));
    if (!density || !evidence || row.temp !== null && Math.abs(row.temp - density.temperatureC) > 1e-6) {
      throw new Error('参考密度无可用来源，或与投料行温度不一致。');
    }
    if (row.density !== null || row.rawInputs.density?.trim() || row.densitySelection.kind === 'inventory') changes.push('采用所选参考密度。');
    patch.densitySelection = { kind: 'manual' };
    patch.density = density.value;
    rawInputs.density = String(density.value);
    reference = { ...reference, density: { source: evidence.url, condition: density.condition, temperatureC: density.temperatureC } };
  } else if (row.compoundReference?.density && row.compoundReference.id !== compound.compoundId) {
    changes.push('原化合物的参考密度会清除。');
    patch.density = null;
    delete rawInputs.density;
  } else if (row.compoundReference?.density && row.compoundReference.id === compound.compoundId) {
    reference = { ...reference, density: row.compoundReference.density };
  }
  return { patch: { ...patch, rawInputs, compoundReference: reference }, changes };
}
