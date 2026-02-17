# Case 演练报告（case-20260217_135410）

## 1. 运行信息
- 运行时间：2026-02-17T13:54:14
- 数据库：`D:\ProjectPackage\MyLib\demo_research\backend\data\case-20260217_135410.db`

## 2. 可获取数据规模
- 初始模拟知识库入库（有效）：`175` 条
- 外部增量采集拉取：`120` 条
- 外部增量采集入库：`120` 条
- 最终知识库总量：`295` 条

### 分类型总量
- paper: `80`
- patent: `65`
- competitor: `63`
- peer: `57`

## 3. 能力验证摘要
- Query Top5 命中率：`1.0`
- Evidence 覆盖率均值：`1.0`
- Trend 状态：`success`
- Proposal 生成状态：`success`
- Score 决策：`supplementary_validation`

## 4. 是否可辅助研发
- 结论：`可以`
- 说明：当前模拟演练已满足检索、证据、趋势、评分与建议书闭环，可用于辅助研发立项与路线评审。

## 5. 不足与原因分析
- 当前未发现阻塞性不足（本轮 case 条件下）。
