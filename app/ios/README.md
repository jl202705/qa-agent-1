# iPhone 截图与设计稿对比

使用 USB 或已配置的网络连接 iPhone，解锁并信任 Mac。准备完整 Xcode、iOS 开发签名、Appium 和 XCUITest 驱动，并按设备系统版本配置 WebDriverAgent。通过 Appium 建立 iOS 真机 session，打开目标 App 并导航到需要截图的页面。设备可能需要开启开发者模式；具体条件依 Xcode、iOS 和驱动版本而定。

已有会话之后，可以用现有对比接口截图：

```ts
import { compareUI, mobileScreenshot } from "../../src";

const result = await compareUI({
  design: { pngPath: "./design.png" }, // 或使用 figmaUrl 和 FIGMA_ACCESS_TOKEN
  target: { screenshot: mobileScreenshot({
    serverUrl: "http://127.0.0.1:4723",
    sessionId: "已有的Appium会话ID",
  }) },
  outputDir: "./visual-results/iphone-home",
});
console.log(result.reason);
```

截图尺寸需要与设计稿一致；状态栏、系统缩放、动态内容都会影响结果。此适配器只从已有 Appium 会话截图，不负责建立会话、远程控制、安装或启动 App。不要将真实会话 ID、设计图或测试截图提交到公开仓库。
