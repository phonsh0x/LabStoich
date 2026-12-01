import { SaxesParser } from 'saxes';
import { maxDepth, maxFileBytes, maxStructures } from './limits';

type Point = readonly [number, number];

export interface XmlObject {
  kind: string;
  id: string;
  attrs: Readonly<Record<string, string>>;
  children: XmlObject[];
  text: string;
  page: string;
  group: string | null;
  scheme: string | null;
}

export interface RouteStep {
  id: string;
  page: string;
  scheme: string | null;
  source: 'references' | 'layout';
  relationStatus: 'explicit-candidate' | 'layout-candidate' | 'review-required';
  reactants: string[];
  products: string[];
  above: string[];
  below: string[];
  aboveStructures: string[];
  belowStructures: string[];
  arrowIds: string[];
  issues: string[];
}

export interface CdxmlDocument {
  structures: XmlObject[];
  steps: RouteStep[];
  ignoredArrows: { id: string; page: string; reason: string }[];
  bracketed: Set<string>;
  pages: number;
  original?: XmlObject | undefined;
}

const doctypePattern = /^CDXML(?:\s+(?:SYSTEM|PUBLIC\s+(?:"[^"]*"|'[^']*'))\s+(?:"[^"]+"|'[^']+'))?$/u;
const ids = (value: string | undefined) => value?.trim().split(/\s+/u).filter(Boolean) ?? [];
const numericId = (value: string | undefined) => /^\d{1,10}$/u.test(value ?? '') && Number(value) <= 0xFFFFFFFF
  ? String(Number(value)) : null;

export function point(value: string | undefined): Point | null {
  const values = ids(value).map(Number);
  if (values.length < 2 || values.length > 3 || !values.every(v => Number.isFinite(v) && Math.abs(v) <= 1_000_000)) return null;
  return [values[0]!, values[1]!];
}

export function textContent(object: XmlObject): string {
  return object.text.trim();
}

export function parseCdxml(xml: string, retainOriginal = false): CdxmlDocument {
  if (xml.length > maxFileBytes) throw new Error('CDXML 文件超过 2 MiB');
  const objects: XmlObject[] = [];
  const byId = new Map<string, XmlObject>();
  const stack: XmlObject[] = [];
  let pages = 0;
  let doctype = false;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', () => { throw new Error('CDXML 格式不完整或含非法 XML'); });
  parser.on('doctype', value => {
    // saxes 不执行外部 DTD。只接受没有内部子集的 CDXML 声明。
    if (doctype || /[<>\[\]]/u.test(value) || !doctypePattern.test(value.trim())) {
      throw new Error('CDXML DTD 只能声明外部标识，禁止实体声明和内部子集');
    }
    doctype = true;
  });
  parser.on('processinginstruction', () => { throw new Error('CDXML 不接受 XML 处理指令'); });
  parser.on('opentag', tag => {
    if (stack.length >= maxDepth || objects.length >= 12_000) throw new Error('CDXML 超出对象数或嵌套深度上限');
    if (tag.uri || tag.prefix || !stack.length && tag.local !== 'CDXML') throw new Error('需要无命名空间的 CDXML 根元素');
    if (/^(?:script|svg|foreignObject|image|embeddedobject|oleobject)$/iu.test(tag.local)) throw new Error('CDXML 含嵌入式内容');
    const attrs: Record<string, string> = Object.create(null);
    for (const attr of Object.values(tag.attributes)) {
      if (attr.uri || /^(?:href|src|url|externalresource|on[a-z]+)$/iu.test(attr.local)) throw new Error('CDXML 含外部资源或事件属性');
      attrs[attr.local] = attr.value;
    }
    const explicitId = tag.local === 'font' ? undefined : attrs.id;
    const normalized = numericId(explicitId);
    if (explicitId !== undefined && normalized === null) throw new Error('CDXML 对象 ID 无效');
    const id = normalized ?? '@' + (objects.length + 1);
    if (byId.has(id)) throw new Error('CDXML 存在重复对象 ID ' + id);
    const parent = stack.at(-1);
    const object: XmlObject = {
      kind: tag.local, id, attrs, children: [], text: '',
      page: tag.local === 'page' ? id : parent?.page ?? '',
      group: tag.local === 'group' ? id : parent?.group ?? null,
      scheme: tag.local === 'scheme' ? id : parent?.scheme ?? null,
    };
    if (tag.local === 'page') pages++;
    parent?.children.push(object);
    stack.push(object);
    byId.set(id, object);
    objects.push(object);
  });
  const collectText = (value: string) => {
    const current = stack.at(-1);
    const object = current?.kind === 's' ? stack.at(-2) : current;
    if (object?.kind === 't') {
      if (object.text.length + value.length > 4096) throw new Error('CDXML 文本对象超过 4096 字符');
      object.text += value;
    }
  };
  parser.on('text', collectText);
  parser.on('cdata', collectText);
  parser.on('closetag', () => { stack.pop(); });
  parser.write(xml).close();
  if (!pages) throw new Error('CDXML 缺少 page');

  const fragments = (object: XmlObject): XmlObject[] => object.kind === 'fragment' ? [object]
    : object.kind === 'group' || object.kind === 'page' ? object.children.flatMap(fragments) : [];
  const structures = objects.filter(o => o.kind === 'page').flatMap(fragments);
  if (structures.length > maxStructures) throw new Error('CDXML 超出 128 个顶层结构上限');
  const bracketed = new Set<string>();
  const brackets = objects.filter(o => o.kind.toLowerCase() === 'bracketedgroup');
  for (const bracket of brackets) {
    const targets = new Set(ids(bracket.attrs.BracketedObjectIDs).map(numericId));
    const matches = (o: XmlObject): boolean => targets.has(o.id) || o.children.some(matches);
    const affected = structures.filter(o => o.page === bracket.page && matches(o));
    for (const item of affected.length ? affected : structures.filter(o => o.page === bracket.page)) bracketed.add(item.id);
  }

  const arrows = objects.filter(o => o.kind === 'arrow' || o.kind === 'graphic' && o.attrs.GraphicType === 'Line' && o.attrs.ArrowType);
  const ignoredArrows = arrows.flatMap(arrow => {
    const reason = arrowRestriction(arrow);
    return reason ? [{ id: arrow.id, page: arrow.page, reason }] : [];
  });
  const steps: RouteStep[] = [];
  const explicit = objects.filter(o => o.kind === 'step' && Object.keys(o.attrs).some(key => key.startsWith('ReactionStep')));
  if (explicit.length + arrows.length > 256) throw new Error('CDXML 超出步骤和箭头数量上限');
  const pagesWithSteps = new Set(explicit.map(o => o.page));
  const structureIds = new Set(structures.map(o => o.id));

  for (const object of explicit) {
    const issues: string[] = [];
    const ref = (property: string) => ids(object.attrs[property]).flatMap(raw => {
      const referenced = byId.get(numericId(raw) ?? '');
      if (referenced) return [referenced];
      issues.push(property + ' 引用无效对象 ' + raw);
      return [];
    });
    const participants = (property: string) => {
      const matches = ref(property).flatMap(item => {
        if (structureIds.has(item.id)) return [item.id];
        if (item.kind === 'group') {
          const members = fragments(item).filter(o => structureIds.has(o.id));
          if (members.length > 1) issues.push('分组 ' + item.id + ' 含多个片段，请确认组分与计量角色');
          if (members.length) return members.map(o => o.id);
        }
        issues.push(property + ' 引用的对象 ' + item.id + ' 不是顶层结构或结构分组');
        return [];
      });
      if (new Set(matches).size !== matches.length) issues.push(property + ' 含重复结构引用');
      return [...new Set(matches)];
    };
    const notes = (property: string) => {
      const text: string[] = [], structures: string[] = [];
      const collect = (item: XmlObject) => {
        if (item.kind === 't') text.push(textContent(item));
        else if (structureIds.has(item.id)) structures.push(item.id);
        else if (item.kind === 'group') item.children.forEach(collect);
        else issues.push(property + ' 引用的对象 ' + item.id + ' 待人工核对');
      };
      ref(property).forEach(collect);
      return { text: text.filter(Boolean), structures };
    };
    const reactants = participants('ReactionStepReactants');
    const products = participants('ReactionStepProducts');
    if (!reactants.length || !products.length) issues.push('原料或产物引用缺失');
    if (reactants.some(id => products.includes(id))) issues.push('同一结构对象出现在步骤两侧');
    const arrowIds = ref('ReactionStepArrows').map(original => {
      const replacement = numericId(original.attrs.SupersededBy);
      const item = replacement ? byId.get(replacement) ?? original : original;
      if (item.page !== original.page) {
        issues.push('替代箭头与原箭头不在同一页');
        return original.id;
      }
      if (!arrows.includes(item)) issues.push('步骤引用的对象 ' + item.id + ' 不是已识别的反应箭头');
      else {
        const reason = arrowRestriction(item);
        if (reason) issues.push('箭头 ' + item.id + '：' + reason);
      }
      return item.id;
    });
    const above = notes('ReactionStepObjectsAboveArrow'), below = notes('ReactionStepObjectsBelowArrow');
    steps.push({ id: object.id, page: object.page, scheme: object.scheme, source: 'references',
      relationStatus: issues.length ? 'review-required' : 'explicit-candidate', reactants,
      products, arrowIds, above: above.text, below: below.text, aboveStructures: above.structures, belowStructures: below.structures, issues });
  }

  for (const arrow of arrows) {
    if (pagesWithSteps.has(arrow.page) || arrowRestriction(arrow)) continue;
    const step = inferStep(arrow, structures);
    if (step) steps.push(step);
    else ignoredArrows.push({ id: arrow.id, page: arrow.page, reason: '缺少可用的箭头坐标' });
  }
  return { structures, steps, ignoredArrows, pages, bracketed, ...(retainOriginal ? { original: objects[0] } : {}) };
}

function arrowRestriction(object: XmlObject): string | null {
  const { ArrowType, ArrowheadType, ArrowheadHead, ArrowheadTail, AngularSize, SupersededBy } = object.attrs;
  if (SupersededBy) return '旧图形箭头已有替代对象';
  if (AngularSize !== undefined && Number(AngularSize) !== 0 || ArrowheadTail && ArrowheadTail !== 'None') return '曲线或双向箭头';
  if (object.kind === 'graphic') return ArrowType === 'FullHead' ? null : '机理、共振、逆合成或未知箭头';
  if (ArrowType && ArrowType !== 'FullHead' || ArrowheadType && ArrowheadType !== 'Solid'
    || ArrowheadHead && ArrowheadHead !== 'Full' || !ArrowType && ArrowheadHead !== 'Full') return '机理、共振、逆合成或未知箭头';
  return null;
}

function centerOf(object: XmlObject): Point | null {
  const coords = ids(object.attrs.BoundingBox).map(Number);
  if (coords.length === 4 && coords.every(value => Number.isFinite(value) && Math.abs(value) <= 1_000_000)) {
    return [(coords[0]! + coords[2]!) / 2, (coords[1]! + coords[3]!) / 2];
  }
  const nodes = object.children.flatMap(o => {
    const center = o.kind === 'n' ? point(o.attrs.p) : null;
    return center ? [center] : [];
  });
  if (!nodes.length) return null;
  return [nodes.reduce((sum, p) => sum + p[0], 0) / nodes.length, nodes.reduce((sum, p) => sum + p[1], 0) / nodes.length];
}

function inferStep(arrow: XmlObject, structures: XmlObject[]): RouteStep | null {
  // 旧 graphic 的 BoundingBox 对照语料尚不足以可靠解码箭头方向。
  const head = point(arrow.attrs.Head3D);
  const tail = point(arrow.attrs.Tail3D);
  if (!head || !tail) return null;
  const dx = head[0] - tail[0], dy = head[1] - tail[1];
  const length = Math.hypot(dx, dy);
  if (length < 4) return null;
  const span = Math.min(length * 2, 96);
  const lane = Math.min(length * 0.37, 28);
  const nearby = structures.flatMap(structure => {
    if (structure.page !== arrow.page || structure.group !== arrow.group) return [];
    const center = centerOf(structure);
    if (!center) return [];
    const x = center[0] - tail[0], y = center[1] - tail[1];
    const along = (x * dx + y * dy) / length;
    const across = Math.abs(x * dy - y * dx) / length;
    if (across > lane || along < -span || along > length + span) return [];
    return [{ id: structure.id, along }];
  });
  const source = nearby.filter(item => item.along < 0);
  const target = nearby.filter(item => item.along > length);
  const issues = ['按箭头方向及距离推断，必须人工确认'];
  if (source.length !== 1 || target.length !== 1) issues.push('箭头端点没有唯一邻近结构，请重新选择原料和产物');
  return {
    id: 'layout-' + arrow.id, page: arrow.page, scheme: arrow.scheme, source: 'layout',
    relationStatus: source.length === 1 && target.length === 1 ? 'layout-candidate' : 'review-required',
    reactants: source.length === 1 ? [source[0]!.id] : [],
    products: target.length === 1 ? [target[0]!.id] : [],
    arrowIds: [arrow.id], above: [], below: [], aboveStructures: [], belowStructures: [], issues,
  };
}
