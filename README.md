# 米家设备控制（dsh-mijia）

在 DeepSeek Harness（DSH）的侧栏“米家”面板里扫码、浏览并控制米家设备，也可以用自然语言让助手完成同样的事。插件通过隔离的 Python 子进程调用开源库 [mijiaAPI](https://github.com/Do1e/mijia-api)，同时提供界面和 10 个 `mijia_*` 工具，并把登录凭据交给 DSH 凭据库保存。

> **非官方项目，与小米／米家没有隶属或背书关系。** 米家没有面向此类第三方访问的公开稳定 API，账号可用性、设备能力与云端行为可能随厂商接口变化。请只操作你有权控制的账号和设备。

## 能力

- **内建操作面板**：在 DSH 侧栏打开“米家”，未连接时在面板里展示扫码二维码；连接后按家庭、房间、在线状态和名称筛选设备，切换到手动场景页，并退出登录。
- **设备详情抽屉**：点开设备可查看实时属性与规格；按规格填写属性值或动作参数再点“应用”／“执行”。**面板里的写入会直接作用于真实设备**，操作前请核对设备名称和参数。
- **场景页**：列出手动场景，并在确认框中执行；停用的场景不可执行。服务返回的信息会显示在面板里，确认接收不等于实体设备已经生效。
- 扫码连接米家账号：面板内展示二维码，工具也能自动打开仅本机可访问的二维码页面；二维码过期前自动刷新，确认后保存凭据。
- 列出家庭、房间、设备和共享设备，按家庭、房间、名称关键词、在线状态筛选。
- 用设备名称或 `did` 查看规格：可读写属性、数据类型、范围、枚举值、可执行动作。
- 读取指定属性或全部可读属性的实时状态。
- 修改单个属性，或执行规格中定义的一个动作；写入前按设备规格做本地类型、范围和枚举校验。
- 列出米家手动场景，并按场景 ID 或名称执行。
- 区分“云端确认接收”与“实际设备已生效”：前者不代表后者，需要时再读取设备状态核实。
- 退出登录，清除本插件在 DSH 凭据库中的登录记录。

## 环境与安装

- 面向 **Windows 桌面版 DSH** 开发；需 DSH `^0.4.0-alpha.2`（随包声明）、Node.js `>=24.9.0`。代码中保留了其他平台的路径分支，但尚未实测。
- 运行时需要 Python 3.12 及 requirements 中的锁定依赖。运行时独立于插件包，默认位于 `%USERPROFILE%\.dsh\mijia\runtime`；设置了 `DSH_HOME` 时位于 `%DSH_HOME%\mijia\runtime`。
- 如果 DSH 确认启用了本插件，但 `mijia_status` 或 `mijia_login` 提示找不到 Python 运行时，在本仓库目录执行：

  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-runtime.ps1
  ```

  脚本创建隔离虚拟环境并安装 `requirements.txt` 中的 binary wheels。若 DSH 使用自定义数据目录，请先设置 `DSH_HOME`，或用 `-RuntimePath` 指定与插件一致的位置。插件默认使用上述位置的解释器；也可用环境变量 `DSH_MIJIA_PYTHON` 指向另一个已安装依赖的 Python。

- 在 DSH 的插件管理中安装本目录（本地 bundle），确认 **米家设备控制** 已启用。之后可在侧栏打开 **米家** 面板，也可在聊天中调用 `mijia_*` 工具；不需要把凭据或二维码写进提示词或项目文件。

也可以从公开的 GitHub 仓库安装（把 `<profile>` 换成自己的 DSH profile 名称，然后确认已启用插件并准备好上面的 Python 运行时）：

```powershell
dsh plugin --profile <profile> add github:kongbaiming/dsh-mijia
```

它尚未发布到 npm，也不需要运行 `npm install` 或重新构建客户端：仓库已经包含生成好的 `lib/client.js`。上游市场收录状态以 [dshmarket](https://dshmarket.com) 的展示为准。

维护者离线校验运行时可以执行：

```powershell
node --check .\lib\index.js
& "$env:USERPROFILE\.dsh\mijia\runtime\Scripts\python.exe" -m unittest discover -s tests -p "test_*.py" -v
node --test tests/node
```

## 首次连接

1. 打开 DSH 侧栏的“米家”，点击“生成登录二维码”。也可以在聊天中对助手说“连接米家”，或让助手调用 `mijia_login`（默认 `action=start`）；工具方式还会尝试在默认浏览器打开一次性本地二维码页，把工具返回的 `page_url` 留在运行 DSH 的这台电脑上，**不要转发给他人**。
2. 用米家 App 扫描面板或页面里的二维码，并在手机上确认。二维码会在到期前自动更新，无需重新发起；面板随后会进入已连接状态。
3. 工具方式下，助手可用 `mijia_login action=wait` 等待最多 60 秒，或随时用 `mijia_status` 查看状态。连接成功后，凭据已写入 DSH 凭据库，凭据键为 `dsh-mijia/auth`。

`mijia_login action=cancel` 只取消正在进行的扫码，保留已有登录；`action=logout` 清除插件使用的 DSH 凭据及桥进程内存中的会话，**不会注销小米账号或更改云端设备**。`mijia_status` 只报告状态；`mijia_login action=wait` 在没有进行中的登录时会启动或继续登录流程。页面在流程结束、取消、退出登录或插件停用后显示对应结果或关闭。

### 登录排错

- **未打开浏览器**：手动复制工具返回的 `page_url` 到本机浏览器打开；只要命令行显示 `browser_opened: false`，流程仍可继续。
- **网络暂时不可达**：状态可能是 `retrying`，后台会重试。确认本机能访问米家后等待即可；需要重来时先 `action=cancel`，再 `action=start`。
- **二维码过期**：保持页面打开，协调器会在到期前申请新码；若页面状态异常，可取消后重新发起。
- **手机提示账号异常或需要验证**：按米家 App／小米账号中心的官方提示处理。本插件不会绕过验证、关闭风控或索要密码。
- **认证失效**：设备工具会提示重新登录。调用 `mijia_login action=start` 即可，不必手工处理 token。
- **找不到运行时**：先运行上面的安装脚本；若改了路径或 `DSH_HOME`，重启／重新加载插件后再试。
- **桥进程意外退出**：服务层会在下一次调用重新初始化并重放 DSH 凭据；仍失败时看 `%DSH_HOME%\mijia\logs\bridge.log`（默认 `%USERPROFILE%\.dsh\mijia\logs\bridge.log`）。日志不记录 token、Cookie 或二维码内容，不要把它替换成含敏感值的调试输出。

## 工具速查

所有工具都是只读的发现或状态工具；`mijia_control_device`、`mijia_run_action`、`mijia_run_scene` 会改变实体设备，只有用户明确要求该具体操作时才应调用。以下参数名均以工具定义的 JSON 字段为准。

| 工具 | 参数 | 作用 |
| --- | --- | --- |
| `mijia_status` | 无 | 查看登录和连接状态；工具等待扫码时返回本地页面地址与是否已自动打开浏览器。 |
| `mijia_login` | `action`：`start`（默认）、`wait`、`cancel`、`logout`；`timeout_seconds`：仅 `wait`，1–60，默认 30 | 发起扫码、等待结果、取消扫码或退出登录。 |
| `mijia_list_homes` | 无 | 列出家庭、房间数量、设备数量与各房间设备数。 |
| `mijia_list_devices` | `home`、`room`、`query`、`online_only`、`limit`（1–300，默认 100） | 列出设备，返回名称、`did`、型号、位置、在线状态。可按条件过滤。 |
| `mijia_get_device_spec` | `device`（必填）、`home` | 查看设备规格、属性和动作。 |
| `mijia_read_device` | `device`（必填）、`properties`（属性名数组，可省略）、`home` | 读取全部可读属性或只读取指定属性。 |
| `mijia_control_device` | `device`、`property`、`value`（均必填）、`home` | 按规格设置一个属性。 |
| `mijia_run_action` | `device`、`action`（均必填）、`args`（参数数组，可省略）、`home` | 执行规格里的一个动作。 |
| `mijia_list_scenes` | `home`（可省略） | 列出该账号／家庭可见的手动场景，返回 `scene_id`、名称、所属家庭和启用状态（若有）。 |
| `mijia_run_scene` | `scene`（必填，场景名或 `scene_id`）、`home` | 执行一个手动场景。 |

### 定位与参数规则

- `home` 可填家庭名称、家庭 ID 或 `shared`（共享设备）。重名家庭会有多个候选项，此时用 ID。查询共享设备时可省略 `home`；它不会匹配普通家庭的房间过滤。
- `device` 推荐传 `did`，也可传设备名称。重名或跨家庭歧义会报错并列出候选项；可改用 `did` 或配合 `home`。`mijia_get_device_spec`、`mijia_read_device`、`mijia_control_device`、`mijia_run_action` 都支持 `home`。
- `mijia_list_devices` 的 `room` 和 `query` 是字符串筛选，`online_only: true` 仅返回在线设备，`limit` 控制返回数量；响应中的 `returned` 和 `truncated` 说明是否截断。列表数据以调用当时的米家云返回为准，在线状态可能未知。
- `mijia_read_device` 的 `properties` 是属性名字符串数组；省略时读取全部可读属性。单个属性读取失败会逐项报告，不把失败项伪装成已读值。

### 查看规格与写入

1. 先 `mijia_list_devices` 找到目标并取得 `did`。
2. 用 `mijia_get_device_spec` 查属性／动作的准确名称和取值约束。属性名以规格返回为准（例如开关常用 `on`，亮度常用 `brightness`）。
3. 用 `mijia_read_device` 看当前值；再用 `mijia_control_device` 设置一个属性，或用 `mijia_run_action` 执行一个动作。
4. 写入返回 `confirmed: true` 只表示米家云返回了成功码（属性／动作的 `code=0`）；`confirmed: false` 通常表示云端已接收但未确认（`code=1`），不应被描述为“设备已生效”。场景工具返回的是云端是否接受执行请求，不代表对每个受影响设备逐一读回确认。需要确认实际效果时，稍后调用 `mijia_read_device`。

属性写入支持标量：布尔、整数、浮点数、字符串；布尔开关传 JSON `true`/`false`，不要混用字符串 `"true"`。数值须在规格范围和步长内，枚举值须严格匹配类型。设备未声明范围、步长或枚举时，本地只能做类型检查，最终由米家设备决定。动作的 `args` 是按设备规范顺序排列的 JSON 数组，省略表示不传参数。写入工具超时或 `confirmed: false` 时，效果可能未知；**不要盲目重复发送物理操作**，先读状态或询问用户。单次写入最多等待约 35 秒。

开关、亮度、温度、门锁、加热、安防、用电等操作可能产生现实后果。模型在用户只是询问能力或泛泛授权时不会擅自写入；用户也应在执行前核对设备名称、所在家庭和参数。

## 安全与隐私

- 界面和工具共用 `lib/operations.js` 的操作与输入校验，再经过桥的设备规格校验；面板不会绕过工具已有的范围、枚举、类型和动作参数检查。写按钮会直接调用设备操作，因此界面中有“直接作用于真实设备”的提示，退出登录和场景执行也有确认。
- 浏览器只通过 DSH 的 HTTP 接口读写本插件状态，不直接接触米家 token，也不把凭据交给页面脚本。`/dsh-mijia/api` 与 `/dsh-mijia/api/qr` 都注册为 `auth: "required"`，由 DSH Host 先校验登录；面板请求省略敏感缓存，响应带 `no-store`、`nosniff`、`Referrer-Policy: no-referrer`、禁止嵌入等头，不开放跨域 CORS。
- 写操作只接受 `POST application/json`、已知操作名和白名单字段，请求体上限 32 KB。带 `Origin` 的请求要求与 `Host` 同源，`Sec-Fetch-Site` 为 `cross-site` 的请求会被拒绝；DSH 桌面渲染器在没有 `Origin` 时还必须带专属的 `X-Mijia-Panel: 1` 标记。该标记不是认证凭据，真正的登录门禁仍是 DSH。读取只接受白名单 `GET` 查询，不会经 `GET` 触发登录、写入或执行。
- 二维码图片只从已认证的接口按二维码版本读取，响应是 `image/png`；返回给面板的登录快照不包含图片文件路径、二维码原始载荷或 token。错误响应只返回脱敏消息，意外错误只记录错误类型到日志。
- 本地二维码页只绑定 `127.0.0.1` 随机端口，使用随机路径令牌；仅支持 GET/HEAD，设置 CSP、`no-store`、`nosniff` 与禁止框架嵌入等响应头。令牌在页面 URL 中，因此 URL 本身应保密，只在本机使用。
- 二维码原始载荷、图片文件路径、登录 token、Cookie 不进入模型对话、项目文件或桥日志。二维码 PNG 位于桥进程临时目录（默认在系统临时目录下），桥退出时清理。
- 登录成功后，米家认证数据只在通过桥的专用导出请求交回时由 DSH 凭据库保存；Python 桥本身使用内存认证，不把 token 写到运行时目录或 `auth.json`。`mijiaAPI` 用来定位缓存的配置目录也指向临时目录，并由桥在退出时删除。
- 退出登录会删除 DSH 凭据键 `dsh-mijia/auth` 并让桥丢弃内存会话；这不等同于撤销小米云端的所有登录会话。需要远端撤销时，请使用小米官方账号安全设置。
- 设备名称、型号、所在房间、状态等会交给模型以完成任务；它们会受 DSH 会话与凭据存储的安全策略保护。请勿连接不属于你或你不信任的账号。

## 实现说明

- `lib/index.js`：注册 10 个 DSH 工具、渲染结果、记录脱敏日志与停用清理；校验基本参数并约束写入时机。
- `lib/operations.js`：工具和面板共用的操作层，负责必填参数、类型、长度与确认结果文案。
- `lib/http-api.js`：向 DSH 注册限定来源的浏览器 JSON API 与二维码 PNG 路由，处理鉴权门禁前的来源/请求体校验、脱敏错误和停用清理。
- `ui/main.js`、`ui/style.css`：用 React 编写并挂载到 DSH 侧栏“米家”页签的面板，包含扫码、设备筛选、场景页、设备详情抽屉和各类确认反馈。
- `scripts/build-ui.mjs`、`lib/client.js`：把界面源码和样式打包成 DSH Web 客户端模块；修改界面后需重新运行 `npm run build:ui`，不要直接手改生成物。
- `lib/mijia-service.js`：初始化一次、串行化请求与凭据持久化；桥退出后重放凭据，认证变更后先写回 DSH 再完成当前调用。
- `lib/bridge-client.js`：子进程生命周期、JSON Lines 协议、超时／中止和桥崩溃后的重启，不把原始 stderr 暴露给模型。
- `lib/login-coordinator.js`：自动换码、状态轮询、取消、退出与等待的协调，快照中不包含本地文件和原始二维码内容。
- `lib/qr-page.js`：本机临时二维码页面和 HTTP 安全边界。
- `bridge/mijia_bridge.py`：米家适配层、输入校验、名称解析、状态规范化、场景与写入调度。
- `requirements.txt`、`scripts/setup-runtime.ps1`：隔离 Python 运行时的依赖与安装脚本。

## 测试

```powershell
npm run build:ui
node --test tests/node
& "$env:USERPROFILE\.dsh\mijia\runtime\Scripts\python.exe" -m unittest discover -s tests -p "test_*.py" -v
```

- Python 测试（29 项）完全离线，用假米家 API 验证空凭据首次扫码、状态流转、列表／筛选、规格、读写校验、场景、取消与凭据脏标记；不会访问真实账号。
- Node 测试（31 项）验证桥子进程协议、崩溃／超时／中止、凭据事务、真实 QR 页 HTTP 行为与登录协调器；也用真实 React + jsdom 渲染构建后的面板，验证扫码轮询、筛选、设备抽屉校验与写请求、场景与退出登录等交互，不会控制真实设备。
- HTTP 接口测试启动真实本机回环服务器，覆盖两种路由的精确注册与停用、只读/写操作分派、缺参和非法请求体、超限请求、同源/跨站来源拒绝、鉴权标记、无缓存与防嵌入响应头、二维码不可用与脱敏错误。它们验证的是插件自己的边界；DSH 提供的登录门禁仍由宿主负责。

自动化测试全部使用本地假数据和服务。真实账号交互另按下节的已知限制做单独验收；不要把离线测试通过理解为每个真实设备都已验证。

## 已知限制

- **已验证与未验证的范围**：已在当前 Windows 桌面版 DSH 的真实面板中完成账号扫码登录、设备列表与场景列表读取、在线/离线信息和只读设备详情读取。**还没有在真实设备上点击验证属性写入、设备动作或场景执行**；这些写路径只经过离线模拟测试。首次真实操作前请核对设备、属性、范围和参数，并留意确认结果与稍后的实际状态；不同账号、家庭、设备型号或固件可能暴露不同能力。
- 当前只列出和执行米家手动场景；不创建自动化、定时、地理围栏，也没有状态推送订阅、历史曲线、摄像头视频流或固件升级。
- 一次写入只修改一个属性；不提供跨属性或跨设备原子批量。属性写入仅支持上述标量；复杂数组仅在动作参数中透传，设备是否接受由云端决定。
- 不做自动写入重试，避免重复执行物理动作；超时后的实际状态可能未知。认证过期后的重登必须由用户扫码，不会绕过风控。
- 账号、家庭或设备重名时需要用户从候选中确认；不会按模糊匹配擅自执行。
- 运行时安装脚本面向 Windows；非 Windows 平台未实测。DSH 或其宿主接口更新可能要求调整本插件；mijiaAPI 或小米协议变化也可能要求升级运行时。

## 许可证

GPL-3.0-or-later。详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`；`mijiaAPI` 的许可证副本在 `licenses/mijiaAPI-LICENSE.txt`。
