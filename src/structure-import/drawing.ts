import { atomicWeights } from '../chemistry/element-masses';
import { point, textContent } from './cdxml';
import type { XmlObject } from './cdxml';

export type DrawingPoint = readonly [x: number, y: number];
export type DrawingBounds = readonly [left: number, top: number, right: number, bottom: number];
export interface DrawingBond {
  start: DrawingPoint;
  end: DrawingPoint;
  order: number;
  display: string;
}
export interface DrawingStructure {
  id: string;
  name: string;
  labels: string[];
  nodes: { at: DrawingPoint; label: string }[];
  bonds: DrawingBond[];
  bounds: DrawingBounds | null;
  incomplete: boolean;
}
export interface DrawingPage {
  id: string;
  bounds: DrawingBounds;
  structures: DrawingStructure[];
  arrows: { id: string; start: DrawingPoint; end: DrawingPoint; directed: boolean }[];
  annotations: { at: DrawingPoint; text: string }[];
  omitted: number;
}

const elements = ['', ...Object.keys(atomicWeights)];
const plain = (input: string | undefined, max = 160) => input?.trim().slice(0, max) ?? '';
function box(value: string | undefined): DrawingBounds | null {
  if (!value) return null;
  const coordinates = value.trim().split(/\s+/u).map(Number);
  if (coordinates.length !== 4 || !coordinates.every(v => Number.isFinite(v) && Math.abs(v) <= 1_000_000)) return null;
  const [x1, y1, x2, y2] = coordinates as [number, number, number, number];
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}
function extents(points: readonly DrawingPoint[]): DrawingBounds | null {
  if (!points.length) return null;
  let [left, top] = points[0]!, right = left, bottom = top;
  for (const [x, y] of points) {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return [left, top, right, bottom];
}

function structure(fragment: XmlObject): DrawingStructure {
  const nodes: DrawingStructure['nodes'] = [], labels: string[] = [], bonds: DrawingBond[] = [];
  const positions = new Map<string, DrawingPoint>();
  const atoms = fragment.children.filter(item => item.kind === 'n');
  let incomplete = !atoms.length;
  for (const atom of atoms) {
    const at = point(atom.attrs.p);
    const label = atom.children.filter(child => child.kind === 't').map(textContent).join('').slice(0, 120);
    const type = atom.attrs.NodeType ?? 'Element';
    if (label) labels.push(label);
    if (type !== 'Element' && !label) incomplete = true;
    if (!at) { incomplete = true; continue; }
    const atomicNumber = Number(atom.attrs.Element ?? 6);
    const symbol = elements[atomicNumber] || '?';
    const isotope = plain(atom.attrs.Isotope, 4), charge = Number(atom.attrs.Charge ?? 0);
    const sign = Number.isFinite(charge) && charge !== 0 ? (Math.abs(charge) > 1 ? Math.abs(charge) : '') + (charge > 0 ? '+' : '−') : '';
    positions.set(atom.id, at);
    nodes.push({ at, label: label || (type !== 'Element' ? '?' : atoms.length === 1 || symbol !== 'C' || isotope || sign ? isotope + symbol + sign : '') });
  }
  for (const bond of fragment.children.filter(item => item.kind === 'b')) {
    const start = positions.get(String(Number(bond.attrs.B))), end = positions.get(String(Number(bond.attrs.E)));
    const order = Number(bond.attrs.Order ?? 1), display = bond.attrs.Display ?? 'Solid';
    if (!start || !end || ![1, 1.5, 2, 3].includes(order)) { incomplete = true; continue; }
    if (!/^(?:Solid|Bold|Dash|Hash|Wavy|Wedge(?:Begin|End)|WedgedHash(?:Begin|End))$/u.test(display)) { incomplete = true; continue; }
    bonds.push({ start, end, order, display });
  }
  for (const annotation of fragment.children.filter(item => item.kind === 't')) {
    const at = point(annotation.attrs.p);
    const label = plain(textContent(annotation));
    if (label) labels.push(label);
    if (at && label) nodes.push({ at, label });
  }
  return { id: fragment.id, name: plain(fragment.attrs.Name ?? fragment.attrs.Label), labels: [...new Set(labels)],
    nodes, bonds, bounds: extents(nodes.map(atom => atom.at)) ?? box(fragment.attrs.BoundingBox), incomplete };
}

export function reconstructDrawing(root: XmlObject | undefined, ignored: ReadonlySet<string>): DrawingPage[] {
  return (root?.children ?? []).filter(item => item.kind === 'page').map(page => {
    const structures: DrawingStructure[] = [], arrows: DrawingPage['arrows'] = [], annotations: DrawingPage['annotations'] = [];
    const points: DrawingPoint[] = [];
    let omitted = 0, size = 0;
    const visit = (object: XmlObject) => {
      if (++size > 6000) { omitted++; return; }
      switch (object.kind) {
        case 'group': object.children.forEach(visit); break;
        case 'fragment': {
          const item = structure(object);
          if (item.bounds) points.push([item.bounds[0], item.bounds[1]], [item.bounds[2], item.bounds[3]]);
          if (item.incomplete) omitted++;
          structures.push(item);
          break;
        }
        case 'arrow':
        case 'graphic': {
          if (object.attrs.SupersededBy) break;
          const bounds = box(object.attrs.BoundingBox);
          const start = point(object.attrs.Tail3D) ?? (bounds ? [bounds[0], bounds[1]] as const : null);
          const end = point(object.attrs.Head3D) ?? (bounds ? [bounds[2], bounds[3]] as const : null);
          if (!start || !end || object.kind === 'graphic' && object.attrs.GraphicType !== 'Line') { omitted++; break; }
          const directed = object.kind === 'arrow' && !ignored.has(object.id) && Boolean(object.attrs.Head3D && object.attrs.Tail3D);
          if (!directed) omitted++;
          arrows.push({ id: object.id, start, end, directed });
          points.push(start, end);
          break;
        }
        case 't': {
          const at = point(object.attrs.p), text = plain(textContent(object), 512);
          if (at && text) { points.push(at); annotations.push({ at, text }); }
          else if (text) omitted++;
          break;
        }
        case 'scheme':
        case 'step':
        case 'objecttag':
        case 'chemicalproperty': break;
        default: omitted++;
      }
    };
    page.children.forEach(visit);
    return { id: page.id, structures, arrows, annotations, omitted, bounds: extents(points) ?? [0, 0, 100, 100] };
  });
}
