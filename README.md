# 叙影 · 小说工作台

在 Windows 上双击 `start.cmd`，保持启动窗口运行，打开 [叙影工作台](http://127.0.0.1:8765/)。服务只监听本机。根目录的 `index.html` 是旧版浏览器存储原型，与工作台的 SQLite 小说库相互独立。

## 第一次运行

- 使用 Python 3.10 或更高版本，确保可以在命令行执行 `python`。脚本优先使用本机可用的虚拟环境，缺少环境时会创建 `.venv-local` 并安装 `requirements.txt` 中的依赖。
- 没有 `frontend/dist` 构建产物时，还需要安装 Node.js 和 npm。脚本会自动安装缺少的前端依赖并构建。首次下载依赖需要网络。
- 默认数据库为项目目录下的 `stories.sqlite3`。备份前先关闭服务，再复制数据库文件。可通过环境变量 `DDW_DATABASE` 指定其他数据库路径。

## 编辑与分析

- 导入 TXT 会新建一份待保存的稿件。支持 UTF-8、GB18030 和带字节序标记的 UTF-16。按 **Ctrl+S** 保存，按 **Ctrl+F** 查找正文。按 **Enter** 或 **Shift+Enter** 前后跳转。
- 编辑器统计不含空白的字符和非空段落。分析按原始文本计数，包含空白。JSON 中引用位置从 0 开始，结束位置不包含在引用内。
- 保存原文后可以进入「小说分析」。点击「开始分析」或「继续分析」会向已配置的文本模型发送相应内容并产生模型用量。点击「定位原文」会选中经核对的原句。
- 预实验可先在「AI 参考因果链」点击「一键 AI 标注」。这项独立功能会把全文发给已配置的文本模型，再用同一模型和完整原文复核候选，最多两次调用。请确保模型上下文能容纳全文和候选。系统检查引文位置、排除重复或重叠证据，保留复核意见并按小说版本固定首份成功结果。结果自动保存，可直接查看或导出 JSON，无需电子表格。不同方法共用同一版参考集；生成流程不会读取它。AI 复核可能漏判，不能作为人工金标准或观众理解测试。此功能不替代制作所需的常规小说分析。
- 中断后可用同一原文版本、接口地址和模型继续。成功的片段和分组摘要会保留。更改原文或标题并保存会生成新版本。原样保存不增加版本。
- 模型密钥由当前 Windows 账户加密。更换电脑或账户后若出现读取密钥失败，请在「模型配置」重新填写并保存密钥。

## 跨场景因果规划

保存原文、完成小说分析后，进入制作台并选择一集，或打开独立短片制作台。已有方案时点击右上角加号新建，勾选「跨场景因果规划 · 固定时长」。不勾选时沿用原制作方式。

1. 设置总镜数（2–240）和每镜秒数（4–12）。二者之积是分镜的计划总秒数。编剧和因果分析员分两次调用当前文本模型。编剧拆分候选动作并绑定分析编号，因果分析员只在已编号动作间建立跨场关系。首次规划会产生模型用量。
2. 展开前提、触发、结果下方的依据核查原文。编号可追溯到上游语义单元，不代表其内容已被人工核实。每条链占三个不同动作，跨至少两场。倒叙沿用编剧指定的场次和顺序。无可靠关系时，系统会提示并按动作权重分配。
3. 生成分镜前可勾选锁定项、调整预算，再点「应用分配」。此步骤只在本地计算。已选动作至少各占一镜，每场至少一镜，共享动作只占一次。最多枚举 12 条候选链的组合，先最大化完整链的权重和，再最大化不同动作的权重和。镜数多于动作数时，用余下镜头展开重点动作。若锁定条件无法满足，界面显示缺口并保留上版。
4. 确认分场剧本后生成分镜。分镜生成使用固定的镜号、时长与已分配的跨场承接信息。已有分镜后不能重排或单独改秒数。分场剧本页和保真审核页可按链回看画面文字，导出制作方案 JSON 保留候选动作、来源编号、分配历史和锁定项。

“排全”只表示各环节均分配到镜头。文字审核仍按场景逐项判断，不能将它视为观众对完整因果的理解率。最终成片时长和呈现效果需要另行检查。

## 视频字幕与拼接

- 视频片段生成后，点击「识别对白和时间」，校对每条字幕的文字和起止秒数，再点击「导出带字幕 MP4」。工作台会预览带底部字幕的版本，拼接也会使用该版本。
- 在「拼接导出」填写起始组和结束组，点击「选中指定组」。范围内各组都有成片后，就可以按镜号一次拼接。
- 字幕识别在本机通过 `faster-whisper` 运行。首次使用需要安装 `requirements.txt` 并下载模型。将 [faster-whisper-base 模型](https://huggingface.co/Systran/faster-whisper-base) 的 `config.json`、`model.bin`、`tokenizer.json` 和 `vocabulary.txt` 放到 `%LOCALAPPDATA%\DDWStudio\models\faster-whisper-base`。可用 `DDW_SUBTITLE_MODEL_DIR` 指定模型目录。字幕渲染和拼接使用 PATH 上的 FFmpeg 与 FFprobe，FFmpeg 需要支持 `ass` 滤镜。

## 成片一致性测量

- 在「基线实验」点击「测当前成片」，本地读取最新整集导出，按场景和自动检测的切点划分镜头，并用 ViCLIP 计算 CC、IC 和 GC。可下载包含切分时间、模型版本和配对数的 JSON。该结果是当前成片的单样本测量。
- 缺少评测依赖时，在工作台的 Python 环境安装 `requirements-eval.txt`。将 [OpenGVLab/ViCLIP-B-16-hf](https://huggingface.co/OpenGVLab/ViCLIP-B-16-hf) 的 `viclip_vision.py` 和 `model.safetensors` 放在 `%LOCALAPPDATA%\DDWStudio\models\viclip`，把下载时的提交 SHA 写在 `revision.txt`。可通过 `DDW_VICLIP_MODEL_DIR` 指定模型目录。
- [VBench-Long](https://github.com/Vchitect/VBench/tree/master/vbench2_beta_long) 是另一套评测。使用其官方工具评估主体一致性、背景一致性和运动平滑度等维度。

## 开发检查

在本目录用 PowerShell 运行以下命令。前端测试使用 Node.js 22.6 或更高版本的 TypeScript 支持。修改前端源码后重新构建，并刷新浏览器。

```powershell
npm.cmd --prefix frontend test
npm.cmd --prefix frontend run build
$python = if (Test-Path .venv-local\Scripts\python.exe) { '.venv-local\Scripts\python.exe' } else { '.venv\Scripts\python.exe' }
& $python test_storage.py
& $python test_models.py
& $python test_novel_analysis.py
& $python test_causal_plan.py
& $python test_causal_reference.py
```

以上 Python 测试脚本各自使用临时数据库和模拟模型响应，需分别执行。

## 《韩立误入西游世界》第一集《天上掉下个青衣人》

[完整成片](examples/episode-01/episode01.mp4) · [中文字幕](examples/episode-01/episode01.srt) · [分镜](examples/episode-01/分镜.txt) · [第一章原文](examples/episode-01/原文.txt)

下载 MP4 即可观看 3 分钟国漫样片。成片已内嵌中文字幕。examples/episode-01 下的 art、frames、clips 分别存放角色与场景参考图、36 张分镜截帧和 12 段原始视频。

本集由系统规划分集与时长，分镜经单独改编。样片用于展示制作效果，未进行保真评分实验。仓库不包含运行数据库和模型凭据。首次启动工作台会创建空库，可导入第一章原文重新制作，调用外部模型可能产生费用。
