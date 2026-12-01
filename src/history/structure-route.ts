import { exact } from './reaction-plan';

export interface ChemicalForm { salt: string; hydrate: string; solvate: string }
export interface StructureRoute {
  id: string;
  projectId: string;
  name: string;
  archived: boolean;
  revision: number;
  stepIds: string[];
}
export interface RouteReference { routeId: string; stepId: string }
export interface ConfirmedRouteMaterial {
  id: string;
  name: string;
  formula: string | null;
  mw: number;
  form: ChemicalForm;
  formulaSource: string | null;
  averageSource: string;
  sourceText: string;
  composition: 'confirmed' | 'unavailable-acknowledged';
  identityStatus: 'candidate' | 'user-reviewed' | 'withheld';
  identity: string | null;
  stereo: 'interpreted' | 'ambiguous' | 'none-detected' | 'unavailable';
}
export interface IntermediateLink {
  fromStepId: string;
  toStepId: string;
  toMaterialId: string;
  material: ConfirmedRouteMaterial;
}
export interface RouteExperimentSnapshot extends RouteReference {
  version: 1;
  name: string;
  revision: number;
  file: string;
  engine: string;
  target: ConfirmedRouteMaterial;
  reactants: { rowId: string; material: ConfirmedRouteMaterial; intermediateFrom: string | null }[];
}

export const boundedText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
export const routeId = (value: unknown): value is string => typeof value === 'string' &&
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u.test(value);
export const objectId = (value: unknown): value is string => typeof value === 'string' && /^@?\d{1,10}$/u.test(value);
export const stepId = (value: unknown): value is string => objectId(value) || typeof value === 'string' &&
  /^(?:layout-@?\d{1,10}|manual-[1-9]\d{0,8})$/u.test(value);
export const revisionNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const maxRouteSteps = 256;
const named = (value: unknown, max: number): value is string => boundedText(value, max) && Boolean(value.trim());
export const validRouteFileName = (value: unknown): value is string => named(value, 255) && !/[\\/\u0000-\u001f]/u.test(value);

export function validRouteSummary(value: unknown): value is StructureRoute {
  return exact(value, ['id', 'projectId', 'name', 'archived', 'revision', 'stepIds'])
    && routeId(value.id) && named(value.projectId, 512) && named(value.name, 160) && typeof value.archived === 'boolean'
    && revisionNumber(value.revision) && Array.isArray(value.stepIds) && value.stepIds.length <= maxRouteSteps && value.stepIds.every(stepId)
    && new Set(value.stepIds).size === value.stepIds.length;
}
export function validRouteReference(value: unknown): value is RouteReference {
  return exact(value, ['routeId', 'stepId']) && routeId(value.routeId) && stepId(value.stepId);
}
export function validChemicalForm(value: unknown): value is ChemicalForm {
  return exact(value, ['salt', 'hydrate', 'solvate']) && [value.salt, value.hydrate, value.solvate].every(item => boundedText(item, 240));
}
export function validConfirmedRouteMaterial(value: unknown): value is ConfirmedRouteMaterial {
  return exact(value, ['id', 'name', 'formula', 'mw', 'form', 'formulaSource', 'averageSource', 'sourceText', 'composition',
    'identityStatus', 'identity', 'stereo']) && objectId(value.id) && named(value.name, 512)
    && typeof value.mw === 'number' && Number.isFinite(value.mw) && value.mw > 0 && validChemicalForm(value.form)
    && (value.composition === 'confirmed' ? named(value.formula, 512) && named(value.formulaSource, 80)
      : value.composition === 'unavailable-acknowledged' && value.formula === null && value.formulaSource === null)
    && named(value.averageSource, 80) && boundedText(value.sourceText, 1024)
    && (value.identityStatus === 'withheld' ? value.identity === null
      : (value.identityStatus === 'candidate' || value.identityStatus === 'user-reviewed') && named(value.identity, 8192))
    && ['interpreted', 'ambiguous', 'none-detected', 'unavailable'].includes(value.stereo as string);
}
export function validRouteExperimentSnapshot(value: unknown): value is RouteExperimentSnapshot {
  if (!exact(value, ['version', 'routeId', 'stepId', 'name', 'revision', 'file', 'engine', 'target', 'reactants'])
    || value.version !== 1 || !routeId(value.routeId) || !stepId(value.stepId) || !named(value.name, 160)
    || !revisionNumber(value.revision) || !validRouteFileName(value.file) || !named(value.engine, 120) || !validConfirmedRouteMaterial(value.target)
    || !Array.isArray(value.reactants) || value.reactants.length < 1 || value.reactants.length > 100) return false;
  const rows = new Set<string>();
  for (const entry of value.reactants) {
    if (!exact(entry, ['rowId', 'material', 'intermediateFrom']) || !named(entry.rowId, 512) || rows.has(entry.rowId)
      || !validConfirmedRouteMaterial(entry.material) || (entry.intermediateFrom !== null && !stepId(entry.intermediateFrom))) return false;
    rows.add(entry.rowId);
  }
  return true;
}
