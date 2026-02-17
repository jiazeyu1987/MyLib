# 08 测试验收与Go_NoGo

## 1. 文档信息
- 文档版本: v1.3
- 创建日期: 2026-02-16
- 最后更新: 2026-02-17
- 来源: `doc/prd/PRD_RnD_Assistant_MVP.md` 第10/14章

## 2. 验证策略
1. 历史回放验证（离线）: 使用过去1-2年立项数据回测系统建议。
2. 双轨评审验证（在线）: 同批方向并行对比人工流程与系统建议。
3. 专家盲评: 隐去来源，评估完整性、证据充分性、可执行性。

## 3. Baseline冻结信息
| 项目 | 说明 |
|---|---|
| Baseline冻结日期 | 2026-02-17（已冻结） |
| Baseline统计窗口 | 冻结日前最近90天 |
| Baseline负责人 | business_owner + rnd_owner + process_owner |
| Baseline来源系统 | 任务系统、评审系统、项目系统 |
| Baseline产物 | 指标明细表 + 计算脚本 + 评审签字 |
| Baseline脚本路径 | `doc/spec/assets/baseline_metrics.sql` |

## 4. KPI矩阵与口径（含KPI ID）
| KPI ID | KPI | Baseline | 目标 | 统计口径 | 样本量下限 |
|---|---|---:|---:|---|---:|
| K1 | 立项调研周期（工作日） | 10 | <=6 | 任务创建到建议书提交 | >=10方向 |
| K2 | 建议书准备时长（工作日） | 4 | <=2 | 资料齐备到首版输出 | >=10份 |
| K3 | 一次通过率 | 52% | >=65% | 一次通过/总评审 | >=20次 |
| K4 | 3个月方向变更率 | 30% | <=24% | 变更项目/已立项项目 | >=10项目 |
| K5 | 证据覆盖率 | 35% | >=95% | 有引用结论/结论总数 | >=100条 |
| K6 | 专家盲评均分 | 7.0 | >=8.2 | 盲评平均分 | >=15份 |
| K7 | 建议采纳率 | - | >=60% | 采纳建议/总建议 | >=10方向 |

## 5. 测试分层与用例映射
- 单元测试: 评分计算、硬门槛执行、字段校验。
- 集成测试: Query/Evidence/Score/Proposal链路。
- 端到端测试: 从问题输入到建议书产出再到反馈回写。
- 用例映射: 详见 `doc/spec/00_需求追踪矩阵.md`。
- 用例步骤: 详见 `doc/spec/10_测试用例清单.md`。

## 6. 可测试验收项
1. 建议书字段完整率>=98%。
2. 结论证据覆盖率>=95%。
3. 引用可追溯率=100%。
4. 双轨样本数>=10个候选方向。
5. 关键KPI达标率满足Go条件。

## 7. Go/No-Go规则
### Go
1. 硬门槛规则无系统性失效。
2. `K1~K6` 至少达成4项（明确不含K7）。
3. `K5` 与 `K6` 至少达成1项。
4. 业务/研发/工艺负责人共同签字。

### No-Go或Pivot
1. 连续2个评审周期 `K1~K6` 达标项<=2。
2. `K7` 建议采纳率持续<40%。
3. 输出波动导致评审效率无改进。

## 8. 评审与签收清单
- [x] KPI统计口径已冻结。
- [x] Baseline数据已归档并可复核。
- [x] 数据样本量达到下限。
- [x] 评审记录可追溯。
- [x] 试点评估报告已评审。
- [x] 二期决策意见已形成。

## 9. 本轮签收证据（2026-02-17）
1. 验收报告: `backend/data/reports/acceptance_preprod_external_v4.json`
2. Baseline冻结: `backend/data/reports/baseline_20260217_preprod_external_v1.json`
3. Go/No-Go评估: `backend/data/reports/gonogo_preprod_external_v4.json`
4. NFR 30天窗口: `backend/data/reports/nfr_preprod_external_v4.json`
5. 月度稳定性: `backend/data/reports/stability_monthly_preprod_external_v4.json`
6. 质量门禁: `backend/data/reports/quality_gate_local_closeout_v5.json`
