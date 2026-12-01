# 构建 Windows x64 单文件发行版

最终用户只需在 Windows 10 或更新版本上双击 EXE。以下环境仅用于构建。

## 工具链与命令

- 使用 Node.js 24.15.0、项目锁定的 npm 依赖与官方 Go 1.27.4。Go Windows x64 便携包为 [go1.27.4.windows-amd64.zip](https://go.dev/dl/go1.27.4.windows-amd64.zip)，官方 SHA-256 为 `178ab98950ac69ab25069307dc6ade79f3816e414cce95b4da166a115cde1e7e`。
- 从同一源码提交构建，检出时保持文件原始换行符，例如使用 `git -c core.autocrlf=false clone <仓库地址>`。构建时保持 `127.0.0.1:4173` 空闲，以便运行启动器测试。

```powershell
npm ci
npm run build
node tools/build-windows.mjs LabStoich-1.6.0-windows-x64.exe --test
```

离线 ZIP 可在同一干净源码快照中用 Python 3.11.9 重建。先完成生产构建，再运行 `python tools/pack-offline.py . LabStoich-1.6.0-offline.zip`。脚本按已批准的生产资源哈希打包，固定 ZIP 项的顺序与时间。最终使用者只需 Node.js 24.x 解包运行。

若便携 Go 未添加到 PATH，可在输出路径之后传入 Go 可执行文件的路径。`--test` 会在 Windows 上运行启动器测试，然后生成 EXE。生产文件要通过 `approved-dist.json` 的 SHA-256 核对。构建器只复制清单内的文件与许可声明，并在独立临时目录使用 Go 标准库和 `embed` 构建。Go 依赖解析禁用网络，且不使用 cgo、工作区配置或 Git 元数据。相同工具链和输入可重现 EXE 的 SHA-256。

## 运行与退出

双击 EXE 后，控制台显示固定的本机地址并请求 Windows 打开默认浏览器。使用原来的浏览器配置和 `http://127.0.0.1:4173/` 可继续访问该 Origin 下的数据。浏览器关联不可用时，可手动打开控制台显示的 URL。

重复启动相同构建会打开已有工作台，新的启动进程随即退出。其他程序占用端口时，启动器会报错退出。使用已有 ZIP 服务时，可先在原终端停止它，再启动 EXE。退出 EXE 运行的服务可按 Ctrl+C 或关闭其控制台。关闭浏览器标签页后，服务仍在运行。

在终端加 `--no-browser` 可只启动本机服务。EXE 所需许可见 [本机许可索引](http://127.0.0.1:4173/licenses/)。源码与发行资产的版本、SHA-256 可与同版 Release 对照。
