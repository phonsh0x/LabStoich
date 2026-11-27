# LabStoich

面向科研人员的离线试剂投料工作台。填好基准用量和当量，就能算出每种试剂该称多少、量取多少。

**[下载 LabStoich v1.0.0 · Windows x64 免安装版](https://github.com/phonsh0x/LabStoich/releases/download/v1.0.0/LabStoich-1.0.0-windows-x64.exe)**

[离线 ZIP](https://github.com/phonsh0x/LabStoich/releases/download/v1.0.0/LabStoich-1.0.0-offline.zip) · [SHA-256 校验](https://github.com/phonsh0x/LabStoich/releases/download/v1.0.0/SHA256SUMS.txt) · [查看发行说明](https://github.com/phonsh0x/LabStoich/releases/tag/v1.0.0)

![LabStoich 工作台实际截图。合成示例展示试剂称量和液体量取结果、已保存状态及库存检索侧栏。](docs/images/workbench.png)

## 核心特色

- **改一次基准用量，整张表立即重算。** 根据当量和分子量计算投料，使用质量纯度修正用量，并用适用的密度换算液体体积。
- **按自己的习惯排表。** 切换布局预设，调整列顺序、宽度和可见字段。
- **在投料表旁找试剂。** 按名称、CAS、瓶号或位置查询已有库存，也可一次查询当前反应的试剂。
- **做到一半也能接着做。** 草稿自动保存，计算、表格预览和存储均在本机完成，断网也能使用。

## 开始使用

1. 下载 Windows x64 EXE，核对 SHA-256 后双击。启动器会打开默认浏览器，无需安装 Node.js、Go 或 npm。**EXE 尚未数字签名，Windows 可能提示来源未知。**
2. 如果浏览器没有打开，访问 [本机工作台](http://127.0.0.1:4173/)。在控制台按 Ctrl+C 或关闭窗口即可停止服务。
3. 使用通用 ZIP 时，先解压，再用 Node.js 24.x 在解压目录运行 `node serve-offline.mjs`。两种方式都使用同一地址，切换前先停止原服务。

可用 PowerShell 的 `Get-FileHash -Algorithm SHA256 <文件名>` 检查下载文件，把结果与校验文件对照。

## 功能与限制

| 功能 | v1.0.0 支持范围 |
| --- | --- |
| 投料计算 | 基于质量或体积、当量、分子量及适用的纯度和密度计算。缺少质量纯度时会标记估算。HPLC 面积百分比不能直接用作质量纯度。 |
| 库存表与位置 | 支持 XLSX 多工作表、CSV 的解析、字段映射和预览。位置查询使用当前浏览器已保存的库存。 |
| 反应备份 v1 | 支持草稿和布局的导出与恢复。 |
| 完整备份 v2 | 支持导出和预览，涵盖库存、来源和导入回执。 |

**生产库存导入提交和完整库存恢复写入暂未开放。** 预览库存表或完整备份不会写入或替换库存。

草稿和库存保存在浏览器 IndexedDB，布局和恢复辅助信息使用本地浏览器存储。请继续使用同一个浏览器配置和 `http://127.0.0.1:4173/`，以访问同一份本地数据。导出的备份可能含有你的反应和库存记录，请妥善保管。

## Roadmap（后续开发计划）

以下是未来方向，范围和顺序将根据使用反馈调整。

- [ ] 现代化、简约的 UI/UX
- [ ] 深浅主题及工作台布局优化
- [ ] 正式库存导入与完整备份恢复
- [ ] 常用化合物数据库及智能搜索
- [ ] 反应历史和反应模板
- [ ] 溶液配制、浓度换算、收率计算
- [ ] 反应放大及温度密度修正
- [ ] 独立桌面窗口与跨平台支持
- [ ] 性能与使用体验优化

欢迎通过 [GitHub Issues](https://github.com/phonsh0x/LabStoich/issues) 提交建议或报告问题。请在报告中使用合成示例。

## 技术说明

源码使用 TypeScript 和 Vite。使用 Node.js 24.x 执行 `npm ci` 安装依赖，再运行 `npm run dev` 进行开发，或用 `npm run build` 生成生产资源。发行包只监听本机环回地址。Windows EXE 使用 Go 标准库内嵌生产资源，详见 [Windows 构建说明](tools/windows-launcher/BUILD.md)。

[更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE) · [第三方许可证](THIRD-PARTY-NOTICES.md) · [优化事项](BACKLOG.md)
