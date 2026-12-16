<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny 图标素材

![Bunny 正方形 App 图标](bunny-app.png)

按移动端 [BunnyArt](../../../dsh-go/app/lib/bunny/bunny_art.dart) 的白兔形象绘制。蓝色渐变、粉耳、轻微倾斜，保留自适应图标的裁切余量。每项均有 SVG 源文件和 PNG。单色版为白色透明底，建议在深色画布查看。

| 用途 | 可编辑矢量 | PNG |
|---|---|---|
| App 主图标，直角、满底、不透明 | [SVG](bunny-app.svg) | [1024](bunny-app.png) |
| 自适应图标，含背景和安全边距 | [SVG](bunny-adaptive.svg) | [1024](bunny-adaptive.png) |
| 圆形头像，透明四角 | [SVG](bunny-avatar.svg) | [512](bunny-avatar.png) |
| 白兔前景，透明底 | [SVG](bunny-foreground.svg) | [1024](bunny-foreground.png) |
| 系统主题着色遮罩 | [SVG](bunny-mono.svg) | [1024](bunny-mono.png) |
| 左上菜单，深色界面用浅线 | [SVG](menu-dark.svg) | [96](menu-dark.png) |
| 左上菜单，浅色界面用深线 | [SVG](menu-light.svg) | [96](menu-light.png) |

Android 构建直接使用 [Bunny 资源目录](../../../dsh-go/app/android/app/src/bunny/res) 下的 XML。这里的 SVG 和 PNG 供设计复用，圆形头像已经裁切，不能再当自适应前景。深浅色菜单素材只包含线条，圆形毛玻璃由界面绘制。图形是移动端自绘素材，未使用官方桌面原图。
