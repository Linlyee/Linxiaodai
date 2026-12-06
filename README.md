<div align="center">

<img src="./public/brand/linxiaodai-mascot.png" alt="林小呆 Linxiaodai" width="128" style="border-radius: 28px;" />

# 🍙 林小呆 · Linxiaodai

**你的 AI 极致省钱外卖决策助手 · 花十几块吃顿好的**  
*An AI-Powered Value-First Food Ordering Assistant — Smarter Savings, Real Nearby Menus, Zero Decision Fatigue.*

<p>
  <a href="https://linlyee.github.io/Linxiaodai/">
    <img src="https://img.shields.io/badge/🌐_在线公开体验-GitHub_Pages-EA580C?style=for-the-badge" alt="Live Demo on GitHub Pages" />
  </a>
</p>

<p>
  <img src="https://img.shields.io/badge/React-19.2-EA580C?style=flat-square&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-C2410C?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-8.2-D97706?style=flat-square&logo=vite&logoColor=white" alt="Vite 8" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4.3-0F766E?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4" />
  <img src="https://img.shields.io/badge/FastAPI-Python_3.10+-0D9488?style=flat-square&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/SQLite-WAL_Indexed-57534E?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
</p>

<p>
  <a href="https://linlyee.github.io/Linxiaodai/"><b>🚀 立即在线体验</b></a> •
  <a href="#-为什么做林小呆">产品理念</a> •
  <a href="#-五大极致省钱闭环">核心闭环</a> •
  <a href="#-功能版图一览">功能版图</a> •
  <a href="#-技术架构">技术架构</a> •
  <a href="#-快速开始">快速开始</a> •
  <a href="#-安全与隐私红线">安全红线</a>
</p>

</div>

---

## ✨ 为什么做「林小呆」？

每天点外卖最耗神的，从来不是「没有店」，而是**在起送门槛、隐形打包费、配送费刺客和快过期的满减神券之间来回算账**。

**林小呆（Linxiaodai）** 把「**十几块极致省钱**」作为第一性原理，用自然语言连接真实附近商家与个人美团神券，把繁琐的比价、凑起送、踩券门槛和防刺客检测全部交给 AI 自动算清——**首屏一眼见真实低价好店，3 秒挑出券后最省方案，把「食运盲盒」做成轻松好玩的小彩蛋**。

| 传统外卖平台 | 🍙 林小呆 · Linxiaodai |
| :--- | :--- |
| 满屏原价与营销弹窗，算完满减和配送才发现贵了一倍 | **券后真实到手价优先**，把商品价、打包费、配送费、满减神券一次算透 |
| 单点差 ¥3 起送，翻遍菜单也不知道凑什么最值 | **起送价硬闭环**，自动匹配高口碑小食跨过起送线，绝不推荐卡死下单的残缺单 |
| 满 ¥35 减 ¥16 神券放到过期才想起来 | **临期神券急救 & 卡点王炸**，优先盯紧即将到期的个人大额券，卡点凑满减最狠 |
| 结账才发现打包 + 配送占餐费一半 | **打包 + 配送刺客自动检测**，免配低费一目了然，异常高费提前标红劝退 |
| 不敢轻易试新流程，担心误触扣款 | **模拟付款 / 真实付款双轨并排**：零成本体验全流程，或一键复制清单跳转美团核价下单 |

---

## 🎯 五大极致省钱闭环

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>1. 十几块直选 & 起送价硬闭环</h3>
      <p>首屏直接露出附近真店券后低价榜，默认按 <code>¥15 / ¥20 / ¥25 / ¥35</code> 预算筛选。若招牌单品未达起送线，算法自动搭配同店高分小食/饮品，保证每一张推荐卡都「<strong>跨过起送、可直接下单</strong>」。</p>
    </td>
    <td width="50%" valign="top">
      <h3>2. 临期神券急救 & 神券卡点王炸</h3>
      <p>自动读取用户手头可用神券与过期倒计时：快到期的大额券在顶部置顶提醒，并专属生成「<strong>神券卡点王炸</strong>」榜单——精准踩中满减门槛（如满 ¥35 减 ¥16），把每一张神券榨出最高性价比。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>3. 打包 + 配送刺客实时预警</h3>
      <p>结算与选店全程透明拆解商品小计、配送费与打包费占比。免配送/低打包店主动高亮「<strong>实诚低费</strong>」，遇到配送+打包费畸高门店立即发出醒目预警并给出凑单摊薄建议。</p>
    </td>
    <td width="50%" valign="top">
      <h3>4. 个人省钱战绩账本</h3>
      <p>基于 <code>GET /api/user/savings-summary</code> 持久化记录每一笔实付账单与优惠明细，实时统计<strong>累计已省金额、平均每顿实付、相当于白吃几顿</strong>以及可用神券池，让省钱看得见、有正反馈。</p>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>5. 模拟付款 & 真实付款 · 零心理负担的双轨结算</h3>
      <p>购物袋底部并排提供对称双操作：<strong>「模拟付款」</strong>用于安全体验完整下单、出餐、骑手配送五阶段进度与餐后打卡（绝不扣钱、不提交外部订单）；<strong>「真实付款」</strong>在完成实时核价后，自动复制精准点单清单并引导前往美团核价领膨胀券完成交易，全程保障资金与账号安全。</p>
    </td>
  </tr>
</table>

---

## 🧭 功能版图一览

<details open>
<summary><b>🔥 省钱发现与 AI 吃货问餐</b></summary>

- **暖瓷美学首屏（Bento Launchpad）**：1440px 桌面端与移动端响应式自适应，首屏零折叠直出「十几块直选 / 神券卡点王炸」真店榜。
- **自然语言 AI 问餐**：直接说「¥18 以内热乎的、微辣、不要香菜、30 分钟内送到」，AI 结合个人过敏原硬过滤与历史口味，给出 **3 家横评速览 + 完整算账理由**。
- **附近真店广场（Marketplace）**：支持品类、预算、神券狠减、免配送、送达时效多维组合筛选，点进任意门店可浏览完整双栏菜单与多规格选配。
- **实时核价与原地凑单**：结算前二次校验价格、库存与起送门槛，差额未满时就地展开小食凑单流，一键补齐。

</details>

<details>
<summary><b>🎁 趣味彩蛋与口味成长系统</b></summary>

<table>
  <tr>
    <td width="110" align="center" valign="middle">
      <img src="./public/brand/blindbox-hero.png" alt="省钱食运盲盒" width="84" />
    </td>
    <td>
      <ul>
        <li><b>省钱食运盲盒</b>：纠结吃什么时摇一摇，基于当前预算与手头神券抽出天选主推 + 2 家备选，不满意可按「再便宜点 / 换个品类 / 30 分内送达」秒速微调。</li>
        <li><b>今日食欲人格测试</b>：3 道直觉题生成专属吃饭签，结果一键转为推荐筛选条件。</li>
        <li><b>味觉档案与过敏原硬过滤</b>：精细配置辣度、预算、偏爱菜系、忌口与过敏原，后端算法执行硬性剔除。</li>
        <li><b>心动菜单 / 回味打卡 / 味觉探险护照 / 一周饭感周报 / 饭搭子选餐房</b>：从个人收藏复购到好友 6 位口令实时投票选餐，覆盖吃前—吃中—吃后完整闭环。</li>
      </ul>
    </td>
  </tr>
</table>

</details>

<details>
<summary><b>⚡ 性能与工程品质（Web 3.0 架构重构）</b></summary>

- **极致首屏包体**：15 个重型业务抽屉与弹窗全面实施 `React.lazy` 路由/按需拆包，主包由 `653.5 KB` 压降至 **`271.03 KB`**；内置全局 `ErrorBoundary` 防白屏与可恢复断网提示。
- **高性能后端数据层**：FastAPI + SQLite WAL 模式配合 **8 条复合索引**，彻底消除列表与门店聚合中的 N+1 查询瓶颈。
- **双通道鉴权与安全防护**：同时兼容浏览器 HttpOnly Cookie 与无 Cookie 端 `Authorization: Bearer` / `X-Session-Token`；内置 SSRF 内网地址拦截、订单/地址归属越权校验、XSS 净化及 HMAC-SHA256 回调验签。
- **设计系统规范**：暖瓷陶土高质感视觉语言（暖瓷底 `#FAF7F2` × 暖陶土焦点 × 暖炭排版），详见 [`design-system/linxiaodai/MASTER.md`](./design-system/linxiaodai/MASTER.md)。

</details>

---

## 🏗️ 技术架构

```mermaid
flowchart LR
    subgraph Web["Web 前端 (React 19 + TypeScript + Vite 8 + Tailwind CSS 4)"]
        UI["暖瓷 Bento 首屏 / 真店广场 / AI 问餐"]
        Drawers["按需懒加载抽屉\n(门店菜单 · 购物袋 · 履约订单 · 味觉护照)"]
        Auth["会话管理 & 断网恢复层"]
    end

    subgraph API["FastAPI 后端 (Python 3.10+)"]
        Router["REST API & 双通道鉴权\n(Cookie / Bearer Token)"]
        AIEngine["AI 决策与省钱引擎\n(起送闭环 · 神券卡点 · 刺客检测 · 过敏原硬过滤)"]
        Bridge["渠道桥接与位置服务\n(本地授权同步 · 实时核价 · 安全脱敏)"]
    end

    subgraph Storage["本地持久化"]
        DB[("SQLite WAL\n8 条复合索引")]
    end

    UI --> Auth
    Drawers --> Auth
    Auth <-->|HTTP / JSON| Router
    Router --> AIEngine
    Router --> Bridge
    AIEngine <--> DB
    Bridge <--> DB
```

---

## 🚀 快速开始

### 🌐 在线直接体验（无需安装）

直接打开 GitHub Pages 公开体验链接：**https://linlyee.github.io/Linxiaodai/**

> 内置纯浏览器端演示省钱引擎（10 家精选多品类门店 · 50 道含多规格菜品 · 临期神券急救 · AI 问餐 · 模拟付款五阶段履约 · 省钱战绩账本，数据保存在本地浏览器 `localStorage`）。如需扫码直连真实美团同步你身边的真店与神券，请使用下方本地启动方式。

### 方式一：Windows 一键启动（最省心）

克隆仓库后，直接双击项目根目录的 **[`start.bat`](./start.bat)**：

- 自动检测 Python 3.10+ 与 Node.js 18+ 环境；
- 首次自动创建 `.venv`、安装前后端依赖并检测浏览器内核；
- 自动清理旧占用的 `8000` / `5173` 端口，拉起前后端并自动打开浏览器访问 `http://127.0.0.1:5173`（同时打印同 Wi-Fi 手机局域网访问地址）。

### 方式二：手动命令行运行（Windows / macOS / Linux）

```bash
# 1. 克隆项目
git clone https://github.com/Linlyee/Linxiaodai.git
cd Linxiaodai

# 2. 初始化并启动 FastAPI 后端（端口 8000）
python -m venv .venv
# Windows:
.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload
# macOS / Linux:
# source .venv/bin/activate && pip install -r backend/requirements.txt
# uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload

# 3. 另开终端安装并启动 Vite 前端（端口 5173）
npm install
npm run dev
```

打开浏览器访问 `http://127.0.0.1:5173`：
- 点击 **「免注册 · 一键快速体验」** 可直接进入（或使用演示账号 `demo@linxiaodai.com` / `demo123`）；
- 接口文档自动托管于 `http://127.0.0.1:8000/docs`。

### 方式三：Docker Compose 运行

```bash
docker compose up --build
```

### 运行自动化测试与生产构建

```bash
# 后端核心引擎与安全单测
.venv\Scripts\python.exe -m pytest backend/test_kernel.py -q

# 前端接口单测与生产构建检查
npm test
npm run build
```

---

## 📂 项目目录结构

```text
Linxiaodai/
├── public/
│   ├── brand/                 # 林小呆 3D 吉祥物与盲盒品牌视觉资产
│   └── favicon.png
├── src/
│   ├── App.tsx                # 应用主容器（15 模块 React.lazy 懒加载与状态协调）
│   ├── api.ts                 # 强类型 API 客户端（超时、重试、断网恢复）
│   ├── app.css                # 暖瓷陶土 Design Tokens 与动效样式
│   ├── types/                 # 全量 TypeScript 领域模型定义
│   └── ui/                    # 模块化 UI 组件体系
│       ├── BentoLaunchpad.tsx # 省钱首屏（十几块直选 + 神券卡点王炸 + 临期券急救）
│       ├── MarketplaceView.tsx# 附近真店多维筛选广场
│       ├── ChatView.tsx       # AI 吃货问餐与三店横评
│       ├── ShopMenuDrawer.tsx # 门店双栏点餐与多规格选配
│       ├── CartDrawer.tsx     # 实时核价、原地凑单、模拟/真实双付款购物袋
│       ├── OrdersDrawer.tsx   # 五阶段履约进度、省钱战绩账本与再来一单
│       └── modals/            # 盲盒、食欲人格、味觉护照、饭搭子选餐房、周报等
├── backend/
│   ├── app.py                 # FastAPI 路由、鉴权、账本与订单状态机
│   ├── ai_engine.py           # 省钱推荐算法、起送闭环、神券卡点与过敏原硬过滤
│   ├── meituan_bridge.py      # 本地授权同步桥接（所有凭证仅留存用户本机）
│   ├── location_service.py    # 定位解析与配送范围服务
│   └── test_kernel.py         # 后端核心算法、鉴权与安全单测套件
├── design-system/
│   └── linxiaodai/MASTER.md   # 林小呆暖瓷视觉设计规范
├── start.bat                  # Windows 一键检测与双端启动脚本
└── docker-compose.yml         # 容器化部署配置
```

---

## 🔒 安全与隐私红线

- **本地数据自治**：用户的个人会话、美团本地授权配置目录（`backend/.meituan_profile/`）与本地 SQLite 数据库（`backend/*.db*`）均已纳入 `.gitignore`，**绝不上传任何个人凭证、收货地址、订单或 Cookie 到代码仓库**。
- **交易零越权承诺**：在未获官方商业支付与履约合作授权前，系统**绝不代用户执行真实扣款或静默提交真实外卖订单**；站内提供「模拟付款」完整体验链路，真实下单通过核价后跳转原平台由用户亲自确认。
- **渠道回调验签**：支持配置 `PROVIDER_MEITUAN_WEBHOOK_SECRET` 对 `POST /api/provider-callbacks/{provider_key}/orders/{order_id}` 执行 `HMAC-SHA256` 签名校验、幂等写入与防状态倒退保护。

---

<div align="center">
  <sub>Built with warmth & discipline · 让每一顿十几块的外卖，都吃得踏实又开心 🍙</sub>
</div>
