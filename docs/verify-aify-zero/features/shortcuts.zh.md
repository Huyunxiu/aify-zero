# 快捷键

两个快捷键从键盘生效：新建会话和打开设置。「快捷键」设置小节负责录制、清空，以及单条或
全部重置。

## 子特性

- `New Session`（默认 `Ctrl+Alt+N`，macOS 上 `⌥⌘N`）：用默认 Bot 新建会话，输入框拿到焦点。
- `Open Settings`（默认 `Ctrl+Alt+,`，macOS 上 `⌥⌘,`）：打开设置浮层，关着时停在 `General`
  小节；再按一次保持打开。
- 「快捷键」设置小节每个快捷键一行，带 `Record Shortcut`、`Clear Shortcut` 和 `Reset`；只要
  有快捷键与默认值不同，顶部还有 `Reset all`。
- 被清空的快捷键显示 `Not set`，存的是 `null`。另一个快捷键可以拿走它的键。
- 录到的组合若被另一个快捷键占用，会拒绝并点名占用者；保留组合有自己的拒绝句子。
- 解析到浏览器保留组合的快捷键，在浏览器里不显示、也不监听；桌面壳则把它交给页面。内置
  默认值同时按 `Alt` 和 `Mod`，所以每个浏览器都会放行。
- 侧边栏徽章跟随保存的绑定，快捷键被清空时徽章消失。

## 人以什么路径到达（用户视角）

按左下角的 `Settings`，再按 `Shortcuts`。这一节排在 `Appearance` 之后。在别的地方直接按
`Ctrl+Alt+,`（macOS 上 `⌥⌘,`）也能打开。

把鼠标放在侧边栏的 `New Session` 或 `Settings` 上，就能看到当前徽章。

## 怎么驱动

任何剧本都行，不需要假模型。

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
# 第二个终端，等 `[verify] ready` 之后：
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

手工路径：

1. 悬停 `New Session` 和 `Settings`：徽章分别是 `Ctrl+Alt+N` 和 `Ctrl+Alt+,`，只在悬停时出现。
2. 按 `Control+Alt+n`：打开新会话，输入框拿到光标。
3. 按 `Control+Alt+,`：设置打开在 `/settings/general`；再按一次，地址不变。
4. 按 `Shortcuts`：两行，`Ctrl+Alt+N` 和 `Ctrl+Alt+,`。
5. 在 New Session 行按 `Record Shortcut`，再按 `Alt+k`：行显示 `Alt+K`。
6. 在会话里按 `Alt+k`：新会话打开、输入框拿到光标、侧边栏徽章变 `Alt+K`。
7. 刷新：行还是 `Alt+K`。
8. 再按 `Record Shortcut`，按 `Control+c`：行内写 `This key combination is reserved.`，仍停在
   `Press keys…`。按 `Escape`：又回到 `Alt+K`。
9. 给 Open Settings 录 `Alt+k`：行内写 `This key combination is used by New Session.`。
10. 在 Open Settings 行按 `Clear Shortcut`：显示 `Not set`，徽章消失，`Control+Alt+,` 不再生效。
11. 在 Open Settings 已清空时，给 New Session 录 `Control+Alt+,`：行显示 `Ctrl+Alt+,`，刷新后
    仍在，`Control+Alt+,` 能开新会话。
12. 在这个状态给 Open Settings 按 `Reset`：行内写
    `Reset would take the keys of New Session.`，行仍是 `Not set`。按 `Reset all`：两行都回默认，
    句子消失。

通过的样子：每一步之后，行、侧边栏徽章和服务端回读三者一致。

从服务端回读保存的映射：

```bash
API=$(python3 -c "import json;print(json.load(open('.e2e/verify/current.json'))['apiUrl'])")
TOKEN=$(python3 -c "import json;print(json.load(open('.e2e/verify/current.json'))['token'])")
curl -s -X POST "$API/api/rpc/setting/get" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"json":null}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['json']['shortcuts'])"
```

预期：自定义绑定是 `{"new-session":{"key":"KeyK","modifiers":["alt"]}}`；被清空的是
`"open-settings": null`；默认状态是 `{}`。

同一条路写成无头用例：

```bash
vp run e2e --grep "Shortcuts start a Session|A cleared Shortcut frees"
```

## 坑

- 某个快捷键的默认键被另一个快捷键的自定义占着时，它没法单独重置；行会点名占用者并保持
  清空。用 `Reset all` 解决。
- Windows 和 Linux 上 Control 就是 `Mod`；在 macOS 上存的 `⌃` 组合在这里读成 `Ctrl`。
- 浏览器保留的组合不会在浏览器标签页里显示、也不会监听；桌面壳把它交给页面。默认值带
  `Alt`，浏览器会放行。
- 拒绝之后录制器仍停在 `Press keys…`。按 `Escape` 退出。
- 只有存在与默认值不同的 Shortcut 时，`Reset all` 才画出来。
- 快捷键状态在用户设置里，所以同一台服务器上的两个浏览器共享它。
