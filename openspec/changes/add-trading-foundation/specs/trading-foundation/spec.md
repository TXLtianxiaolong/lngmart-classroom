# Spec Delta

## Purpose

为课堂交易各模块提供同一份数据结构、数值口径、订单状态机与幂等语义，保证资金账实一致与旧库兼容升级。

## ADDED Requirements

### Requirement: 迁移 004 双路径兼容

系统 SHALL 通过迁移 004 一次性建立交易全部新表与 contracts.tolerance_bp，classroomSchemaVersion 从 3 升到 4；schema.sql 基线 MUST 保持不变，预置 ID 与课堂身份 MUST 保留。

#### Scenario: 新空库初始化

- **WHEN** 以 CLASSROOM_DB_PATH 指向全新库首次启动
- **THEN** 顺序执行全部迁移到 version 4，contract-01 的 tolerance_bp=30，scenario 含 truckCapacityKg=22000

#### Scenario: 旧课堂库升级

- **WHEN** 对 version=3 的旧课堂库启动服务
- **THEN** 仅执行 004，旧数据完整保留，contract-01.tolerance_bp 回填为 30，重复启动不重复回填

### Requirement: 统一数值口径

金额 SHALL 以整数分存储与传输、重量以整数千克存储与传输；预计货款与结算金额 MUST 同式 U3 = round(到站价分/吨 × 数量 kg ÷ 1000)；偏差与装货上限判定 MUST 用 U4 整数交叉相乘，等于阈值视为偏差内/上限内。

#### Scenario: 非整吨无假性补差

- **WHEN** 采购 19,950 kg、到站价 4,000 元/吨，分别计算下单冻结与按装结算金额
- **THEN** 两式结果一致（7,980,000 分，即 79,800 元），不产生假性补差

#### Scenario: 阈值边界

- **WHEN** 实装 20,000 kg、实收 19,940 kg、tolerance_bp=30，按装基准判定偏差；再以恰好等于装货上限的实装量判定上限
- **THEN** 差值恰好等于阈值判为偏差内；实装恰好等于上限放行，超出 1 kg 拒绝

### Requirement: 订单状态机与事件留痕

系统 SHALL 仅允许 §6.3 动作×角色×状态表中的迁移，其余动作返回 409 INVALID_STATE；每次迁移与关键数据提交 MUST 写 order_events（操作者、角色、动作、前后状态、数据版本引用）。每单账本 MUST 恰好一条 FREEZE，且恰好一条 DEDUCT 或 RELEASE（互斥）。

#### Scenario: 非法迁移被拒

- **WHEN** 卖家对 PENDING_ACCEPT 订单直接提交最终确认，或对 COMPLETED 订单发起撤单
- **THEN** 均返回 409 INVALID_STATE，订单状态、账户与流水不变

#### Scenario: 刷新读回轨迹

- **WHEN** 任一订单完成若干迁移后刷新详情
- **THEN** order_events 完整读回全部动作与前后状态，关键提交含数据版本引用

### Requirement: 幂等与只读横切

幂等键命中时系统 SHALL 先校验归属（非本主体 404），再比对关键载荷（不一致 409 IDEMPOTENCY_CONFLICT），一致返回首次结果 200；状态类动作重复执行且订单已处于目标状态时 SHALL 返回当前订单 200，否则 409 INVALID_STATE；全部新写接口 MUST 纳入 CLASSROOM_READ_ONLY=1 拦截（403 READ_ONLY）。

#### Scenario: 并发重复提交

- **WHEN** 同一主体以同一幂等键并发（Promise.all）提交同一写请求
- **THEN** 只产生一次业务效果，其余请求返回首次结果或明确冲突，不重复记账

#### Scenario: 状态动作重放

- **WHEN** 重复执行某状态类动作且订单已处于该动作的目标状态，或订单处于不允许该动作的其他状态
- **THEN** 前者返回当前订单 200，后者返回 409 INVALID_STATE，均不产生重复效果

#### Scenario: 只读实例

- **WHEN** CLASSROOM_READ_ONLY=1 时调用任一新写接口
- **THEN** 返回 403 READ_ONLY，数据不变；无 token 或坏 token 返回 401
