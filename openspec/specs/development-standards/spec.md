# development-standards Specification

## Purpose

统一不同 AI 工具使用的规格、代码检查和界面约定，使课程代码可以从干净目录启动，且每项变更都有可复核的实现与验收依据。

## Requirements

### Requirement: 共享设计令牌

仓库 SHALL 维护一份设计令牌源，并从中生成网页 CSS 与微信小程序 WXSS。两端 MUST 使用生成的样式，质量检查可识别过期产物。

#### Scenario: 设计令牌发生修改

- **WHEN** 同学修改令牌源并执行生成命令
- **THEN** 网页和微信两份产物都更新为相同的令牌值
- **AND** 对未重新生成的产物执行检查时报告差异

### Requirement: OpenSpec 和统一开发约定

仓库 SHALL 以 `AGENTS.md` 为开发协作约定入口，并让所支持开发工具的入口指向该文件。课堂基础项目 MUST 记录为 OpenSpec spec-driven 变更，包含提议、设计、规范与可检查任务。

#### Scenario: 新同学查找开发入口

- **WHEN** 同学使用仓库已配置的 AI 编程工具开始一项变更
- **THEN** 能从工具入口找到统一约定、课堂业务边界、检查命令及 OpenSpec 流程

#### Scenario: 验证课堂基础变更

- **WHEN** 讲师运行 OpenSpec 的严格验证
- **THEN** 两项新增能力的要求、场景及变更文档通过校验

### Requirement: 本地和持续集成检查

仓库 SHALL 提供 Node 24 和 pnpm 的运行环境说明，并在 GitHub Actions 运行仓库质量检查。检查 MUST 涵盖格式、lint、课堂回归测试、设计令牌一致性及 OpenSpec。

#### Scenario: 修改后自查

- **WHEN** 同学在本机运行 README 记录的检查命令
- **THEN** 能得到格式、ESLint、测试、令牌与规范检查结果

#### Scenario: 仓库运行持续集成

- **WHEN** GitHub Actions 收到配置的触发事件
- **THEN** 使用规定的 Node 与 pnpm 版本运行共同的质量检查，失败时以非零状态退出

### Requirement: 可独立发放

仓库 SHALL 附带 MIT 许可、启动说明、环境设置及独立数据库示例。发放材料 MUST 使同学可以从干净目录运行网页并导入微信小程序项目。

#### Scenario: 从干净目录接收课程材料

- **WHEN** 同学依 README 安装环境、启动服务并导入小程序
- **THEN** 可在本机打开网页及微信开发者工具，使用各角色课堂凭证加载同一份资料
- **AND** 可以用新的数据库路径开始另一轮练习
