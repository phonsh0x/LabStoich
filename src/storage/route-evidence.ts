import { validateCompound } from '../chemistry/validation';
import { exact, object } from '../history/reaction-plan';
import { boundedText, maxRouteSteps, objectId, routeId, stepId, validChemicalForm, validConfirmedRouteMaterial,
  validRouteFileName, type StructureRoute } from '../history/structure-route';
import { maxDepth, maxFileBytes, maxStructures } from '../structure-import/limits';
import type { StructureConfirmationSnapshot } from '../structure-import/session';

const maxText = 16_384;
const maxRouteCharacters = 18 * 1024 * 1024;

export interface RouteEvidence { id: string; parts: string[] }
export interface RouteSave { summary: StructureRoute; expected: number | null; evidence: RouteEvidence }

const assert: (value: unknown) => asserts value = value => {
  if (!value) throw new Error('保存的路线证据或对象关联无效');
};
const oneOf = (value: unknown, choices: readonly string[]) => typeof value === 'string' && choices.includes(value);
const flag = (value: unknown) => typeof value === 'boolean';
const nonnegative = (value: unknown, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const nullableText = (value: unknown, max: number) => value === null || boundedText(value, max);
const nullableNumber = (value: unknown) => value === null || typeof value === 'number' && Number.isFinite(value);
const nullableMass = (value: unknown) => value === null || typeof value === 'number' && Number.isFinite(value) && value > 0;
const values = (value: unknown, max: number, check: (item: unknown) => boolean) => Array.isArray(value)
  && value.length <= max && value.every(check);
const notes = (value: unknown) => values(value, 12_000, item => boundedText(item, 4096));
const localPage = (value: unknown) => value === '' || objectId(value);
const graphRole = ['starting-material', 'reactant', 'intermediate', 'target', 'byproduct', 'catalyst', 'reagent', 'solvent', 'excluded'] as const;
const quantitative = (value: unknown) => oneOf(value, graphRole.slice(0, 3));
const safeKey = (value: string) => value !== '__proto__' && value !== 'constructor' && value !== 'prototype';

function validateXml(root: unknown, expectedPages: unknown) {
  const objects = new Map<string, string>();
  let pages = 0;
  function visit(value: unknown, depth: number, page: string, group: string | null, scheme: string | null): void {
    assert(depth < maxDepth && objects.size < 12_000 && exact(value, ['kind', 'id', 'attrs', 'children', 'text', 'page', 'group', 'scheme'])
      && boundedText(value.kind, 256) && (depth > 0 || value.kind === 'CDXML')
      && !/^(?:script|svg|foreignObject|image|embeddedobject|oleobject)$/iu.test(value.kind)
      && objectId(value.id) && !objects.has(value.id) && object(value.attrs) && Array.isArray(value.children)
      && boundedText(value.text, 4096));
    if (value.kind === 'page') { page = value.id; pages++; }
    if (value.kind === 'group') group = value.id;
    if (value.kind === 'scheme') scheme = value.id;
    assert(value.page === page && value.group === group && value.scheme === scheme);
    for (const [key, attr] of Object.entries(value.attrs)) assert(safeKey(key) && key.length <= 512
      && !/^(?:href|src|url|externalresource|on[a-z]+)$/iu.test(key) && boundedText(attr, maxFileBytes));
    objects.set(value.id, value.kind);
    for (const child of value.children) visit(child, depth + 1, page, group, scheme);
  }
  visit(root, 0, '', null, null);
  assert(pages === expectedPages);
  return objects;
}

function validGraph(value: unknown) {
  const fields = ['id', 'page', 'status', 'formulaStatus', 'stereoStatus', 'identityStatus', 'formula', 'declaredFormula',
    'average', 'exact', 'charge', 'formalCharges', 'componentCount', 'identity', 'svg', 'issues', 'expanded'];
  return object(value) && exact(value, Object.hasOwn(value, 'representation') ? [...fields, 'representation'] : fields)
    && objectId(value.id) && localPage(value.page)
    && oneOf(value.status, ['recognized', 'partial', 'formula-only', 'unresolved', 'review'])
    && oneOf(value.formulaStatus, ['graph-derived', 'document-declared', 'unavailable'])
    && oneOf(value.stereoStatus, ['interpreted', 'ambiguous', 'none-detected', 'unavailable'])
    && oneOf(value.identityStatus, ['candidate', 'withheld'])
    && nullableText(value.formula, 512) && nullableText(value.declaredFormula, maxFileBytes)
    && nullableMass(value.average) && nullableMass(value.exact) && nullableNumber(value.charge)
    && values(value.formalCharges, 384, charge => exact(charge, ['atomId', 'element', 'charge'])
      && objectId(charge.atomId) && boundedText(charge.element, 3) && Number.isSafeInteger(charge.charge))
    && (value.componentCount === null || nonnegative(value.componentCount, 384))
    && nullableText(value.identity, 8192) && notes(value.issues) && notes(value.expanded)
    && (value.svg === null || boundedText(value.svg, 450_000) && /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(value.svg)
      && !/<(?:script|foreignObject|image|iframe|use)\b|\b(?:href|on\w+)\s*=|@import|<!DOCTYPE|<!ENTITY/iu.test(value.svg))
    && (!Object.hasOwn(value, 'representation') || exact(value.representation, ['idCode', 'molV3000', 'smiles', 'roundTrip', 'notices'])
      && nullableText(value.representation.idCode, 8192) && nullableText(value.representation.molV3000, 160_000)
      && nullableText(value.representation.smiles, 160_000) && notes(value.representation.notices)
      && oneOf(value.representation.roundTrip, ['engine-id-matched', 'unavailable']));
}

function validDecision(value: unknown, effective: Record<string, unknown>, identity: unknown) {
  if (!exact(value, ['correction', 'catalog', 'review', 'excluded']) || !flag(value.excluded)) return false;
  const correction = value.correction, catalog = value.catalog, review = value.review;
  return (correction === null || exact(correction, ['name', 'formula', 'mass', 'form', 'reference', 'massOnly'])
    && boundedText(correction.name, 120) && boundedText(correction.formula, 512) && nullableMass(correction.mass)
    && validChemicalForm(correction.form) && boundedText(correction.reference, 240)
    && flag(correction.massOnly) && (!correction.massOnly || effective.formula === null && correction.mass !== null))
    && (catalog === null || object(catalog) && exact(catalog, Object.hasOwn(catalog, 'solvate') ? ['origin', 'compound', 'solvate'] : ['origin', 'compound'])
      && oneOf(catalog.origin, ['builtin-catalog', 'custom-catalog']) && validateCompound(catalog.compound).status === 'success'
      && (!Object.hasOwn(catalog, 'solvate') || boundedText(catalog.solvate, 240)))
    && exact(review, ['composition', 'mass', 'form', 'identity'])
    && oneOf(review.composition, ['pending', 'confirmed', 'unavailable-acknowledged'])
    && (review.composition !== 'confirmed' || !!effective.formula)
    && (review.composition !== 'unavailable-acknowledged' || effective.formula === null && object(correction) && correction.massOnly === true)
    && oneOf(review.mass, ['pending', 'confirmed']) && (review.mass !== 'confirmed' || typeof effective.average === 'number' && effective.conflict === null)
    && oneOf(review.form, ['pending', 'confirmed'])
    && (review.identity === 'withheld' || !!identity && oneOf(review.identity, ['candidate', 'user-reviewed'])
      && (review.identity !== 'user-reviewed' || effective.canReviewIdentity === true));
}

function validateSnapshot(input: unknown, summary?: StructureRoute): StructureConfirmationSnapshot {
  assert(exact(input, ['contract', 'sessionId', 'revision', 'file', 'original', 'engine', 'candidates', 'steps',
    'candidateLinks', 'repeatedDrawings', 'pages', 'ignoredArrows', 'intermediates'])
    && input.contract === 'labstoich.structure-confirmation.p0' && routeId(input.sessionId)
    && nonnegative(input.revision, Number.MAX_SAFE_INTEGER) && exact(input.file, ['name', 'bytes']) && validRouteFileName(input.file.name)
    && nonnegative(input.file.bytes, maxFileBytes) && exact(input.engine, ['name', 'version'])
    && boundedText(input.engine.name, 60) && boundedText(input.engine.version, 40)
    && Array.isArray(input.candidates) && input.candidates.length <= maxStructures && Array.isArray(input.steps) && input.steps.length <= maxRouteSteps);
  const xml = validateXml(input.original, input.pages);
  const materialIds = new Set<string>();
  const material = (value: unknown) => objectId(value) && materialIds.has(value);
  for (const row of input.candidates) {
    assert(exact(row, ['evidence', 'decision', 'effective']) && validGraph(row.evidence) && object(row.evidence)
      && objectId(row.evidence.id) && xml.get(row.evidence.id) === 'fragment' && !materialIds.has(row.evidence.id)
      && exact(row.effective, ['name', 'formula', 'formulaSource', 'average', 'averageSource', 'exact', 'form', 'conflict', 'canReviewIdentity'])
      && boundedText(row.effective.name, 512) && !!row.effective.name.trim() && nullableText(row.effective.formula, 512)
      && (row.effective.formula === null ? row.effective.formulaSource === null : oneOf(row.effective.formulaSource, ['graph', 'user', 'custom-catalog', 'builtin-catalog']))
      && nullableMass(row.effective.average) && (row.effective.average === null ? row.effective.averageSource === null
        : oneOf(row.effective.averageSource, ['v1.4-formula', 'user', 'custom-catalog', 'builtin-catalog']))
      && nullableMass(row.effective.exact) && validChemicalForm(row.effective.form) && nullableText(row.effective.conflict, 4096)
      && flag(row.effective.canReviewIdentity) && validDecision(row.decision, row.effective, row.evidence.identity));
    materialIds.add(row.evidence.id);
  }
  const steps = new Map<string, { roles: Record<string, unknown>; confirmed: boolean }>();
  for (const row of input.steps) {
    assert(exact(row, ['id', 'origin', 'evidence', 'roles', 'relation']) && stepId(row.id) && !steps.has(row.id)
      && oneOf(row.origin, ['references', 'layout', 'manual']) && oneOf(row.relation, ['confirmed', 'pending'])
      && object(row.roles) && Object.entries(row.roles).every(([id, role]) => material(id) && oneOf(role, graphRole)));
    const original = row.evidence;
    assert(row.origin === 'manual' ? original === null && row.id.startsWith('manual-')
      : exact(original, ['id', 'page', 'scheme', 'source', 'relationStatus', 'reactants', 'products', 'above', 'below',
        'aboveStructures', 'belowStructures', 'arrowIds', 'issues']) && original.id === row.id && original.source === row.origin
        && localPage(original.page) && (original.scheme === null || objectId(original.scheme))
        && oneOf(original.relationStatus, ['explicit-candidate', 'layout-candidate', 'review-required'])
        && (original.relationStatus !== 'review-required' || row.relation === 'pending')
        && [original.reactants, original.products, original.aboveStructures, original.belowStructures].every(list => values(list, maxStructures, material))
        && notes(original.above) && notes(original.below) && notes(original.issues) && values(original.arrowIds, 256, objectId));
    assert(row.relation !== 'confirmed' || Object.values(row.roles).filter(role => role === 'target').length === 1
      && Object.values(row.roles).some(quantitative));
    steps.set(row.id, { roles: row.roles, confirmed: row.relation === 'confirmed' });
  }
  assert(!summary || summary.stepIds.length === steps.size && summary.stepIds.every(id => steps.has(id)));
  assert(values(input.ignoredArrows, 256, arrow => exact(arrow, ['id', 'page', 'reason']) && objectId(arrow.id)
    && localPage(arrow.page) && boundedText(arrow.reason, 4096)));
  assert(values(input.candidateLinks, maxRouteSteps ** 2, link => exact(link, ['from', 'to', 'structures'])
    && stepId(link.from) && stepId(link.to) && steps.has(link.from) && steps.has(link.to) && values(link.structures, maxStructures, material)));
  assert(values(input.repeatedDrawings, maxStructures, group => values(group, maxStructures, material)));
  const seen = new Set<string>();
  assert(Array.isArray(input.intermediates) && input.intermediates.length <= maxRouteSteps * maxStructures);
  for (const link of input.intermediates) {
    assert(exact(link, ['fromStepId', 'toStepId', 'toMaterialId', 'material']) && stepId(link.fromStepId) && stepId(link.toStepId)
      && link.fromStepId !== link.toStepId && objectId(link.toMaterialId) && material(link.toMaterialId) && validConfirmedRouteMaterial(link.material));
    const from = steps.get(link.fromStepId), to = steps.get(link.toStepId), key = link.toStepId + ':' + link.toMaterialId;
    assert(from?.confirmed && to?.confirmed && from.roles[link.material.id] === 'target'
      && quantitative(to.roles[link.toMaterialId]) && !seen.has(key));
    seen.add(key);
  }
  return input as unknown as StructureConfirmationSnapshot;
}

// 分段保留原证据的深度及长结构表示，外层仍遵循既有完整备份的字符串和深度限制。
export function encodeRouteEvidence(id: string, snapshot: StructureConfirmationSnapshot): RouteEvidence {
  const json = JSON.stringify(snapshot);
  if (json.length > maxRouteCharacters) throw new Error('单条路线证据超过保存容量');
  const parts: string[] = [];
  for (let start = 0; start < json.length; start += maxText) parts.push(json.slice(start, start + maxText));
  return { id, parts };
}

export function decodeRouteEvidence(input: unknown, summary: StructureRoute): StructureConfirmationSnapshot {
  assert(exact(input, ['id', 'parts']) && input.id === summary.id && Array.isArray(input.parts) && input.parts.length > 0
    && input.parts.length <= Math.ceil(maxRouteCharacters / maxText)
    && input.parts.every(part => boundedText(part, maxText)) && input.parts.reduce((size, part) => size + part.length, 0) <= maxRouteCharacters);
  const snapshot = validateSnapshot(JSON.parse(input.parts.join('')), summary);
  assert(snapshot.sessionId === summary.id);
  return snapshot;
}

export function requireRouteArchive(input: unknown, summaries: readonly StructureRoute[]): RouteEvidence[] {
  if (input === undefined && summaries.length === 0) return [];
  assert(Array.isArray(input) && input.length === summaries.length);
  const byId = new Map(summaries.map(route => [route.id, route]));
  for (const evidence of input) {
    assert(object(evidence) && routeId(evidence.id));
    const summary = byId.get(evidence.id);
    assert(summary);
    decodeRouteEvidence(evidence, summary);
    byId.delete(evidence.id);
  }
  return input as RouteEvidence[];
}
