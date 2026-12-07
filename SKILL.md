---
name: qianniu-auto-listing
description: >-
  Use when preparing, running, resuming, or troubleshooting automated Qianniu
  (千牛) product listing trials with Feishu/spreadsheet specs, local studio image
  packs, Jushuitan ERP stock queries, and checkpoint recovery.
---

# 千牛通用自动上架试填 Skill（开箱即用脱敏版）

本 Skill 提供一套**脱敏、可跨机复用、支持断点续跑**的千牛商品自动上架试填底座（消费 `ListingSpec v4` 协议），默认只完成试填与核对截图，**绝不自动保存、放入仓库或上架发布**。

## 快速开始（3 步跑通）

1. **首次配置店铺与规则**
   - 复制 `config/store-profile.example.json` → `config/store-profile.json`
   - 复制 `config/rules.example.json` → `config/rules.json`
   - 按 [首次配置与脱敏清单](references/setup-and-config.md) 填入你的店铺名、品牌、ERP 仓储名、飞书表结构、本地图包根目录及店铺默认合格证信息。
   - 运行配置预检（全部占位符替换完毕后才会返回 `ok: true`）：
     ```powershell
     pwsh -File scripts/run-listing.ps1 -ValidateOnly
     ```
2. **准备单款试填参数**
   - 复制 `config/listing-params.example.json` → `config/listing-params.json`（或按款号单独命名），填入 `qianniuStyle`、`primaryPackDir`、`feishuRecord` 与尺码表数据。
   - 参数文件也可先用 `validate-config.mjs` 单独校验：
     ```powershell
     node scripts/validate-config.mjs --params config/listing-params.json
     ```
3. **启动试填 / 分段暂停 / 断点续跑**
   - 完整试填（不保存商品，结束后保留浏览器页面供人工核对）：
     ```powershell
     pwsh -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json
     ```
   - 在指定阶段暂停（如 `attributes_filled`）：
     ```powershell
     pwsh -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json -StopAfterStage attributes_filled
     ```
   - 中断后按原 `runId` 断点续跑（自动复用已拉取的 ERP 库存、Spec 与已上传素材）：
     ```powershell
     pwsh -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json -ResumeRunId <12位runId>
     ```

## 自动登录与凭据安全（千牛 + 聚水潭 ERP）

1. **本机凭据录入**：账号密码仅保存在当前 Windows 用户的凭据管理器（`QianniuSkill.Qianniu:*` / `QianniuSkill.Erp321:*`），绝不写入任何 JSON、日志或聊天上下文：
   ```powershell
   powershell -NoProfile -File scripts/credentials.ps1 -Action Setup -Service qianniu
   powershell -NoProfile -File scripts/credentials.ps1 -Action Setup -Service erp321
   ```
2. **独立登录与状态检查**：
   ```powershell
   powershell -NoProfile -File scripts/login.ps1 -Action Start
   powershell -NoProfile -File scripts/erp321-login.ps1 -Action Start
   ```
3. **单次提交与风控交接**：每次运行最多自动提交一次密码；遇到滑块、短信验证码、扫码、强制改密或密码错误时立即调用 `task.handOff()` 暂停交还人工，聚水潭仅自动确认已知非强制 `304` 密码过期提示。

## 核心兜底与业务规则

1. **尺码表**：飞书 `工艺尺寸明细` 为空时，从款号图包的详情/尺码图中提取数据补全 `imagePackSizeData`；仅在尺码表抽屉内点 `保存`，抽屉单格漏填时会自动补填一次。
2. **洗水唛 / 吊牌图**：按 `飞书附件字段 -> 本地/父级图包 -> 店铺图片空间默认合格证` 三级兜底；默认走无障碍控件快照路径（`label: null`）绑定，避免缩放导致像素定位漂移。
3. **透明底图 / 白底图**：当前子图包缺失时，自动向 `parentStyleDir` 及同级子目录补全，并忽略相机原片（`^0U4A`、`^IMG_`、`^DSC`、`^_MG_`）。
4. **3:4 竖版主图**：按实际可用数量上传（0–5 张），缺省槽位留空。
5. **商品属性（A 方案）**：优先解析飞书材质/卖点与详情文案，`是否商场同款` 默认 `是`；若某必填 `*` 属性所有候选值在千牛下拉中均 `option-not-found`，自动回退到 `storeDefaults.requiredBraDefaults` 兜底。
6. **ERP 库存双入口**：当前开箱即用支持 `packMode: "single"`（直连聚水潭 `商品库存（分仓）`）；`packMode: "combo"` 架构已内置 `组合装商品及库存 -> 商品库存（分仓）` 回退逻辑，但需在调用层注入 `comboReader` / `subWarehouseRawReader` 才可执行。

## 安全红线（强制执行）

1. **严禁提交商品**：引擎强制校验 `savedProduct: false`、`warehouse: false`、`published: false`，严禁点击商品保存、放入仓库或发布上架。
2. **不绕过风控**：遇到滑块、短信验证码、扫码或登录失效，立即调用 `task.handOff()` 暂停并交由人工处理。
3. **空间隔离**：只操作当前 `runId` 创建或续连的 Agent 工作空间，严禁改动用户私有或历史已核验的浏览器空间。

## 进阶参考

- [首次配置与脱敏清单](references/setup-and-config.md)：配置文件结构、`ego-browser` / `lark-cli` 前置依赖与自检命令。
- [ListingSpec v4 协议与断点机制](references/listing-spec-v4.md)：Spec 字段说明、`checkpoint.json` 阶段与跳过机制。
- [千牛发布页 UI 避坑指南](references/qianniu-ui-pitfalls.md)：下拉关闭、透明底图确认、合格证绑定、尺码抽屉与必填审计说明。
