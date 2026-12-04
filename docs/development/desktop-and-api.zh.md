# 桌面外壳与 API

> 中文副本。以 [`desktop-and-api.md`](./desktop-and-api.md) 为准。

应用怎么跑起来：谁监听端口、桌面什么时候自己起 server、设备怎么登录、迁移在哪应用。
日常的启动命令见根目录 [README](../../README.zh.md)。

## 文档源

打包后的应用加载 `aify-app://app/`。Electron 的 `protocol.handle` 处理器从磁盘提供
构建后的渲染器文件，并把 `/api` 命名空间转发到 API server（一个真实的 HTTP 源）。
开发模式下它把文档请求代理到 Vite，HMR 继续工作。`AIFY_APP_PROTOCOL=0` 直接加载
Vite URL，这是排障用的口子。

## API server 模式

API 位于 `apps/server`（`@workspace/server-app`），是唯一的监听者。桌面端通过
`AIFY_SERVER_MODE` 在三种模式中选择一种：

| 模式           | 行为                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`（默认） | 设了 `AIFY_API_ORIGIN` 就用它；否则探测 `AIFY_API_HOST:AIFY_API_PORT`（默认 `127.0.0.1:18086`，开发期短暂重试），有 server 应答 `GET /health` 就接上去；否则启动内置 server。 |
| `owned`        | 始终在 `utilityProcess` 里启动内置 server（`.vite/build/server-entry.js`）；该模式下 `AIFY_API_ORIGIN` 被忽略。                                                               |
| `attach`       | 从不启动内置 server；要求 `AIFY_API_ORIGIN` 或默认源上存在外部 server。                                                                                                       |

内置 server 默认用系统分配的端口，因为渲染端始终经主进程转发；主进程从子进程经
`process.parentPort` 发来的就绪消息里拿到实际端口。设 `AIFY_API_PORT` 才会强制固定
端口。`AIFY_APP_PROTOCOL=0` 需要固定的 `AIFY_API_PORT`（或 `AIFY_API_ORIGIN`），因为
Vite 代理在 server 启动前就配好了。

渲染窗口会在内置 server 还在启动时显示。`aify-app://` handler 把这段时间的 API 请求
挂起，等 server ready 后再转发；确实不可用时才返回带 `retry-after` 的 `503`。ready
之后意外退出的内置 server 会按退避最多重启 3 次；这段窗口期里的瞬时 503 会被 query
client 重试几秒。主进程还向渲染端推送 `server-status`，启动/重连期间显示一个小状态条。

## 系统通知（macOS 开发期）

开发期用的是 `node_modules/electron/dist/Electron.app`。有些镜像给出的这个 bundle 没有
有效的签名（`_CodeSignature` 缺失，`Info.plist` 未绑定）；macOS 会拒收它的系统通知，
`Notification` 给 `failed`，错误是 `UNErrorDomain error 1`，屏幕上什么都不会出现。桌面
只在系统确认 `show` 之后回执，所以这种行会留在发件箱里，不会被记成送达。

Forge 的 `preStart` 钩子（`apps/desktop/forge.config.ts`）会在每次 `electron-forge start`
之前调用 `scripts/ensure-electron-signature.ts`：校验失败就自动重签成 ad-hoc，macOS
之外直接跳过。要手动检查或修复，还是同样的两条命令：

```bash
codesign --verify --deep --strict node_modules/electron/dist/Electron.app
codesign --force --deep --sign - node_modules/electron/dist/Electron.app
```

重装依赖会把签名覆盖掉；下一次 `vp run dev:desktop` 会自动再签一次。签名修好之后，先在
**系统设置 → 通知** 里确认 **Electron** 被允许，再重新触发一次运行：被拒收的行不会
补弹，启动时会被标成过期。打包后的应用用的是自己的 bundle 与签名，不走这条路。

## 登录与凭据

一台设备一枚访问令牌（Access Token）。令牌走 `Authorization: Bearer <token>`，
WebSocket 升级走子协议 `Sec-WebSocket-Protocol: bearer, <token>`——浏览器不能给升级请求
加头，子协议是它唯一能带的凭据载体。没有 cookie，所以也没有 CSRF。

从终端启动的 server 每次启动都签一张**登录票据**（Sign-in Ticket），并打印承载它的地址：

```
[auth] sign in: http://…/?ticket=<ticket>
```

票据不是令牌。它签发十分钟后过期，一次兑换就用掉，所以复制走那一行的人很快就发现它不管用。
页面在 `POST /api/auth/redeem` 用票据换到访问令牌，把令牌存进 `localStorage`，再把参数从
地址栏抹掉。之后的请求自己带这个头。

要再登录一台设备，在已登录页面的「设置 → 通用」点「生成链接」，在那台设备上打开。访问令牌
不按时间过期，只能吊销。

桌面窗口没有地址栏——它的文档源是 `aify-app://`——所以打不开登录链接。它显示的墙上有输入框：
把 server 打印的地址粘进去，点「登录」，页面会从粘贴内容里取出票据并在本地兑换。桌面 attach
到别的 server 时靠这一步登进去，手里的令牌被 server 拒绝时也靠这一步恢复。

被父进程拉起的 server 属于桌面壳自己：它给壳签一枚访问令牌，经就绪消息交出去，什么都不打印
——日志里的凭据就是日志里的凭据。壳会告诉它自己手上是哪一枚令牌（`AIFY_SHELL_ACCESS_TOKEN`；
一枚都没有时用 `AIFY_MINT_ACCESS_TOKEN=1`），而 server 只在收到的那枚已经解析不出来时才补签。
这样四种情况都能自愈：换了 profile、文件被删、文件比库活得久、设备被吊销——否则窗口会拿一枚
服务端拒绝的凭据去请求。浏览器和手机没有这个身份，仍然需要登录链接。

服务端只存令牌的 SHA-256。签名密钥在 `~/.aify-zero/auth-secret`（`0600`），可用
`AIFY_AUTH_SECRET` 覆盖。它只签 Better Auth 自己签的东西，不参与令牌哈希的计算，所以
换掉它不会让任何设备失效。

桌面壳是设备之一：它订阅发件箱，所以自己持有一枚令牌，存在 Electron 的 userData 目录的
`access-token` 里。首次启动时这枚令牌随就绪消息一起交给主进程并写下来，之后从文件读。
主进程转发 `aify-app://` 请求时不加任何凭据，渲染端自己带。
子进程签发的令牌只在这个进程活着时留在内存里。重启或挂接的 server 会自己签发，所以子进程
停止或退出时，壳就丢掉旧的那枚。
渲染端自己签不出令牌。首次启动时它向主进程要：主进程等服务就绪，把这轮签发的令牌交出去，
同时写进上面那个文件。这一轮没签发就交出文件里那枚，所以清掉页面存储不会把窗口锁在门外。

`/api/asset` 和 `/api/attachment` 是 `<img src>` 地址，注册在鉴权之前，因此不要求凭据。
`POST` / `DELETE /api/asset` 仍然要鉴权。`/health` 也不要求凭据：桌面在挂接一个自己没
启动过的 server 之前要探活，那时它还没有对方的令牌。

## 单实例与切换 server

桌面端同时只允许一个实例：再次启动只会聚焦已有窗口，不会另起一套 server，也不会打开
同一个数据库。要把正在运行的桌面端从内置服务器迁移走，可在渲染器或 DevTools 中调用
`aifyDesktop.useServer("http://127.0.0.1:18086")`：主进程会校验 `/health`、停止归自己
所有的子进程、切换 `aify-app://` 转发器并重新加载页面。运行期切换只接受回环地址；远程
server 必须在启动前通过 `AIFY_API_ORIGIN` 配好，那台 server 的设备在它自己的页面上登录。

## 迁移

迁移文件是表结构的唯一来源，每次启动 server 都会应用它们。打包后的应用基于
`Resources/migrations` 中随包携带的迁移（见 `packagerConfig.extraResource`）迁移
`~/.aify-zero/aify-zero.db`；`dev:server`、`dev:desktop` 和独立打包的 `apps/server` 迁移
当前 checkout 的 `local.db`，每个 worktree 各有一份。迁移失败会中止启动，不会在结构
漂移的库上提供服务。

因此改 schema 就要有迁移：运行 `vp run db:generate`，检查生成的 SQL 并提交。
`vp run ready` 会跑 `db:check`，schema 改了却没生成迁移时它会失败。有表但没有迁移历史
的库无法启动——它是这条规则之前建的：运行一次 `vp run db:baseline`，把已有结构标记为
已应用而不重放 SQL，或者删掉文件让启动过程重建。drizzle 的几个命令（`db:baseline`、
`db:migrate`、`db:studio`）默认操作 checkout 的 `local.db`；要操作别的库用 `DATABASE_URL`
指过去。

## 库文件

`migrateDb` 在应用迁移之前把文件库切到 WAL（ADR-0054）。读写因此可以并行：一条回合
在事务里写 step 时，UI 的轮询和鉴权查询不再排在它后面。

代价是数据目录里多出 `<库名>.db-wal` 和 `<库名>.db-shm`。**只拷 `.db` 不再是完整的
备份**；要副本就用 `VACUUM INTO`。WAL 也不能放在网络盘上——数据目录是本地的。同一个
库仍然只由一个服务端进程持有。

## 环境变量

环境变量由进程入口加载，而不是由库模块加载：`apps/server` 依次读取 `apps/server/.env`
和仓库根目录的 `.env`，桌面端则把自己的环境变量传给内置子进程。因此 `.env` 中的相对
路径 `DATABASE_URL` 会相对于进程的工作目录解析——建议使用绝对路径或默认值。
