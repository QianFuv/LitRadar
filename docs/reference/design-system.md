# 前端设计系统

本文档说明当前实现中的设计变量（token）、基础组件、应用框架、布局和无障碍约定。修改界面时先复用这里的语义变量和组件，再核对实现来源：

- [设计 token](../../apps/client/frontend/lib/theme.stylex.tsx)：`stylex.defineVars` 定义的颜色、阴影与行高
- [全局样式](../../apps/client/frontend/src/globals.css)：字体、元素重置、Animate UI 依赖的 `relative` / `sr-only` 工具类、skip link、滚动条和全局行为
- [根布局](../../apps/client/frontend/src/app.tsx)、[根级上下文](../../apps/client/frontend/src/providers.tsx)：根文档、主题和根级无障碍
- [基础组件目录](../../apps/client/frontend/components/ui)：组件变体
- [应用框架](../../apps/client/frontend/components/shell)：导航轨、手机底栏与账号头像
- [阅读工作区](../../apps/client/frontend/components/feature/workspace-shell.tsx)：列表栏、阅读台与详情面板
- `apps/client/frontend/src/routes/*.tsx` 与业务组件：真实布局和响应式用法

前端开发流程见[前端包说明](../../apps/client/frontend/README.md)。

## 系统层次

| 层            | 职责                                                                                 |
| ------------- | ------------------------------------------------------------------------------------ |
| 语义 token    | light/dark 的背景、文字、交互、边框、状态色，以及阅读桌面与导航轨表面                |
| StyleX 样式   | 组件文件末尾的 `stylex.create` 引用 `colors.*` / `shadows.*`，经 `stylex.props` 应用 |
| UI primitives | Button、Badge、Card、Dialog、DropdownMenu、Input、Select、Popover 等                 |
| 应用框架      | `AppFrame`（导航轨 + 主区域 + 手机底栏）与 `WorkspaceShell`（列表栏 + 阅读台）       |
| 业务组件      | 检索、收藏、周报、征稿、关系图、设置和管理页面的组合与少量场景色                     |

优先复用语义 token 和 UI primitive。业务层统一使用 info、success、warning 和 destructive 语义 token 表达状态；结构文字、背景、边框和 hover 同样使用语义 token，不在页面中硬编码色阶。

## 字体

有效字体链由 `globals.css` 决定：

| 内容                                          | 字体链                               |
| --------------------------------------------- | ------------------------------------ |
| 正文、普通 UI 与 `code`、`kbd`、`samp`、`pre` | `'JetBrainsLxgwNerdMono', monospace` |

`JetBrainsLxgwNerdMono` 是正文、控件、标题、文章内容、设置/管理页面和代码区域的统一首选字体。`apps/client/frontend/assets/JetBrainsLxgwNerdMono-Regular/result.css` 通过 344 个本地 WOFF2 分片提供 400 字重，`apps/client/frontend/assets/JetBrainsLxgwNerdMono-Bold/result.css` 通过 324 个本地 WOFF2 分片提供 700 字重；两套生成样式都保留生成器、版权与 OFL/MIT 授权元数据，按 Unicode range 引用字体并为每个 `@font-face` 使用 `font-display: swap`。根布局不加载 Google 托管字体，字体链只在本地字体缺失时回退系统 `monospace`；正文与代码继续启用 `'liga' 1`。

字体只有 400 与 700 两个字重：`fontWeight` 500 实际渲染为 400，600 渲染为 700；需要强调时直接使用 700。这套等宽中文字体的粗细差异较小，因此检索命中词同时使用粗体与 info 浅蓝底，不能只靠字重表达。

字号阶梯中除不尽的无单位行高（xs、sm、lg、2xl）放在 `lib/theme.stylex.tsx` 的 `lineHeights` token 中，保持 `calc()` 精确比值；直接写在样式里会被构建四舍五入到五位小数，使文字产生亚像素偏移。

可读性通过字号、行高与版面调整，不替换字体：

| 层级           | 约定                                                      |
| -------------- | --------------------------------------------------------- |
| 列表标题       | 14.5 px、行高 1.5、粗体，最多三行                         |
| 列表元信息     | 12 px；作者单行截断，期刊粗体后接卷期与日期               |
| 列表摘要       | 12.5 px、行高 20 px，最多两行                             |
| 阅读台标题     | 22 px（`2xl` 起 26 px）、行高 1.35、粗体，字距 -0.01em    |
| 阅读台摘要正文 | 15 px、行高 1.95，`text-wrap: pretty`，阅读栏最宽 42 rem  |
| 页面标题       | 列表栏 18 px 粗体；设置分区 20 px 粗体；登录页 28 px 粗体 |

## 主题

ThemeProvider 使用 `attribute="class"`、`defaultTheme="system"` 和 `enableSystem`：

- 首次渲染跟随操作系统主题。
- 账号菜单提供 system/light/dark 单选项，设置中心「常规」提供同样的选择。
- light/dark 是持久化的显式选择；system 会继续响应系统偏好变化。
- `index.html` 声明 `<meta name="color-scheme" content="light dark">`，light/dark 的 `theme-color` 分别为 `#f6f6f6` 与 `#141414`。

### 核心颜色

颜色 token 定义在 `lib/theme.stylex.tsx` 的 `colors` 中，每个值是一组 `light-dark()`。next-themes 和 `public/theme-init.js` 在根元素上设置 `color-scheme`，token 随之切换，组件不需要 dark 条件样式。黑白中性灰构成结构，蓝色是唯一强调色（主按钮、选中、焦点与当前导航指示）。结构 token 保持近中性灰；成功、警告、错误和信息只用于状态语义，并始终配合文字、图标或 ARIA。

| Token                                 | Light                         | Dark                          | 用途                           |
| ------------------------------------- | ----------------------------- | ----------------------------- | ------------------------------ |
| `background`                          | `#f6f6f6`                     | `#141414`                     | 页面、列表栏与浮层底           |
| `foreground`                          | `#27272a`                     | `#f5f5f5`                     | 主文字                         |
| `card / popover`                      | `#fbfbfb`                     | `#1b1b1b`                     | 卡片与浮层表面                 |
| `canvas`                              | `#f6f6f6`                     | `#141414`                     | 阅读台占位、少量次级底色       |
| `paper`                               | `#f8f8f8`                     | `#1b1b1b`                     | 征稿纸张表面                   |
| `primary`                             | `#1b4ed8`                     | `#346bf1`                     | 主按钮、选中开关与复选框       |
| `primaryHover / primaryPressed`       | `#3160db / #1740b0`           | `#3061d9 / #2a55c0`           | 主操作悬停与按下               |
| `primaryText`                         | `#1b4ed8`                     | `#51a2ff`                     | 链接与强调文字                 |
| `secondary / muted`                   | `#f3f3f3`                     | `#1b1b1b`                     | 次级与弱表面、搜索框底、工具条 |
| `mutedForeground`                     | `#696973`                     | `#8e8e8e`                     | 辅助文字                       |
| `accent / accentPressed`              | `#ededee / #e4e4e6`           | `#1e1e1e / #262626`           | 悬停与按下                     |
| `border`                              | `#e0e0e3`                     | `#242424`                     | 分隔线                         |
| `input / inputHover`                  | `#d0d0d4 / #b8b8bd`           | `#2a2a2a / #3a3a3a`           | 控件轮廓与悬停                 |
| `ring`                                | `#1b4ed8`                     | `#346bf1`                     | 键盘焦点                       |
| `rail / railHover / railBorder`       | `#efefef / #e9e9ea / #e0e0e3` | `#1c1c1c / #2c2c2c / #2b2b2b` | 导航轨表面、悬停与分隔         |
| `railForeground / railActive`         | `#676771 / #27272a`           | `#a3a3a3 / #f1f3f7`           | 导航轨图标与当前项             |
| `info / infoForeground`               | `#dbe1f2 / #1b4ed8`           | `#1b2440 / #51a2ff`           | 选中行、已应用筛选与命中高亮   |
| `success / successForeground`         | `#ecfdf3 / #166534`           | `#0f2a1c / #6ee7a0`           | 开放获取、征稿中、成功         |
| `warning / warningForeground`         | `#f7efe2 / #b54b00`           | `#3b2a11 / #ffb900`           | 收藏与警告                     |
| `destructive / destructiveForeground` | `#c10007 / #ffffff`           | `#fb414a / #141414`           | 错误文字与危险按钮             |
| `destructiveHover`                    | `#a10006`                     | `#ff6467`                     | 危险按钮悬停                   |
| `destructiveRing`                     | destructive 20%               | destructive 40%               | 无效输入与危险按钮的焦点环     |

`successBorder` 和 `warningBorder` 提供配套状态边框。`globals.css` 只能写字面量的规则（`body` 底色与文字、默认边框色、滚动条、skip link）重复对应 token 的 `light-dark()` 值，`tests/default-chrome-theme.test.tsx` 保证两边一致。滚动条保持中性灰。`public/litradar-icon.svg` 是品牌图像，出现在导航轨顶部、登录页与 favicon；账号头像使用用户名首字母。CNKI 二维码属于内容资产，保持原色与必要的白底。独立根错误页不能依赖失效的根样式，使用对应深色值作为内联后备。

## 圆角

圆角直接写在样式里，常用值：

|    值 | 常见用途                       |
| ----: | ------------------------------ |
|  4 px | 复选框、紧凑标记               |
|  6 px | 紧凑按钮尺寸、内嵌行           |
|  8 px | 按钮、输入框、选择器、菜单项   |
| 12 px | 卡片、浮层、搜索框、导航轨项   |
| 16 px | 居中对话框、征稿纸张、设置面板 |

筛选胶囊、收藏夹标签、Badge、头像和滚动条使用全圆角。

## 阴影与边框

| Token                | 定义                         | 用途                                     |
| -------------------- | ---------------------------- | ---------------------------------------- |
| `shadows.vercelRing` | `input` 色 1 px 外环         | outline Button、Input、Select 等控件轮廓 |
| `shadows.vercelCard` | 边框外环 + 1 px/2 px 轻阴影  | skip link 与少量卡片表面                 |
| `shadows.paper`      | 细外环 + 8 px/24 px 柔和投影 | 仅用于少量选择卡片的悬停，页面表面不使用 |
| `shadows.overlay`    | 细外环 + 12 px/32 px 投影    | Dialog、Popover、Select、DropdownMenu    |

只在一个主题出现的阴影层在另一主题用透明色占位，因此每层只需一个 `light-dark()`。

表面层级：所有页面主体使用 `background` 底色，列表栏、阅读台、设置与管理内容处在同一平面，只用 1 px 细线分隔；阴影与浮起只留给浮层（菜单、对话框、弹出面板）。这一处理参照 Apple HIG 的分栏视图与 Linear 的界面改版：两栏平铺、导航调暗、强调色克制。

## 基础组件

### Button

外观变体：`default`、`destructive`、`outline`、`secondary`、`ghost`、`link`；尺寸：`xs`、`sm`、`default`、`lg` 与 `icon-xs`、`icon-sm`、`icon`、`icon-lg`。

Button 统一使用 8 px 圆角、禁用态 opacity、有限属性 transition 和 3 px `focus-visible` ring。非 link 按钮在按下时使用 `scale(0.96)`，未禁用时启用；`static` 可关闭按压缩放，用于搜索清空、关闭按钮等需要保持锚点稳定的操作。图标按钮必须提供可访问名称。

### Badge

Badge 默认全圆角、11 px 文字，支持 `default`（info）、`secondary`、`success`、`warning`、`destructive`、`outline`、`ghost` 和 `link`。开放获取用 `success`，预发表用 `outline`，追踪文件夹用 `default`。

### Card

Card 只用于管理面板：每张卡片是一个透明的扁平分区，header 仅读屏可见（分类标题已在外壳中显示），避免在内容面板里再嵌一层卡片。

### 表单与浮层

| 组件              | 实现约定                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| Input             | Base UI Input；36 px 高、8 px 圆角、shadow ring、移动端 16 px 字号、3 px focus ring                  |
| Field             | Base UI Field 关联控件与错误；错误为 12 px `destructive` 文字、`role="alert"`，控件带 `aria-invalid` |
| NumberInput       | Base UI NumberField，与 Input 同样式；不显示千位分隔，空值为 `null`                                  |
| Checkbox / Switch | Base UI 状态属性（`data-checked` / `data-unchecked`）驱动颜色、焦点和禁用态；Switch 为 20 × 36 px    |
| Select / Popover  | Base UI portal、12 px 圆角与 `shadows.overlay`；内容限制在可用高度内                                 |
| DropdownMenu      | `components/ui/dropdown-menu.tsx` 统一菜单表面、菜单项与危险项样式                                   |
| Skeleton          | muted pulse；文章列表使用与条目同构的 `ArticleListSkeleton`                                          |
| StateMessage      | 无边框的空态/错误/成功/警告：圆角图标块 + 粗体标题 + 说明，配合 live-region role                     |

Button、CopyButton、菜单项和 Select 通过 `IconStyleProvider` 给内部图标默认样式（16 px、不收缩、不响应指针；菜单项与 Select 再加 muted 颜色），图标自己的 `xstyle` 排在其后、可以覆盖。

浮层的 Portal 容器统一使用 `components/ui/popup-layer.tsx` 的 `popupLayerStyle`（`z-index` 50 的层叠上下文）。Base UI 把 modal 浮层的外部点击遮罩渲染在定位器旁边而不是里面，没有这一层时，带 `z-index` 的应用区域（列表栏头部、导航轨）会盖在遮罩之上，继续响应悬停和点击。筛选栏的所有面板（数据库、发表时间、评级、期刊、领域）都是 modal：面板打开时只有它的胶囊和选项高亮，其他控件不响应指针，同一时刻只有一个高亮项。

Select、MultiSelect、Combobox 与 DropdownMenu 的选项高亮由 Animate UI 的滑动高亮面绘制：选项自身的 `[data-highlighted]` 底色只是高亮面读取的颜色来源，Animate UI 随即把它清为透明。因此这些选项只过渡文字颜色、不过渡 `background-color`，否则被清除的底色会用 200 ms 慢慢褪去，指针快速划过时旧选项的底色还没消失、高亮面已经滑到新选项，同时出现一快一慢两个高亮。高亮面以 `z-index: -1` 画在选项文字下方，前提是选项本身不形成层叠上下文：虚拟列表的行（期刊列表）用 `top` 定位而不用 `transform`，否则每行各自成为层叠上下文，DOM 中靠后的行里滑动的高亮面会盖住它经过的前面各行的文字。`tests/e2e/local-fixtures.spec.tsx` 的快速划过用例在指针上下划过、键盘移动和滚动时逐帧检查期刊与领域列表：始终只有一个高亮行，且没有任何选项文字被高亮面盖住。

所有成组的可悬停控件共用同一种滑动悬停高亮。弹层列表（Select、MultiSelect、Combobox、DropdownMenu、账号菜单）用 Animate UI primitive 内置的选项高亮；页面内的控件组用 `components/ui/hover-highlight.tsx`：`HoverHighlightGroup` 包住一组控件，控件加上 `hoverHighlightItemProps`（Animate UI sidebar `Highlight` 的 `data-sidebar="menu-button"` 约定）。两者是同一套高亮引擎：读取控件自己在 `:hover`（`@media (hover: hover)`）下的底色与圆角作为高亮面，用同一个弹簧在控件之间滑动，所以颜色和圆角跟随各控件；触屏点按不会留下悬停面。目前覆盖筛选胶囊栏（检索、周报、征稿）、导航轨与设置/管理入口、收藏夹标签与收藏夹工具栏、设置/管理分类、文章操作工具栏、收藏弹层的收藏夹列表、发表时间预设卡片、征稿期刊目录（分组标题与期刊行）、关系图的候选文章与节点、关系图工具栏、相关文章、关系图收藏列表和推送数据库列表。

使用约束：

- 加入高亮的控件不过渡 `background-color`（`Button` 带上该属性时自动去掉），理由同上。
- 高亮面放在控件的父元素里、`z-index: -1`，组本身是 `position: relative` 加 `isolation: isolate`；控件的父元素不能形成层叠上下文，否则滑动中的高亮面会盖住它经过的文字。
- 横向滚动的组（筛选胶囊栏、收藏夹标签）放在 `ScrollFade` 滚动容器里面一层：`ScrollFade` 观察滚动容器的每个直接子元素，高亮面如果是其中之一，打开的胶囊因选择摘要变宽时会触发 ResizeObserver 循环。
- 同时是 Animate UI 选中面 `HighlightItem` 子元素的控件（导航轨链接、收藏夹标签）用 `selectionHighlightChildProps`：`HighlightItem` 会给子元素写入 `data-disabled="false"`，悬停高亮会把任何 `data-disabled` 当作禁用。
- 带动画图标的导航链接、入口和分类标签，图标设为不响应指针：图标第一次触发时会从静态 svg 换成动画 svg，替换若发生在按下与抬起之间，浏览器不会派发 click。
- 搜索建议是 Base UI Autocomplete，焦点留在输入框，悬停高亮无法跟随方向键；这里改用 Animate UI `Highlight` 的 parent 模式，值跟随 Base UI 当前高亮的建议，指针和方向键都会滑动。parent 模式始终只有一个高亮面；children 模式在快速切换时会留下多个仍在淡出的副本。
- 不加滑动高亮：文章卡片（多行大卡片，列表项带进入动画的 `filter`，各自形成层叠上下文，滑动面会盖住相邻卡片文字；选中卡片已用 `accent` 底色）、成对的行内操作按钮与对话框底部按钮（混有填充色和危险色按钮）、单独的控件，以及手机底栏和分段控件（悬停只改文字颜色，分段控件的选中面本来就会滑动）。

`tests/e2e/local-fixtures.spec.tsx` 的 `slides one hover highlight across in-page control groups` 在上述大部分控件组中快速来回划过，逐帧检查：始终只有一个高亮面、确实发生了滑动、没有文字被盖住、控件不过渡 `background-color`；搜索建议另外检查方向键移动。`resizes an open filter pill without resize observer loops` 检查打开的胶囊改变宽度时没有 ResizeObserver 循环。

Animate UI `Highlight` 在 children 模式下只给高亮面设置 `position: absolute`，尺寸由调用方提供，样式必须包含 `inset: 0`（或明确的 inset 值），否则高亮面为零尺寸，依赖它作底色的选中项（如收藏夹标签的浅色文字）会看不见。

Checkbox 的轮廓使用 inset shadow，键盘焦点环也在控件内部绘制，避免 `content-visibility: auto` 的绘制裁剪截断边缘。

### Dialog 形态

`DialogContent` 通过 `placement` 选择形态，overlay 为不透明度 40% 的黑色遮罩（不使用 backdrop 模糊，避免全屏层滚动时逐帧重绘）：

| placement  | 用途                          | 形态                                                                                         |
| ---------- | ----------------------------- | -------------------------------------------------------------------------------------------- |
| `center`   | 确认、新建/重命名、公告、表单 | 居中、16 px 圆角、48 rem 宽起最宽 36 rem，右上角关闭按钮                                     |
| `right`    | 窄屏文章详情、征稿详情        | 手机全屏；48 rem 宽起为右侧面板（默认 46 rem，阅读工作区改用停靠阅读台的宽度），顶部关闭按钮 |
| `bottom`   | 手机端筛选面板与期刊选择      | 底部抽屉、顶部拖拽条、底部「完成」按钮                                                       |
| `takeover` | 设置中心、管理面板            | 全屏页面式外壳，顶部标题栏与分类标签                                                         |
| `left`     | 保留的左侧抽屉                | 左侧 320 px                                                                                  |

居中对话框的关闭按钮距上、右边缘各 16 px，命中区为移动端 44 × 44 px、桌面 40 × 40 px，与普通按钮同圆角。侧滑面板与全屏外壳的关闭按钮位于顶部栏，移动端同样为 44 px。

## 应用框架

`AppFrame` 由受保护布局挂载，包含三部分：

- **导航轨**（`md` 及以上）：64 px 宽的浅灰竖条（深色模式近黑），右侧 1 px 分隔线，比内容更暗淡以突出正文。顶部是品牌图像链接，中部是「检索 / 雷达 / 收藏 / 周报 / 征稿 / 关系」六个图标加短标签的链接，当前项使用 `rail-hover` 底色、深色图标和左侧 3 px 蓝色指示条；底部依次为设置中心入口、管理面板入口（仅管理员）和账号头像。链接保留 `aria-label`、`title` 与 `aria-current="page"`。
- **主区域**：`<main id="main-content">` 占满剩余宽度，内部由各工作区自行分栏与滚动。
- **手机底栏**（`md` 以下）：固定在底部的七栏标签：六个工作区加「我的」（账号菜单），高 56 px 并加上 safe area 内边距。

导航直接读取工作区路由 search 中的 `view` 参数。工作区链接以精确匹配判定激活状态，避免不带参数的「检索」链接在其他工作区也被标为当前页。

账号菜单是一个组件，有两种触发位置：导航轨（`placement="rail"`，菜单向右弹出）和手机底栏（`placement="tab"`，菜单向上弹出）。菜单只承载账号级动作：打开设置中心、外观主题三选一、管理员的管理面板入口，以及 destructive 语义的退出登录。设置与管理链接保留当前 pathname 和 query，并用一次性标记让外壳关闭后把焦点归还给发起控件。服务端会话撤销未确认的提示通过 portal 固定在右下角（手机端在底栏之上）。

## 阅读工作区

`WorkspaceShell` 是检索、雷达、收藏、周报、征稿和关系图共用的两栏布局：

- **列表栏**：`xl` 以下占满宽度。顶部 `workspace-list-header` 固定，放置页面标题、搜索框和筛选胶囊；下方 `#results-scroll-container` 独立滚动，底部留白避开手机底栏（含 safe area）。征稿目录使用 `isListSelfScrolling`，由分组列表各自滚动。
- **阅读台**（`xl` 即 1280 px 及以上）停靠在列表右侧，按 `emphasis` 分配宽度：
  - `emphasis="list"`（检索、收藏、周报）：列表与详情栏按 3 : 2 弹性分配（1440 宽时约 826 px 与 550 px）。列表是页面主体；详情栏与列表同为 `background` 底色，以左侧分隔线区分，内容直接排版、不加卡片，详情较短时下方自然留白而不显空洞。`shouldAutoSelectFirst` 让详情栏在进入页面、切换筛选或数据库后自动显示列表第一篇。
  - `emphasis="reader"`（征稿）：期刊目录固定 460 px（`2xl` 起 520 px），右侧阅读台用细线分段呈现期刊抬头与各条征稿。
  - 列表为空或加载失败时显示雷达图形、引导文字与快捷键提示（`ReaderPlaceholder`）。
- **窄屏**：没有阅读台。文章条目点击后以右侧面板打开详情；征稿通过 `reader` 属性提供详情内容，点击期刊后以同样的面板打开。右侧面板与它替代的阅读台同宽：宽度取 80 rem 断点处停靠阅读台的宽度（`workspace-shell.tsx` 的 `readerSheetWidths`：文献页为扣除 4 rem 导航轨后的 2 / 5，即 30.4 rem；征稿为 76 rem 减去 460 px 目录），并始终在左侧留出至少 5 rem 页面；手机端仍为全屏。

阅读台中的文献详情是「工具栏 + 正文」：顶部 56 px 吸顶工具栏承载收藏、复制信息、查看摘要页、获取全文（无边框 ghost 按钮），按钮始终排成一行，完整文字放不下时改用短文字（如「复制」「摘要页」「全文」「登录」）；从相关文章进入时，工具栏上方多一条 40 px 的「返回上一篇 · 原文标题」导航条，下方正文居中、最宽 42 rem；列表选中项使用中性的 `accent` 底色。

文章条目通过 `ArticleReaderContext` 与阅读台协作：停靠模式下点击条目只记录选中项，条目自身把 `ArticleDetailPane` 通过 portal 渲染进阅读台；条目卸载（如切换筛选或数据库）时释放选中状态，随后由自动选中显示新列表的第一篇。非停靠模式与测试环境下，条目回退为对话框行为。

键盘快捷键在可编辑控件、菜单和对话框之外生效：`/` 聚焦当前页面的搜索框（带 `data-workspace-search`），`J` / `K` 在带 `data-reader-item` 的条目之间移动焦点并在停靠模式下切换阅读内容，`Enter` 或空格打开当前条目。

仅检索工作区在可用宽度大于 76 rem 时启用分隔条。默认布局保持原来的 3∶2。拖动或使用左右键调整，两栏均保留停靠断点下的最小宽度。Home 和 End 跳到边界，双击或按 Enter 恢复默认。调整后的比例保存在本机，缩窄窗口时只约束本次显示。

### 文章条目与详情

检索结果用蓝线指示正在阅读的文章，命中标签说明标题、摘要、作者、DOI 或 PMID 中实际可见的匹配。摘要从命中处附近截取，点片段定位原文。沿相关文章返回时恢复上次阅读位置和焦点。移动端左滑暂存、右滑标为已读，行内按钮提供等效操作，完成后可撤销。详情底部提供上一篇、收藏和下一篇，允许跨页连续阅读。

`ArticleDialogCard` 是整行可点击的条目：标题、作者（单行截断，`title` 提供完整列表）、期刊（粗体）· 卷期 · 日期与开放获取/预发表 badge、两行摘要。整行是详情入口，支持 Enter、空格与可见焦点环；拖选正文与条目外的复选框不会打开详情。悬停使用半透明 `accent`，选中行使用中性 `accent` 底色。

详情（`ArticleDetailPane` 与窄屏的 `ArticleDetailDialogContent` 共用同一内容）依次为：期刊与卷期日期描述行、标题与复制标题按钮、状态 badge、作者、撤稿提醒、操作组（收藏、复制信息、摘要页、全文、数据源登录、业务附加操作）、摘要、「文献信息」与「相关文章」。

「文献信息」只列描述行没有的字段：页码、ISSN、期刊评级（UTD / ABS / FMS / FMS 中国）、学科领域、DOI、PMID；期刊字段来自 `GET /api/journals/{id}`，缺失的行直接省略。DOI 与 PMID 只以可选中的纯文本显示，不生成外部直链；访问入口只使用服务端路由。

「相关文章」在区块进入视口附近时才请求 `GET /api/articles/{id}/related?limit=6`，召回与排序规则见 [API 参考](api.md)。每条只显示标题与期刊 · 日期；点击后在同一详情中打开并提供「返回上一篇」。

在收藏夹中，收藏按钮是一键切换（`aria-pressed`，「已收藏」/「收藏」），取消后条目保留在当前列表中，便于立即撤销。操作在 `md` 以下显示为 44 × 44 px 的纯图标按钮，桌面恢复文字。收藏按钮为两种文字状态预留相同宽度，选中色使用 warning 语义 token。

搜索的 loading、error、empty 和 results 只在列表级状态边界交叉淡入淡出；错误与空态使用 `StateMessage`。列表边界之外只保留一个即时更新的 live region。长结果不逐条应用 presence、layout 或 stagger，继续保留 `content-visibility-card` 与 Intersection Observer sentinel；不显示精确结果总数。

### 筛选与检索历史

检索的数据库、发表时间、期刊评级、期刊和领域以一行轻量控件放在搜索框下方（`SearchFilters`）。共享实现位于 `filter-pill.tsx`：

- `DatabasePill`：数据库选择控件，内部是 Base UI Select，用于检索、周报和征稿的数据库选择。
- `FilterFacet`：普通胶囊，`md` 起以浮层打开面板，`md` 以下以底部抽屉打开并提供「完成」按钮。面板标题区带说明与单项「清除」。
- `FilterOptionRow`：复选行，整行可点，右侧显示数量。

未应用时胶囊显示维度名；已应用时显示摘要并使用 info 底色粗体样式。可访问名称为「维度：摘要」，多选时读作「已选 N 项 / 本 / 个」。有已应用筛选时末尾出现「清除筛选」（title「清空全部筛选」），只清除领域、期刊、评级与时间，保留检索词和数据库。发表时间面板提供「不限 / 近 1、3、5 年 / 自定义范围」单选组（`role="radio"`），自定义时显示起止年月选择。期刊选项只在面板打开后构建，大量选中项用 Set 判断成员关系。

检索筛选栏在 40 rem 起单行横向滚动。窄屏保留数据库和带已选数量的「筛选」入口。检索历史按查询与条件区分，回选时恢复数据库和条件。切库保留当前检索词，同库同词下零结果时可撤销上一次筛选。可滚动的面板列表左侧至少留 3 px 给焦点环，右侧至少留 8 px 避开滚动条。

### 雷达、暂存与对比

- **今日雷达**（`?view=radar`）可切换已有推荐批次与暂存文章，并可进入周报、追踪夹和推送设置。打开时只读取已有综述和文献，检索仍为默认入口。
- **暂存篮**随账号在设备间同步，在非空时显示篇数。勾选文献可导出或批量收藏，选中两篇可并排比较。第一篇固定为基准，第二篇可切换。对比只展示已收录的元数据和摘要，缺失字段标明未收录。收藏夹也支持只导出所选文献。
- **征稿日程**按首次投稿门槛分为 7 天内、8 至 30 天、31 至 90 天、90 天后、未注明截止日与时间待确认。优先使用来源时区，缺失时使用 UTC。关注仅保存在本机，按服务端、账号与数据库隔离。窄屏选择期刊后才加载公告正文。

### 收藏、周报与征稿

- **收藏**：列表栏顶部依次为标题与「新建」、可横向滚动的收藏夹标签（当前项为深色胶囊，追踪文件夹带雷达图标）、当前收藏夹工具条（名称、篇数、追踪 badge、导出浮层、管理菜单：设为追踪 / 重命名 / 删除）。条目上方是吸顶的选择栏，勾选后才展开目标收藏夹选择与「移动所选」「删除所选」。重命名使用独立的小对话框。
- **周报**：标题与统计窗口、数据库数与新文章数，下方为周报内检索框、数据库胶囊和期刊选择胶囊（单选，选中后自动收起）；列表顶部有当前期刊的说明条。
- **征稿**：列表栏是期刊目录（正在征稿 / 当前未征稿 / 暂未适配分组，含刊名与 ISSN 搜索），阅读台显示期刊抬头纸张与征稿公告纸张。公告的投稿范围与要求位于独立的键盘可滚动区域（最高 288 px），时间安排在宽屏时位于右侧栏。目录加载失败时，错误与重试只出现在列表栏，阅读台显示中性占位。
- **关系图**（`?view=relations&db=…&article=…`）：以一篇文章为中心的交互网络，由 React Flow（`@xyflow/react`）绘制，节点位置由 d3-force 力导向模拟计算，布局力与冷却规则以 `lib/relation-graph.tsx` 为准。列表栏是可平移、缩放的画布。节点是圆点加单行标题（标题在圆点下方），不用卡片：中心文章为较大的实心圆点，已展开节点为实心圆点，未展开节点为空心圆点，选中节点为蓝色。连线为同向微弯的弧线；已在图中的文章不重复出现，改用虚线弧线连接。拖拽节点后它固定在放下的位置（中心文章始终固定），头部「重新排列」清除所有固定点并重新布局。指针悬停或键盘聚焦（仅 `:focus-visible`）节点时在旁边显示浮窗，列出完整标题、作者、期刊 · 日期和摘要前几行；按下、拖拽节点或平移画布期间浮窗关闭。圆点右侧的 +/− 按钮展开或收起它的相关文章（每次 6 篇）。点击节点在阅读台显示详情，窄屏以侧滑面板显示。头部可切换「网络 / 三维」。三维模式按发表年份分层，支持触控旋转、方向键调整视角、加减键缩放和 Home 复位。节点保留可访问名称和键盘操作。连线表示文本相关性，共同题名词仅供核对，不能据此推断引用关系。图最多 80 篇，当前图连同节点位置和固定点保存在 sessionStorage；没有记录时显示检索框挑选中心文章。文章工具栏右端的「关系图」按钮以该文章为中心打开此页。

## 设置中心与管理面板

所有已认证页面都从当前 pathname 的 `settings` query 打开设置中心，从 `admin` query 打开管理面板，分类 id、互斥规则和未知值处理见[前端包说明](../../apps/client/frontend/README.md#路由)。两者共用无业务状态的 `SectionedDialogFrame`：

- 使用 `takeover` 形态覆盖整个视口，左右两栏。
- 左侧分类栏（`md` 起，宽 256–288 px）：顶部「← 返回」关闭按钮，中心名称与副标题，竖排分类列表（当前项为 `accent` 底、粗体，底色由 Animate UI Tabs 的指示层滑动），底部可放 `sidebarFooter`（设置中心显示当前账号）。
- 手机端同一侧栏变为顶部区域：中心名称、右上角关闭按钮、横向滚动的分类胶囊（当前项为深色胶囊），右侧渐隐提示可滚动。分类导航是 Animate UI 封装的 Base UI Tabs：一个 `tablist`，每个分类是 `tab`，当前项 `aria-selected="true"`；方向键在分类间移动焦点（宽屏纵向、手机横向），`Enter` 或空格切换分类，内容区是对应的 `tabpanel`，由分类名命名。
- 右侧内容区为 `background` 底色，`contentWidth` 控制版心：设置中心 `narrow`（48 rem），管理面板 `wide`（64 rem）。顶部是当前分类的大标题与说明，下方为带 `role="region"` 的内容。
- 管理面板中各卡片自带的标题区改为仅读屏可见，避免与分类标题重复。
- 打开时焦点落在外壳容器本身；关闭后焦点归还给发起控件。

### 分组列表语言

设置与管理内容统一使用 `components/settings/settings-section.tsx` 中的分组列表原语：

| 原语                | 作用                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SettingsSection`   | 一个分区：小标题与说明在上（`SettingsSectionHeader`），相邻分区间距 40 px                                                                                                 |
| `SettingsGroup`     | 平铺分组：上下 1 px 细线，子项之间细分隔（`settingsGroupItemStyle`，`SettingsRow` 与 `SettingsGroupBody` 自带，其他直接子项显式传入），左右外扩以让行内文字与分区标题对齐 |
| `SettingsRow`       | 行：左侧标签（传 `htmlFor` 时为 `<label>`）与说明，右侧控件；`isStacked` 时控件在下方占满宽度                                                                             |
| `SettingsGroupBody` | 面板中的自由内容区                                                                                                                                                        |
| `StatusPill`        | 带圆点的状态标签，tone 为 neutral / success / warning / danger / info                                                                                                     |

面板底部的操作区使用 40% 不透明度的 muted 底条，主操作在右，破坏性操作为左侧红色 ghost 按钮。各分区的具体形态：

- **常规**：主题以界面缩略图卡片呈现（跟随系统为斜切的明暗双拼），下方是单选圆点与说明。
- **文献追踪**：顶部四步流程条；追踪文件夹为「当前文件夹 + 新建」两行；关键词与研究方向使用芯片与输入合一的标签输入框；推送数据库为逐行复选并带范围进度条；主/备 AI 配置是带深色图标块标题的行式表单，密钥状态用 `StatusPill`。
- **通知与推送**：推送方式为两张单选卡片（`role="radiogroup"`），PushPlus 参数为行式表单；手动推送以大号数字展示本周可推送数量。
- **数据源**：CNKI 连接卡，头部图标与状态胶囊，三栏元数据，扫码区带步骤说明。
- **账号与安全**：头像资料头、行式改密表单、票券样式的邀请码（虚线框、使用进度条、状态胶囊）。
- **访问令牌**：令牌列表行（图标、名称、过期时间、剩余天数胶囊、撤销按钮），新建对话框的有效期为分段控件。
- **管理面板**：概览以大号总量数字、细线网格统计和数据库占比条呈现；负载以分段控件切换时段与类型，调用排行为可横向滚动的表格，每小时趋势为每个类型一张 TanStack Charts 柱图（悬停或键盘聚焦显示提示，附可展开的数据表），检索形态为按调用加权的占比条；用户、邀请码为单一响应式列表；运行配置按分组行式呈现，生效时机与来源为小标签；Provider 顺序为带序号的有序列表；计划任务以细线状态行、任务行与最近运行时间线呈现；公告为带优先级色条的分隔行。

列表上方的统计与操作使用 `AdminListHeader`。文献追踪、通知与运行配置的保存栏 sticky 在内容滚动区底部，滚动容器设置 `scroll-padding-bottom`，避免聚焦控件被保存栏遮住。

## 检索栏与高级检索

检索页的 `SearchBar` 开启 `hasSyntaxAssist`。高级检索以可视化构建器为主，手写语法为辅：

- **高级检索构建器**（`SearchBuilderDialog`，搜索框右侧「高级」按钮或下拉面板入口打开）：每行一个条件，依次是连接方式（且 / 或 / 不含三段式切换，首行显示「检索」）、字段（全部字段 / 标题 / 摘要 / 作者 / 期刊 / DOI）、匹配方式（包含全部词 / 精确短语 / 包含任一词 / 前缀匹配）、检索词与删除按钮，可添加至 8 行。构建器不单独显示预览，条件行本身即为直观描述；「不含」条件前没有包含条件时给出提示并禁用检索。
- **生成规则**（`lib/search-builder.tsx`）：用户只填写普通文字；每个词加引号并转义内部引号，字段用 `列 : ( … )` 作用于整组，前缀写作 `"词" *`，多个条件逐级加括号组合，因此生成的检索式总是合法的 FTS5 表达式。
- **已应用条件**：用构建器检索后，搜索框下方显示条件标签（连接词 + 「字段 · 匹配 · 词」），点标签回到构建器继续编辑，点 × 移除该条件并立即重新检索；会让「不含」条件变成首个条件的移除被禁用。构建器状态按检索式记录在 `sessionStorage`，只有当前检索式与记录一致时才恢复。
- **清空**：输入框右侧的 × 等同提交空检索，清除地址栏中的检索词，列表回到未检索时的默认列表，已应用条件随之隐藏，焦点留在输入框；只修改输入而不提交时，已提交的检索保持不变。
- **下拉面板**：点击或输入时弹出，包括「改写当前输入」（精确短语、AND、OR、按标题/作者/期刊、前缀、排除，均生成合法表达式）、「最近搜索」（沿用 `litradar:v1:search_history` 与「清空」，输入时按子串过滤）和「使用高级检索构建器」入口。面板是 Base UI Autocomplete：一个 `搜索建议` listbox，三组为带标题的 `group`；方向键从输入框打开面板时落在第一项（↓）或最后一项（↑），到两端停止，`Enter` 执行高亮项，没有高亮项时提交输入，`Esc` 关闭并保留输入框焦点；底部提示本次以普通关键词还是高级语法执行。

`lib/search-syntax.tsx` 识别 FTS5 语法，`getArticles` 在请求未显式指定时据此选择 `search_mode=advanced` 或 `keywords`；语法错误返回的 `Invalid search expression` 在结果区显示为中文说明。手写语法的速查表折叠在构建器底部。周报检索只支持普通模式，因此周报页的检索栏只保留搜索历史，不显示「高级」按钮。

## 登录与错误页

登录页在 `lg` 起左右分屏：左侧浅灰品牌面板（与导航轨同色）包含品牌、主张文案、三项核心能力（全文检索、持续追踪、征稿日程）和大幅雷达线条图；右侧是表单。窄屏只显示表单与紧凑品牌。404 与路由错误页以居中的雷达图形配合标题、说明和操作按钮，背景为 `canvas`。

## 布局与响应式

| 断点（`min-width`） | 变化                                                             |
| ------------------- | ---------------------------------------------------------------- |
| 默认（手机）        | 底栏导航；列表全宽；详情为全屏面板；筛选为底部抽屉；胶囊高 44 px |
| `48rem`（768 px）   | 导航轨出现、底栏隐藏；筛选改为浮层；胶囊高 32 px；详情为右侧面板 |
| `80rem`（1280 px）  | 阅读台停靠：文献页列表与详情 3 : 2，征稿目录 460 px              |
| `96rem`（1536 px）  | 征稿目录 520 px；详情栏加大内边距与标题字号                      |

- 全视口 shell 使用 `100dvh` 高度，固定头部与滚动正文用 flex、`min-height: 0` 和 `flex: 1` 分配高度。
- 搜索框、清空、搜索、帮助、筛选胶囊、数据库胶囊、收藏夹标签与收藏操作在移动端保留至少 44 px 的实际命中高度，桌面多为 32–40 px；不使用会重叠的伪元素扩展命中区。
- 手机底栏与内容底部留白都计入 `--safe-area-inset-bottom`。
- 长列表使用独立滚动容器、原生 IntersectionObserver（`lib/use-in-view.tsx`）和 `content-visibility: auto`；结果与收藏按页渐进显示，不做虚拟滚动。
- 选项很多的选择器（期刊筛选）用 TanStack Virtual 配合 Base UI Combobox 的虚拟化模式，只挂载可见行；每个选项带 `index`、`aria-setsize`、`aria-posinset`。使用 `useVirtualizer` 的组件以 `'use no memo'` 退出 React Compiler。jsdom 没有布局，这类列表的键盘与滚动行为放在 Browser Mode 中测试。

## 无障碍与动效

根级保障：

- `<html lang="zh-CN">`；首个可聚焦元素是「跳到主要内容」链接，主区域 `id="main-content"`。
- 动效不随系统的 `prefers-reduced-motion` 偏好减弱：`MotionProvider` 以 `ReducedMotionContext` 的 `never` 让 Motion 与 Animate UI 动画保持完整，样式中也没有 reduced-motion 媒体查询。
- 滚动条同时提供 Firefox 与 WebKit 样式。

组件保障：

- 图标统一从 `components/ui/animated-icons.tsx` 引入：`AppIcon` 类型带 `canApplyXstyle` 标记，原始 lucide-react 图标（不接受 `xstyle`）不能放进图标位。
- 可访问名称包含可见文字（WCAG 2.5.3）：文章卡片以视觉隐藏的「查看文章详情：」前缀加卡片内容命名，导航短标签与全称不同时名称为「短标签 全称」，设置/管理中心侧栏关闭按钮名为「返回」。
- 状态文字用 `<output>`，分组用 `<fieldset>`，命名区域用 `<section>`，搜索表单外包 `<search>`，统计图表的 `<figure>` 以 `aria-label` 命名，内部由 TanStack Charts 绘制、带自身名称并支持键盘聚焦提示，`<details>` 数据表提供精确数值。
- 交互控件使用可见的 ring；图标按钮使用 `aria-label` 或 `sr-only` 文本。
- 加载、成功与错误反馈使用 `role="status"` / `role="alert"`。
- 展开、选中和当前状态使用 Base UI data attributes 或对应 ARIA 属性（`aria-current`、`aria-pressed`、`aria-checked`、`aria-expanded`）。
- Dialog、DropdownMenu、Select、Popover、Checkbox、Switch、RadioGroup 和分段控件（`ToggleGroup`：多选一，Base UI RadioGroup 渲染的 `radiogroup` + `radio`，方向键移动选中项，选中底色由 Animate UI Highlight 滑动）复用 Base UI 的键盘与焦点行为，`tests/browser-components/keyboard.browser.test.tsx` 在真实 Chromium 中覆盖焦点约束、Esc 关闭与方向键导航；侧滑面板关闭后焦点回到打开它的条目或期刊。
- 颜色不能作为唯一状态信号。

### 动效约定

根 `Providers` 在主题 Provider 内挂载 `MotionProvider`。业务组件只从 `components/ui/motion.tsx` 使用本地封装；变体的时长、弹簧、模糊与缩放取自 Animate UI 的 motion token（`@animate-ui/react/utils/motion` 的 `transition`、`spring`、`blur`、`scale`），不在业务代码中手写曲线：

| 变体                  | 场景                                                     |
| --------------------- | -------------------------------------------------------- |
| `SWAP_VARIANTS`       | 同一位置的短文字或图标互换，模糊淡入淡出                 |
| `REVEAL_VARIANTS`     | 列表或表单中新出现的行内内容：上移 8 px 淡入，原地淡出   |
| `PANEL_VARIANTS`      | 同一位置轮换的整块面板：旧面板模糊淡出后新面板清晰淡入   |
| `DISCLOSURE_VARIANTS` | 展开并推开后续内容的折叠区，高度、透明度与模糊同步变化   |
| `POPOVER_VARIANTS`    | 手工定位的锚定卡片从锚点弹性缩放出现                     |
| `CHIP_VARIANTS`       | 芯片或标签从一半大小弹出、缩小退出                       |
| `LIST_ITEM_VARIANTS`  | 已显示列表中新增的行清晰淡入，移除的行原地淡出并轻微缩小 |

Dialog、Popover、Select、DropdownMenu 等浮层的进出场由 Animate UI primitives 内置的 Motion 过渡提供。长结果列表不逐项错峰，控件只声明需要过渡的属性。

## 修改准则

新增或调整 UI 时：

1. 先选择语义 token，再决定是否需要场景色。
2. 先扩展现有 primitive variant，再创建新的基础组件。
3. 同时验证 system/light/dark。
4. 保留键盘焦点、可访问名称和状态角色。
5. 新工作区复用 `AppFrame` + `WorkspaceShell`；列表条目需要参与阅读台时使用 `ArticleReaderContext` 与 `data-reader-item`。
6. 运行前端包说明中的格式、类型、测试和构建检查。

token 或基础组件变化时更新本页；单个页面的业务规则应留在代码和对应功能文档中。
