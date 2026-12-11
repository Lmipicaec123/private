# 聚会邀请提报 · 多候选协商版

一个「治拖延」小工具。核心思路不是让对方只能「同意 / 拒绝」，而是**给几个选项、来回拉扯、最后谈成**：

- 你发邀请时，**时间给多个候选、地点也给多个候选**
- 对方点开链接，在里面**挑一个时间 + 一个地点**
- 有不接受的就在那一项上点「不接受？」，选个理由，**整单打回给你**
- 双方都能**继续加新候选**，可以无限轮拉扯
- 全部挑齐且没异议 → **自动敲定**，生成最终方案卡 + 完整拉扯记录

所有结果自动汇总成看板：敲定率、平均谈成轮次、异议理由排行榜、近 6 个月状态分布、理由墙。

## 启动

```bash
cd party-invite
node server.js
```

零依赖，不用 `npm install`。启动后终端打印三条链接：

| 角色 | 能做什么 |
|---|---|
| 组织者（你） | 发起邀请（可加多个时间/地点候选）、改组重新发回、看全部统计、复制分享链接、删除 |
| 被邀请人（TA） | 挑时间挑地点、对某项提异议打回、自己加新候选、整场推脱、达成后改主意 |
| 只读看板 | 任何人打开根链接都能看统计与拉扯过程，看不到备注和详细理由 |

- 同一 WiFi 下，手机用终端里的局域网地址（`http://192.168.x.x:4173/?t=...`）即可打开
- 改端口：`PORT=8080 node server.js`
- 数据存在 `data.json`，备份/拷贝这一个文件就能迁移

## 一场邀请的状态流转

```
pending（待表态）
   │  对方挑齐 + 无异议 ──────────────► agreed（已敲定）
   │  对方提异议 ──► negotiating（拉扯中）
   │  对方整场推脱 ───────────────────► declined（已推脱）
   
negotiating（拉扯中）
   │  组织者改组重新发回（轮次 +1）
   │  对方挑齐 + 无异议 ──────────────► agreed
   │  对方整场推脱 ───────────────────► declined
```

「轮次」只统计**真正来回**的次数：一轮直接答应算 1 轮，打回一次算 2 轮，组织者再改组算 3 轮。

## 想直接双击看效果

`public/index.html` 也能单独打开，此时自动进入**本地演示模式**：数据存在浏览器 localStorage，
页面顶部会出现「切换身份」按钮，可以一个人把三种视角都看一遍。
缺点：不同设备不共享数据，链接发出去对方看不到你的数据 —— 真要发链接请用 `node server.js`。

## 部署到公网（发链接给对方用）

本地跑的时候，对方必须和你连同一个 WiFi 才能打开。要真的把链接发出去，就得放到公网。

项目已经做好容器化，三条路任选一条，都不需要你有云服务器、也不需要买域名。

### 关键概念：数据在哪

云托管的**代码目录是临时的**（每次发版重建、实例重启就清空），所以 `data.json` 不能写在代码旁边。
服务因此支持一个环境变量：

| 变量 | 作用 | 默认值 |
|---|---|---|
| `DATA_DIR` | 数据目录，`data.json` 落在这里 | 不设 = 项目根目录（本地行为不变） |
| `PORT` | 监听端口 | `4173` |
| `PUBLIC_URL` | 手动指定公网地址（下面几个平台会自动识别，一般不用设） | 空 |

**只要把 `DATA_DIR` 指到平台挂载的持久卷上，数据就不会丢。** 这是长期使用的唯一重点。

### 方案 A：Render（最省事，推荐）

1. 把 `party-invite` 整个目录推到一个 GitHub 仓库（私有仓库也行）
2. Render 控制台 → **New → Blueprint** → 选这个仓库，它会自动读 `render.yaml`
3. 确认两件事就点 Deploy：
   - `plan` 是 **starter**（`free` 计划**不支持持久磁盘**，重启数据全丢，别选）
   - `disk` 挂载在 `/data`，`DATA_DIR` 也是 `/data`
4. 部署完拿到 `https://party-invite-xxxx.onrender.com`，进 Render 的 **Logs** 就能看到打印好的三条带域名链接

`render.yaml` 里已经把 `region` 设成 `singapore`，国内访问延迟比美区低不少。

### 方案 B：Fly.io（有香港节点，国内最快）

```bash
fly launch --no-deploy          # 会问 app 名字，可以直接用现成的 fly.toml
fly volumes create party_data --size 1 --region hkg
fly deploy
```

`fly.toml` 里 `DATA_DIR=/data`，持久卷也挂在 `/data`，两边一致才不会丢数据。
`primary_region = "hkg"` 是香港，国内访问比欧美节点快一个档次。

### 方案 C：Railway

把仓库连上之后 Railway 会自动读 `railway.json` 用 Dockerfile 构建。
但 **Volume 只能在 Railway 网页控制台添加**（命令行和 JSON 都不支持）：

1. 服务 → **Settings → Volumes → Add Volume**，Mount Path 填 `/data`
2. 加环境变量 `DATA_DIR=/data`
3. Redeploy

⚠️ 不挂 Volume 的话，每次重新部署数据都会清空 —— 这个坑 Railway 不会提醒你。

### 自己有一台云服务器

```bash
# 在服务器上
PORT=4173 DATA_DIR=/var/lib/party-invite node server.js
```

想用 Docker 也行：

```bash
docker build -t party-invite .
docker run -d --name party -p 4173:4173 -v /srv/party:/data -e TZ=Asia/Shanghai party-invite
```

本地想先验证镜像能不能跑，用 `docker compose up` 即可，数据会落在 `./docker-data`。

### 部署后要注意

- **令牌会变吗？** 不会。令牌存在 `data.json` 里，只要数据盘没丢，链接就一直有效
- **别忘了备份**：`data.json` 就几十 KB，定期下载一份就行
- **HTTPS 是平台自动给的**，微信里点链接也能正常打开
- 服务已加基础安全头（`nosniff`、`SAMEORIGIN`），并对路径穿越与畸形 URL 做了防护，
  公网上被扫也不至于崩

## 安全说明

链接里的 `t=...` 是身份令牌：

- `organizer` 令牌能改数据，**别外发**
- 发给对方的用 `person` 令牌那条
- 只读看板链接不含令牌，可以放心发群里

访客视角会自动隐去备注（`note`）和推脱补充说明（`reasonNote`），只能看到理由标签和协商过程。

## 文件结构

```
party-invite/
├── server.js          # 零依赖 Node 服务：静态托管 + JSON 接口 + 落盘 + v1→v2 数据迁移
├── data.json          # 数据（首次启动自动生成 7 条示例，含历史月份）
├── Dockerfile         # 容器化（云托管用）
├── docker-compose.yml # 本地验证镜像
├── render.yaml        # Render Blueprint
├── railway.json       # Railway 配置
├── fly.toml           # Fly.io 配置
├── _v1_backup/        # v1（单选同意/推脱/改期）全套备份
└── public/
    ├── index.html
    ├── style.css
    └── app.js
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state?t=TOKEN` | 拉全量状态（按令牌返回不同视角） |
| POST | `/api/events` | 新建邀请（仅组织者），body: `{title, note, options:[{dim,date,time} \| {dim,label}]}` |
| PATCH | `/api/events/:id` | 被邀请人回应 `{action:'reply'\|'decline', selection, newOptions, objections}`；组织者改组 `{options}` |
| DELETE | `/api/events/:id` | 删除（仅组织者） |
| PATCH | `/api/config` | 改聚会名 / 对方称呼 / 理由标签 |

异议对象结构：`{dim:'time'|'place', oid:'t1', reason:'加班', note:'...'}`，
`oid` 指向具体候选，所以看板上能显示成「地点异议 · 国贸太远」而不是笼统的「地点异议」。

## 三个容易踩的坑（已修）

1. **`<button>` 里不能嵌 `<button>`**：把「不接受」按钮嵌在候选按钮内，浏览器会把点击都算给外层，
   导致异议按钮点不动。现改成同一行两个并列按钮（`.pick-row`）。
2. **弹窗事件不能重复绑定**：`renderReply()` 每次重绘都 `addEventListener` 会让监听器累积，
   一次点击触发 N 次、状态互相覆盖。现用 `dataset.bound` 保证只绑一次。
3. **`new URL(req.url, base)` 遇到畸形 URL 会抛异常**：`GET //` 这种请求能让 `ERR_INVALID_URL`
   直接把整个进程带崩 —— 本地无所谓，上公网就是任何人一条命令打挂你的服务。
   现在 `createServer` 里包了 try/catch 返回 400，`Host` 头也做了格式校验后才拿来当 base。
