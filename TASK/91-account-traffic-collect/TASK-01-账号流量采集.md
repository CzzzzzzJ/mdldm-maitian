# TASK-01：修复账号作品采集并用当前账号验收

- Issue: #91
- Status: done
- Depends on: none
- Test: `tests/account-bilibili.test.mjs`、`tests/account-douyin.test.mjs`、`tests/account-traffic-web.test.mjs`

## 任务范围

适配 B 站创作者后台的零作品响应和抖音创作者后台的滚动列表。通过回归测试和当前账号重新采集验证结果。

## 验收标准

- [x] B 站明确为 0 条时，`null` 空列表采集成功。异常或不完整响应依然失败。
- [x] 抖音滚动列表确认到底后保存完整作品，停滞时报告错误。
- [x] 当前麦田流量页显示 B 站已采集 0 个作品、抖音已采集 7 个作品，且抖音 7 条作品均可见。
- [x] 仓库测试通过。

## 验证方式

- 运行 `node --test 'tests/**/*.test.mjs'`。
- 从修复分支运行 `metrics-accounts --skip xhs`，使用现有配置、专用浏览器和数据库，在流量页核对两行状态和抖音作品数。

## 执行结果

- Outcome: passed
- Notes: 当前账号已重新采集，流量页的账号状态、作品数与数据库一致。

### 验证记录

| 日期 / 修订 | 命令或操作 | 实际结果 | 证据 |
| --- | --- | --- | --- |
| 2026-11-30 / 修复前 | 运行 B 站和抖音回归用例 | 新增用例复现 B 站空列表误报和抖音滚动列表识别失败 | `tests/account-bilibili.test.mjs`、`tests/account-douyin.test.mjs` |
| 2026-11-30 / 本任务修订 | `node --test 'tests/**/*.test.mjs'` | 171 项通过 | B 站空列表、抖音滚动到底及滚动停滞等回归用例通过 |
| 2026-11-30 / 本任务修订 | `node src/hub.mjs metrics-accounts --skip xhs` | 通过 | 现有专用 Chrome 和数据库中，B 站 13:27:57 保存 0 条，抖音 13:28:03 保存 7 条，北京时间 |
| 2026-11-30 / 本任务修订 | 浏览器检查现有流量页及两页作品明细 | 通过 | B 站 `0 / 已采集`，抖音 `7 / 已采集`，两页合计显示 7 个不同的抖音作品 |
