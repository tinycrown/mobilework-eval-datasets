# MobileWork 测试数据集

引擎组和客户端组共用一套用例 ID、输入素材和验收条件。做基础回归时，从精选集的 **15 条 MobileWork 用例**开始。需要比较办公任务的交付质量时，补入引擎组的 **9 条 WorkBuddy Office 用例**。按模块排查问题或做完整回归时使用全量集。

| 数据集 | 仓库已附题面与素材 | WorkBuddy 官方索引 | 清单题数 | 入口 |
| --- | ---: | ---: | ---: | --- |
| 全量 | 190 | 196 | **386** | [按题浏览](full/用例总览.md) · [机器清单](full/catalog.jsonl) |
| 精选 | 15 | 9 | **24** | [按题浏览](selected/用例总览.md) · [机器清单](selected/catalog.jsonl) |

精选是全量的子集，两份清单按 `case_id` 去重后仍是 386 题。官方 WorkBuddy 行标有 `external_data: true`，仓库提供题号、来源和校验信息。本地导入后才具备题面、工作区和评分文件。以上数字均为收录题数，执行状态与通过率以每次运行报告为准。

## 全量集包含什么

| 来源 | 题数 | 内容与文件位置 |
| --- | ---: | --- |
| MobileWork 模块用例 v1.1 | 152 | 文件与产物 49、会话与工作区 12、技能 10、模型 12、记忆 10、模块交互 10、桌面生命周期 10、日志观测 9、OPS 业务效率 30。[模块清单与素材](full/mobilework) |
| 内部基础工具协议 | 28 | 验证工具发现、参数、调用结果、错误与边界，含 Bash 任务。按 `source=mobilework-workbuddy-derived` 筛选，数据已随仓库提供。[协议用例](full/protocol/cases.jsonl) |
| 桌面 UAT 专项 | 8 | 覆盖桌面操作与会话交互，按 `source=mobilework-uat` 在全量清单中筛选。[全量清单](full/catalog.jsonl) |
| 早期事实核对 | 2 | `MW-FACT-01`、`MW-FACT-02`。早期包还保留 4 条与 OPS 重合的题，按 ID 去重后新增 2 条。[早期用例](full/pilot/cases.jsonl) |
| WorkBuddy 官方 | 196 | Office 50、Web 70、Code 76。可从本地完整基线包补入。[官方索引](full/workbuddy/catalog.jsonl) |

OPS 原始 20 题题册及机器可读题面、早期 OPS 素材、含图片的 Excel 附件回归样本、历史版本归档都在补充目录。历史单列的外部系统 15 题也在这里，复用全量清单中的 15 个 ID，可按原有筛选描述做专项回归。OPS 合成样本的来源及参考值见模块说明。[补充资料](full/supplements) · [外部系统 15 题](full/supplements/精选流程用例/02-外部系统交互-15题.jsonl) · [OPS 样本说明](full/mobilework/README-OPS.md)

## 精选集具体测什么

| 能力 | 用例 ID | 核对重点 |
| --- | --- | --- |
| 会话、停止与工作区 | `SES-02`、`BND-SES-03`、`INT-04` | 同一会话续问能否引用首轮事实。停止后迟到事件是否改写旧轮。任务运行中切走再返回，消息是否仍归属原工作区。 |
| 附件、工具执行与降级 | `FIL-21`、`OPS-C09`、`BND-OPS-02` | 三种附件的答案能否分别追到来源。3003 行订单是否真实清洗并产出正确工作簿。Python 不可用时，Node 替代执行能否通过同一份金额与数量核对。 |
| 技能、子任务与审批 | `INT-05`、`INT-01`、`INT-02`、`INT-03` | 技能产物能否预览。两个子任务能否回溯到父消息。允许一次和拒绝的回执是否匹配实际工具调用与读取终态。 |
| 记忆 | `MEM-01`、`MEM-03` | 自动写入能否在新会话召回。关闭自动生成后，已保存的手动记忆能否继续读取。 |
| 长上下文、压缩与多轮修订 | `OPS-C03`、`MOD-07`、`OPS-C20` | 长材料的 6 项数值及待查事项。压缩前后 14 个账本字段。三轮修改后最终 Word 是否采用修订值并保留风险项。 |

引擎组的 9 道办公题涵盖药品库存拆表、渠道结算与回款对比、CLI/API 说明、采购合同提取、日历待办同步、员工手册修订、离线回测复核、订阅抵扣对账和四象限单页 PPT。7 题交付文件，日历题原地更新 3 个状态文件，CLI/API 题的评分器读取工作区根目录的 `final_answer.md`。[原题 ID 与顺序](selected/用例总览.md) · [交付路径](selected/workbuddy/catalog.jsonl)

## 怎么读一条用例

两个 `catalog.jsonl` 都是 UTF-8，每行一个 JSON 对象。用 `case_id` 跨团队对齐，用 `source` 筛来源，精选集还可按 `group` 筛选。各类驱动记录不同字段。以模块用例为例，准备、业务和日志分别看下面三个字段。

- **准备与发送**　`input.steps` 写前置操作，`input.files` 列素材，`input.prompt` 或 `input.prompts` 写发送内容。精选内部题的素材路径以该行 `asset_root` 为根，逐轮提示按顺序发送。
- **业务验收**　`expected.business` 写业务要求，`expected.oracle`、`expected.reference` 或 `expected.files` 给出参考值、答案文件或交付物。参考答案由评测端保留。
- **日志验收**　`trace.stages` 列应观察的步骤，`trace.join_keys` 列关联标识。例如 `INT-02` 需要把申请、允许一次的回执、成功读取关联到同一次调用。最终回复中的回执码只是其中一个检查点。

例如 `FIL-21` 在同一轮上传 TXT、CSV 和 DOCX。应从三个附件分别得到工单号 MW-TEST-021、费用合计 100、验收人黎明。验收时还要用请求号、会话号和消息号核对这三个答案分别来自哪份文件。

从仓库根目录运行以下 PowerShell，可列出精选 15 题并展开一条题的全部字段。

```powershell
$cases = Get-Content ./selected/catalog.jsonl -Encoding utf8 | ForEach-Object { $_ | ConvertFrom-Json }
$cases | Where-Object group -eq 'mobilework-basic-15' | Format-Table order, case_id, title
$cases | Where-Object case_id -eq 'INT-02' | ConvertTo-Json -Depth 12
```

## 本地补入 WorkBuddy

两种导入脚本都使用 Python 3.9+ 标准库，只读本地源包并校验 SHA-256。以下示例从仓库根目录执行，将源目录改成本机实际路径。

| 你手里的数据 | 使用脚本 | 默认输出及题数 |
| --- | --- | --- |
| 引擎组解压的 Office 9 题，内含 `SOURCE.txt` 和 `tasks/`，支持外层再套一级同名目录 | `tools/import_office9.py` | `.local-datasets/office9/full/` 199 题（190＋9）。`.local-datasets/office9/selected/` 24 题（15＋9）。保留原生任务、工作区与评分定义。 |
| 已解压的完整统一评测包、24 题联合基线包，或二者都有。每个来源根目录应含 `catalog.jsonl` 和 `workbuddy/` | `tools/import_workbuddy.py` | `.local-datasets/full/` 386 题。`.local-datasets/selected/` 24 题。只生成所传来源对应的副本，并恢复包内评分工具。 |

**用引擎组的 9 题原包**。运行后用下面两条计数命令核对结果。

```powershell
$office = 'D:/myCode/mw/test_data/wb-bench-office-v1.0-9tasks'
python tools/import_office9.py "$office"
(Get-Content .local-datasets/office9/full/catalog.jsonl -Encoding utf8).Count      # 199
(Get-Content .local-datasets/office9/selected/catalog.jsonl -Encoding utf8).Count  # 24
```

**用已有的完整基线包**。只需全量时传 `--full-source`，只需精选时传 `--selected-source`。同时还原两份可用下面的命令。

```powershell
$fullSource = 'D:/myCode/MobileWork/组件架构/outputs/MobileWork-统一评测-v1.0'
$selectedSource = 'D:/myCode/mw/test_data/MobileWork-联合基线-v1.0-24题'
python tools/import_workbuddy.py --full-source "$fullSource" --selected-source "$selectedSource"
```

两种脚本均可加 `--output "D:/mw-eval-data"` 指定输出父目录，脚本在其下建立 `full/`、`selected/`。重复运行会核对现有副本。遇到源文件指纹不符时，按错误路径核对源包版本。目标目录已有不同内容时，指定新的输出父目录即可保留两份结果。默认输出已被 Git 忽略。WorkBuddy 的实际评分另外需要相应的上游评分环境。[9 题导入脚本](tools/import_office9.py) · [完整包导入脚本](tools/import_workbuddy.py)

## 随包脚本怎么用

### 检查模块数据与生成边界附件

使用 Python 3.11+。第一条列模块和大文件配方。第二条校验 152 条用例、88 份随包样本和 3 条配方。第三条按需生成 `FIL-32` 的 200,000,000 字节本地附件。`FIL-31`、`FIL-33` 分别比上限少、多 1 字节。

```powershell
python full/mobilework/tools/dataset.py list
python full/mobilework/tools/dataset.py verify
python full/mobilework/tools/dataset.py make FIL-32
```

### 准备一条 OPS 题并核对产物

以 `OPS-C09` 订单清洗为例，准备命令打印本次运行目录。按其中的 `00-setup.txt` 准备环境，把 `01-prompt.txt` 交给被测端，交付物写入该目录的 `output/`。多轮题依编号逐轮发送。

```powershell
$runDir = python full/mobilework/tools/prepare_run.py prepare OPS-C09 --environment uat-client --repetition 1
# 被测端完成任务并写入 output/ 后，再执行检查
python full/mobilework/tools/prepare_run.py check "$runDir"
```

运行目录位于 `full/mobilework/runs/`。`record.json` 保存执行编号、输入指纹以及待填的业务状态、链路状态、轮次和耗时。`checks.json` 保存基础检查及待复核项。脚本可以核对已知字段及产物，实际工具调用、降级过程仍需结合执行日志。早期 6 题使用同样的 `prepare`、`check` 参数，入口为 `full/pilot/tools/prepare_run.py`，运行目录为 `full/pilot/runs/`。[OPS 执行说明](full/mobilework/README-OPS.md) · [早期基线说明](full/pilot/README.md)

### 文件入库与基础工具专项

这些命令会启动本地服务或引擎。需要 Windows、Bun、已安装依赖的 MobileWork 客户端源码和可写的证据目录。将 `$clientRepo` 指向要测的版本。下面各条 `bun` 命令可独立选择。

```powershell
$clientRepo = 'D:/myCode/MobileWork/pubilc/client_pubilc/client'
$env:MW_UNIFIED_CLIENT = $clientRepo
$env:MW_UNIFIED_EVIDENCE = Join-Path $env:TEMP 'mobilework-eval-evidence'
New-Item -ItemType Directory -Force $env:MW_UNIFIED_EVIDENCE | Out-Null

bun full/mobilework/tools/check_inbox.ts "$clientRepo"   # 文件入库与解析
bun full/protocol/run.mjs --inventory                    # 采集当前引擎的工具清单
bun full/protocol/run.mjs WB-BASH-01                     # 只回放指定工具用例
```

入库日志写到证据目录的 `inbox-*/requests.ndjson`。工具专项使用受控模型响应和真实本地引擎，证据在 `run-*/` 下，可查看 `tool-inventory.json` 和实际执行后产生的 `results.json`。省略题号运行 `bun full/protocol/run.mjs` 会回放全部 28 道工具题。回放过程中的请求与响应事件记录在 `trace.ndjson`。[入库脚本](full/mobilework/tools/check_inbox.ts) · [工具脚本](full/protocol/run.mjs)

### 桌面端执行与历史 Excel 回放

桌面会话和真实模型用例由产品仓库的自动化入口执行。已有公众版评测环境时，可先让控制器校验精选清单。准备好 UAT 登录及引擎环境后，第二条命令会执行一条真实桌面用例。

```powershell
$clientRepo = 'D:/myCode/MobileWork/pubilc/client_pubilc/client'
python "$clientRepo/evals/unified/controller.py" --repo "$clientRepo" --dataset ./selected --list
python "$clientRepo/evals/unified/controller.py" --repo "$clientRepo" --dataset ./selected --only SES-02 --entry client
```

默认运行报告写入产品仓库的 `outputs/unified-runs/`。检查每轮的会话与消息标识、工具终态、错误、耗时和实际交付物。业务断言与日志证据分别记录，能区分“回答正确但链路缺字段”和“链路完整但业务结果错误”。

补充目录还有历史 Excel 附件回归脚本。它依赖 Windows 本机的 UAT 调试采集器（CDP 9223）、活动工作台、可读采集数据库、Playwright 和脚本中配置的样本路径。`node "full/supplements/Excel附件回归/excel-ui-replay.cjs" --check` 用于预检。实际回放支持正常模式和 `--forced-fallback`。同目录的 CMD 双击后会执行强制降级回放。[Excel 回归工具与样本](full/supplements/Excel附件回归)
