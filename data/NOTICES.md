# 化合物数据来源与再分发

- EMBL-EBI 的 Chemical Entities of Biological Interest（ChEBI），2026-11 批次，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。本库选取并规范化了标识、分子式、平均质量、结构、参考名称及核实后的 CAS 交叉引用。各条目列出原始 ChEBI 编号。请在再分发时保留本说明及条目来源。 [ChEBI 许可与引用](https://www.ebi.ac.uk/chebi/about#licensing)
- NIH／NLM PubChem 提供美国政府生成的结构描述字段。按照 NCBI 政策保留名称及 CID 链接。本库使用 PUG REST 的 `MolecularWeight`，第三方提交的供应商描述和数据表不随库分发。 [NCBI 数据政策](https://www.ncbi.nlm.nih.gov/home/about/policies/) · [PUG REST](https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest)
- 本库通过 PubChem PUG View 核对政府数据库的身份级 CAS 引用，采用 EPA DSSTox、FDA GSRS、NLM ChemIDplus 可确认的标识事实。保留上游出处及关联 CID。受 NC 或其他再分发限制的注释及供应商内容未纳入。 [EPA DSSTox 来源](https://pubchem.ncbi.nlm.nih.gov/source/EPA%20DSSTox) · [FDA 内容使用政策](https://www.fda.gov/about-fda/about-website/website-policies#linking) · [NLM 资源政策](https://www.ncbi.nlm.nih.gov/home/about/policies/)
- 本库使用 PubChem 公开同义词快照及 2018-09 EPA DSSTox 公开归档定位候选。收录的 PubChem 值为计算描述符，不分发同义词快照。EPA 公开归档提供独立结构、名称和 CAS 事实，EPA 授权商业及非商业使用。对 EPA 结构派生的分子式和质量逐条标记项目的计算依据。重新规范化的结构保留原稳定身份，按条目给出对应 PubChem 计算结构来源。 [EPA 数据及开放使用说明](https://www.epa.gov/comptox-tools/downloadable-computational-toxicology-data) · [EPA 归档版本](https://catalog.data.gov/dataset/distributed-structure-searchable-toxicity-dsstox-database-network)
- 参考密度取自 NIST ThermoML 开放归档经 Open Forcefield Group 筛选的纯物质液相测量点，以及 NBS／NIST 和 USCG CHRIS 技术出版物的事实值。本库按对应身份、温度、压力筛选单一测量点，并转换为 g/mL。ThermoML 记录号随条目保留。筛选表的 MIT 声明见 [OpenFF-LICENSE.txt](OpenFF-LICENSE.txt)。 [NIST 归档许可元数据](https://catalog.data.gov/dataset/thermoml-data-archive) · [NIST 许可](https://www.nist.gov/open/license) · [Open Forcefield 固定版本](https://github.com/openforcefield/open-forcefield-data/tree/8622f00860c507102a4c8ac9088d9e73bc76857e)
- 中国大陆法规仅摘录官方目录和公告中的事实标识、条目号、适用条件和分类。目录版本与来源链接保留在相应记录中。 [危险化学品目录](https://www.mem.gov.cn/gk/gwgg/xgxywj/wxhxp_228/201503/t20150309_232632.shtml) · [2026 年第 3 号增补](https://www.mem.gov.cn/gk/zfxxgkpt/fdzdgknr/202604/t20260429_602103.shtml)

发布包含内置库的离线包时保留本文件、随附许可和逐字段来源。
