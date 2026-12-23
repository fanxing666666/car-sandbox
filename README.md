# car-sandbox

造一辆你理想中的车，再看看市面上哪辆车最像它。纯静态 H5 造车台 + 同源可选 AI 解读；无前端框架、无构建步骤。

> 项目仓库：[fanxing666666/car-sandbox](https://github.com/fanxing666666/car-sandbox)。当前没有已上线的公网地址；本地运行即可体验。

## 能做什么

- 11 步造车：能源、尺寸、电池/续航、动力、底盘、智驾、座舱等；顶部读数和车辆示意图实时更新。
- 三视图切换、预算条、一句话造车、预设起点、分享链接、返回修改和重新开始。
- 用 127 台真实车型的本地库做 8 维相似度匹配，展示最像的 3 辆；匹配分不是安全或质量评级。
- 可选的 AI 解读：展示时默认关闭；开启后由后端用可信输入重新计算，再对模型输出做数字白名单校验。

## 本地运行

要求 Python 3.10+；只有运行 AI 服务才需要安装 `requirements.txt`。

```powershell
# 仅前端：无依赖，浏览器打开 http://127.0.0.1:8000
python -m http.server 8000 --bind 127.0.0.1

# 前端 + AI 解读接口（默认仍关闭 AI，不读 key、不调用模型）
pip install -r requirements.txt
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

如需本地体验 AI，复制 `.env.example` 为 `.env`，填写自己的 key，并显式设置 `EXPLAIN_ENABLED=1` 后重启服务。不要提交 `.env`。

## 测试

```powershell
# Python 回归；前端 JS 回归由 unittest 自动调用 Node
$env:PYTHONUTF8="1"
python -m unittest tests.test_p0 tests.test_hardening -v

# 真实浏览器 E2E：首次需 npm install；默认用本机 Edge 启动服务
node tests/e2e.mjs

# 或一次跑完以上两类
npm test
```

- E2E 默认在 `127.0.0.1:8161` 临时启动 `python -m http.server`。可用 `E2E_BASE_URL` 指向已启动的服务；用 `PLAYWRIGHT_BROWSER_PATH` 指定 Chromium/Edge。
- E2E 在 375×812 与 1280×900 逐步点到结果页，检查标题推进、横向溢出、三张匹配卡、占位解读只请求一次及 `car_input` 载荷；移动端逐页检查有效命中区，320/390/414 宽度只查首屏；收集页面/控制台错误并截图到 `tests/artifacts/`（不入库）。不自动测试预算条或分享恢复，也不检查键盘/减弱动效偏好。
- **E2E 不调用真实模型**：浏览器层拦截 `/api/explain`，返回固定占位文本，只验证前端请求、可见状态与响应渲染。后端真实请求路径由 Python 单测 mock 验证；上线前仍应做一次经批准的真实调用验收。

## 数据与验证

- `data/cars.csv`：6 台冻结的标定/拟合样本（3 纯电、3 燃油）；不要把它说成独立验证集。
- `data/cars_library.csv`：127 台匹配候选（抽样浏览，不是市场全量）。库中有 82 行 CLTC 字段（含 51 台纯电及 31 台插混/增程，口径不可混算），但缺少整备质量、风阻与破百真值，且含与标定车同款的行；不能直接当作独立验证集。
- `scripts/evaluate.py` 当前在标定集上：整备质量 **FAIL**（Model 3 +15.7%）、破百 PASS、纯电续航 PASS。因此项目当前**不是**“全部精度验收通过”，详细数字、误差原因和补数方案见 [docs/VALIDATION.md](docs/VALIDATION.md)。
- 引擎/匹配生成物由脚本产生，不要手改 JSON；不要为了让误差过线而改冻结样本、目标或常数。

## AI 接口与安全边界

`POST /api/explain` 请求体必须含 `engine_result`、`match_result`、`car_brief` 和 **`car_input`**。后端只信任自己用 `backend/trust.py` 重算的成本、加速与续航；不匹配或不完整的 `car_input` 会被拒绝。响应成功为 `{text, chars, limit}`；失败为 `{error, message}`。

- 默认关闭：未显式设为 `1/true/yes/on` 时，在构造配置、读取 key、扣额度、调模型前就返回 `503 explain_disabled`。
- 同源优先；同站跨源（例如子域页面调用 API 域名）必须在 `EXPLAIN_ALLOWED_ORIGINS` 精确列出来源，不能靠通配符。浏览器标记 `Sec-Fetch-Site: cross-site` 的请求一律拒绝，即使 Origin 在白名单中也不放行，所以白名单不等于可以完全跨站部署。无 Origin 头的非浏览器请求不受来源检查拦截，因此不要把服务直接裸露到公网。
- 单请求体 64 KiB；默认按进程限制每 IP 每分钟 6 次、同时 2 个、每日真实模型调用 100 次（含验证失败后的重试），见 `.env.example`。这些是**单 worker 进程内**计数，重启清零；多进程/多实例部署需在网关或共享存储统一限流。
- 前端固定调用同源 `/api/explain`；跨域部署不仅要改地址，还要配后端来源白名单。
- 输出白名单只检查数字来源、格式和长度，不等于事实正确性保证。模型可能失败或超时，前端会静默隐藏解读，不影响造车与匹配主流程。

## 目录

| 路径 | 用途 |
| --- | --- |
| `src/engine.js` | 浏览器与 Python `scripts/simulate.py` 同口径的物理/成本估算 |
| `src/` | 无构建的单页应用与样式；数据由 `data/*.json` 注入 |
| `scripts/` | 模拟、标定、评估、数据校验、生成物导出、可选采集脚本 |
| `backend/` | FastAPI 解读接口、可信重算、白名单校验、进程内防护 |
| `tests/` | P0 回归、P1/P2 加固回归、真实浏览器 E2E |
| `docs/` | 产品规则、架构接口、数据采集与验证口径 |
| `HANDOFF.md` | 接续快照；先读文首“现状快照”，其余是历史记录 |

## 当前边界

- 只有本地/自托管运行方式，**尚未部署上线**；部署形态（同源或跨域）仍需确定。
- RAG 属于后续迭代，未进入当前运行路径；AI 默认关闭，不应把占位 E2E 当作真实模型验收。
- 估算用于选型与交互演示，不是厂家公告、成交价、认证续航或购车承诺；参考总价 = BOM 估算成本 + 选装价差，不是售价。
- 触控命中区与横向溢出已在真实浏览器检查；视觉回归截图是工程证据，不替代人工设计验收。已知限制与历史见 [HANDOFF.md](HANDOFF.md)、[docs/ARCH.md](docs/ARCH.md)、[docs/SPEC.md](docs/SPEC.md)。
