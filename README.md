<div align="center">

# **⚙️ UnblockNeteaseMusic - Utils**

[![Version](https://img.shields.io/npm/v/@neteasecloudmusicapienhanced/unblockmusic-utils)](https://www.npmjs.com/package/@neteasecloudmusicapienhanced/unblockmusic-utils)
[![License](https://img.shields.io/npm/l/@neteasecloudmusicapienhanced/unblockmusic-utils)](LICENSE)
[![Node](https://img.shields.io/node/v/@neteasecloudmusicapienhanced/unblockmusic-utils)](https://nodejs.org/)

为 [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced) 提供的音源匹配工具

</div>

---

## 项目特点

- **多音源支持** - 音源**并发**请求，按名称优先级选择成功结果，选定后取消其余；单模块超时默认 5s，最坏延迟 ≈ 超时预算
- **配置式接入** - 普通 HTTP 音源在 `sources.yaml` 中添加一行即可，特殊逻辑仍支持 JS 模块
- **RESTful API** - 标准 HTTP 接口，易于集成
- **模块化设计** - 可作为独立服务或 npm 包使用
- **简单部署** - 支持 Vercel 一键部署

## 📦 安装

### 克隆项目

```bash
git clone https://github.com/NeteaseCloudMusicApiEnhanced/UnblockNeteaseMusic-utils.git
cd UnblockNeteaseMusic-utils

# 安装依赖
pnpm install  # 推荐
# 或
npm install
```

### 直接使用 npx（无需安装）

```bash
npx @neteasecloudmusicapienhanced/unblockmusic-utils
```

## 🚀 快速开始

### 命令行运行

```bash
# 使用默认端口 3000
npm run start
pnpm start

# 指定端口
npx . --port 8080
PORT=8080 npm run start

# 显示帮助信息
npx . --help
```

### 开发模式

```bash
npm run dev  # 使用 nodemon 自动重启
```

### Vercel 部署

项目已配置 `vercel.json`，可以直接推送到 Vercel 部署：

```bash
vercel deploy
```

## 📡 API 文档

### 获取音乐链接

#### GET /match

```bash
curl "http://localhost:3000/match?id=123456"
curl "http://localhost:3000/match?id=123456&source=unm"
```

#### POST /match

```bash
curl -X POST http://localhost:3000/match \
  -H "Content-Type: application/json" \
  -d '{"id": "123456", "source": "unm"}'
```

**请求参数：**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | string | ✅ | 网易云音乐歌曲 ID |
| `source` | string | ❌ | 指定音源模块（不指定则自动选择） |

**响应示例：**

```json
{
  "code": 200,
  "data": {
    "url": "https://example.com/music.mp3"
  }
}
```

### 内部接口

#### 获取音源列表

```bash
GET /inner/modules
```

响应：

```json
{
  "code": 200,
  "data": {
    "modules": ["byfuns", "ddyr", "gdmusic", "msls", "oi", "qijieya", "unm"]
  }
}
```

#### 获取版本信息

```bash
GET /inner/version
```

响应：

```json
{
  "code": 200,
  "data": {
    "version": "0.2.0"
  }
}
```

## 🔌 作为模块使用

```javascript
const { matchID } = require('@neteasecloudmusicapienhanced/unblockmusic-utils');

// 匹配歌曲（自动选择音源）
const result = await matchID('123456');

// 指定音源
const result = await matchID('123456', 'unm');

console.log(result);
// { code: 200, data: { url: "..." } }
```

## ⚙️ 配置

### 添加音源

在根目录 `sources.yaml` 添加一行，`{id}` 会自动替换为经过 URL 编码的歌曲 ID：

```yaml
example: https://example.com/music?id={id}
```

默认自动识别重定向的 `Location`、纯文本链接，以及响应正文的 `url`、`data.url`、`data[0].url` 或顶层数组的 `[0].url`。只有 HTTP(S) 链接会被接受。

返回结构特殊时，用 `result` 指定**响应正文**中的路径，支持点号和数组下标：

```yaml
example:
  url: https://example.com/music?id={id}
  result: payload.music[0].url
```

需要音质切换或失败重试时，可选配置如下：

```yaml
example:
  url: https://example.com/music?id={id}&quality={quality}
  quality:
    lossless: flac
    standard: mp3
  fallback: true
```

- `quality`：默认使用 `lossless`；环境变量 `DISABLE_FLAC` 恰为 `true` 时使用 `standard`，每次请求读取。
- `fallback`：默认不重试；开启后仅在请求抛错时重试一次，并在第二次请求跟随重定向。空结果或取消请求不会触发重试，两次请求共享模块的总超时预算。
- 配置和 `modules/*.js` 在启动时合并，按名称排序决定优先级。修改后重启服务；`npm run dev` 会监听 YAML 并自动重启。`/inner/modules` 和页面会使用同一份音源列表。
- 需要 SDK、签名或多步逻辑的音源仍可放在 `modules/<name>.js`，导出异步函数 `(id, options = {}) => URL | null` 或同名对象方法，见 `modules/unm.js`。JS 与 YAML 音源不能重名。
- 配置按包目录解析，不依赖当前工作目录；YAML 语法、字段或重名错误会在启动时报告。文件缺失或留空时仅加载 JS 音源。

### 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | 3000 | 服务监听端口 |
| `NODE_ENV` | - | 运行环境（production/development） |
| `DISABLE_FLAC` | false | 恰为 `true` 时，HTTP 音源使用 `quality.standard`，否则使用 `quality.lossless` |
| `UNBLOCK_MODULE_TIMEOUT_MS` | 5000 | 单个音源模块的超时（毫秒，范围 100~30000，可用 `.env` 覆盖）。所有模块**同时**发起请求，按名称优先级选择结果后取消其余请求；最坏延迟 ≈ 该超时预算（高优先级源挂起时会占满预算），而不是各模块耗时之和 |

CLI/服务入口会加载 `.env`；直接引用 `src/match.js` 时由宿主加载环境变量。

### 离线测试

安装依赖后执行 `npm run test:unit`。测试使用真实 YAML 解析器，外部音源请求均被替换；`npm test` 是访问真实 `unm` 音源的手动检查。

### 命令行选项

```bash
--port, -p <端口号>    指定服务器端口
--help, -h            显示帮助信息
```

## 📄 许可证

MIT License - 详见 [LICENSE](LICENSE) 文件

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

## 🔗 相关项目

- [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced) - 增强版网易云音乐 API
- [UnblockNeteaseMusic](https://github.com/UnblockNeteaseMusic/server) - 网易云音乐解锁核心库

---

<div align="center">

Made with ❤️ by NeteaseCloudMusicApiEnhanced

</div>
