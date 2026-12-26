# Spec Delta

## Purpose

规范卖家后台与买家 H5 共用的底部悬浮 AI 工作台助手，覆盖高优先级跨页聊天浮窗、多模态输入（文字/语音/截图）、无外部 API 的本地模拟 Function Calling 工具调用、卖家发价草稿人工核对发布、双端业务查询、权限隐私隔离及运营后台不接入边界。

## ADDED Requirements

### Requirement: 底部悬浮 AI 对话框与角色边界

卖家后台全部页面与买家 H5 全部页面 SHALL 在页面底部挂载共用的悬浮 AI 对话入口；运营后台（`ops`）MUST NOT 加载该 AI 悬浮入口。入口默认收起为不遮挡主要内容的底部悬浮触发条，点击后 MUST 以高于侧栏、表格、地图与页面其他组件的层级放大为多轮聊天浮窗，并支持收起按钮与 `Esc` 键还原。

#### Scenario: 卖家与买家展开高优先级浮窗并保持同角色会话

- **WHEN** 卖家在 `/?page=seller-quotes` 或买家在 `/buyer/` 点击页面底部的悬浮 AI 入口
- **THEN** 对话窗以最高层级悬浮展开并显示快捷指令与多轮对话区，不破坏下方列表结构
- **AND** 同角色在工作台内切换页面（如卖家从「发布报价」切到「货源地」）时保留当前会话记录；切换为其他角色时清空并隔离旧角色会话；在 390px 窄屏下买家悬浮入口不遮挡底部导航栏和列表底行

#### Scenario: 运营后台不展示 AI 悬浮入口

- **WHEN** 操作者打开运营后台任一页面（如 `/?page=ops-accounts`、`/?page=ops-deposits`、`/?page=ops-ledger`）
- **THEN** 页面不挂载、不渲染底部悬浮 AI 对话框

### Requirement: 多模态输入与降级体验

悬浮 AI 对话框 SHALL 支持自然语言文本输入（附角色快捷指令）、浏览器原生语音转文字及截图上传（PNG/JPEG/WebP，上限 5MB，支持点击、拖拽与粘贴预览）。当浏览器不支持语音识别或输入非法图片时，界面 MUST 给出清晰降级或错误提示而不中断其他输入方式。

#### Scenario: 语音输入与截图上传的正常与降级路径

- **WHEN** 用户点击语音输入按钮且当前浏览器不支持 `SpeechRecognition` 或麦克风不可用
- **THEN** 界面明确提示不支持原因并保持文本与截图上传可用
- **WHEN** 用户上传合法截图（PNG/JPEG/WebP 且 ≤ 5MB）
- **THEN** 对话框展示缩略图与文件名且支持移除重选；上传非图片或超限文件时阻止发送并提示原因

### Requirement: 本地模拟 Function Calling 调度接口

服务端 SHALL 提供只读接口 `POST /api/ai/assistant`，在无外部 API 时通过本地中文规则解析模拟 Function Calling 调度，返回 `mode: "preset"`、所调用工具名与参数（`toolCalls`）及结构化结果。该接口 MUST NOT 直接写入 SQLite，并严守课堂 Bearer 认证与角色隔离。

#### Scenario: 拒绝未认证、运营越权、错误方法与非法负载

- **WHEN** 未提供有效凭证请求 `POST /api/ai/assistant`
- **THEN** 返回 HTTP 401 与 `UNAUTHORIZED`
- **WHEN** 运营身份请求 `POST /api/ai/assistant`
- **THEN** 返回 HTTP 403 与 `FORBIDDEN`
- **WHEN** 使用非 `POST` 方法请求 `/api/ai/assistant`
- **THEN** 返回 HTTP 405 与 `Allow: POST`
- **WHEN** 文本与截图均为空或截图类型/体积非法
- **THEN** 返回 HTTP 400 与 `INVALID_INPUT`

### Requirement: 卖家 AI 工具集与发价草稿人工确认

服务端 SHALL 为卖家身份提供 `draft_quotes`、`list_quotes`、`list_source_sites`、`list_routes`、`list_orders` 五个本地 Function Calling 工具。查询类工具 MUST 仅返回本方真实数据且不泄露任何买家收货地明细；`draft_quotes` MUST 仅生成带风控预检的可编辑草稿，由卖家人工确认后调用 `POST /api/quotes` 落库。

#### Scenario: 卖家通过自然语言或截图起草多条报价并人工确认发布

- **WHEN** 卖家在悬浮窗输入「启海明天下午6点前出厂价4800，澄港4650，江阴4500」或上传报价单截图
- **THEN** 接口调用 `draft_quotes` 返回待审核草稿（停用货源标红拦截且不勾选、已有有效价标黄提示替代、异常低价/无启用线路/超合同期给出明确告警，截图附「本地预设解析」提示），此时数据库不新增报价
- **AND** 卖家在卡片中可微调金额与有效期并点击「确认发布已选草稿」，前端逐条调用 `POST /api/quotes`（携带 `Idempotency-Key`），发布成功后当前若在报价页则自动刷新列表；只读模式下禁用确认发布

#### Scenario: 卖家通过 AI 查询报价、货源地、配送线路与未开放订单

- **WHEN** 卖家依次询问本方报价、货源地档案、配送线路运费或订单履约情况
- **THEN** 接口分别调度 `list_quotes`、`list_source_sites`、`list_routes` 返回真实本方记录与快捷页面跳转入口，且响应中绝不出现买家收货站名称、编码、ID、地址或坐标
- **AND** 询问订单时调度 `list_orders` 如实返回「订单履约功能尚未开放，待后续任务实现」

### Requirement: 买家 AI 工具集与只读查价备款

服务端 SHALL 为买家身份提供 `query_buyer_quotes`、`get_buyer_profile`、`list_delivery_addresses`、`list_buyer_orders` 四个本地 Function Calling 工具。买家通过 AI 查价 MUST 基于真实有效报价与账户余额计算最低到站价与备款差额，并拒绝任何越权发价诉求。

#### Scenario: 买家通过 AI 查价、试算备款并一键切站

- **WHEN** 买家在悬浮窗输入「太仓站买 20 吨最便宜要备多少钱」或上传查价截图
- **THEN** 接口调度 `query_buyer_quotes` 返回该站最低到站价（出厂价、运费、到站价）、按 20 吨整数分试算的预计货款与还需备款额，并附「查看该站报价」快捷按钮
- **AND** 点击快捷按钮后切换或跳转至 `/buyer/?page=quotes&deliveryAddressId=address-01` 展示对应收货站报价列表

#### Scenario: 买家查询资质余额、未开放订单与拒绝越权发价

- **WHEN** 买家询问合同结算方式、账户余额或可用收货地
- **THEN** 接口调度 `get_buyer_profile` 或 `list_delivery_addresses` 返回本企业真实资料；询问订单时调度 `list_buyer_orders` 如实返回「我的订单功能尚未开放」
- **WHEN** 买家要求 AI 发布报价
- **THEN** 返回权限边界说明，不生成发价草稿也不产生写入
