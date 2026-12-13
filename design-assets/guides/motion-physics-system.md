# Momentum 动效规范（Material 3 Expressive Motion Physics）

本规范是 Momentum 前端的**强制动效标准**，基于 Google [Material Design 3 Expressive Motion Physics](https://m3.material.io/styles/motion) 建立。所有新增页面、组件、交互状态与弹窗过渡均须遵守本规范，并由 `npm run check:motion`（已接入 `npm run lint`）自动校验。

---

## 一、核心原则

1. **Spatial（空间）与 Effects（效果）严格解耦**
   - **空间属性**（`transform`、`translate`、`scale`、`rotate`、`width`、`height`、`border-radius`、`grid-template-rows`、`inset`）使用 **Expressive Spatial 欠阻尼弹簧（damping < 1）**，带有自然物理惯性与轻微回弹。
   - **效果属性**（`color`、`background-color`、`border-color`、`opacity`、`box-shadow`、`fill`、`stroke`）使用 **Effects 临界阻尼弹簧（damping = 1）**，**严格零过冲**，避免颜色闪过头或透明度抖动。
   - 严禁把 Spatial 弹簧用于透明度或颜色，也严禁使用 `transition: all` / `transition-all` 将空间属性与效果属性混在一条曲线上。
2. **单一真相源（Single Source of Truth）**
   - 所有弹簧参数与几何常量只允许定义在 [`app/renderer/src/motion/specs.json`](../../app/renderer/src/motion/specs.json)。
   - 运行 `npm run gen:motion` 由 [`scripts/gen-motion-tokens.mjs`](../../scripts/gen-motion-tokens.mjs) 自动解析求解欠阻尼谐振子并生成 [`app/renderer/src/motion/tokens.css`](../../app/renderer/src/motion/tokens.css)；TypeScript 侧通过 [`app/renderer/src/motion/tokens.ts`](../../app/renderer/src/motion/tokens.ts) 直接导入同一份 `specs.json`。
   - **禁止手改 `app/renderer/src/motion/tokens.css`**，`npm run check:motion` 会执行 `--check` 漂移校验。
3. **禁止随意编写硬编码时长与原生缓动曲线**
   - 除经声明的连续循环装饰动画外，业务 CSS / TSX 禁止出现字面量时长（如 `150ms`、`0.2s`、`duration-200`）或原生曲线（`ease`、`ease-in`、`ease-out`、`ease-in-out`、`cubic-bezier(...)`、`linear`）。
4. **可中断与无障碍**
   - 交互过渡必须可中断（优先使用 CSS `transition` 或可取消的 Web Animations API，避免阻塞态动画锁死点击）。
   - 全局已在 `tokens.css` 与 `material-motion.css` 内处理 `prefers-reduced-motion: reduce`（弹簧时长归零、入场与折叠动画关闭）；JS 侧动画必须先调用 `motionAllowed(el)`。

---

## 二、物理弹簧速查表（`specs.json`）

| 档位 | 类别 | 阻尼比 $\zeta$ | 刚度 $k$ | 结算时长 | CSS 变量（曲线 / 时长） | Tailwind 工具类 | 典型场景 |
|---|---|---|---|---|---|---|---|
| **Fast Spatial** | Spatial | `0.6` | `800` | `420ms` | `--md-spring-spatial-fast` / `-dur` | `ease-spatial-fast` + `duration-spatial-fast` 或 `motion-spatial-fast` | 开关滑块、按钮按压回弹、小图标旋转、菜单/气泡/Toast 微位移 |
| **Track Spatial** | Spatial | `0.72` | `560` | `420ms` | `--md-spring-spatial-track` / `-dur` | `ease-spatial-track` + `duration-spatial-track` | 侧栏导航、分段控件轨道滑块（跨组长距离移动克制不越界） |
| **Default Spatial** | Spatial | `0.8` | `380` | `460ms` | `--md-spring-spatial-default` / `-dur` | `ease-spatial-default` + `duration-spatial-default` 或 `motion-spatial-default` | 弹窗容器形变、共享轴切页、侧边抽屉、折叠面板展开 |
| **Slow Spatial** | Spatial | `0.8` | `200` | `640ms` | `--md-spring-spatial-slow` / `-dur` | `ease-spatial-slow` + `duration-spatial-slow` | 大面积 / 全屏级布局与空间变换 |
| **Fast Effects** | Effects | `1.0` | `3800` | `150ms` | `--md-spring-effects-fast` / `-dur` | `transition-colors` 默认值，或 `motion-effects-fast` | 悬停底色、文字颜色、边框、阴影、状态层透明度 |
| **Default Effects** | Effects | `1.0` | `1600` | `200ms` | `--md-spring-effects-default` / `-dur` | `ease-effects-default` + `duration-effects-default` 或 `motion-effects-default` | 遮罩背景、页面内容淡入、卡片/弹窗内容显隐 |
| **Slow Effects** | Effects | `1.0` | `800` | `300ms` | `--md-spring-effects-slow` / `-dur` | `ease-effects-slow` + `duration-effects-slow` | 大面积遮罩或背景渐变切换 |
| **Exit** | Exit | — | — | `180ms` | `--md-motion-ease-exit` / `--md-motion-duration-exit` | `ease-exit` + `duration-exit` | 折叠区收起、关闭浮层、共享轴旧页离场（快速收尾、零过冲） |

几何与状态层常量：
- 按压缩放：`--md-motion-press-scale: 0.98`
- 共享轴位移：`--md-motion-axis-distance: 30px`
- 状态层透明度：`hover 0.08`、`focus 0.1`、`pressed 0.1`

---

## 三、标准写法与反例对比

### 3.1 Tailwind / TSX 组件

`app/renderer/src/index.css` 的 `@theme` 已将 Tailwind 默认过渡设为 `Fast Effects`（`150ms` + 临界阻尼零过冲），因此：

- **仅颜色 / 边框 / 透明度变化**：直接写 `transition-colors` 或 `transition-opacity`（无需再写 `duration-*` 与 `ease-*`）。
- **复合按钮 / 交互卡片（既有背景/边框变化，又有按压缩放或位移）**：使用 `.motion-surface`（内部已拆分颜色走 `effects-fast`、位移/缩放走 `spatial-fast`）。
- **图标旋转 / 展开箭头 / 小位移**：写 `transition-transform duration-spatial-fast ease-spatial-fast` 或直接用 `motion-spatial-fast`。
- **标准入场组合**：优先使用 `material-motion.css` 预置工具类，已自动拆分空间弹簧与效果淡入：
  - `motion-drawer-in`（侧边抽屉滑入）
  - `motion-card-in`（弹出卡片/气泡缩放）
  - `motion-tab-in`（页签内容微滑入）
  - `motion-toast-in`（通知条下滑入场）

```tsx
// ✅ 正确
<button className="motion-surface rounded-lg bg-surface hover:bg-surface-hover">...</button>
<svg className="transition-transform duration-spatial-fast ease-spatial-fast rotate-90" />
<div className="motion-drawer-in">...</div>
<span className="transition-colors hover:text-text">...</span>

// ❌ 禁止（会被 check:motion 拦截）
<button className="transition-all duration-150 ease-out">...</button>
<svg className="transition-transform duration-200" />
<div className="animate-[fadeIn_200ms_ease-out]" />
```

### 3.2 CSS 样式表

空间与效果属性同时过渡时，**显式拆分属性列表**：

```css
/* ✅ 正确 */
.panel-item {
  transition:
    background-color var(--md-spring-effects-fast-dur) var(--md-spring-effects-fast),
    color var(--md-spring-effects-fast-dur) var(--md-spring-effects-fast),
    transform var(--md-spring-spatial-fast-dur) var(--md-spring-spatial-fast);
}

/* ❌ 禁止 */
.panel-item {
  transition: all 0.2s ease-out;
}
```

### 3.3 Web Animations API（JS 驱动动效）

所有 JS 动画通过 [`app/renderer/src/lib/material-motion.ts`](../../app/renderer/src/lib/material-motion.ts) 获取参数，并先调用 `motionAllowed(el)`：

```ts
import { motionAllowed, motionTiming } from "../lib/material-motion";

if (motionAllowed(el)) {
  const { spatialFast, effectsDefault } = motionTiming(el);
  el.animate([{ translate: "0 8px" }, { translate: "0 0" }], { ...spatialFast, fill: "both" });
  el.animate([{ opacity: 0 }, { opacity: 1 }], { ...effectsDefault, fill: "both" });
}
```

页面/子视图切换统一使用 `animateSharedAxis()`；触发元素展开至模态容器统一使用 [`useContainerTransform()`](../../app/renderer/src/lib/container-transform.ts)。

---

## 四、优先复用的动效原语

桌面渲染层与手机 Web 共用 [控件颜色和状态](../../app/renderer/src/control-theme.css) 及 [动效参数](../../app/renderer/src/motion/specs.json)。`npm run check:motion` 同时检查两端源码。

- **菜单**使用 `.md-menu` 和 `.md-menu-item`。包含表单、列表或滑块的浮层使用 `.md-floating`，自行设置内容间距。用 `aria-selected`、`aria-checked` 或 `aria-pressed` 表达选中态，危险操作保留独立语义色。
- **下拉选择**优先复用 [Select](../../app/renderer/src/components/Select.tsx)。自定义浮层可使用 [useAnchoredPanel 和 navigateMenu](../../app/renderer/src/components/ui/menu.ts) 处理固定定位、视口边界和方向键。测量面板时使用布局尺寸，避免入场缩放影响坐标。
- **分段选择**使用 [SelectionIndicator](../../app/renderer/src/components/ui/SelectionIndicator.tsx) 和 `--md-spring-spatial-track`。Track 是 Momentum 为长距离滑动调校的弹簧。连续拖动时直接跟随指针，松手后再吸附到档位。
- **开关**复用 [Toggle](../../app/renderer/src/components/ui/Toggle.tsx)。开关手柄的位置和大小使用快速空间弹簧，轨道色使用无过冲的效果曲线。
- **折叠区**使用 `.md-fold`，将内容包在一个直接子级 `div` 中，收起时设置 `inert`。展开采用 Default Spatial，收起采用 Exit。
- **操作提示**使用 [Tooltip](../../app/renderer/src/components/ui/Tooltip.tsx)，操作结果使用 [toast](../../app/renderer/src/components/ui/Toast.tsx)。两者共用 `--md-inverse-surface` 和 `--md-on-inverse`。
- **按压反馈**由桌面端 `material-motion.css` 和手机端 `app.css` 提供。避免叠加第二次缩放。交互时长引用动效变量，让系统的减少动态效果设置生效。

---

## 五、合法例外与 `motion-allow:` 标注

以下场景不属于状态过渡，不适用物理弹簧：

1. **连续循环装饰动画**（`infinite`）：如加载旋转（`spin`）、文本跑马灯（`marquee`）、流光扫描（`shimmer`）、光标闪烁、呼吸灯、以及 `MomentumMark` 等预采样关键帧飞行循环（必须使用 `linear` 以保持预采样轨迹速度一致）。
2. **Canvas / WebGL 逐帧物理模拟**（如液态背景着色器）。
3. **无障碍关停与显式清零**：`0s`、`0ms`、`transition: none`、`animation: none`。

当必须在 CSS 或 TS/TSX 中写上述例外时，**必须在同行或上一行附加 `motion-allow:` 注释并说明原因**，否则 `npm run check:motion` 将报错拦截：

```css
/* motion-allow: continuous loop */
.spinner { animation: spin 0.8s linear infinite; }
```

```tsx
// motion-allow: continuous loop
<span className="animate-[shimmerSweep_1.4s_linear_infinite]" />
```

---

## 六、修改规范与校验命令

```bash
npm run gen:motion     # 修改 app/renderer/src/motion/specs.json 后重新生成 tokens.css
npm run check:motion   # 校验 tokens.css 同步状态 + 全量扫描动效违规（已纳入 npm run lint）
```

如需调整某个弹簧的阻尼或刚度：
1. 只修改 `app/renderer/src/motion/specs.json`；
2. 运行 `npm run gen:motion`；
3. 运行 `npm run check:motion` 与 `npm test`。
