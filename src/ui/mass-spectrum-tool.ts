import { quantity } from '../calculator/quantities';
import { formulaDifference, formulaProperties } from '../chemistry/formula';
import { customIon, ionPresets, massDeviation, neutralMass, permanentIonMz, theoreticalMz, type IonDefinition } from '../chemistry/mass-spectrum';
import { appendFields, button, formDialog, node, value, type Field } from './project-dialog';
import { displayNumber as show, numeric, optionalNumber, pick, requiredNumber, searchableCompounds, setControl, toolDialog, type CompoundLoader } from './tool-dialog';

type Preset = keyof typeof ionPresets;
const presets = Object.keys(ionPresets) as Preset[];
const custom = (prefix = ''): Field[] => [
  numeric(prefix + 'charge', '自定义有符号电荷', 1), numeric(prefix + 'molecules', '自定义中性分子数量', 1),
  { key: prefix + 'add', label: '自定义加入组分分子式' }, { key: prefix + 'remove', label: '自定义移去组分分子式' },
];
const ionChoices: [string, string][] = [...presets.map((p): [string, string] => [p, p]), ['custom', '自定义加合物']];
function readIon(form: FormData, id: string, prefix = ''): IonDefinition {
  return id === 'custom' ? customIon(requiredNumber(form, prefix + 'molecules', '分子数量'),
    requiredNumber(form, prefix + 'charge', '电荷'), value(form, prefix + 'add'), value(form, prefix + 'remove')) : ionPresets[id as Preset];
}

interface MassActions {
  load: CompoundLoader;
  rows: () => { label: string; formula?: string; compoundId?: string | undefined }[];
  averageTargets: () => { choices: [string, string][]; defaultTarget: string };
  applyAverage: (average: number, formula: string, target: string) => Promise<string>;
  applyNotes: (text: string) => Promise<void>;
}
export function openMassSpectrum(actions: MassActions, exit: () => void) {
  const dialog = toolDialog('分子式与质谱', exit);
  let sourceFormula = '', sourceExact: number | undefined;
  const formulaInput = (): Field => ({ key: 'formula', label: '分子式', value: sourceFormula });
  const exactInput = () => numeric('exact', '已知中性单同位素质量（Da）', sourceExact ?? '');
  const catalogError = (e: unknown) => { dialog.error.textContent = e instanceof Error ? e.message : String(e); };
  const chosenIons = (form: FormData) => {
    const values = form.getAll('ions').map(String);
    if (!values.length) throw new Error('请至少选择一个离子形式');
    return values.map(label => [label, readIon(form, label)] as const);
  };
  const ionSelection = () => {
    const options = node('details'), summary = node('summary', '显示离子形式（默认 [M+H]+、[M-H]-）');
    const group = node('fieldset'); group.className = 'chem-ion-options';
    group.setAttribute('aria-label', '显示离子形式');
    options.append(summary, group);
    const advanced = node('fieldset');
    advanced.append(node('legend', '自定义离子组成和电荷'));
    appendFields(advanced, custom());
    advanced.hidden = true;
    options.append(advanced);
    options.addEventListener('change', () => {
      const chosen = [...group.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value);
      summary.textContent = '显示离子形式（已选 ' + chosen.length + ' 项）';
      advanced.hidden = !chosen.includes('custom');
    });
    for (const [id, name] of ionChoices) {
      const label = node('label'), input = node('input');
      input.type = 'checkbox'; input.name = 'ions'; input.value = id; input.checked = ['[M+H]+', '[M-H]-'].includes(id);
      label.append(input, document.createTextNode(name)); group.append(label);
    }
    dialog.inputs.append(options);
  };
  const neutral = (form: FormData) => {
    const name = value(form, 'formula').trim();
    return name ? { name, parsed: formulaProperties(name), known: undefined }
      : { name: '', parsed: null, known: optionalNumber(form, 'exact', '中性单同位素质量') };
  };
  const useFormula = () => {
    dialog.render([formulaInput(), exactInput(), numeric('observed', '实测 m/z（可选）'), numeric('ppmThreshold', '参考误差阈值（ppm，可选）')], form => {
      const { name, parsed, known } = neutral(form);
      const exact = parsed?.exact ?? known;
      const lines = parsed ? [
        '平均摩尔质量 ' + show(parsed.average, 'g/mol'), '单同位素精确质量 ' + show(parsed.exact, 'Da'),
        ...(parsed.average === null ? ['含有无标准原子量的未标记元素。'] : []),
        ...(parsed.exact === null ? ['部分未标记元素缺少代表同位素数据。'] : []),
        ...parsed.atoms.map(atom => `${atom.label} × ${atom.count} · ${show(atom.percent, '%')}`),
      ] : ['中性单同位素质量 ' + show(exact, 'Da')];
      const result: string[] = [];
      if (!parsed || exact != null) {
        const mass = quantity(exact, '中性单同位素质量');
        const observed = optionalNumber(form, 'observed', '实测 m/z');
        const threshold = optionalNumber(form, 'ppmThreshold', '参考阈值');
        for (const [label, ion] of chosenIons(form)) {
          const theory = theoreticalMz(mass, ion);
          let text = `${label}　离子质量 ${show(theory.ionDa, 'Da')}　理论 m/z ${show(theory.mz)}`;
          if (observed !== undefined) {
            const d = massDeviation(theory.mz, observed, threshold);
            text += `　实测 ${show(observed)}　Δm ${show(d.delta)}　|Δm| ${show(d.absolute)}　${show(d.ppm, 'ppm')}`;
            if (d.within !== null) text += d.within ? ' · 阈值以内' : ' · 超出阈值';
          }
          result.push(text);
        }
      }
      const buttons: HTMLElement[] = [];
      if (parsed?.average != null) {
        const { choices, defaultTarget } = actions.averageTargets();
        const targetSelect = node('select');
        targetSelect.name = 'applyTarget';
        targetSelect.className = 'select select--small';
        targetSelect.setAttribute('aria-label', '摩尔质量填入目标');
        for (const [id, text] of choices) targetSelect.add(new Option(text, id));
        targetSelect.value = defaultTarget;
        targetSelect.addEventListener('input', event => event.stopPropagation());
        targetSelect.addEventListener('change', event => event.stopPropagation());
        const applyBtn = button('填入平均摩尔质量', () => {
          applyBtn.disabled = true;
          void actions.applyAverage(parsed.average!, name, targetSelect.value)
            .then(msg => { dialog.error.textContent = msg; })
            .catch(catalogError)
            .finally(() => { applyBtn.disabled = false; });
        });
        applyBtn.className = 'btn btn--small btn--primary';
        buttons.push(targetSelect, applyBtn);
      }
      if (result.length) {
        const noteBtn = button('关联质谱结果到实验备注', () => {
          noteBtn.disabled = true;
          void actions.applyNotes(result.join('\n'))
            .then(() => { dialog.error.textContent = '已追加质谱结果到当前实验备注'; })
            .catch(catalogError)
            .finally(() => { noteBtn.disabled = false; });
        });
        buttons.push(noteBtn);
      }
      return { text: [...lines, ...result].join('\n'), actions: buttons };
    }, '分子式支持水合物、盐型与 [13C] 等同位素。填写分子式时使用其精确质量。加合表示以中性分子为基准。');
    ionSelection();
    const sources = node('div'); sources.className = 'project-toolbar';
    sources.append(button('从化合物库选取', () => {
      if (dialog.inputs.querySelector('datalist')) return;
      void searchableCompounds(dialog.inputs, actions.load, c => {
        sourceFormula = c.molecularFormula ?? ''; sourceExact = c.monoisotopicMass?.value ?? undefined;
        setControl(dialog.form, 'formula', sourceFormula); setControl(dialog.form, 'exact', sourceExact); dialog.clear();
      }).catch(catalogError);
    }), button('从当前反应选取', async () => {
      try {
        const rows = actions.rows();
        if (!rows.length) throw new Error('当前反应没有可选投料');
        const form = await formDialog('选择当前反应试剂', [pick('row', '试剂', rows.map((r, i) => [String(i), r.label]))]);
        if (!form) return;
        const row = rows[Number(value(form, 'row'))]!;
        const compound = row.compoundId ? (await actions.load()).find(c => c.compoundId === row.compoundId) : undefined;
        const formula = row.formula ?? compound?.molecularFormula;
        if (!formula && compound?.monoisotopicMass?.value == null) throw new Error('该试剂缺少现有分子式或精确质量，请手动输入');
        sourceFormula = formula ?? ''; sourceExact = compound?.monoisotopicMass?.value ?? undefined;
        setControl(dialog.form, 'formula', sourceFormula); setControl(dialog.form, 'exact', sourceExact); dialog.clear();
      } catch (e) { catalogError(e); }
    }));
    dialog.inputs.prepend(sources);
  };
  const reverse = () => {
    dialog.render([numeric('observed', '实测 m/z')], form => ({
      text: chosenIons(form).map(([label, ion]) => `${label}　中性质量 ${show(neutralMass(requiredNumber(form, 'observed', '实测 m/z'), ion), 'Da')}`).join('\n'),
    }), '每个离子假设单独反推。以中性质量比较结果，化合物身份仍需独立证据。');
    ionSelection();
  };
  const compare = () => {
    dialog.render([
      pick('mode', '比较口径', [['formula', '两个分子式'], ['neutral', '两个中性精确质量（Da）'], ['mz', '两个明确离子定义的 m/z']]),
      { key: 'left', label: '起始值' }, { key: 'right', label: '比较值' },
      pick('leftIon', '起始 m/z 离子', ionChoices, '[M+H]+'),
      pick('rightIon', '比较 m/z 离子', ionChoices, '[M+Na]+'),
    ], form => {
      if (value(form, 'mode') === 'formula') {
        const diff = formulaDifference(value(form, 'left'), value(form, 'right'));
        return { text: ['中性精确质量差 ' + show(diff.exact, 'Da'), ...diff.atoms.map(([key, count]) => `${key} ${count > 0 ? '+' : ''}${count}`)].join('\n') };
      }
      const before = requiredNumber(form, 'left', '起始值'), after = requiredNumber(form, 'right', '比较值');
      const observed = value(form, 'mode') === 'mz';
      const left = observed ? neutralMass(before, readIon(form, value(form, 'leftIon'), 'left:')) : quantity(before, '起始中性质量');
      const right = observed ? neutralMass(after, readIon(form, value(form, 'rightIon'), 'right:')) : quantity(after, '比较中性质量');
      return { text: `起始中性质量 ${show(left, 'Da')}\n比较中性质量 ${show(right, 'Da')}\n中性质量差（比较 − 起始） ${show(right - left, 'Da')}` };
    }, '离子先按各自加合形式还原为中性分子。');
    for (const [side, label] of [['left', '起始'], ['right', '比较']]) {
      const group = node('fieldset');
      group.append(node('legend', label + '自定义离子'));
      appendFields(group, custom(side + ':'));
      dialog.inputs.append(group);
      const mode = dialog.form.elements.namedItem('mode') as HTMLSelectElement;
      const ion = dialog.form.elements.namedItem(side + 'Ion') as HTMLSelectElement;
      const refresh = () => {
        const mz = mode.value === 'mz';
        ion.closest('label')!.hidden = !mz;
        group.hidden = !mz || ion.value !== 'custom';
      };
      mode.addEventListener('change', refresh);
      ion.addEventListener('change', refresh);
      refresh();
    }
  };
  const permanent = () => dialog.render([numeric('ionDa', '已含离子电荷修正的质量（Da）'), numeric('charge', '有符号电荷')], form => ({
    text: '理论 m/z ' + show(permanentIonMz(requiredNumber(form, 'ionDa', '离子质量'), requiredNumber(form, 'charge', '离子电荷'))),
  }), '永久带电物种使用已确认的离子质量除以电荷绝对值。');
  const tabs = [
    ['分子式与理论 m/z', useFormula],
    ['实测反推', reverse],
    ['质量差', compare],
    ['永久离子', permanent],
  ] as const;
  const tabButtons = tabs.map(([label, fn]) => {
    const btn = button(label, () => {
      for (const b of tabButtons) b.setAttribute('aria-pressed', String(b === btn));
      fn();
    });
    btn.className = 'ls-tool-tab';
    btn.setAttribute('aria-pressed', 'false');
    return btn;
  });
  dialog.buttons.append(...tabButtons);
  tabButtons[0]!.setAttribute('aria-pressed', 'true');
  useFormula(); dialog.open();
}
