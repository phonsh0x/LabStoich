import type { Compound, DensityReference, DensityReferenceId } from '../chemistry/types';
import type { InventoryItem, InventoryItemId, InventoryValidationError } from './types';
import { validateCompound } from '../chemistry/validation';
import { validateDensityReference } from '../chemistry/density-reference';
import { validateInventoryItems } from './validation';

export interface InventoryDensityBinding {
  readonly inventoryItemId: InventoryItemId;
  readonly referenceIds: readonly DensityReferenceId[];
  /** 仅属于本绑定的库存瓶，不插入通用参考目录。 */
  readonly bottleDensity: DensityReference | null;
}
export interface InventoryDensityContext {
  readonly compounds: readonly Compound[];
  readonly items: readonly InventoryItem[];
  readonly references: readonly DensityReference[];
}
export interface DensityUseConfirmation {
  readonly compositionReview: 'compatible' | 'unknown' | 'mismatch';
  readonly evidence: string | null;
  readonly acceptUncorrectedReference: boolean;
  readonly conflictReason: string | null;
}
export type InventoryDensitySelectionRequest =
  | { readonly kind: 'none' }
  | { readonly kind: 'reference'; readonly referenceId: DensityReferenceId; readonly confirmation?: DensityUseConfirmation | null }
  | { readonly kind: 'bottle'; readonly confirmation?: DensityUseConfirmation | null };
export type InventoryDensityError = InventoryValidationError & { readonly densityReferenceId: DensityReferenceId | null };
export type InventoryDensityFailure = { readonly status: 'error'; readonly errors: readonly [InventoryDensityError, ...InventoryDensityError[]] };
export type InventoryDensityValidationResult =
  | { readonly status: 'success'; readonly binding: InventoryDensityBinding }
  | InventoryDensityFailure;
export interface InventoryDensityCandidate {
  readonly origin: 'reference' | 'bottle';
  readonly inventoryItemId: InventoryItemId;
  readonly densityReference: DensityReference;
}
export type InventoryDensityWarning = 'multiple-candidates' | 'reported-conflict' | 'not-temperature-corrected' | 'unknown-reference-temperature' | 'unknown-temperature-range' | 'unverified-source';
export type DensityConfirmationReason = 'confirmation-missing' | 'composition-unknown' | 'composition-review-required' | 'composition-evidence-required' | 'uncorrected-reference-not-accepted' | 'conflict-reason-required';
interface ResolutionDetails {
  readonly candidates: readonly InventoryDensityCandidate[];
  readonly warnings: readonly InventoryDensityWarning[];
}
export type InventoryDensityResolutionResult =
  | (ResolutionDetails & { readonly status: 'missing' | 'selection-required' })
  | (ResolutionDetails & { readonly status: 'confirmation-required'; readonly selected: InventoryDensityCandidate; readonly reasons: readonly [DensityConfirmationReason, ...DensityConfirmationReason[]] })
  | (ResolutionDetails & { readonly status: 'resolved'; readonly densityGPerMl: number; readonly unit: 'g/mL'; readonly origin: 'reference' | 'bottle'; readonly inventoryItemId: InventoryItemId; readonly densityReferenceId: DensityReferenceId; readonly densityReference: DensityReference; readonly confirmation: DensityUseConfirmation; readonly temperatureCorrection: 'not-applied' })
  | InventoryDensityFailure;

const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const own = (o: Record<string, unknown>, k: string): unknown => Object.hasOwn(o, k) ? o[k] : undefined;
function failure(errors: readonly InventoryDensityError[]): InventoryDensityFailure {
  const [first, ...rest] = errors;
  if (!first) throw new Error('Unreachable empty error state');
  return { status: 'error', errors: [first, ...rest] };
}
function diagnostics(input: unknown) {
  const o = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  const iid = own(o, 'inventoryItemId');
  const inventoryItemId = text(iid) ? iid : null;
  const errors: InventoryDensityError[] = [];
  const add = (code: InventoryDensityError['code'], path: string, compoundId: string | null = null, densityReferenceId: string | null = null): void => {
    errors.push({ code, path, inventoryItemId, compoundId, densityReferenceId });
  };
  function object(v: unknown, keys: readonly string[], path: string): Record<string, unknown> | null {
    if (v == null) { add('required', path); return null; }
    if (typeof v !== 'object' || Array.isArray(v)) { add('invalid-type', path); return null; }
    const r = v as Record<string, unknown>;
    for (const k of Object.getOwnPropertyNames(r).sort()) if (!keys.includes(k)) add('unexpected-field', `${path}.${k}`);
    for (const k of keys) if (k in r && !Object.hasOwn(r, k)) add('required', `${path}.${k}`);
    return r;
  }
  function string(v: unknown, path: string, nullable = false): void {
    if (nullable && v === null) return;
    if (v == null) add('required', path);
    else if (typeof v !== 'string') add('invalid-type', path);
    else if (!text(v)) add('invalid-value', path);
  }
  function array(v: unknown, path: string): v is unknown[] {
    if (v == null) add('required', path);
    else if (!Array.isArray(v)) add('invalid-type', path);
    else return true;
    return false;
  }
  return { errors, add, object, string, array };
}

function inspect(input: unknown, context: InventoryDensityContext): (Extract<InventoryDensityValidationResult, { status: 'success' }> & { candidates: readonly InventoryDensityCandidate[] }) | InventoryDensityFailure {
  const d = diagnostics(input);
  const c = d.object(context, ['compounds', 'items', 'references'], 'context');
  const compoundIds = new Set<string>(), referenceIds = new Set<string>();
  if (c) {
    const compounds = own(c, 'compounds');
    if (d.array(compounds, 'context.compounds')) for (let i = 0; i < compounds.length; i++) {
      const result = validateCompound(Object.hasOwn(compounds, i) ? compounds[i] : undefined);
      if (result.status === 'error') d.errors.push(...result.errors.map(e => ({ ...e, inventoryItemId: null, densityReferenceId: null, path: e.path.replace(/^compound/, `context.compounds[${i}]`) })));
      else {
        const id = result.compound.compoundId;
        if (compoundIds.has(id)) d.add('invalid-reference', `context.compounds[${i}].compoundId`, id);
        compoundIds.add(id);
      }
    }
    const items = validateInventoryItems(own(c, 'items'), compoundIds);
    if (items.status === 'error') d.errors.push(...items.errors.map(e => ({ ...e, densityReferenceId: null, path: `context.${e.path}` })));
    const references = own(c, 'references');
    if (d.array(references, 'context.references')) for (let i = 0; i < references.length; i++) {
      const result = validateDensityReference(Object.hasOwn(references, i) ? references[i] : undefined);
      if (result.status === 'error') d.errors.push(...result.errors.map(e => ({ ...e, inventoryItemId: null, path: e.path.replace(/^densityReference/, `context.references[${i}]`) })));
      else {
        const r = result.densityReference;
        if (referenceIds.has(r.id)) d.add('invalid-reference', `context.references[${i}].id`, r.compoundId, r.id);
        referenceIds.add(r.id);
        if (!compoundIds.has(r.compoundId)) d.add('invalid-reference', `context.references[${i}].compoundId`, r.compoundId, r.id);
      }
    }
  }
  if (d.errors.length) return failure(d.errors);
  const b = d.object(input, ['inventoryItemId', 'referenceIds', 'bottleDensity'], 'binding');
  if (b) {
    d.string(own(b, 'inventoryItemId'), 'binding.inventoryItemId');
    const ids = own(b, 'referenceIds'), seen = new Set<string>();
    if (d.array(ids, 'binding.referenceIds')) for (let i = 0; i < ids.length; i++) {
      const id: unknown = Object.hasOwn(ids, i) ? ids[i] : undefined;
      d.string(id, `binding.referenceIds[${i}]`);
      if (text(id)) { if (seen.has(id)) d.add('invalid-reference', `binding.referenceIds[${i}]`, null, id); seen.add(id); }
    }
    if (own(b, 'bottleDensity') !== null) {
      const result = validateDensityReference(own(b, 'bottleDensity'));
      if (result.status === 'error') d.errors.push(...result.errors.map(e => ({ ...e, inventoryItemId: text(b.inventoryItemId) ? b.inventoryItemId : null, path: e.path.replace(/^densityReference/, 'binding.bottleDensity') })));
    }
  }
  if (d.errors.length) return failure(d.errors);
  const binding = input as InventoryDensityBinding;
  const item = context.items.find(i => i.inventoryItemId === binding.inventoryItemId);
  if (!item) { d.add('invalid-reference', 'binding.inventoryItemId'); return failure(d.errors); }
  if (item.compoundId === null) { d.add('invalid-reference', 'context.items[' + context.items.indexOf(item) + '].compoundId'); return failure(d.errors); }
  const candidates: InventoryDensityCandidate[] = [];
  binding.referenceIds.forEach((id, i) => {
    const r = context.references.find(r => r.id === id);
    if (!r || r.compoundId !== item.compoundId) d.add('invalid-reference', `binding.referenceIds[${i}]`, item.compoundId, id);
    else candidates.push({ origin: 'reference', inventoryItemId: item.inventoryItemId, densityReference: r });
  });
  const bottle = binding.bottleDensity;
  if (bottle) {
    if (bottle.compoundId !== item.compoundId) d.add('invalid-reference', 'binding.bottleDensity.compoundId', item.compoundId, bottle.id);
    if (referenceIds.has(bottle.id)) d.add('invalid-reference', 'binding.bottleDensity.id', item.compoundId, bottle.id);
    candidates.push({ origin: 'bottle', inventoryItemId: item.inventoryItemId, densityReference: bottle });
  }
  return d.errors.length ? failure(d.errors) : { status: 'success', binding, candidates };
}

export function validateInventoryDensityBinding(input: unknown, context: InventoryDensityContext): InventoryDensityValidationResult {
  const result = inspect(input, context);
  return result.status === 'error' ? result : { status: 'success', binding: result.binding };
}

/** 只解析显式选择的名义参考值，不推断组成、真实密度或实际试剂温度。 */
export function resolveInventoryDensity(input: unknown, context: InventoryDensityContext, request: unknown): InventoryDensityResolutionResult {
  const checked = inspect(input, context);
  if (checked.status === 'error') return checked;
  const d = diagnostics(input);
  const r = d.object(request, typeof request === 'object' && request !== null && own(request as Record<string, unknown>, 'kind') === 'none' ? ['kind'] : ['kind', 'referenceId', 'confirmation'], 'request');
  if (r) {
    const kind = own(r, 'kind');
    if (!['none', 'reference', 'bottle'].includes(kind as string)) d.add(kind == null ? 'required' : typeof kind !== 'string' ? 'invalid-type' : 'invalid-value', 'request.kind');
    if (kind === 'reference') d.string(own(r, 'referenceId'), 'request.referenceId');
    else if (Object.hasOwn(r, 'referenceId')) d.add('unexpected-field', 'request.referenceId');
    if (Object.hasOwn(r, 'confirmation') && r.confirmation !== null) {
      const conf = d.object(r.confirmation, ['compositionReview', 'evidence', 'acceptUncorrectedReference', 'conflictReason'], 'request.confirmation');
      if (conf) {
        const review = own(conf, 'compositionReview');
        if (!['compatible', 'unknown', 'mismatch'].includes(review as string)) d.add(review == null ? 'required' : typeof review !== 'string' ? 'invalid-type' : 'invalid-value', 'request.confirmation.compositionReview');
        d.string(own(conf, 'evidence'), 'request.confirmation.evidence', true);
        d.string(own(conf, 'conflictReason'), 'request.confirmation.conflictReason', true);
        const accepted = own(conf, 'acceptUncorrectedReference');
        if (typeof accepted !== 'boolean') d.add(accepted == null ? 'required' : 'invalid-type', 'request.confirmation.acceptUncorrectedReference');
      }
    }
  }
  if (d.errors.length) return failure(d.errors);
  const choice = request as InventoryDensitySelectionRequest;
  const { candidates } = checked;
  const warnings: InventoryDensityWarning[] = [];
  if (candidates.length > 1) warnings.push('multiple-candidates');
  if (candidates.some(c => c.densityReference.verificationStatus === 'conflict')) warnings.push('reported-conflict');
  if (choice.kind === 'none') return { status: candidates.length ? 'selection-required' : 'missing', candidates, warnings };
  const selected = candidates.find(c => choice.kind === 'bottle' ? c.origin === 'bottle' : c.origin === 'reference' && c.densityReference.id === choice.referenceId);
  if (!selected) { d.add('invalid-reference', choice.kind === 'reference' ? 'request.referenceId' : 'request.kind'); return failure(d.errors); }
  const ref = selected.densityReference;
  warnings.push('not-temperature-corrected');
  if (ref.referenceTemperatureC === null) warnings.push('unknown-reference-temperature');
  if (ref.applicableTemperatureRangeC === null) warnings.push('unknown-temperature-range');
  if (ref.verificationStatus !== 'external-verified') warnings.push('unverified-source');
  const confirmation = choice.confirmation;
  if (confirmation?.compositionReview === 'mismatch') { d.add('invalid-reference', 'request.confirmation.compositionReview', ref.compoundId, ref.id); return failure(d.errors); }
  const reasons: DensityConfirmationReason[] = [];
  if (!confirmation) reasons.push('confirmation-missing');
  if (ref.compositionCondition === null) reasons.push('composition-unknown');
  if (confirmation) {
    if (confirmation.compositionReview !== 'compatible') reasons.push('composition-review-required');
    if (confirmation.evidence === null) reasons.push('composition-evidence-required');
    if (!confirmation.acceptUncorrectedReference) reasons.push('uncorrected-reference-not-accepted');
    if ((candidates.length > 1 || warnings.includes('reported-conflict') || (choice.kind === 'reference' && checked.binding.bottleDensity !== null)) && confirmation.conflictReason === null) reasons.push('conflict-reason-required');
  }
  const [first, ...rest] = reasons;
  if (first) return { status: 'confirmation-required', selected, reasons: [first, ...rest], candidates, warnings };
  if (!confirmation) throw new Error('Unreachable missing confirmation');
  return { status: 'resolved', densityGPerMl: ref.value, unit: ref.unit, origin: selected.origin, inventoryItemId: selected.inventoryItemId, densityReferenceId: ref.id, densityReference: ref, confirmation, temperatureCorrection: 'not-applied', candidates, warnings };
}
