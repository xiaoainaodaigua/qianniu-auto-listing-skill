# ListingSpec v4 协议与断点续跑机制

## 1. 架构解耦

`v3-listing-cli.mjs` 负责从飞书/参数、本地图包、ERP 拉取原始信息，由 `v3-spec-builder.mjs` 统一产出一份标准化的 `ListingSpec v4` JSON（落盘到 `runtime/runs/<style>-<runId>/listing-spec.json`），再交给 `v3-listing-engine.mjs` 执行。

这样上层数据源（飞书 / Excel / 人工表单）与下层千牛填表引擎完全解耦。

## 2. ListingSpec v4 核心结构

- `schemaVersion`: 固定为 `4`
- `meta`: `qianniuStyle`、`feishuStyle`、`packMode`、`storeName`、`leafId`、`categoryLabel`、`brand`、`warehouseName`
- `basic`: `title`、`shoppingTitle`（<=20 字）、`outerId`、`price`
- `attributes`: 推导后的千牛文胸属性键值
- `requiredFallbacks`: 来自 `storeDefaults.requiredBraDefaults`，当某字段主候选值全部 `option-not-found` 时触发二次兜底
- `lowConfidenceFields`: 使用了兜底值的字段列表，供人工复核
- `sizeChart`: `status`、`columns`、`rangeFlags`（`[true, false, true]` 等）、`rows`
- `skus`: `colors`、`sizes`、`sizeRemarks`、`rows`（含 `code`、`available`、`clampedNegativeStock`）
- `media`: `uploadAssets`、`counts`、`certificateBinding`

## 3. 断点阶段与续跑复用规则

`checkpoint.json` 按执行顺序记录已完成的阶段（`completedStages`）：

1. `media_uploaded`：素材已上传至测试素材目录，落盘 `upload-receipt.json`
2. `editor_entered`：已通过类目页进入目标发布编辑器
3. `basic_filled`：标题、导购标题、商家编码、一口价
4. `attributes_filled`：商品属性（同会话重连直接复用；跨页重连跳过已知 `option-not-found` 的 `attributesSkipped`）
5. `skus_filled`：颜色、尺码、一口价、库存与商家编码
6. `main_media_bound`：1:1 主图、3:4 主图
7. `guide_media_bound`：透明底图、白底图
8. `sku_images_bound`：SKU 颜色图
9. `detail_bound`：详情页切片长图
10. `certificate_bound`：吊牌/水洗唛/合格证
11. `size_chart_saved`：尺码表抽屉保存
12. `finalized`：全页核对与截图落盘（`final-receipt.json`）

使用 `-ResumeRunId <runId>` 时：
- 自动重连原 Ego 工作空间（若原空间不存在则新建续填空间并继续复用本地 `erp-stock.json`、`listing-spec.json` 与 `upload-receipt.json`）。
- 若仍在同一编辑器会话（`performance.timeOrigin` 未变）且 `attributes_filled` 已完成，直接跳过属性重填。
- 若发生了页面刷新/重建，也会跳过 `checkpoint.attributesSkipped` 中已标记 `option-not-found` 的选项，不再重复弹窗搜索。
