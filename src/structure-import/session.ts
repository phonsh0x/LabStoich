import { formulaProperties } from '../chemistry/formula';
import type { Compound } from '../chemistry/types';
import type { StructureDocument } from './document';
import type { StructureResult } from './structure';
import type { RouteStep } from './cdxml';
import { reconstructDrawing, type DrawingStructure } from './drawing';
import { maxRouteSteps, type ChemicalForm, type ConfirmedRouteMaterial, type IntermediateLink } from '../history/structure-route';
export type { ChemicalForm } from '../history/structure-route';

export const roles = {
  'starting-material': '原料', reactant: '其他计量反应物', intermediate: '中间体', target: '目标产物',
  byproduct: '副产物', catalyst: '催化剂', reagent: '试剂', solvent: '溶剂', excluded: '不参与',
} as const;
export type Role = keyof typeof roles;
export const quantitativeRole = (role: Role) => role === 'starting-material' || role === 'reactant' || role === 'intermediate';
export const reviewLabels = { recognized: '已识别', partial: '部分识别', review: '需要人工确认', unsupported: '不支持', invalid: '输入异常' } as const;
export function reviewState(result: StructureResult): keyof typeof reviewLabels {
  if (result.status === 'recognized' || result.status === 'partial') return result.status;
  if (result.status === 'formula-only' || result.status === 'review') return 'review';
  return result.issues.some(issue => /引用无效|重复键|标注氢数与.*不一致|元素 无效|形式电荷 无效/u.test(issue)) ? 'invalid' : 'unsupported';
}
export interface Correction {
  name: string;
  formula: string;
  mass: number | null;
  form: ChemicalForm;
  reference: string;
  massOnly: boolean;
}
export type CatalogOrigin = 'builtin-catalog' | 'custom-catalog';
export interface CatalogSelection {
  origin: CatalogOrigin;
  compound: Compound;
  solvate?: string;
}
export interface MaterialReview {
  composition: 'pending' | 'confirmed' | 'unavailable-acknowledged';
  mass: 'pending' | 'confirmed';
  form: 'pending' | 'confirmed';
  identity: 'candidate' | 'user-reviewed' | 'withheld';
}
export interface MaterialDecision {
  correction: Correction | null;
  catalog: CatalogSelection | null;
  review: MaterialReview;
  excluded: boolean;
}
export interface StepDecision {
  readonly id: string;
  readonly origin: 'references' | 'layout' | 'manual';
  readonly evidence: RouteStep | null;
  readonly roles: Readonly<Record<string, Role>>;
  readonly relation: 'pending' | 'confirmed';
}
export interface ImportFileMetadata { name: string; bytes: number }
type FormulaSource = 'user' | CatalogOrigin | 'graph';
export interface MaterialValues {
  name: string;
  formula: string | null;
  formulaSource: FormulaSource | null;
  average: number | null;
  averageSource: 'v1.4-formula' | 'user' | CatalogOrigin | null;
  exact: number | null;
  form: ChemicalForm;
  conflict: string | null;
  canReviewIdentity: boolean;
}
export interface ConfirmationRequest { composition: boolean; mass: boolean; form: boolean; identity: boolean }

const trim = (value: string, max: number) => {
  const result = value.trim();
  if (result.length > max) throw new Error('修正内容超出长度上限');
  return result;
};
const emptyForm: ChemicalForm = { salt: '', hydrate: '', solvate: '' };
const describesForm = (form: ChemicalForm) => Boolean(form.salt || form.hydrate || form.solvate);
const isCleanStructure = (evidence: StructureResult) => evidence.status === 'recognized' && !evidence.issues.length
  && Boolean(evidence.formula) && evidence.average !== null && evidence.charge === 0;
const pendingReview = (candidate: boolean): MaterialReview => ({ composition: 'pending', mass: 'pending', form: 'pending',
  identity: candidate ? 'candidate' : 'withheld' });
const initialReview = (evidence: StructureResult): MaterialReview => isCleanStructure(evidence)
  ? { composition: 'confirmed', mass: 'confirmed', form: 'confirmed', identity: evidence.identity ? 'candidate' : 'withheld' }
  : pendingReview(Boolean(evidence.identity));
const initialDecision = (evidence: StructureResult): MaterialDecision => ({ review: initialReview(evidence), correction: null, catalog: null, excluded: false });

function initialRoles(step: RouteStep): Record<string, Role> {
  const participants: Record<string, Role> = Object.create(null);
  for (const id of step.reactants) participants[id] = 'starting-material';
  if (step.products.length === 1) participants[step.products[0]!] = 'target';
  // 箭头上下提供原始旁注。具体催化剂、溶剂或计量角色由人选择。
  return participants;
}

const canAutoConfirmStep = (step: RouteStep, assigned: Readonly<Record<string, Role>>) =>
  step.source === 'references' && step.relationStatus === 'explicit-candidate' && !step.issues.length
  && Object.values(assigned).filter(role => role === 'target').length === 1
  && Object.values(assigned).some(quantitativeRole);

function compatibleFormula(a: string, b: string) {
  const signature = (value: string) => formulaProperties(value).atoms.map(atom => atom.label + ':' + atom.count).sort().join('|');
  try { return signature(a) === signature(b); }
  catch { return false; }
}

type SessionDocument = Omit<StructureDocument, 'parseMs' | 'structureMs' | 'elapsedMs' | 'engine'> & { engine: { name: string; version: string } };

export class StructureImportSession {
  readonly id: string;
  readonly file: Readonly<ImportFileMetadata>;
  readonly document: SessionDocument;
  private readonly material = new Map<string, { evidence: StructureResult; decision: MaterialDecision }>();
  private readonly steps = new Map<string, StepDecision>();
  private readonly originalDrawings = new Map<string, DrawingStructure>();
  private readonly confirmedValues = new Map<string, MaterialValues>();
  private readonly intermediateLinks = new Map<string, IntermediateLink>();
  private generation = 0;
  private nextManual = 1;

  constructor(file: ImportFileMetadata, document: SessionDocument, sessionId = crypto.randomUUID() as string) {
    this.id = sessionId;
    this.file = { name: file.name, bytes: file.bytes };
    this.document = document;
    for (const page of document.drawing) for (const drawing of page.structures) this.originalDrawings.set(drawing.id, drawing);
    for (const evidence of document.structures) this.material.set(evidence.id, { evidence, decision: initialDecision(evidence) });
    for (const evidence of document.steps) {
      const assigned = initialRoles(evidence);
      this.steps.set(evidence.id,
        { id: evidence.id, origin: evidence.source, evidence, roles: assigned, relation: canAutoConfirmStep(evidence, assigned) ? 'confirmed' : 'pending' });
    }
  }

  static resume(snapshot: StructureConfirmationSnapshot) {
    const value = structuredClone(snapshot);
    const referenceSteps = value.steps.flatMap(step => step.evidence ? [step.evidence] : []);
    const session = new StructureImportSession(value.file, {
      original: value.original, engine: value.engine, structures: value.candidates.map(item => item.evidence),
      steps: referenceSteps, ignoredArrows: value.ignoredArrows, pages: value.pages,
      drawing: reconstructDrawing(value.original, new Set(value.ignoredArrows.map(arrow => arrow.id))),
      links: value.candidateLinks, repeatedDrawings: value.repeatedDrawings,
    }, value.sessionId);
    session.generation = value.revision;
    for (const item of value.candidates) {
      session.material.set(item.evidence.id, { evidence: item.evidence, decision: item.decision });
      session.confirmedValues.set(item.evidence.id, item.effective);
    }
    for (const step of value.steps) {
      session.steps.set(step.id, step);
      if (step.origin === 'manual') session.nextManual = Math.max(session.nextManual, Number(step.id.slice(7)) + 1);
    }
    for (const link of value.intermediates) session.intermediateLinks.set(session.linkKey(link.toStepId, link.toMaterialId), link);
    return session;
  }

  get revision() { return this.generation; }
  get dirty() { return this.generation > 0; }

  candidate(id: string) {
    const material = this.material.get(id);
    if (!material) throw new Error('结构对象已离开当前会话');
    return material;
  }

  values(id: string): MaterialValues {
    const frozen = this.confirmedValues.get(id);
    if (frozen) return frozen;
    const { evidence, decision: { correction, catalog } } = this.candidate(id);
    const source = this.originalDrawings.get(id);
    const name = correction?.name || catalog?.compound.preferredName || source?.name || '对象 ' + id;
    const form = {
      salt: correction?.form.salt || catalog?.compound.chemicalForm.saltForm || '',
      hydrate: correction?.form.hydrate || catalog?.compound.chemicalForm.hydrationState || '',
      solvate: correction?.form.solvate || catalog?.solvate || '',
    };
    const formula = correction?.massOnly ? null : correction?.formula || catalog?.compound.molecularFormula || evidence.formula;
    const formulaSource = !formula ? null : correction?.formula ? 'user' : catalog?.compound.molecularFormula ? catalog.origin : 'graph';
    const matchesDrawn = Boolean(formula && evidence.formula && (formula === evidence.formula || compatibleFormula(formula, evidence.formula)));
    const unverifiedIon = Boolean(matchesDrawn && evidence.charge && !describesForm(form));
    const providedMass = correction?.mass ?? catalog?.compound.averageMolarMass?.value ?? null;
    let average = providedMass, exact: number | null = null, conflict: string | null = null;
    let averageSource: MaterialValues['averageSource'] = correction?.mass != null ? 'user' : providedMass !== null ? catalog!.origin : null;
    if (formula) {
      try {
        const props = unverifiedIon || formulaSource === 'graph' && evidence.charge !== 0 ? null
          : formulaSource === 'graph' ? { average: evidence.average, exact: evidence.exact } : formulaProperties(formula);
        exact = props?.exact ?? null;
        if (providedMass !== null && props?.average != null &&
          Math.abs(providedMass - props.average) > Math.max(.1, props.average * .002)) {
          conflict = '分子式计算值与输入平均摩尔质量不一致，请核对组成或实际形态。';
        }
        if (average === null && props?.average != null) { average = props.average; averageSource = 'v1.4-formula'; }
      } catch {
        conflict = '所选分子式无法按现有元素质量口径计算，请核对公式或明确采用质量依据。';
      }
    }
    if (unverifiedIon && (formulaSource !== 'graph' || providedMass !== null)) {
      conflict = '带净电荷的图示需要另行核实实际盐型、溶剂化或适用的质量依据。';
    }
    const canReviewIdentity = Boolean(evidence.identity && matchesDrawn && !describesForm(correction?.form ?? emptyForm));
    return { name, formula, formulaSource, average, averageSource, exact, form, conflict, canReviewIdentity };
  }

  private syncReview(id: string, autoConfirmOnValid: boolean) {
    const { evidence, decision } = this.candidate(id);
    const prevIdentity = decision.review.identity;
    const values = this.values(id);
    const hasComposition = Boolean(values.formula) || decision.correction?.massOnly === true;
    const ready = !decision.excluded && values.average !== null && values.conflict === null && hasComposition;
    if (ready && (autoConfirmOnValid || !decision.correction && !decision.catalog && isCleanStructure(evidence))) {
      decision.review = {
        composition: values.formula ? 'confirmed' : 'unavailable-acknowledged',
        mass: 'confirmed',
        form: 'confirmed',
        identity: prevIdentity === 'user-reviewed' && values.canReviewIdentity ? 'user-reviewed'
          : values.canReviewIdentity ? 'candidate' : 'withheld',
      };
    } else {
      decision.review = pendingReview(values.canReviewIdentity);
    }
    this.generation++;
  }

  correct(id: string, input: Correction) {
    const { decision } = this.candidate(id);
    const correction = { ...input, name: trim(input.name, 120), formula: trim(input.formula, 512), reference: trim(input.reference, 240),
      form: { salt: trim(input.form.salt, 120), hydrate: trim(input.form.hydrate, 120), solvate: trim(input.form.solvate, 120) } };
    if (correction.mass !== null && (!Number.isFinite(correction.mass) || correction.mass <= 0)) throw new Error('平均摩尔质量应为正数');
    if (correction.formula) formulaProperties(correction.formula);
    if (correction.massOnly && (correction.mass === null || correction.formula)) throw new Error('仅有质量时请填写手动平均摩尔质量并留空分子式');
    if (describesForm(correction.form) && !correction.formula && correction.mass === null) {
      throw new Error('修改盐型、水合物或溶剂化物时，请提供对应的分子式或质量。');
    }
    decision.correction = correction;
    this.confirmedValues.delete(id);
    this.syncReview(id, true);
  }

  selectCatalog(id: string, selection: CatalogSelection | null) {
    const { decision } = this.candidate(id);
    decision.catalog = selection ? structuredClone(selection) : null;
    this.confirmedValues.delete(id);
    this.syncReview(id, Boolean(selection || decision.correction));
  }

  undo(id: string) {
    const { evidence, decision } = this.candidate(id);
    Object.assign(decision, initialDecision(evidence));
    this.confirmedValues.delete(id);
    this.generation++;
  }

  exclude(id: string, excluded: boolean) {
    const { decision } = this.candidate(id);
    decision.excluded = excluded;
    if (excluded) for (const link of this.intermediateLinks.values()) {
      if (link.material.id === id || link.toMaterialId === id) this.unlinkIntermediate(link.toStepId, link.toMaterialId);
    }
    this.syncReview(id, Boolean(decision.correction || decision.catalog));
  }

  confirmMaterial(id: string, input: ConfirmationRequest) {
    const { decision } = this.candidate(id);
    const values = this.values(id);
    if (input.composition && !values.formula && !decision.correction?.massOnly) throw new Error('请提供分子式，或明确采用仅有质量的人工依据。');
    if (input.mass && (values.average === null || values.conflict)) throw new Error(values.conflict ?? '尚无可用平均摩尔质量');
    if (input.identity && !values.canReviewIdentity) throw new Error('当前证据不足以复核完整结构身份');
    const review: MaterialReview = {
      composition: input.composition ? values.formula ? 'confirmed' : 'unavailable-acknowledged' : 'pending',
      mass: input.mass ? 'confirmed' : 'pending', form: input.form ? 'confirmed' : 'pending',
      identity: input.identity ? 'user-reviewed' : values.canReviewIdentity ? 'candidate' : 'withheld',
    };
    decision.review = review;
    this.generation++;
  }

  calculationMaterial(id: string): ConfirmedRouteMaterial {
    const { decision, evidence } = this.candidate(id);
    const values = this.values(id);
    if (values.conflict) throw new Error(values.name + '：' + values.conflict);
    if (decision.excluded || decision.review.composition === 'pending' || decision.review.mass !== 'confirmed'
      || decision.review.form !== 'confirmed' || values.average === null || values.averageSource === null) {
      throw new Error(values.name + ' 尚缺组成处置、平均摩尔质量或实际形态确认。');
    }
    const identityStatus = decision.review.identity;
    return { id, name: values.name, formula: values.formula, mw: values.average, form: { ...values.form },
      formulaSource: values.formulaSource, averageSource: values.averageSource, composition: decision.review.composition,
      identityStatus, identity: identityStatus === 'withheld' ? null : evidence.identity, stereo: evidence.stereoStatus,
      sourceText: [decision.correction?.reference, ...decision.catalog?.compound.dataSources.map(source => source.reference) ?? []]
        .filter(Boolean).join(' · ').slice(0, 1024) };
  }

  private linkKey(stepId: string, materialId: string) { return stepId + ':' + materialId; }
  intermediates() { return [...this.intermediateLinks.values()]; }

  materialForStep(stepId: string, id: string) {
    const link = this.intermediateLinks.get(this.linkKey(stepId, id));
    if (link) {
      if (this.candidate(id).decision.excluded) throw new Error('当前步骤已排除此中间体对象。');
      return { material: { ...structuredClone(link.material), id }, from: link.fromStepId };
    }
    return { material: this.calculationMaterial(id), from: null };
  }

  reuseIntermediate(fromStepId: string, toStepId: string, toMaterialId: string) {
    const from = this.step(fromStepId), to = this.step(toStepId);
    if (from.id === to.id || from.relation !== 'confirmed' || to.relation !== 'confirmed'
      || !Object.hasOwn(to.roles, toMaterialId) || !quantitativeRole(to.roles[toMaterialId]!)) {
      throw new Error('请选择两个已确认步骤及下游计量原料。');
    }
    const target = Object.keys(from.roles).find(id => from.roles[id] === 'target');
    if (!target || this.candidate(toMaterialId).decision.excluded) throw new Error('请选择已确认的上游目标产物和下游对象。');
    const material = this.calculationMaterial(target);
    this.intermediateLinks.set(this.linkKey(toStepId, toMaterialId), { fromStepId, toStepId, toMaterialId, material });
    this.generation++;
  }

  unlinkIntermediate(stepId: string, materialId: string) {
    if (this.intermediateLinks.delete(this.linkKey(stepId, materialId))) this.generation++;
  }

  allSteps() { return [...this.steps.values()]; }
  step(id: string) {
    const step = this.steps.get(id);
    if (!step) throw new Error('当前步骤不存在');
    return step;
  }

  addManualStep() {
    if (this.steps.size >= maxRouteSteps || this.nextManual > 999_999_999) throw new Error('路线步骤已达上限');
    const id = 'manual-' + this.nextManual++;
    this.steps.set(id, { id, origin: 'manual', evidence: null, roles: {}, relation: 'pending' });
    this.generation++;
    return id;
  }

  updateRoles(stepId: string, assignment: Readonly<Record<string, Role>>, confirm: boolean) {
    const step = this.step(stepId), checked: Record<string, Role> = Object.create(null);
    for (const [id, role] of Object.entries(assignment)) {
      if (!this.material.has(id) || !Object.hasOwn(roles, role)) throw new Error('角色包含无效结构引用');
      checked[id] = role;
    }
    if (confirm && step.origin === 'references' && step.evidence?.relationStatus === 'review-required') {
      throw new Error('原步骤包含异常对象或箭头。可新建独立人工步骤并重新选择结构。');
    }
    if (confirm && (Object.values(checked).filter(role => role === 'target').length !== 1
      || !Object.values(checked).some(quantitativeRole))) throw new Error('请至少选择一个计量原料，并指定一个目标产物。');
    this.steps.set(stepId, { ...step, roles: checked, relation: confirm ? 'confirmed' : 'pending' });
    for (const link of this.intermediateLinks.values()) {
      if (link.fromStepId === stepId && (!confirm || checked[link.material.id] !== 'target')
        || link.toStepId === stepId && (!confirm || !Object.hasOwn(checked, link.toMaterialId)
          || !quantitativeRole(checked[link.toMaterialId]!))) this.unlinkIntermediate(link.toStepId, link.toMaterialId);
    }
    this.generation++;
  }

  snapshot() {
    return structuredClone({
      contract: 'labstoich.structure-confirmation.p0' as const,
      sessionId: this.id, revision: this.revision, file: this.file, original: this.document.original, engine: this.document.engine,
      candidates: [...this.material].map(([id, item]) => ({ ...item, effective: this.values(id) })),
      steps: this.allSteps(), candidateLinks: this.document.links,
      repeatedDrawings: this.document.repeatedDrawings, pages: this.document.pages,
      ignoredArrows: this.document.ignoredArrows, intermediates: this.intermediates(),
    });
  }
}
export type StructureConfirmationSnapshot = ReturnType<StructureImportSession['snapshot']>;
