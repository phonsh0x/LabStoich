import { atomicWeights, isotopeMasses, mainIsotopes } from './element-masses';

export interface FormulaAtom {
  readonly element: string;
  readonly isotope: number | null;
  readonly count: number;
}
const atomKey = ({ element, isotope }: Omit<FormulaAtom, 'count'>) => isotope === null ? element : `[${isotope}${element}]`;
const tokenPattern = /\[([1-9]\d{0,2})([A-Z][a-z]?)\]|([A-Z][a-z]?|D|T)|([1-9]\d*)|[()\[\].·]/gy;
const maxAtoms = 1_000_000_000;

export function parseFormula(input: string): FormulaAtom[] {
  const formula = input.trim().replace(/[₀-₉]/gu, digit => String(digit.charCodeAt(0) - 0x2080));
  if (!formula || formula.length > 512) throw new Error('请输入 1–512 字符的分子式');
  if (/[+\-−⁺⁻]/u.test(formula)) throw new Error('分子式带电荷。永久离子请直接输入已确认的离子质量与电荷');
  const tokens: string[] = [];
  const atoms = new Map<string, Omit<FormulaAtom, 'count'>>();
  for (let index = 0; index < formula.length;) {
    tokenPattern.lastIndex = index;
    const token = tokenPattern.exec(formula);
    if (!token) throw new Error(`分子式第 ${index + 1} 位无法识别，同位素请使用 [13C] 语法`);
    const raw = token[0];
    if (token[1] || token[3]) {
      const alias = token[3] === 'D' || token[3] === 'T';
      const element = token[2] ?? (alias ? 'H' : token[3]!);
      const isotope = token[1] ? Number(token[1]) : alias ? token[3] === 'D' ? 2 : 3 : null;
      if (!Object.hasOwn(atomicWeights, element)) throw new Error(`未知元素或缩写：${element}`);
      if (isotope !== null && !Object.hasOwn(isotopeMasses[element] ?? {}, isotope)) throw new Error(`本地数据未收录同位素 [${isotope}${element}]`);
      atoms.set(raw, { element, isotope });
    }
    tokens.push(raw);
    index = tokenPattern.lastIndex;
  }

  let cursor = 0, totalAtoms = 0;
  const all = new Map<string, FormulaAtom>();
  const peek = () => tokens[cursor];
  const number = () => {
    if (!/^[1-9]/u.test(peek() ?? '')) return 1;
    const n = Number(tokens[cursor++]);
    if (!Number.isSafeInteger(n) || n > maxAtoms) throw new Error('原子计数超出范围');
    return n;
  };
  function group(depth: number): Map<string, FormulaAtom> {
    if (depth > 16) throw new Error('括号最多嵌套 16 层');
    const members = new Map<string, FormulaAtom>();
    while (peek()) {
      const token = peek()!;
      const atom = atoms.get(token);
      if (!atom && token !== '(' && token !== '[') break;
      cursor++;
      if (atom) add(members, atom, number());
      else {
        const nested = group(depth + 1);
        if (tokens[cursor++] !== (token === '(' ? ')' : ']')) throw new Error('括号未闭合');
        const multiplier = number();
        for (const item of nested.values()) add(members, item, item.count * multiplier);
      }
    }
    if (!members.size) throw new Error('分子式或括号组不能为空，组分系数写在点分隔符后');
    return members;
  }
  function add(result: Map<string, FormulaAtom>, atom: Omit<FormulaAtom, 'count'>, count: number) {
    const key = atomKey(atom), total = (result.get(key)?.count ?? 0) + count;
    if (!Number.isSafeInteger(total) || total > maxAtoms) throw new Error('原子计数超出范围');
    result.set(key, { ...atom, count: total });
  }
  let factor = 1;
  for (;;) {
    for (const atom of group(0).values()) {
      const count = atom.count * factor;
      totalAtoms += count;
      if (totalAtoms > maxAtoms) throw new Error('分子式总原子数超出范围');
      add(all, atom, count);
    }
    if (cursor === tokens.length) break;
    if (!['.', '·'].includes(tokens[cursor++]!)) throw new Error('分子式存在多余括号或无效原子计数');
    factor = number();
  }
  return [...all.values()];
}

export function formulaProperties(formula: string) {
  const atoms = parseFormula(formula);
  const masses = atoms.map(atom => {
    const explicit = atom.isotope === null ? null : isotopeMasses[atom.element]![atom.isotope]!;
    const average = explicit ?? atomicWeights[atom.element] ?? null;
    const exact = explicit ?? mainIsotopes[atom.element] ?? null;
    return { ...atom, label: atomKey(atom), average, exact };
  });
  const average = masses.some(item => item.average === null) ? null : masses.reduce((sum, item) => sum + item.average! * item.count, 0);
  const exact = masses.some(item => item.exact === null) ? null : masses.reduce((sum, item) => sum + item.exact! * item.count, 0);
  return { average, exact, atoms: masses.map(item => ({
    ...item, percent: average === null ? null : item.average! * item.count / average * 100,
  })) };
}

export function formulaDifference(before: string, after: string) {
  const left = formulaProperties(before), right = formulaProperties(after);
  const counts = new Map(left.atoms.map(atom => [atom.label, -atom.count]));
  for (const atom of right.atoms) counts.set(atom.label, (counts.get(atom.label) ?? 0) + atom.count);
  return { exact: left.exact === null || right.exact === null ? null : right.exact - left.exact,
    atoms: [...counts].filter(([, delta]) => delta !== 0) };
}
