import { Molecule } from 'openchemlib';
import { formulaProperties, parseFormula } from '../chemistry/formula';
import { atomicWeights } from '../chemistry/element-masses';
import { parseCdxml, point, textContent } from './cdxml';
import type { XmlObject } from './cdxml';

type Recognition = 'recognized' | 'partial' | 'formula-only' | 'unresolved' | 'review';
export interface StructureResult {
  id: string;
  page: string;
  status: Recognition;
  formulaStatus: 'graph-derived' | 'document-declared' | 'unavailable';
  stereoStatus: 'interpreted' | 'ambiguous' | 'none-detected' | 'unavailable';
  identityStatus: 'candidate' | 'withheld';
  formula: string | null;
  declaredFormula: string | null;
  average: number | null;
  exact: number | null;
  charge: number | null;
  formalCharges: { atomId: string; element: string; charge: number }[];
  componentCount: number | null;
  identity: string | null;
  svg: string | null;
  issues: string[];
  expanded: string[];
  representation?: ConvertedGraph | undefined;
}
export const structureEngine = { name: 'OpenChemLib JS', version: '9.26.0' } as const;
export interface ConvertedGraph {
  idCode: string | null;
  molV3000: string | null;
  smiles: string | null;
  roundTrip: 'engine-id-matched' | 'unavailable';
  notices: string[];
}
interface Graph {
  atoms: XmlObject[];
  bonds: { a: string; b: string; object: XmlObject; aMapped: boolean; bMapped: boolean }[];
  expanded: string[];
}

const organic = new Set([1, 5, 6, 7, 8, 9, 14, 15, 16, 17, 34, 35, 53]);
const monatomicIon = new Set([3, 11, 12, 19, 20, 37, 38, 55, 56]);
const nodeId = (raw: string | undefined) => /^\d{1,10}$/u.test(raw ?? '') ? String(Number(raw)) : '';
const hasAny = (object: XmlObject, names: string[]) => names.some(key => Object.hasOwn(object.attrs, key));
const reject = (message: string): never => { throw new Error(message); };
const label = (node: XmlObject) => node.children.filter(child => child.kind === 't').map(textContent).join('').slice(0, 100);
const invalidGeometry = '缺少完整或可用的二维坐标';

function buildGraph(fragment: XmlObject, nested = false): Graph {
  const atoms = fragment.children.filter(o => o.kind === 'n');
  const known = new Set(atoms.map(o => o.id));
  const bonds = fragment.children.filter(o => o.kind === 'b').map(object => {
    const a = nodeId(object.attrs.B), b = nodeId(object.attrs.E);
    if (a === b || !known.has(a) || !known.has(b)) reject('键 ' + object.id + ' 的原子引用无效');
    return { a, b, object, aMapped: false, bMapped: false };
  });
  if (fragment.children.some(o => ['fragment', 'group', 'bracketedgroup', 'curve', 'graphic'].includes(o.kind))) {
    reject('片段含单独的图形、曲线、重复单元或子片段，可能影响化学解释');
  }
  const graph: Graph = { atoms: [], bonds, expanded: [] };
  for (const atom of atoms) {
    const type = atom.attrs.NodeType ?? 'Element';
    const children = atom.children.filter(o => o.kind === 'fragment');
    if (type === 'Element' && !children.length || type === 'ExternalConnectionPoint' && nested) {
      graph.atoms.push(atom);
      continue;
    }
    const abbreviation = label(atom) || '节点 ' + atom.id;
    if (!['Fragment', 'Nickname', 'GenericNickname', 'Unspecified'].includes(type) || children.length !== 1) {
      reject('未支持的节点类型或未展开缩写：' + type + ' ' + abbreviation);
    }
    const attached = bonds.filter(bond => bond.a === atom.id || bond.b === atom.id);
    const child = buildGraph(children[0]!, true);
    const ports = child.atoms.filter(o => o.attrs.NodeType === 'ExternalConnectionPoint');
    const port = ports[0];
    const connection = children[0]!.attrs.ConnectionOrder;
    if (attached.length !== 1 || ports.length !== 1 || !port
      || connection !== undefined && nodeId(connection) !== port.id
      || port.attrs.ExternalConnectionNum !== undefined && port.attrs.ExternalConnectionNum !== '1') {
      reject('缩写连接点不唯一或需人工复核：' + abbreviation);
      continue;
    }
    const matches = child.bonds.filter(bond => bond.a === port.id || bond.b === port.id);
    const inner = matches[0], outer = attached[0]!;
    const single = (bond: XmlObject) => [undefined, '1'].includes(bond.attrs.Order) && [undefined, 'Solid'].includes(bond.attrs.Display)
      && [undefined, 'N'].includes(bond.attrs.BS);
    const attachment = outer.a === atom.id ? outer.object.attrs.BeginAttach : outer.object.attrs.EndAttach;
    if (matches.length !== 1 || !inner || !single(inner.object) || !single(outer.object)
      || attachment !== undefined && attachment !== '1' || hasAny(atom, ['Charge', 'Isotope', 'BondOrdering', 'Attachments'])) {
      reject('缩写的连接键、价态或立体信息需要复核：' + abbreviation);
      continue;
    }
    const target = inner.a === port.id ? inner.b : inner.a;
    if (outer.a === atom.id) {
      outer.a = target;
      outer.aMapped = true;
    } else {
      outer.b = target;
      outer.bMapped = true;
    }
    graph.atoms.push(...child.atoms.filter(o => o.id !== port.id));
    graph.bonds.push(...child.bonds.filter(bond => bond !== inner));
    graph.expanded.push(abbreviation, ...child.expanded);
  }
  return graph;
}

function integer(raw: string | undefined, low: number, high: number, description: string): number {
  if (!/^-?\d{1,3}$/u.test(raw ?? '') || Number(raw) < low || Number(raw) > high) reject(description + ' 无效');
  return Number(raw);
}

function aromaticOrders(graph: Graph): Map<string, number> {
  const bonds = graph.bonds.filter(bond => bond.object.attrs.Order === '1.5');
  const atoms = new Map(graph.atoms.map(atom => [atom.id, atom]));
  const neighbors = new Map<string, Graph['bonds']>();
  for (const bond of bonds) {
    for (const id of [bond.a, bond.b]) {
      const atom = atoms.get(id);
      if (!atom || (atom.attrs.Element ?? '6') !== '6' || Number(atom.attrs.Charge ?? 0) !== 0) {
        reject('非全碳离域环需要独立芳香性及氢数复核');
      }
      const connected = neighbors.get(id) ?? [];
      connected.push(bond);
      neighbors.set(id, connected);
    }
  }
  if ([...neighbors.values()].some(connected => connected.length !== 2)) reject('融合或非环离域键需要复核');
  const orders = new Map<string, number>();
  for (const start of bonds) {
    if (orders.has(start.object.id)) continue;
    let bond = start, position = start.a, length = 0;
    do {
      orders.set(bond.object.id, ++length % 2 ? 2 : 1);
      position = bond.a === position ? bond.b : bond.a;
      bond = neighbors.get(position)!.find(other => other !== bond)!;
    } while (!orders.has(bond.object.id));
    if (length !== 6) reject('仅验证了独立六元全碳离域环的键级转换');
  }
  return orders;
}

function canonicalFormula(molecule: Molecule): string {
  const counts = new Map<string, number>();
  const add = (key: string, count: number) => { if (count) counts.set(key, (counts.get(key) ?? 0) + count); };
  for (let index = 0; index < molecule.getAllAtoms(); index++) {
    const symbol = Molecule.cAtomLabel[molecule.getAtomicNo(index)]!;
    const isotope = molecule.getAtomMass(index);
    add(isotope === 0 ? symbol : '[' + isotope + symbol + ']', 1);
    add('H', molecule.getImplicitHydrogens(index));
  }
  const hasCarbon = [...counts.keys()].some(key => key === 'C' || /^\[\d+C\]$/u.test(key));
  const symbol = (key: string) => key.match(/[A-Z][a-z]?/u)![0];
  const priority = (key: string) => hasCarbon ? symbol(key) === 'C' ? 0 : symbol(key) === 'H' ? 1 : 2 : 0;
  return [...counts].sort(([a], [b]) => priority(a) - priority(b) || symbol(a).localeCompare(symbol(b))
    || Number(a.startsWith('[')) - Number(b.startsWith('[')) || a.localeCompare(b))
    .map(([key, n]) => key + (n === 1 ? '' : n)).join('');
}

function connectedComponents(graph: Graph): number {
  const links = new Map(graph.atoms.map(atom => [atom.id, [] as string[]]));
  for (const { a, b } of graph.bonds) {
    links.get(a)!.push(b);
    links.get(b)!.push(a);
  }
  const seen = new Set<string>();
  let count = 0;
  for (const id of links.keys()) {
    if (seen.has(id)) continue;
    count++;
    const queue = [id];
    seen.add(id);
    for (const current of queue) {
      for (const neighbor of links.get(current)!) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
  }
  return count;
}

export function analyzeStructure(fragment: XmlObject, bracketed = false, captureGraph = false): StructureResult {
  const result: StructureResult = { id: fragment.id, page: fragment.page, status: 'unresolved',
    formulaStatus: 'unavailable', stereoStatus: 'unavailable', identityStatus: 'withheld', formula: null, declaredFormula: null,
    charge: null, formalCharges: [], componentCount: null, average: null, exact: null, identity: null, svg: null, issues: [], expanded: [] };
  let declaration: ReturnType<typeof parseFormula> | undefined;
  if (fragment.attrs.Formula) {
    result.declaredFormula = fragment.attrs.Formula.slice(0, 512);
    try {
      declaration = parseFormula(fragment.attrs.Formula);
      result.formulaStatus = 'document-declared';
    }
    catch { result.issues.push('文件内 Formula 字段超出分子式解析范围'); }
  }
  try {
    if (bracketed) reject('存在重复单元或括号限定，需展开并确认实际组成');
    const graph = buildGraph(fragment);
    result.expanded = graph.expanded;
    if (!graph.atoms.length || graph.atoms.length > 384 || graph.bonds.length > 768) reject('缺少结构或超出单结构 384 原子、768 键上限');
    const stereo: string[] = [];
    if ([fragment.attrs.Relative, fragment.attrs.Racemic].some(value => value === 'yes')) stereo.push('相对构型或外消旋组成需要确认');
    const order = aromaticOrders(graph);
    const molecule = new Molecule(graph.atoms.length, graph.bonds.length);
    const indices = new Map<string, number>();
    const geometry = graph.atoms.every(atom => point(atom.attrs.p) !== null);
    let charge = 0;
    const charges: number[] = [];
    for (const atom of graph.atoms) {
      const atomic = integer(atom.attrs.Element ?? '6', 1, 118, '元素');
      const symbol = Molecule.cAtomLabel[atomic];
      const formal = integer(atom.attrs.Charge ?? '0', -4, 4, '形式电荷');
      if (!symbol || !Object.hasOwn(atomicWeights, symbol)
        || !organic.has(atomic) && !(monatomicIon.has(atomic) && formal > 0 && !graph.bonds.some(b => b.a === atom.id || b.b === atom.id))) {
        reject('元素、金属连接或单原子电荷超出已验证范围：' + (symbol ?? atomic));
      }
      if (hasAny(atom, ['ElementList', 'Attachments', 'GenericNickname', 'Radical', 'Valence', 'AbnormalValence',
        'AtomGeometry', 'LinkCountLow', 'LinkCountHigh', 'HydrogenDot', 'HydrogenDash',
        'FreeSites', 'RingBondCount', 'UnsaturatedBonds', 'SubstituentsUpTo', 'SubstituentsExactly'])) reject('原子 ' + atom.id + ' 含查询、自由基或特殊价态');
      if (atom.attrs.Geometry && atom.attrs.Geometry !== 'Tetrahedral') reject('原子 ' + atom.id + ' 的配位或几何属性需要复核');
      if (!atom.attrs.Element && label(atom) && !/^C(?:H[1-4]?)?$/u.test(label(atom))) reject('缺少元素编码的原子标签：' + label(atom));
      const index = molecule.addAtom(atomic);
      molecule.setAtomMapNo(index, index + 1);
      molecule.setAtomCharge(index, formal);
      if (atom.attrs.Isotope !== undefined) molecule.setAtomMass(index, integer(atom.attrs.Isotope, 1, 300, '同位素'));
      const position = point(atom.attrs.p);
      if (position) {
        molecule.setAtomX(index, position[0]);
        molecule.setAtomY(index, position[1]);
      }
      if (hasAny(atom, ['EnhancedStereoType', 'EnhancedStereoGroupNum']) && atom.attrs.EnhancedStereoType !== 'Absolute') {
        stereo.push('增强立体组需要保留来源并独立核对');
      }
      indices.set(atom.id, index);
      charges.push(formal);
      charge += formal;
    }
    const pairs = new Set<string>();
    for (const { a, b, object, aMapped, bMapped } of graph.bonds) {
      const pair = [a, b].sort().join(':');
      if (pairs.has(pair)) reject('原子间存在重复键');
      pairs.add(pair);
      if (object.attrs.Topology && object.attrs.Topology !== 'Unspecified'
        || object.attrs.BeginAttach !== undefined && !aMapped || object.attrs.EndAttach !== undefined && !bMapped) {
        reject('含查询键或未解释的连接点');
      }
      const numeric = order.get(object.id) ?? integer(object.attrs.Order ?? '1', 1, 3, '键级或键类型');
      const display = object.attrs.Display ?? 'Solid';
      const wedge = /^(Wedge|WedgedHash)(Begin|End)$/u.exec(display);
      const either = ['Wavy', 'WavyWedgeBegin', 'WavyWedgeEnd', 'Crossed'].includes(display);
      if (!wedge && !either && !['Solid', 'Bold', 'Dash', 'Hash'].includes(display)) reject('不支持键显示类型 ' + display);
      if (wedge && numeric !== 1 || ['Dash', 'Hash'].includes(display) && object.attrs.Order !== '1.5') reject('键级与图形约定需要复核');
      const reversed = wedge?.[2] === 'End';
      const bond = molecule.addBond(indices.get(reversed ? b : a)!, indices.get(reversed ? a : b)!);
      const type = wedge && geometry ? wedge[1] === 'Wedge' ? Molecule.cBondTypeUp : Molecule.cBondTypeDown :
        numeric === 1 ? Molecule.cBondTypeSingle : numeric === 2 ? Molecule.cBondTypeDouble : Molecule.cBondTypeTriple;
      molecule.setBondType(bond, type);
      if (either || wedge && !geometry) stereo.push('键 ' + object.id + ' 的立体化学未确定');
    }

    molecule.ensureHelperArrays(Molecule.cHelperCIP);
    if (molecule.getAllAtoms() !== graph.atoms.length || molecule.getAllBonds() !== graph.bonds.length) reject('引擎转换改变了原子或化学键数');
    try {
      molecule.validate();
    } catch (error) {
      const reason = String(error);
      // 9.26.0 的 validate 将净电荷和未指定立体也视为拒绝条件。
      // 对这两种情况仅保留组成，其他校验错误继续阻断。
      if (reason.endsWith('Over- or under-specified stereo feature or more than one racemic type bond')
        || reason.endsWith('Ambiguous configuration at stereo center because of 2 parallel bonds')) {
        stereo.push('引擎报告立体化学未充分定义');
      } else if (!(charge !== 0 && reason.endsWith('unbalanced atom charge'))) {
        throw error;
      }
    }
    const currentIndices = new Map<string, number>();
    let specifiedStereo = false, specifiedBondStereo = false;
    for (let index = 0; index < molecule.getAllAtoms(); index++) {
      const source = graph.atoms[molecule.getAtomMapNo(index) - 1];
      if (!source) throw new Error('引擎原子对应关系丢失');
      if (molecule.getAtomicNo(index) !== Number(source.attrs.Element ?? 6)
        || molecule.getAtomCharge(index) !== Number(source.attrs.Charge ?? 0)
        || molecule.getAtomMass(index) !== Number(source.attrs.Isotope ?? 0)) reject('原子元素、电荷或同位素在转换中改变');
      currentIndices.set(source.id, index);
      const implicit = molecule.getImplicitHydrogens(index);
      const raw = source.attrs.NumHydrogens;
      if (raw !== undefined && implicit !== integer(raw, 0, 12, '标注氢数')) reject('原子 ' + source.id + ' 的标注氢数与引擎价态不一致');
      const as = source.attrs.AS;
      const cip = molecule.getAtomCIPParity(index);
      const interpreted = cip === Molecule.cAtomCIPParityRorM ? 'R' : cip === Molecule.cAtomCIPParitySorP ? 'S' : '';
      specifiedStereo ||= Boolean(interpreted);
      if (as && as !== 'N' && as !== interpreted || molecule.getAtomParity(index) === Molecule.cAtomParityUnknown) {
        stereo.push('原子 ' + source.id + ' 的构型未确定或与 AS 声明不符');
      }
      molecule.setAtomMapNo(index, 0);
    }
    for (const { a, b, object } of graph.bonds) {
      const first = currentIndices.get(a)!, second = currentIndices.get(b)!;
      const bond = molecule.getBond(first, second);
      if (bond < 0 || order.has(object.id) && !molecule.isAromaticBond(bond)) reject('转换后的键或芳香性未通过核对');
      const bs = object.attrs.BS;
      const cip = molecule.getBondCIPParity(bond);
      const interpreted = cip === Molecule.cBondCIPParityEorP ? 'E' : cip === Molecule.cBondCIPParityZorM ? 'Z' : '';
      specifiedStereo ||= Boolean(interpreted);
      specifiedBondStereo ||= Boolean(interpreted);
      if (bs && bs !== 'N' && bs !== interpreted || interpreted && (!bs || bs === 'N')
        || molecule.getBondParity(bond) === Molecule.cBondParityUnknown) {
        stereo.push('键 ' + object.id + ' 的构型需要对照 CDXML 声明');
      }
    }
    const formula = canonicalFormula(molecule);
    if (declaration) {
      const signature = (atoms: typeof declaration) => atoms!.map(atom => [atom.element, atom.isotope, atom.count].join(':')).sort().join('|');
      if (signature(declaration) !== signature(parseFormula(formula))) reject('文件内 Formula 声明与图结构推导冲突');
    }
    const masses = formulaProperties(formula);
    result.formula = formula;
    result.formulaStatus = 'graph-derived';
    result.stereoStatus = stereo.length ? 'ambiguous' : specifiedStereo ? 'interpreted' : 'none-detected';
    result.average = charge === 0 ? masses.average : null;
    result.exact = charge === 0 ? masses.exact : null;
    result.charge = charge;
    result.formalCharges = graph.atoms.flatMap(atom => {
      const formal = Number(atom.attrs.Charge ?? 0);
      return formal ? [{ atomId: atom.id, element: Molecule.cAtomLabel[Number(atom.attrs.Element ?? 6)]!, charge: formal }] : [];
    });
    result.componentCount = connectedComponents(graph);
    result.issues.push(...stereo);
    if (charge !== 0) result.issues.push('净电荷为 ' + charge + '，需确认实际盐型及投料质量依据');
    if (result.componentCount > 1) result.issues.push('检出 ' + result.componentCount + ' 个组分，请确认盐型、水合物或溶剂化物比例');
    if (!geometry) result.issues.push(invalidGeometry + '，预览使用自动排版');
    if (masses.average === null || masses.exact === null) result.issues.push('v1.4 质量表未覆盖全部元素或同位素');
    result.identity = stereo.length ? null : molecule.getIDCode();
    result.identityStatus = result.identity ? 'candidate' : 'withheld';
    result.status = stereo.length ? 'partial' : result.issues.length || charges.some(Boolean) ? 'review' : 'recognized';
    if (captureGraph) result.representation = convertedGraph(molecule, result, specifiedBondStereo);
    try {
      if (!geometry || graph.atoms.length <= 1) molecule.inventCoordinates();
      const svg = molecule.toSVG(440, 252, 'structure', { autoCrop: true, autoCropMargin: 14 });
      if (svg.length > 450_000 || /<(?:script|foreignObject|image|iframe)\b|\b(?:href|on\w+)\s*=/iu.test(svg)) {
        throw new Error('生成的 SVG 含超限或未允许的内容');
      }
      result.svg = svg;
    } catch {
      result.issues.push('结构图绘制失败，可核对识别出的组成');
      if (result.status === 'recognized') result.status = 'partial';
    }
  } catch (error) {
    result.issues.push(error instanceof Error ? error.message : '化学引擎拒绝此结构');
    if (declaration) result.status = 'formula-only';
  }
  return result;
}

function convertedGraph(molecule: Molecule, result: StructureResult, specifiedBondStereo: boolean): ConvertedGraph {
  const value: ConvertedGraph = { idCode: result.identity, molV3000: null, smiles: null, roundTrip: 'unavailable', notices: [] };
  if (!result.identity) {
    value.notices.push('构型或结构身份尚待核对，未生成规范转换表示。');
    return value;
  }
  if (specifiedBondStereo) {
    value.notices.push('本版本 SMILES 对部分 E/Z 结构会丢失构型，已保留原 CDXML 并省略 SMILES。');
  } else if (result.stereoStatus === 'none-detected') {
    try {
      const smiles = molecule.toIsomericSmiles();
      if (smiles && Molecule.fromSmiles(smiles).getIDCode() === result.identity) value.smiles = smiles;
    } catch { /* 可选交换表示仍为空 */ }
  }
  try {
    const mol = molecule.toMolfileV3();
    if (mol.length < 160_000 && Molecule.fromMolfile(mol).getIDCode() === result.identity) {
      value.molV3000 = mol;
      value.roundTrip = 'engine-id-matched';
    } else value.notices.push('MOL V3000 未通过本引擎结构往返比较，请以原 CDXML 核对。');
  } catch { value.notices.push('MOL V3000 转换失败，原 CDXML 证据仍可查看。'); }
  return value;
}

export function analyzeCdxml(xml: string, retainOriginal = false) {
  const start = performance.now();
  const { structures, ...document } = parseCdxml(xml, retainOriginal);
  const parseMs = performance.now() - start;
  let generatedCharacters = 0;
  const results = structures.map(structure => {
    const result = analyzeStructure(structure, document.bracketed.has(structure.id), retainOriginal);
    if (!retainOriginal) return result;
    const graph = result.representation;
    const added = (result.svg?.length ?? 0) + (graph?.molV3000?.length ?? 0) + (graph?.smiles?.length ?? 0);
    if (generatedCharacters + added <= 8 * 1024 * 1024) generatedCharacters += added;
    else {
      result.issues.push('衍生图形达到会话容量，保留原图与已核对组成。');
      result.svg = null;
      if (graph) {
        graph.molV3000 = null; graph.smiles = null; graph.roundTrip = 'unavailable';
      }
    }
    return result;
  });
  const { bracketed: _bracketed, ...report } = document;
  const references = report.steps.filter(step => step.relationStatus === 'explicit-candidate');
  const links = references.flatMap(left => references.flatMap(right => {
    if (right === left || left.scheme !== right.scheme || !left.scheme && left.page !== right.page) return [];
    const common = left.products.filter(id => right.reactants.includes(id));
    return common.length ? [{ from: left.id, to: right.id, structures: common }] : [];
  }));
  const drawings = new Map<string, string[]>();
  for (const item of results) {
    if (!item.identity) continue;
    const group = drawings.get(item.identity) ?? [];
    group.push(item.id);
    drawings.set(item.identity, group);
  }
  const repeatedDrawings = [...drawings.values()].filter(ids => ids.length > 1);
  return { ...report, structures: results, links, repeatedDrawings, parseMs, structureMs: performance.now() - start - parseMs };
}

export type ImportResult = ReturnType<typeof analyzeCdxml>;
