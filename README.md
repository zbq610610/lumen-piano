# LUMEN · 夜色中的平面钢琴

一个纯前端的沉浸式钢琴可视化网站。导入 MIDI，或直接播放内置曲目，让**硬边冰晶音符落向一架正面 88 键的 2D 钢琴**。

**在线体验**：<https://zbq610610.github.io/lumen-piano/> · [GitHub 仓库](https://github.com/zbq610610/lumen-piano)

> **v7 · 纯粹的 2D 平面舞台**：这一版把上一版的玻璃体积感、高光、倒角、阴影和柔光全部拿掉。现在整幅画面只有**正面平涂的硬边色块、直线高光、清晰轮廓**——没有透视、没有伪 3D 材质、没有模糊。钢琴是 52 条水晶白键 + 36 条墨蓝键的平面图形；音符是硬切面冰晶；背景只有一整块深靛蓝渐变。

![LUMEN v7 桌面端实际运行截图 · 2× 高清](assets/preview-desktop.png)

<p align="center">
  <img src="assets/preview-mobile.png" width="300" alt="LUMEN v7 移动端预览">
</p>

## 现在的画面

- **纯粹正面 2D**：没有透视、三维空间、相机运动、环境反射或圆柱阴影。所有图形都由平面颜色、直线和硬切角构成。
- **平面玻璃钢琴（桌面 ≥ 1000 px）**：`A0–C8`，52 白键 + 36 黑键。
  - 白键是整块浅冰色平面（`#e9f2fb`），顶部 4 px 冷白亮沿、底部 6 px 冰蓝收脚，配 1 px 的硬边高光线与右缘细线；没有渐变、阴影或圆柱明暗。
  - 黑键是整块墨蓝平面（`#0a1a2e`），顶部 4 px 深蓝亮沿，1 px 冰蓝左边线，1.4 px 白色顶线，一个**不带模糊的平面偏移剪影**作为阴影；没有倒角或高光模拟。
  - 键盖是深墨蓝平面条，顶沿 1.8 px 冰蓝线与 1 px 细线；下面压一条深酒红毛毡。全键盘的边缘和键缝都按设备像素对齐。
  - 被按下的键直接换成**一块干净的冰蓝/靛紫平面色**并加上 1.5 px 的亮边、4 px 的顶部色带；没有光晕或半透明叠加。
- **硬边冰晶音符**：每条音符是切角八边形轮廓上的平面色块——上端 V 形切角、左右两个平涂切面、1 px 细切面线、一条实心中心晶体脊、一条 1 px 硬高光、平涂的裂纹斜线与固实白色前缘。外轮廓是 1.2 px 冰白线 + 0.75 px 内墨线，**轮廓外 alpha 为 0：没有模糊光晕、没有阴影、没有辉光**。线性渐变只用于 2D 平面内从深靛到冰蓝的色阶，不模拟立体厚度。
- **清脆的触键反馈**：按键上方出现一条无模糊的竖直光刻度；轨道上出现一个平涂菱形脉冲和一条白色细芯；击键的瞬间是两枚硬边菱形组成的四角星；冰尘是几颗平涂的菱形与小方块，全部按 `note.id` 哈希确定位置，并在 0.5–1.3 秒内结束。没有模糊或径向辉光。
- **逐段被吃掉，而不是整条淡出**：音符前端到达击键轨后，可见部分贴住轨道，后端继续下落，条身在轨道处被 Canvas `clip()` 裁切，长度逐渐缩短至零。保留部分的颜色与不透明度不变；长音保持相应长度，琴键由实际按住时长控制。
- **干净的夜**：背景只由 CSS 的一个三阶深靛蓝竖向渐变构成。Canvas 不再绘制背景、径向雾、光束、暗角或纹理；没有圆环、网格、节拍线、星点或噪点。
- **界面**：保留 LUMEN 原始的金色衬线、奶油白文字、细线图标、抽屉与底部播放器；暖金 UI 与冷蓝舞台形成对比。

## 功能

- **导入并可视化 MIDI**：点击右上角「导入 MIDI」、把文件拖进窗口，或在「曲目」面板选择 `.mid` / `.midi` 文件。解析完成后自动生成琴键、冰晶音符并同步演奏。
- **自研 MIDI 解析**：标准 SMF Format 0 / 1 / 2、PPQ 时序、running status、tempo map、拍号、调号、延音踏板 CC64、多轨合并与重叠音符；忽略第 10 通道鼓轨；错误文件给出中文提示。
- **三首内置原创曲目**：`Nocturne in D♭`（夜之序曲）、`Stillwater`（静水流深）、`Saudade`（蓝色来信）。
- **三种真实三角钢琴音色**：**音乐厅 / 毛毡 / 水晶**，统一使用 Salamander Grand Piano V2 真实采样（详见下方「声音与采样」）。
- **完整播放控制**：播放 / 暂停、前后 10 秒、进度拖动、循环、音量与静音、全屏、下落速度（0.65–1.5×）、触键冰尘与琴键音名开关。设置保存在本机 `localStorage`。
- **键盘操作**：`Space` 播放 / 暂停，`←` / `→` 进退 10 秒，`L` 循环，`M` 静音，`F` 全屏，`Esc` 关闭面板。
- **超高分辨率 Canvas 2D**：设备 DPR 最高 **3×**，后备画布上限 **32 MP**。1440×960 的舞台 @3× 为 4320×2364；4K 视口 @2× 为 7680×3976（30.5 MP）。整排平面键床、键盖、毛毡与音名只在尺寸 / DPR / 字体变化时绘制到全分辨率离屏缓存，此后以 1:1 设备像素回放；只实时绘制音符、按下的琴键、平面粒子与刻度。没有抗锯齿以外的模糊。
- **自适应画质**：持续平均绘制耗时超过 6.8 ms 时，内部倍率以 0.86 的步长收敛，几何与标签位置不变；重新加载恢复最高倍率。
- **无障碍 & 响应式**：语义化标记、完整按钮名称、抽屉焦点圈定与 ARIA 状态、`prefers-reduced-motion`；axe-core 扫描主界面 / 音色面板 / 曲库面板均 0 违规。宽屏显示完整 88 键，窄屏自适应曲目音域与键宽。
- **离线可用**：字体、采样、示例 MIDI 全部在本地；没有外部请求，支持直接双击 `index.html` 打开。

## 立即体验

### 直接打开

双击 [index.html](index.html)。推荐使用较新版本的 Chrome / Edge。钢琴采样以 Base64 内嵌在 `js/piano-samples.js`，`file://` 下同样可以加载真实钢琴音色，无需联网。

### 本地服务器

```bash
cd lumen-piano
python -m http.server 8000
```

打开 <http://localhost:8000>。不需要 `npm install`，也不需要打包器。

> 浏览器要求一次用户手势才能启动 Web Audio；采样会在页面打开后自动在后台解码，通常在你点播放前就已就绪。

## 使用说明

### 导入自己的 MIDI

1. 点击右上角「导入 MIDI」，或把文件拖到窗口里。
2. 解析完成后立即自动播放，并出现在「曲目 → YOUR MIDI」。
3. 可以用 [sample-midi/lumen-nocturne.mid](sample-midi/lumen-nocturne.mid) 试听或测试导入。

支持边界：

- 扩展名 `.mid` / `.midi`，文件大小上限 20 MB；暂不支持 SMPTE 时基与 RIFF / RMID 包装的 MIDI 文件。
- 多个乐器轨合并到一架钢琴；第 10 通道（鼓）跳过；超出 A0–C8 的音符按八度归位。
- 带延音踏板的按键最多保留 2.2 秒尾音。
- **文件只在本机浏览器内解析，不会上传到服务器。**
- 导入的曲目只存在于当前页面会话中（刷新会移除）；界面设置保存在 `localStorage`。
- 这是 MIDI 可视化工具，不直接读取 MP3 / WAV 等音频文件。

### 调校

- 右上或底部的「音色」入口：切换三种采样音色，调整音量、速度、循环、触键微尘、琴键音名。
- 播放中拖动进度条即可跳转；暂停后，音符、点亮的琴键与粒子会定格在当前画面。

## 声音与采样

- **音源**：Salamander Grand Piano V2（Yamaha C5），作者 Alexander Holm，[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)。完整署名见 [assets/piano/ATTRIBUTION.txt](assets/piano/ATTRIBUTION.txt)。
- **本地打包**：30 个 MP3 覆盖 A0–C8，每小三度一个；原文件在 `assets/piano/`，`js/piano-samples.js` 是同一批文件的 Base64 打包，便于 `file://` 离线解码。
- **运行时处理**：页面启动后在 `OfflineAudioContext` 中逐条解码，桌面裁到 6.2 秒、窄屏 4.2 秒，尾部 0.38 秒余弦淡出，再按 RMS 归一化；桌面约 62.2 MB PCM，手机约 44 MB。每个音就近取采样，最多 ±1.5 半音移调；velocity 映射到增益与温和低通。
- **三种音色**（同一套真实采样，不同处理）：
  - **音乐厅**：原声采样 + 3.5 秒厅堂卷积，shelf +0.8 dB @ 2.6 kHz，wet 0.26；
  - **毛毡**：低通约 2.5 kHz、shelf −2.5 dB @ 1.8 kHz、wet 0.19，起音更柔（10 ms）；
  - **水晶**：shelf +3 dB @ 2.8 kHz、wet 0.36、4.2 秒 impulse，高频更开放、尾音更长。
- 只有采样完全不可用时才会退回轻量振荡器；正常路径不是振荡器合成。

## 项目结构

```text
lumen-piano/
├─ index.html                    页面结构、语义化标记与开关
├─ css/
│  └─ styles.css                 界面设计、夜色背景、布局、抽屉与响应式
├─ js/
│  ├─ midi-parser.js             标准 MIDI 解析（无依赖）
│  ├─ demo-tracks.js             三首内置原创曲目 + 示例 MIDI 编码器
│  ├─ piano-samples.js           Salamander 采样的 Base64 打包
│  ├─ audio-engine.js            采样解码、力度模型、卷积混响与总线
│  ├─ visualizer.js              Canvas 2D 平面冰晶舞台（v7 重绘）
│  └─ app.js                     播放状态机、曲库、设置、导入与无障碍
├─ assets/
│  ├─ fonts/                     本地 WOFF2 字体与 OFL 授权
│  ├─ piano/                     30 个 Salamander 采样 + 授权说明
│  ├─ preview-desktop.png        最新 2× 实际运行截图（2880×1920）
│  ├─ preview-mobile.png         最新 3× 手机实际运行截图（1170×2532）
│  └─ favicon.svg
├─ sample-midi/
│  └─ lumen-nocturne.mid
├─ lumen-piano-site.zip          可直接部署的发布包（不含 qa/）
├─ qa/                           验证脚本、历史版本素材与测试中间文件
└─ README.md
```

发布时需要 `index.html`、`css/`、`js/`、`assets/`、`sample-midi/` 与 `README.md`；可以直接使用 `lumen-piano-site.zip`。`qa/` 不随发布包分发。

## 实现小记

- **为什么这次是纯粹的 2D**：上一版的「玻璃」用了太多渐变、圆柱明暗和高光去模拟体积，结果看起来像伪 3D。v7 的钢琴不再画任何渐变或投影——白键和黑键都是整块平面色，信息只靠 1 px 硬线和固定色带表达。黑键唯一的阴影是一个**不模糊的平面偏移剪影**。
- **平面键床 `_paintFlatKeyboardBase`**：整排 88 键一次性画入 `_keyboardCache`。白键：`#e9f2fb` 底 + 4 px `#f9fdff` 顶带 + 6 px `#cbdcf0` 足带 + 顶部冰沿 + 两条 1 px 硬高光 + 右缘 1 px 细线；黑键：`#0a1a2e` 底 + 4 px `#153757` 顶带 + 5 px `#061223` 足带 + 1 px `#82cdff` 左线 + 1.4 px `#d9f4ff` 顶线 + 无模糊的偏移黑影。边界全部对齐到设备像素。
- **平面激活键 `_drawFlatKeyboard`**：按下的键不叠加渐变，而是整块换成浅冰色平面、4 px 的色相带与 1.5 px 亮边；黑键换成深钴蓝平面。它不依赖透明、阴影或混合模式。
- **硬边冰晶 `_drawFlatNoteBar`**：音符内部是一条从深靛 → 音高色 → 浅冰的三个平涂色阶，左右两个补色切面、实心晶体脊、1 px 高光条、平涂裂纹、顶部 V 切角与实心白色前缘。外轮廓 1.2 px 冰白 + 0.75 px 内墨线；`crystalPath` 之外没有任何模糊或光晕绘制。
- **触键光效 `_drawFlatHitEffects`**：平涂菱形脉冲、两枚菱形组成的四角星、平涂菱形/方块冰尘；没有径向渐变、`shadowBlur` 或 `lighter` 叠加，所以边缘保持锐利。
- **逐像素裁切**：音符前端位置由 `note.start` 决定、后端由 `note.end` 决定；到达击键轨后，可见底端固定在 `HIT_Y`，条身继续从前往后被 Canvas 裁剪消耗。内部色带的定义固定，没有任何随时间衰减的 alpha。
- **高分辨率与缓存**：`ResizeObserver`、`window.resize` 与 `matchMedia('(resolution: …dppx)')` 监听尺寸与 DPR。`_ensureKeyboardCache()` 只重画键床；每帧只画音符、按下的琴键、触键图形和粒子。
- **自适应分辨率**：`_trackRenderCost` 每 100 帧计算绘制平均耗时；超过 6.8 ms 且当前倍率高于 1× 时，内部倍率 ×0.86 并重建键床缓存；重新加载恢复最高倍率。
- **音色架构**：采样与混响全部由 Web Audio 处理；三种预设只调整滤波器、起音、混响时间与增益，不改动采样内容。
- **字体**：Cormorant Garamond、Manrope、Noto Serif SC、Noto Sans SC，SIL OFL 1.1；许可在 [assets/fonts/OFL.txt](assets/fonts/OFL.txt)。
- **示例曲目**：三首内置曲目均为本项目原创编写的音符数据；Bach 前奏曲仅用作开发期的真实 MIDI 样本，不会随站点发布。

## 本地验证

在 `lumen-piano` 的上一级目录运行：

```bash
node lumen-piano/qa/midi-tests.cjs
node lumen-piano/qa/final-qa.mjs
node lumen-piano/qa/render-qa.mjs
node lumen-piano/qa/stage2d-qa.mjs
node lumen-piano/qa/audio-qa.mjs
node lumen-piano/qa/a11y-qa.mjs
```

- `midi-tests.cjs`：Format 0/1、tempo map、拍号、调号、running status、note-on velocity 0、CC64、重叠音符、鼓轨跳过、越界移调、未闭合音符与错误输入，全部通过。
- `final-qa.mjs`：**11 项功能检查**（初始状态、真实点击播放 + Web Audio、Space 暂停、跳转、曲库切换自动播放、音色 / 速度 / 粒子 / 循环与 localStorage、刷新持久化、MIDI 导入自动播放、错误提示、拖放层、零控制台错误）。
- `render-qa.mjs`：**9 项渲染检查**（1×/2×/3×、4K@2×、每帧命令成本、自适应分辨率、逐段裁切像素检验、零控制台错误）。
- `stage2d-qa.mjs`：**8 项 2D 舞台检查**（确认没有 WebGL / Three.js / 3D 脚本 / 虚拟双手 UI；52 白键 + 36 黑键；冰蓝→淡紫调色；硬边冰晶切面探针——轮廓外 alpha 为 0；平面键床像素探针——白键亮度 241、黑键 24、亮沿 241、对比 217；粒子与音名开关；Canvas 命令成本；零控制台错误）。
- `audio-qa.mjs`：**8 项音频检查**（30/30 采样、PCM 占用、实时 Web Audio 4 voices、三种音色滤波链、满音量无硬削波、暂停释放）。
- `a11y-qa.mjs`：axe-core 扫主界面、音色抽屉、曲库抽屉，**0 violations**。

以上浏览器脚本需要站点运行在 `http://127.0.0.1:8765`、Chrome 开启 `--remote-debugging-port=9333`。

本机 headless Chrome 159 实测要点：

- 分辨率：1440×960 的舞台 @1×/2×/3× → 1440×788 / 2880×1576 / 4320×2364；4K 视口 @2× → **7680×3976（30.5 MP）**，仍在上限 32 MP 以内。
- 绘制耗时：4K@2×（30.5 MP）下 Canvas 命令平均 **0.38 ms/帧**，最大 0.90 ms（120 Hz 预算 8.33 ms）；1440×960 @1× 下平均 **0.34 ms/帧**，最大 1 ms。自适应模拟 12 ms/帧时 3× 降到约 2.58×，刷新恢复 3×。
- 逐段裁切：在 C4 画一个 1 秒音符，仅保留音符层后直接读 Canvas 像素，击键后 0.3 s / 0.8 s / 结束后可见像素 **1473 → 358 → 0**，峰值不透明度保持 **255 → 255**（没有整体淡出）。
- 锐度探针：冰晶轮廓外一像素采样 alpha = **0**（没有任何模糊光晕）；音符正面与暗切面的 RGB 为 **178,198,245 / 68,88,163**，边界清晰。
- 音频：30/30 解码，62.2 MB PCM；Web Audio 实时运行；满音量无硬削波；暂停后所有音源释放。
- 无障碍：主界面 / 音色面板 / 曲库面板 axe-core 扫描均为 0 违规。
- 离线：`file://` 直接打开时 Canvas 2D 舞台、88 键、字体、30/30 采样与 Web Audio 播放均正常，无外部请求、无控制台错误。

## 浏览器建议

推荐使用近两年的 Chrome / Edge / Firefox / Safari，需要 Canvas 2D、Web Audio、CSS `backdrop-filter` 和 `100dvh`。无法使用 Web Audio 时退回无声可视化；没有 `ResizeObserver` 时退回窗口 `resize`；离线采样无法解码时退回内置的轻量振荡器音色。这个版本完全不需要 WebGL。
