# 工程资料

[返回项目首页](../README.md) · [课堂资料](../docs/README.md)

| 要做什么                               | 参考文档                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 找到六项任务的页面和源码               | [按任务查找开发入口](development-standards.md#按任务查找开发入口)                                      |
| 开发一项功能                           | [开发标准](development-standards.md) · [AI 协作约定](../AGENTS.md) · [当前规格](../openspec/specs/)    |
| 查看预置数据、地图选点、线路配置和接口 | [基础资料操作与接口](catalog.md)                                                                       |
| 部署只读演示、配置地图服务             | [部署说明](deployment.md)                                                                              |
| 复核不同版本的测试环境和结果           | [底座验证记录](verification.md)                                                                        |
| 核对本期业务范围和已确认决策           | [配送交易需求](requirements-review.md) · [领域分析](lng-domain-analysis.md)                            |
| 演练六项交易、对接接口和复跑验收       | [交易操作说明](trade-user-guide.md) · [交易接口](trade-api.md) · [交易验证记录](trade-verification.md) |

共享颜色和间距来自 [设计变量](../design/tokens.json)。调整变量后运行 `pnpm tokens`。提交前执行 `pnpm check`，[GitHub Actions](../.github/workflows/check.yml) 使用同一检查命令。

项目采用 [MIT 许可证](../LICENSE)。Git 忽略 `data/` 中的课堂 SQLite 文件。
