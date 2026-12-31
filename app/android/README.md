# Android 测试包

将 APK 放在此目录。`compose.android.yaml` 提供可选的 Android 模拟器和浏览器远程控制界面；需要 Linux x86-64 Docker 主机和可用的 `/dev/kvm`。Apple Silicon Mac 的 Docker Desktop 通常不提供 `/dev/kvm`，不能直接运行此配置。

在项目根目录执行：

```bash
docker compose -f compose.yaml -f compose.android.yaml --profile android up -d android
docker compose -f compose.yaml -f compose.android.yaml exec android adb wait-for-device
docker compose -f compose.yaml -f compose.android.yaml exec android adb shell getprop sys.boot_completed
docker compose -f compose.yaml -f compose.android.yaml exec android adb install -r /apk/你的文件.apk
```

等待 `sys.boot_completed` 输出 `1` 后再安装。打开本机浏览器 `http://127.0.0.1:6080` 可以操作模拟器。容器内 APK 目录是只读的；`android-data` 卷保存模拟器数据。AAB 不能直接通过 `adb install` 安装，需要先生成 APK。

截图可以在项目根目录运行（先打开 App 并进入目标页面）：

```bash
docker compose -f compose.yaml -f compose.android.yaml exec -T android adb exec-out screencap -p > test-results/android.png
```

截图可作为 `compareUI` 的 `target.screenshot` 输入；可视化控制是 noVNC，尚未自动配置 Appium 会话或 AI 控制。Android 设备/镜像与 APK 的 CPU 架构需兼容。远程访问界面只绑定本机，若需跨机器访问应使用安全隧道。

```ts
import { readFile } from "node:fs/promises";
import { compareUI } from "../../src";

await compareUI({
  design: { pngPath: "./design.png" },
  target: { screenshot: () => readFile("./test-results/android.png") },
  outputDir: "./test-results/android-visual",
});
```

安装包可能包含敏感信息，默认不会提交到 Git。
