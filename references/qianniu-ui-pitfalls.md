# 千牛发布页 UI 避坑指南

1. **属性下拉关闭不能乱点空白处**：
   关闭 `.sell-o-select-popup-overlay` 时，点击坐标必须避开“平台推荐值”/热词推荐胶囊，否则会自动填入非预期选项。请始终复用 `v3-ego-form.mjs` 的 `cleanupKnownPopup`。
2. **必填属性全候选失效兜底**：
   不同类目叶子的下拉词条并不完全一致（例如部分文案词 `舒适`/`防下垂` 在 `功能` 下拉中不存在）。引擎已在 `fillBraAttributesResilient` 中内置 `requiredFallbacks` 二次兜底：若主候选值全部 `option-not-found` 且读回仍为空，会自动尝试 `storeDefaults.requiredBraDefaults[key]`。
3. **透明底图 / 白底图必须校验真实 URL**：
   千牛素材选择器勾选后必须点击 `确定（1）` 并等待 DOM 出现非 `.svg` 的真实 `alicdn` 图片 URL；部分类目配置下 `whiteBg` 槽位可能在 DOM 中隐藏（`slot-hidden-in-dom`），引擎会自动跳过并记入 `skippedMedia`。
4. **合格证默认走无障碍控件快照路径**：
   不再先走易受 DPI/缩放影响的像素级工具栏定位，而是通过 `Proxy`（`label: null`）直接进入 `picker-snapshot` 路线，结合 `certificateGalleryState` 搜索并绑定。
5. **尺码表抽屉快速输入漏格重试**：
   连续 `p.fill` 偶发丢失单个单元格的值。`v3-size-chart-universal.mjs` 在首次读回后，若发现仍有空单元格且无表单报错，会自动对剩余空格补填一次并 `Tab` 触发校验后再读回。
6. **单选框与已存尺码表的必填审计**：
   `auditRequiredBlankInDom` 已兼容 `input[type=radio]:checked`、`input[type=checkbox]:checked` 以及 `#sell-field-sizeMapping` 的已保存状态（`修改尺码表` / `已设置`），避免产生误报。
