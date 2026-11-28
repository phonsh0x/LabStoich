# LabStoich

完全离线的试剂库存与投料工作台。内置 423 种化合物，搜索并确认身份后即可填充投料参数，也能查看本地库存中每瓶试剂的位置。

**[下载 LabStoich v1.2.0 · Windows x64 免安装版](https://github.com/phonsh0x/LabStoich/releases/download/v1.2.0/LabStoich-1.2.0-windows-x64.exe)**

[离线 ZIP](https://github.com/phonsh0x/LabStoich/releases/download/v1.2.0/LabStoich-1.2.0-offline.zip) · [SHA-256 校验](https://github.com/phonsh0x/LabStoich/releases/download/v1.2.0/SHA256SUMS.txt) · [发行说明](https://github.com/phonsh0x/LabStoich/releases/tag/v1.2.0)

## 化合物库

- 输入中英文名称、简称、CAS、分子式或分子量即可搜索。比如输入 `TEA` 可查看歧义候选，数字检索可调整质量容差。
- 确认化合物后一键填充投料参数。需要覆盖手填身份字段时会列出变化。手填当量、纯度和实际投料继续保留。
- 在本机建立自定义库，支持 JSON 导入导出。可将同一种化合物关联到多瓶库存，也可从关联瓶填充投料表。
- 中国大陆的危险性标签用于识别辅助。参考密度和法规信息附有来源和适用条件。缺少证据的物性留空，未覆盖的法规分类显示为待核实。 [数据来源与许可](data/NOTICES.md)

![LabStoich 工作台，库存与投料表均使用合成示例。](docs/images/workbench-v1.1.png)

## 库存管理

- **把 Excel/CSV 写入本地库存。** 多工作表可独立映射字段，核对库位和疑似重复后提交。
- **同一种试剂，按瓶管理。** 新增或编辑瓶号、批号、位置和纯度。移出在库清单时可归档单瓶，日后可以恢复，导入来源与回执仍保留。
- **让投料表和库存联动。** 从投料表批量查本次反应的库存位置，也能从库存检索把试剂加入投料表。调整基准用量后，工作台会重算称量质量或量取体积。
- **导出清单，完整备份与恢复。** 在库清单可导出 CSV。完整 JSON 备份可恢复工作台和全部库存，同时保留归档、导入来源及回执。

## 开始使用

1. 下载 Windows x64 EXE 并核对 SHA-256，双击即可启动。EXE 尚未数字签名。通用 ZIP 需解包并用 Node.js 24.x 运行 `node serve-offline.mjs`。
2. 浏览器打开 [本机工作台](http://127.0.0.1:4173/)。同时使用同一浏览器配置和固定地址，才能访问同一份本地草稿与库存。
3. 从 v1.0 或 v1.1 升级时先导出完整备份，关闭旧服务。新版使用同一浏览器配置和 `http://127.0.0.1:4173/` 即可继续访问原数据，也能恢复旧版备份。

## 数据与使用边界

- 正式离线构建在固定本机地址开放写入。导入、库存维护和完整恢复需要持有编辑锁；其他标签页可查询库存，关闭原编辑页后重新打开才能写入。
- 归档瓶不参与在库搜索和 CSV。CSV 用于表格交换；完整 JSON 备份保留来源和历史。含归档记录的备份请在 v1.1.0 或兼容版本恢复。
- 含化合物关联的反应备份以及含化合物扩展字段的完整备份需要使用 v1.2.0 或兼容版本恢复。
- PDF 或其他暂未列出的表格格式不在导入范围。核对试剂身份、单位和警告后使用计算结果，HPLC 面积百分比不能直接作为质量纯度。
- 计算、解析及持久化均在本机完成。草稿和库存使用 IndexedDB，布局与辅助信息使用本地浏览器存储。导出的备份可能包含自己的数据，请妥善保存。

## Roadmap（后续开发计划）

- [ ] 现代化、简约的 UI/UX 及工作台布局优化
- [ ] 多主题皮肤与浅色、深色模式。Classic（当前风格）、Precision、Studio、Minimal、Focus、Glass
- [x] 内置化合物库及智能搜索
- [ ] 持续扩充至 1,000 种以上经核实的独立化合物，补齐 CAS、物性、法规与 GHS 证据
- [ ] 反应历史与模板
- [ ] 溶液配制、浓度换算、收率计算、反应放大及温度密度修正
- [ ] 独立桌面窗口、跨平台支持及性能优化

化合物库将持续扩充。欢迎投稿经过核实、许可允许再分发的化学数据，也欢迎反馈问题。提交使用合成示例。 [GitHub Issues](https://github.com/phonsh0x/LabStoich/issues) · [数据贡献指南](docs/COMPOUND_DATA_GUIDE.md)

## 从源码运行

使用 Node.js 24.x 执行 `npm ci`。`npm run dev` 用于开发，`npm run build` 生成生产资源。需要写入时请使用正式离线构建和固定地址。Windows 版本使用 Go 标准库内嵌生产资源，详见 [构建说明](tools/windows-launcher/BUILD.md)。

[更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE) · [第三方许可证](THIRD-PARTY-NOTICES.md) · [优化事项](BACKLOG.md)
