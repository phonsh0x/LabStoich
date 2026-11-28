# 化合物库贡献指南

本指南供 Codex、DeepSeek Harness 和其他贡献者使用。内置数据随应用离线分发，本地自定义库另存于浏览器中。公开数据仅从独立的合格来源编制。

## 文件与字段

| 位置 | 内容 |
| --- | --- |
| `data/manifest.json` | `schemaVersion` 与 `compatibleUpdateSchema` 描述格式，`catalogVersion` 与 `regulationVersion` 分别更新 |
| `data/compounds/*.json` | 每个化合物只在一个模块中定义，`categories` 可有多个值，`uses` 可为空数组 |
| `data/regulations/*.json` | 按稳定 `compoundId` 保存中国大陆适用的行政分类与 GHS 项 |
| `data/NOTICES.md` | 数据署名、许可证和归档链接 |
| `local-data/compound-cache/` | Git 忽略的原始响应与待审候选 |

必填字段包括稳定 `id`、中文 `nameZh`、英文 `nameEn`、正的平均摩尔质量 `mw`（g/mol）、至少一个分类、形态 `form` 和字段级 `sources`。可选字段包含 `aliases`、`abbreviation`、`cas`、`formula`、`smiles`、`inchiKey`、`pubChemCid`、`physicalState`、`density`。未知单值用 `null`，未知列表用空数组。命名参考的完整示例是 [三乙胺条目](../data/compounds/acids-bases.json)（`pubchem:8471`），其中 `mw` 来自 PubChem 计算字段，CAS 由官方目录条目独立核对。它的行政分类在 [法规文件](../data/regulations/china.json) 中独立维护。

`form` 区分纯形态和商品溶液，并记录盐型、水合物、溶剂化物及立体身份。溶液必须记浓度和单位，录入投料参数时核对实际试剂配方。密度必须具备 g/mL、温度、适用形态或浓度及独立来源。平均摩尔质量使用自然同位素丰度口径，分子式计算仅筛查录入冲突。分子式校验复用统一解析器，支持括号、点分隔组分及明确的同位素标签。参考值和语法见 [元素质量参考数据](ATOMIC_MASS_DATA.md)。纯度由实验者核对后自行录入。

## 来源与身份复核

1. 由可信记录确认名称、结构、链、盐型、水合物、立体化学和商品溶液浓度。名称、别名、CAS 格式或近似质量只能帮助定位记录。EDC 游离碱与 EDC·HCl、L/D 丙氨酸均使用独立 ID。遇到 CID、InChIKey 或 CAS 重复时先核对身份，保留一个记录或把真实冲突留作待核实。
2. 每份 `sources` 写明 `fields`、`provider`、`record`、`url`、`licence`、`verifiedOn`。日期使用实际核验日。ChEBI 使用三颗星的主记录和对应默认结构，保留 CC BY 4.0 署名。PubChem 可补充由 NIH 生成的描述字段，两库交叉引用须核对完整 InChIKey。CAS 仅采用明确匹配身份的参考来源。出现盐型、立体身份和 CAS 归属冲突时留空争议字段。原始响应、商业数据表及真实库存留在 Git 之外。许可边界见 [数据声明](../data/NOTICES.md)。
3. 法规项单列分类、发布机构或目录名、版本/公告、地区、核验日期、适用条件和公告与条目证据链接。GHS 项还需具体 `classification`。以 [目录公告](https://www.mem.gov.cn/gk/gwgg/xgxywj/wxhxp_228/201503/t20150309_232632.shtml)、[2022 年调整](https://www.mem.gov.cn/gk/zfxxgkpt/fdzdgknr/202211/t20221107_426077.shtml)、[2026 年增补](https://www.mem.gov.cn/gk/zfxxgkpt/fdzdgknr/202604/t20260429_602103.shtml) 及相应主管部门的现行官方条目为准。浓度、形态或混合物条件须与数据身份一致。界面标签仅辅助识别。
4. 按独立分支提交已审核模块、相应版本及进度变更。多份贡献出现冲突时先核对来源和身份再集成。保持原稳定 ID，若身份本身判错，写明受影响条目并制定迁移或退役方案。

## 校验和构建

```powershell
python tools/fetch-compound-candidates.py 702 8471 --normalized-out local-data/compound-cache/review-702-8471.json
python tools/review-chebi-candidates.py local-data/compound-cache/selection.txt local-data/compound-cache/chebi-review-next.json
npm run catalog:check
npm run catalog:check -- --bench --index-out local-data/compound-index.json
npm run build
```

每行独立运行。采集脚本按 CID 去重，分批限速，保存每项原始字段，重跑复用成功项。候选文件经过字段变换后供逐项复核，脚本不会写入 `data/`。索引导出文件可用于比较构建结果，Vite 构建直接加载经同一校验器检查的数据。合成规模测试只存在于校验脚本的内存中。

ChEBI 的 [批量下载目录](https://ftp.ebi.ac.uk/pub/databases/chebi/flat_files/) 提供 `compounds`、`names`、`structures`、`chemical_data`、`database_accession` 和 `source` 表。使用同一批次，将各表保存为 `chebi-<表名>.tsv.gz`。候选清单以 `@solvents` 这样的分类行开头，数据行用 `英文名称|中文名称|可选别名`。脚本输出精确名称候选、结构关联的平均质量、各 CAS 候选及原库的完整 InChIKey 对照。选定身份后再编辑正式模块。

密度优先核对纯物质液相、明确温度和压力。可使用已声明许可的公开数据或技术出版物。ThermoML 参考保留原研究记录号；饱和液相数据注明饱和条件。重复测量有无法解释的差异时保留待核实，不混用不同压力、温度、实际浓度或配方。

## 当前收录进度

版本 `2026.11.28.2`，总计 423 个独立身份，距 1,000 个差 577 个。CAS 379/423，双语名称、分子式、平均摩尔质量、SMILES 与 InChIKey 423/423。22 个已核实液相身份中，21 个有温度及条件明确的参考密度；33 个溶剂分类条目中 12 个有密度。144 个身份有 165 条法规与主要燃爆分类记录。其余覆盖率、适用范围及冲突见 [本轮任务记录](tasks/COMPOUND-DATA-001.md)。

下一批优先复核常用溶剂的物态及密度，然后增加保护试剂、氧化还原试剂、催化剂、配体和偶联试剂。按来源许可整理独立分类模块，使用 `npm run catalog:check -- --bench` 核对全库稳定 ID 和字段来源，再更新数据版本及进度。
