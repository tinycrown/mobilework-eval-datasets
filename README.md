# MobileWork 测试数据

引擎组和客户端组使用相同的用例 ID、输入和验收条件。两个数据集各有一份 JSONL 清单，每行一题。

| 数据集 | 随仓库提供的内部用例 | WorkBuddy 官方题目索引 | 合计 |
| --- | ---: | ---: | ---: |
| [全部数据](full/catalog.jsonl) | 190 | 196 | 386 |
| [精选数据](selected/catalog.jsonl) | 15 | 9 | 24 |

精选题来自全量集合。分别统计全量覆盖和精选回归时，同一题沿用同一个 ID。

## 全部数据

190 条内部用例包括 152 条模块用例、28 条内部工具协议用例、8 条桌面 UAT 用例和 2 条早期基线独有用例。附件、参考答案、边界条件、既有评分定义和工具随各自模块保存。[查看全量用例总览](full/用例总览.md)

[补充资料](full/supplements)保留了 OPS 原始 20 题题册及机器可读原文、早期 OPS 输入、Excel 附件回归夹具，以及历史版本归档。历史上单独筛选的[外部系统 15 题](full/supplements/精选流程用例/02-外部系统交互-15题.jsonl)也在这里，这些材料沿用原有题号，统计在上述清单之外。文件大小边界题 FIL-31、FIL-32、FIL-33 按模块清单在本机生成接近 200 MB 的输入。[模块数据说明](full/mobilework/README.md)

## 精选数据

前 15 题覆盖会话、工具与降级、文件、技能、子任务、审批、记忆和上下文压缩。后 9 题沿用引擎组筛选的 WorkBuddy Office 顺序，包括表格处理、合同提取、状态同步、API 说明和单页 PPT 交付。[查看精选用例总览](selected/用例总览.md)

## 本地补入 WorkBuddy

两个清单中带有 `external_data: true` 的行是官方 WorkBuddy 索引。题目 ID、来源和校验信息可随仓库共享。脚本从本机数据包补入题面、初始工作区与评分文件，结果写入 Git 忽略的 `.local-datasets/`。

**手里是引擎组的 9 题原包**。在仓库根目录运行下面的命令，替换引号内的目录。脚本读取解压后的原包，生成含 190 条内部题和 9 条 Office 题的全量副本，以及含 15 条内部题和同一批 9 条 Office 题的精选副本。两份副本分别位于 `.local-datasets/office9/full/` 和 `.local-datasets/office9/selected/`。每题保留原包的评分定义，对应原生 WorkBuddy 评分环境。

```powershell
python tools/import_office9.py "D:/myCode/mw/test_data/wb-bench-office-v1.0-9tasks"
```

**手里是以前发布的完整基线目录**。使用 Python 3.9 或更高版本，按需要提供以下一个或两个来源。脚本校验指纹后，在 `.local-datasets/full/` 和 `.local-datasets/selected/` 还原包含相应官方题库及评分工具的副本。全量副本含 386 题，精选副本含 24 题。

```powershell
python tools/import_workbuddy.py --full-source "D:/myCode/MobileWork/组件架构/outputs/MobileWork-统一评测-v1.0" --selected-source "D:/myCode/mw/test_data/MobileWork-联合基线-v1.0-24题"
```

数据导入和校验均在本地完成。用例运行与评分是独立步骤。
