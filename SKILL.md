---
name: qianniu-auto-listing
description: >-
  Use when preparing, running, resuming, or troubleshooting automated Qianniu
  (千牛) product listing trials with Feishu/spreadsheet specs, local studio image
  packs, Jushuitan ERP stock queries, and checkpoint recovery.
---

# 千牛通用自动上架试填 Skill（开箱即用脱敏版）

本 Skill 提供一套**脱敏、可跨机复用、支持断点续跑**的千牛商品自动上架试填底座（消费 `ListingSpec v4` 协议），内置 12 个内衣/家居服末级类目 Schema 与单件/组合装双入口 ERP 采集，默认只完成试填与核对截图，**绝不自动保存、放入仓库或上架发布**。

## 快速开始（3 步跑通）

1. **首次配置店铺与规则**
   - 复制 `config/store-profile.example.json` → `config/store-profile.json`
   - 复制 `config/rules.example.json` → `config/rules.json`
   - 按 [首次配置与脱敏清单](references/setup-and-config.md) 填入你的店铺名、品牌、ERP 仓储名、飞书表结构（或设为 `null`）、本地图包根目录及店铺默认合格证信息。
   - 运行配置预检（全部占位符替换完毕后才会返回 `ok: true`；兼容 Windows PowerShell 5.1 与 7+）：
     ```powershell
     powershell -NoProfile -File scripts/run-listing.ps1 -ValidateOnly
     ```
2. **准备单款试填参数（飞书或本地表格二选一）**
   - 复制 `config/listing-params.example.json` → `config/listing-params.json`，填入 `qianniuStyle`、`primaryPackDir`、`feishuRecord` 与尺码表数据。
   - **无飞书权限 / 走本地表格时**：在 `config/store-profile.json` 中将 `"feishu": null`，并用 `sheet-to-params.mjs` 生成模板与参数文件：
     ```powershell
     node scripts/sheet-to-params.mjs --init-template config/local-sheet.csv
     node scripts/sheet-to-params.mjs --input config/local-sheet.csv --style ST001 --out config/listing-params.json
     ```
   - 先用只读探测脚本检查款号图包是否有多版本目录、噪声图或纯数字颜色图：
     ```powershell
     node scripts/probe-pack.mjs --dir "D:\REPLACE_WITH_IMAGE_PACK_ROOT\ST001"
     ```
   - 参数文件单独校验：
     ```powershell
     node scripts/validate-config.mjs --params config/listing-params.json
     ```
3. **启动试填 / 分段暂停 / 断点续跑**
   - 完整试填（默认自动读取 `config/store-profile.json`，不保存商品，结束后保留浏览器页面供人工核对）：
     ```powershell
     powershell -NoProfile -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json
     ```
   - 在指定阶段暂停（如 `attributes_filled`）：
     ```powershell
     powershell -NoProfile -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json -StopAfterStage attributes_filled
     ```
   - 中断后按原 `runId` 断点续跑（自动复用已拉取的 ERP 库存、Spec 与已上传素材）：
     ```powershell
     powershell -NoProfile -File scripts/run-listing.ps1 -ParamsFile config/listing-params.json -ResumeRunId <12位runId>
     ```

## 开跑前 4 项核对清单

1. **确认 ERP 本仓有对应规格库存行**：按请求的 `packMode`（`single` / `combo`）与可选 `packCount`（如 2 套）匹配聚水潭本仓行（无行报错 `ENGINE_ERP_NO_ROWS`；仅有其他规格行时直接拦截 `ENGINE_ERP_PACK_MODE_MISMATCH`，绝不自动换规格）。
2. **先探测图包并选定单一版本**：运行 `node scripts/probe-pack.mjs --dir <款号目录>`；若提示 `multiVersionWarning: true`，必须在 `primaryPackDir` 中显式选定单一版本子目录，禁止跨款、跨类目目录借图。
3. **核对 ERP 颜色名与颜色图映射**：若颜色图目录内为纯数字或无颜色命名文件，必须在 `overrides.colorFiles` 中逐一显式映射；若当前规格缺少对应颜色图，不拿组合图或别款图顶替，留红灯空白（若千牛抽屉强制要求颜色图会快速失败 `ENGINE_SKU_DRAWER_COLOR_IMAGE_REQUIRED`）。
4. **确认平台必填项就绪**：核对尺码表（`imagePackSizeData`）、上市年份季节（`overrides.season`）、标题（已自动去重品牌前缀）与卖点已填入；`适用性别` 仅在文案明确时自动匹配，不明确则留红灯空白。

## 对话框直接接单流程

当用户直接在对话框提供「款号 + 规格 + 价格」（如 `ST001 单件 79` 或 `S1001 组合装2套 99`）时：
1. 自动从飞书多维表格（或本地表格）、`store-profile.json` 配置的本地图包目录（兼容 `主图/750`、`主图1/750`、`790`、`750` 等子目录）与聚水潭本仓读取对应规格数据，生成试填参数。
2. 默认读取 `config/store-profile.json` 执行只读预览试填（`savedProduct: false`、`warehouse: false`、`published: false`）。
3. 结束后回传预览截图、红黄绿审计清单及保留的 Space 编号；若新建 Space 在无进度前即被预检/ERP 拦截，自动调用 `task.finish({ keep: [] })` 关闭空 Space。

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

1. **尺码表**：飞书 `工艺尺寸明细` 为空时，从款号图包的详情/尺码图中提取数据补全 `imagePackSizeData`；仅在尺码表抽屉内点 `保存`，抽屉单格漏填时会自动补填一次，保存成功后自动消除误报。
2. **洗水唛 / 吊牌图**：按 `飞书附件字段 -> 本地/同款父级图包 -> 店铺图片空间默认合格证` 三级兜底；默认走无障碍控件快照路径（`label: null`）绑定，避免缩放导致像素定位漂移。
3. **透明底图 / 白底图**：当前子图包缺失时，仅在同一款号的合法 `parentStyleDir` 及同级子目录补全，并忽略相机原片（`^0U4A`、`^IMG_`、`^DSC`、`^_MG_`）。
4. **3:4 竖版主图**：按实际可用数量上传（0–5 张），缺省槽位留空。
5. **商品属性**：优先解析飞书材质/卖点与详情文案，`是否商场同款` 默认 `是`；`适用性别` 按显式标签及品名/文案关键词识别，不明确时留红灯空白（绝不盲猜兜底）；同义词映射仅在文案明确出现对应词时触发；其余非红线必填 `*` 属性在全候选缺失时按 `storeDefaults` 兜底并记入黄灯审计。
6. **ERP 库存双入口**：
   - `packMode: "single"`：直连聚水潭「商品库存（分仓）」。
   - `packMode: "combo"`：优先读取「组合装商品及库存」（取 **本仓可组装数**，负数自动归 `0`），无组合装行时自动回退「商品库存（分仓）」筛选多件装；支持 `packCount` 套件数筛选，并自动识别常见组合装款号别名（如搜索 `S1001` 匹配 `SS1001`、`ZHS1001`、`S1001-2` 等），同时严格拦截跨款与数字延续。

## 安全红线（强制执行）

1. **严禁提交商品**：引擎强制校验 `savedProduct: false`、`warehouse: false`、`published: false`，严禁点击商品保存、放入仓库或发布上架。
2. **不绕过风控**：遇到滑块、短信验证码、扫码或登录失效，立即调用 `task.handOff()` 暂停并交由人工处理。
3. **空间隔离**：只操作当前 `runId` 创建或续连的 Agent 工作空间，严禁改动用户私有或历史已核验的浏览器空间。

## 进阶参考

- [首次配置与脱敏清单](references/setup-and-config.md)：配置文件结构、`ego-browser` / `lark-cli` 前置依赖与自检命令。
- [ListingSpec v4 协议与断点机制](references/listing-spec-v4.md)：Spec 字段说明、`checkpoint.json` 阶段与跳过机制。
- [千牛发布页 UI 避坑指南](references/qianniu-ui-pitfalls.md)：下拉关闭、透明底图确认、合格证绑定、尺码抽屉与必填审计说明。
- [多类目发布页结构与属性映射参考](docs/category-layout-and-attributes-report.md)：12 个内置类目的布局、尺码表与高频下拉字段汇总。
