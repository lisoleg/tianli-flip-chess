# 军旗翻翻看AI陪练（TL Flip Chess）

纯前端的**翻翻棋（暗棋）规则引擎 + AI + 手机风格图形界面**。无需后端、无需打包：直接用浏览器打开 `tl_flip_chess_web.html` 即可游玩；也可以构建成 Android APK。

## 快速开始

| 操作 | 命令 / 方式 |
|---|---|
| 游玩 | 浏览器打开 `tl_flip_chess_web.html`（自包含单文件，含全部 JS/CSS） |
| UI 自检 | 打开 `tl_flip_chess_web.html?selftest=1`，页面标题应为 `ALL PASS \| UI selftest` |
| 修改引擎后重建单文件 | `python build_single.py`（把 `index.html` + `tl_engine.js` 合成单文件） |
| 引擎回归测试 | `node test_engine.js`（192 项） |
| 双引擎对拍 | `node bench.js <局数> --vs ./<对照引擎>.js --json` |
| 本地 HTTP 预览 | `python -m http.server 8080`，然后打开 `http://127.0.0.1:8080/tl_flip_chess_web.html` |
| 构建 Android APK | `python build_apk.py` → `dist/tianli-flip-chess-1.0-debug.apk` |

## 文件

- `tl_flip_chess_web.html` — 交付主件：自包含单文件网页版
- `index.html` — 页面与 UI 源码（引用 `tl_engine.js`）
- `tl_engine.js` — 规则引擎、公开信息信念池、启发式 AI 与 α-β 搜索
- `test_engine.js` — 规则 / 信念 / 搜索不变量回归测试
- `bench.js` — 同 seed 双引擎对拍与胜率置信区间统计
- `build_single.py` — 单文件构建脚本
- `build_apk.py` — APK 构建脚本（Android SDK 直连工具链，无需 Gradle/网络）
- `android/` — Android 工程骨架（manifest / WebView Activity / 多密度图标 / assets）
- `overview.md` 及各轮 `第*.md` 报告 — 迭代记录、A/B 数据与取舍依据

## Android 构建

`build_apk.py` 直接调用 Android SDK 官方工具链，**不依赖 Gradle、不下载任何依赖**：

```
aapt2 compile/link  →  javac  →  d8  →  zipalign  →  apksigner
```

前置条件（本机已验证）：

| 依赖 | 路径 | 说明 |
|---|---|---|
| JDK | `D:\Program Files\Android\Android Studio\jbr` | Android Studio 自带的 JBR，含 `javac` / `keytool` |
| Android SDK | `C:\Users\1\AppData\Local\Android\Sdk` | 需 `build-tools/36.0.0` 与 `platforms/android-37` |
| Python 3 | 任意 | 脚本仅用标准库（图标 PNG 为手写编码，无第三方依赖） |

产物：`dist/tianli-flip-chess-1.0-debug.apk`（约 90 KB，debug 签名，可直接安装）。

APK 形态是 **WebView 壳**：把自包含单文件放进 `assets/index.html`，`MainActivity` 用
`file:///android_asset/index.html?native=1` 加载，Theme 为 `Theme.Material.NoActionBar.Fullscreen`
并设 `FLAG_FULLSCREEN`，全屏显示、不出现应用标题栏，应用名为「军旗翻翻看AI陪练」。无网络权限、无第三方 SDK。最低支持 Android 6.0
（API 23，覆盖华为 Mate7 等机型），固定竖屏。已在 Android 模拟器（API 37）实测：安装 →
启动 → 真实触摸「开始游戏」→ 翻子 → 步数推进，链路全通；并用 CDP 按 Mate7 规格
（1080×1920、DPR 3，含虚拟导航键可视视口 360×592）验证短屏布局无裁切、无溢出。

> 排障提示：无头模拟器下 `adb shell screencap` **抓不到 WebView 的独立 Surface**（会得到一张
> 空白/缺图层的图），这是截图方式限制而非应用故障。用 Chrome DevTools Protocol 直连
> WebView 取证：`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`，
> 再用 `Page.captureScreenshot` 即可拿到真实渲染结果。

## 设计要点

- **公开信息信念**：AI 只依据明子、战斗结果与编制上限推导 `hiddenPool`（派生自 `PIECE_MAX - 明子 - dead`），不偷看暗格真值；所有搜索分支共享一副按配额洗牌的「一致世界」（`_makeWorld` / `_applyWorld` / `_conditionWorld`），避免众数填牌造成兵种超额与信念池降级。
- **迭代深化 α-β + 静态搜索**：带节点与时间预算；被预算截断的层整层丢弃，保证分数口径可比；深度 1 廉价保底层 + 静态分兜底，保证任意预算下都能产出有依据的着法，不会退化为按生成顺序取首着。
- **评估函数**：零和双向计分，覆盖子力、军旗压制、行营、地雷进度、工兵排雷梯度等；所有权重集中在 `W` 开关表，便于 A/B 消融。
- **解释面板**：展示候选着法的评分、翻子期望与决策理由。
- **短屏与老内核适配**：窄屏（≤420 CSS px）或矮屏（≤760 CSS px）启用紧凑模式；`layout()` 按 `visualViewport` 实测可用高度、思路面板占用与棋盘 12 行 × 0.86 格高比两遍收敛反算格子尺寸，并通过 JS 绝对定位逐格摆放（不依赖 CSS grid）；所有 CSS 变量均有字面量双声明兜底（`python css_fallback.py --check` 校验）。全屏无标题栏后 `.native-shell .phone` 不再预留顶部标题栏间距，仅保留系统底部手势区安全项；顶部用户名固定「AI」、底部固定「玩家」。棋子字号按格宽自适应（明子 `0.30×`、行营圆牌 `0.27×`、暗子问号 `0.42×`，强制 `nowrap` 单行横排），红蓝牌加高光与描边层次。真机排障可启动 `am start -n com.tianli.flipchess/.MainActivity --ez debug true` 打开 `?debug=1` 面板。
- **观战拟人节奏**：观战模式双方均由 AI 执子，每步随机停顿 1.2~4.6 秒（定色期偏长），状态栏显示「思考中」；用 `G.busy` 与回合 token 防止重复调度导致连走。
- **使用说明 / 开屏推荐 / 复盘**：顶部「说明」与开始页「使用说明」打开规则与操作弹窗；APK 壳启动显示 3 秒可跳过的离线开屏推荐（`?selftest=1` 等自动化模式自动跳过）；每步保存 `cloneState` 快照，「复盘」支持起手/上一步/下一步/终局/自动播放/退出，终局弹窗也提供复盘入口，退出后恢复原对局继续下。
- **炸弹追杀导向**：`BOMB_HUNT_K=20` 与 `_bombHuntBonus()` 让炸弹主动逼近敌方已明高价值目标（≥ 团长，司令权重最高），并豁免离营罚；A/B 18 局 7-6-5 落在噪声区间，按「修缺陷、不宣称棋力提升」落地。

## 已知局限

- 搜索预算约 280ms/步，CPU 主要消耗在根层翻子的信念期望展开；树深度通常 2~3 层。
- 低预算残局偶有「有明工兵、看得见敌雷却迟迟不收官」的 stall；12 局标定显示门控梯度 `MINE_ENDGAME_K` 无效（K=0/60/120 收官均 9/12，K=120 清雷反而 39→28），故保持默认关闭，后续方向是收官专用搜索而非继续加坡度。
- 历轮多数权重/搜索改动在 18 局对拍中落在 95% 置信区间内（噪声），仓库以「修自洽性与硬缺陷、不宣称棋力提升」为落地准则；详细数据见各轮报告。
