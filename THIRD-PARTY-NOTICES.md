# 第三方许可证声明

随附的第三方组件及字体各自适用下列许可证。LabStoich 项目许可证见 [LICENSE](LICENSE)。

| 组件 | 版本 | 许可证 | 随附文件 |
| --- | --- | --- | --- |
| Papa Parse | 5.7.1 | MIT | [许可证](third-party-licenses/papaparse.txt) |
| saxes | 6.0.0 | ISC | [许可证](third-party-licenses/saxes.txt) |
| xmlchars（saxes 依赖） | 2.2.0 | MIT | [许可证](third-party-licenses/xmlchars.txt) |
| OpenChemLib JS | 9.26.0 | BSD 3-Clause | [许可证](third-party-licenses/openchemlib-js.txt) |
| OpenChemLib 核心 | 随 OpenChemLib JS 分发 | BSD 3-Clause | [许可证](third-party-licenses/openchemlib-core.txt) |
| SheetJS Community Edition | 0.20.3 | Apache-2.0 | [许可证](third-party-licenses/xlsx.txt) |
| Inter Latin WOFF2 | 4.001 | SIL Open Font License 1.1 | `LICENSE-Inter.txt` |
| Go Windows 启动器所用运行时及标准库 | 1.27.4 | BSD 3-Clause 与随附声明 | Windows 版 [许可证索引](http://127.0.0.1:4173/licenses/) |

Inter 使用 Google Fonts 的原始 Latin WOFF2 分发文件。字体声明在源码仓库的 `public/fonts/LICENSE-Inter.txt` 和离线包的 `dist/fonts/LICENSE-Inter.txt`。其余开发工具的许可证标识可在锁文件及对应 npm 包中查看。离线包仅分发构建后的应用和本机启动器。

OpenChemLib 的可选 JSON 资源随同锁定的 npm 版本构建，包含库的 MMFF94 参数及 COD 统计等上游资源。随附 JavaScript 外层和核心许可分别适用。 [OpenChemLib JS](https://github.com/cheminfo/openchemlib-js/blob/v9.26.0/LICENSE) · [OpenChemLib 核心](https://github.com/Actelion/openchemlib/blob/master/LICENSE)

## 内置化合物数据

数据字段涉及 ChEBI CC BY 4.0、PubChem 美国政府生成字段、EPA DSSTox 开放数据及物性参考来源。相应署名、许可证和转换说明随包分发。 [数据许可与署名](data/NOTICES.md) · [OpenFF MIT](data/OpenFF-LICENSE.txt)

## 元素质量参考数据

**© CIAAW 2024**。平均摩尔质量使用 IUPAC CIAAW 的 *Abridged Standard Atomic Weights 2024* 数值。精确同位素质量取自 NIST，质子及电子数据采用 CODATA 2022。离线 ZIP 随附来源文档，Windows EXE 从本机许可索引提供同一文件。 [元素质量来源](docs/ATOMIC_MASS_DATA.md) · [CIAAW 原表](https://www.ciaaw.org/abridged-atomic-weights.htm)
