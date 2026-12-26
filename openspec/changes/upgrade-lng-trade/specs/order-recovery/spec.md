## ADDED Requirements

### Requirement: 刷新恢复

系统 SHALL 支持以下规则。买家提交后未收到响应时，按企业和请求编号恢复，允许用户明确另购。

#### Scenario: 刷新恢复核验

- **WHEN** 首次建单成功但丢失响应，刷新并重试
- **THEN** 仅保留一笔订单一笔冻结，明确另购才生成新编号
