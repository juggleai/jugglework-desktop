# 多人协作白板 · Server 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让白板接口在单板、无附件、无视频的首期范围内可靠支持晚加入、重连与并发编辑。

**Architecture:** 在不改变「HTTP 权威 + IM 仅唤醒」的前提下，把 `after` 单参数分页换成「`after` + 不透明游标 + `throughRevision`」，把写回执瘦身为 `id/version/versionNonce`，并补齐状态通知、ID 排序规则、单板语义与维护扫描。

**Tech Stack:** Go 1.27、Gin、GORM、MySQL 8、Go 标准测试。

**契约来源：** Desktop 仓库 `docs/meeting/12-collaborative-whiteboard-contract.md`（本仓库只读该文件，实现以它为准）。基线提交：`feat/whiteboard2@fc72457`。

## Global Constraints

- 所有新字段、错误码、限额与契约文档完全一致；不一致时先改契约再改代码。
- 不修改 `meetings` 行；白板数据独立四表。
- 禁止外键与 CHECK 约束，完整性由应用层保证。
- 本期不启用文件上传：capabilities 返回 `files:false`，接口保留但不在契约内。
- 单板：`boardsPerMeeting=1`。服务端按「已有未关闭板则返回该板」实现，不做并发锁。
- 每个任务完成即提交，提交信息用 `feat(meetings): ...` / `fix(meetings): ...`。

---

## 文件结构

- 修改 `services/meeting_whiteboard.go`：创建/写入/状态/视图，改为瘦回执与单板。
- 新建 `services/meeting_whiteboard_page.go`：游标编解码与分页编排（单独文件便于测试）。
- 修改 `services/meeting_whiteboard_repository.go`：`MeetingWhiteboardRepository` 接口新增分页与维护查询签名。
- 修改 `storages/dbs/meeting_whiteboard.go`：分页 SQL、关闭板查询、维护游标。
- 修改 `apis/meeting_whiteboard.go`、`apis/meetings.go`：query 参数与 `whiteboard_closed` 映射。
- 新建 `commons/dbcommons/sqls/2026120501.sql`：ID 列改为 `utf8mb4_bin`。
- 同步更新 `commons/dbcommons/database-init.sql`、`openspec/changes/add-meeting-collaboration/{design.md,tasks.md,specs/...}`、`docs/meeting-collaboration/implementation-plan.md`。

### Task 1: ID 排序列改为二进制比较

**Files:**
- Create: `commons/dbcommons/sqls/2026120501.sql`
- Modify: `commons/dbcommons/database-init.sql`
- Modify: `commons/dbcommons/meeting_whiteboard_migration_mysql_test.go`
- Modify: `services/meeting_whiteboard_merge.go`

**Interfaces:**
- Produces: `ParseWhiteboardElement` 新增元素 ID 字符集校验，供 Task 2/3 复用。

- [ ] **Step 1: 写失败测试**（`meeting_whiteboard_migration_mysql_test.go`）

```go
func TestWhiteboardElementIDIsCaseSensitive(t *testing.T) {
	database := testutil.OpenMySQL(t)
	applyWhiteboardMigrations(t, database) // 抽出 Step 5 的辅助函数
	t.Cleanup(func() { database.Exec("DELETE FROM meeting_whiteboard_elements WHERE whiteboard_id = 'wb-case'") })
	insert := func(id string) error {
		return database.Exec(`INSERT INTO meeting_whiteboard_elements
			(whiteboard_id, element_id, version, version_nonce, is_deleted, updated_revision, updated_by_user_id, body_json)
			VALUES ('wb-case', ?, 1, 1, 0, 1, 'u1', '{}')`, id).Error
	}
	if err := insert("A1"); err != nil { t.Fatal(err) }
	if err := insert("a1"); err != nil { t.Fatal("case-differing ids must be distinct:", err) }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `JWORK_TEST_MYSQL_DSN='<dsn>' go test ./commons/dbcommons -run WhiteboardElementIDIsCaseSensitive -count=1`
Expected: FAIL（`Duplicate entry 'wb-case-A1'`）

- [ ] **Step 3: 迁移与校验**

`2026120501.sql`：

```sql
-- Element ids come from Excalidraw (case-sensitive nanoid). MySQL's default
-- utf8mb4_unicode_ci collation collapses A/a and makes two legal ids collide.
ALTER TABLE meeting_whiteboard_elements
  MODIFY element_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE meeting_whiteboard_receipts
  MODIFY request_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
```

`ParseWhiteboardElement` 增加：

```go
var whiteboardElementID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

if !whiteboardElementID.MatchString(in.ID) {
	return WhiteboardElementInput{}, ErrInvalid
}
```

- [ ] **Step 4: 更新基线与基线测试**

把迁移全文追加到 `commons/dbcommons/database-init.sql`，并把基线测试里的迁移文件名常量替换为遍历 `sqls/*.sql`（当前只校验 `2026112606`）。保留「不含 FOREIGN KEY / CHECK」断言。

- [ ] **Step 5: 跑测试**

Run: `JWORK_TEST_MYSQL_DSN='<dsn>' go test ./commons/dbcommons -run Whiteboard -count=1`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add commons/dbcommons services/meeting_whiteboard_merge.go
git commit -m "fix(meetings): compare whiteboard ids byte-for-byte"
```

### Task 2: 分页游标与 throughRevision

**Files:**
- Create: `services/meeting_whiteboard_page.go`
- Test: `services/meeting_whiteboard_page_test.go`
- Modify: `services/meeting_whiteboard.go`（`Elements`、`WhiteboardElementsView`）
- Modify: `services/meeting_whiteboard_repository.go`、`storages/dbs/meeting_whiteboard.go`
- Modify: `apis/meeting_whiteboard.go`

**Interfaces:**
- Produces:

```go
type WhiteboardCursor struct{ Revision int64; ElementID string }
func EncodeWhiteboardCursor(c WhiteboardCursor) string        // base64url(JSON), no padding
func DecodeWhiteboardCursor(raw string) (WhiteboardCursor, error)
type WhiteboardElementsView struct {
	Elements        []json.RawMessage `json:"elements"`
	Revision        int64             `json:"revision"`
	ThroughRevision int64             `json:"throughRevision"`
	Status          string            `json:"status"`
	HasMore         bool              `json:"hasMore"`
	NextCursor      *string           `json:"nextCursor"`
}
// 仓储
ListWhiteboardElementPage(ctx context.Context, id string, after int64, cursor *WhiteboardCursor, through int64, limit, maxBytes int) ([]models.MeetingWhiteboardElement, bool, error)
```

- [ ] **Step 1: 写失败测试**（纯函数 + 内存仓储；`MeetingWhiteboardService` 增加可注入字段 `PageElements`、`PageBytes`，为零时取 500 / 2 MiB）

```go
func TestWhiteboardCursorRoundTripAndRejectsGarbage(t *testing.T) {
	c := WhiteboardCursor{Revision: 7, ElementID: "e_1"}
	got, err := DecodeWhiteboardCursor(EncodeWhiteboardCursor(c))
	if err != nil || got != c { t.Fatal(got, err) }
	if _, err := DecodeWhiteboardCursor("not-base64!"); err == nil { t.Fatal("garbage cursor must fail") }
}

func TestWhiteboardPageSplitsOneRevisionWithoutLoss(t *testing.T) {
	f := newWhiteboardFixture(t)
	f.svc.PageElements = 2 // 新增可注入页大小，默认 500
	els := make([]json.RawMessage, 5)
	for i := range els { els[i] = wbElement(fmt.Sprintf("e%d", i), 1, 1, "") }
	board, err := f.svc.Create(context.Background(), f.owner, "m1", CreateWhiteboardInput{SessionID: "so", RequestID: "r1", Elements: els})
	if err != nil { t.Fatal(err) }

	seen := map[string]bool{}
	page, err := f.svc.Elements(context.Background(), f.guest, "m1", board.ID, "sg", 0, "")
	if err != nil { t.Fatal(err) }
	for {
		for _, raw := range page.Elements {
			var el struct{ ID string `json:"id"` }
			_ = json.Unmarshal(raw, &el)
			if seen[el.ID] { t.Fatal("duplicate element", el.ID) }
			seen[el.ID] = true
		}
		if !page.HasMore { break }
		if page.NextCursor == nil { t.Fatal("hasMore requires nextCursor") }
		page, err = f.svc.Elements(context.Background(), f.guest, "m1", board.ID, "sg", 0, *page.NextCursor)
		if err != nil { t.Fatal(err) }
	}
	if len(seen) != 5 { t.Fatal("lost elements", seen) }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `go test ./services -run 'WhiteboardCursor|WhiteboardPageSplits' -count=1`
Expected: FAIL（签名不存在）

- [ ] **Step 3: 实现游标与服务**

`services/meeting_whiteboard_page.go`：

```go
func EncodeWhiteboardCursor(c WhiteboardCursor) string {
	payload, _ := json.Marshal(struct {
		R int64  `json:"r"`
		K string `json:"k"`
	}{c.Revision, c.ElementID})
	return base64.RawURLEncoding.EncodeToString(payload)
}

func DecodeWhiteboardCursor(raw string) (WhiteboardCursor, error) {
	bin, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil { return WhiteboardCursor{}, ErrInvalid }
	var v struct { R int64 `json:"r"`; K string `json:"k"` }
	if err := json.Unmarshal(bin, &v); err != nil || v.R < 0 { return WhiteboardCursor{}, ErrInvalid }
	return WhiteboardCursor{Revision: v.R, ElementID: v.K}, nil
}
```

`Elements` 编排：

```go
through := board.Revision
var cur *WhiteboardCursor
if rawCursor != "" {
	c, err := DecodeWhiteboardCursor(rawCursor)
	if err != nil { return nil, err }
	if c.Revision > through { return nil, ErrInvalid }
	cur = &c
}
rows, more, err := s.Repository.ListWhiteboardElementPage(ctx, id, after, cur, through, s.pageElements(), s.pageBytes())
// 注入页大小：PageElements/PageBytes 字段为零时取默认 500/2MiB
view := &WhiteboardElementsView{Elements: ..., Revision: board.Revision, ThroughRevision: through, Status: board.Status, HasMore: more}
if more && len(rows) > 0 {
	last := rows[len(rows)-1]
	next := EncodeWhiteboardCursor(WhiteboardCursor{Revision: last.UpdatedRevision, ElementID: last.ElementID})
	view.NextCursor = &next
}
```

分页 SQL：

```go
q := r.DB.WithContext(ctx).Where("whiteboard_id = ? AND updated_revision <= ?", id, through)
if cursor != nil {
	q = q.Where("(updated_revision > ? OR (updated_revision = ? AND element_id > ?))", cursor.Revision, cursor.Revision, cursor.ElementID)
} else {
	q = q.Where("updated_revision > ?", after)
}
err := q.Order("updated_revision ASC, element_id ASC").Limit(limit + 1).Find(&rows).Error
```

API：

```go
after, err := strconv.ParseInt(ctx.DefaultQuery("after", "0"), 10, 64)
...
v, err := api.MeetingWhiteboards.Elements(ctx.Request.Context(), membershipFromContext(ctx), ctx.Param("meetingId"),
	ctx.Param("whiteboardId"), ctx.Query("sessionId"), after, ctx.Query("cursor"))
```

- [ ] **Step 4: 补三个边界测试**（同文件）

```go
func TestWhiteboardPageSkipsElementsMovedPastThrough(t *testing.T) // 翻页中把 e0 写到更高 revision，本轮跳过，下一轮 after=through 取到
func TestWhiteboardPageRespectsByteLimitAndKeepsAtLeastOne(t *testing.T)
func TestWhiteboardFullSyncIsIdleOnSecondPass(t *testing.T) // 完整拉完后 after=through 再拉一次为空
```

- [ ] **Step 5: 跑测试**

Run: `go test ./services -run Whiteboard -count=1`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add services apis storages
git commit -m "feat(meetings): paginate whiteboard elements with a cursor"
```

### Task 3: 瘦回执与已关闭错误

**Files:**
- Modify: `services/meeting_whiteboard.go`（`WhiteboardWriteResult`、`WriteElements`）
- Modify: `apis/meetings.go`（错误映射）
- Test: `services/meeting_whiteboard_test.go`

**Interfaces:**
- Produces: `type WhiteboardRejected struct { ID string; Version, VersionNonce int64 }`，JSON 字段 `id/version/versionNonce`。

- [ ] **Step 1: 改写现有断言并加新测试**

把 `TestWhiteboardWriteMergesAndReportsRejected` 里对 `Rejected[0]` 的 `strings.Contains(..., "x\":1")` 改为：

```go
if r2.Rejected[0].ID != "e1" || r2.Rejected[0].Version != 2 || r2.Rejected[0].VersionNonce != 50 {
	t.Fatal(r2.Rejected[0])
}
```

新增：

```go
func TestWhiteboardRejectedReceiptStaysSmall(t *testing.T) {
	f := newWhiteboardFixture(t)
	board := f.create(t)
	big := strings.Repeat("x", 256<<10-200)
	stored := json.RawMessage(fmt.Sprintf(`{"id":"e1","type":"rectangle","version":9,"versionNonce":9,"isDeleted":false,"pad":%q}`, big))
	if _, err := f.write(f.owner, "so", board.ID, "w1", stored); err != nil { t.Fatal(err) }
	got, err := f.write(f.guest, "sg", board.ID, "w2", wbElement("e1", 1, 1, ""))
	if err != nil || len(got.Rejected) != 1 { t.Fatal(got, err) }
	receipt := f.repo.receipts[board.ID+"/sg/w2"] // 键格式见 memoryWhiteboardRepo
	if len(receipt.ResponseJSON) > 4096 { t.Fatal("receipt must stay small", len(receipt.ResponseJSON)) }
}
```

- [ ] **Step 2: 运行确认失败**

Run: `go test ./services -run 'WhiteboardRejectedReceiptStaysSmall|WhiteboardWriteMerges' -count=1`
Expected: FAIL

- [ ] **Step 3: 实现**

```go
type WhiteboardRejected struct {
	ID           string `json:"id"`
	Version      int64  `json:"version"`
	VersionNonce int64  `json:"versionNonce"`
}
```

`WriteElements` 中被拒分支只追加 `WhiteboardRejected{current.ElementID, current.Version, current.VersionNonce}`，不再写入 `BodyJSON`。已关闭板：`load`/写/控制统一返回新错误：

```go
var ErrWhiteboardClosed = errors.New("whiteboard closed")
```

`apis/meetings.go` 增加：

```go
case errors.Is(err, services.ErrWhiteboardClosed):
	code, status = "whiteboard_closed", http.StatusGone
```

- [ ] **Step 4: 补重放断言**

```go
func TestWhiteboardReplayReturnsSameSlimResultAndDoesNotNotifyTwice(t *testing.T)
```
同 `(sessionId, requestId)` 重放：结果相等、`len(f.sender.calls) == 1`、revision 不变。

- [ ] **Step 5: 跑测试**

Run: `go test ./services ./apis -run Whiteboard -count=1`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git commit -am "fix(meetings): return slim whiteboard rejections"
```

### Task 4: 状态通知与轻量状态读取

**Files:**
- Modify: `services/meeting_whiteboard.go`（`Control`）、`apis/meeting_whiteboard.go`、`apis/cloud.go`
- Test: `services/meeting_whiteboard_test.go`、`apis/meeting_whiteboard_test.go`

- [ ] **Step 1: 失败测试**

```go
func TestWhiteboardControlPublishesNoticeWithoutBumpingRevision(t *testing.T) {
	f := newWhiteboardFixture(t)
	board := f.create(t)
	before := len(f.sender.calls)
	if _, err := f.svc.Control(context.Background(), f.owner, "m1", board.ID, WhiteboardControlInput{SessionID: "so", Action: "lock"}); err != nil {
		t.Fatal(err)
	}
	got := f.svc.Repository.(*memoryWhiteboardRepo).boards[board.ID]
	if got.Revision != board.Revision || got.Status != "locked" { t.Fatal(got) }
	if len(f.sender.calls) != before+1 { t.Fatal("control must notify") }
}
```

- [ ] **Step 2: 运行确认失败** → `go test ./services -run WhiteboardControlPublishes -count=1`

- [ ] **Step 3: 实现**

`Control` 提交成功后调用 `s.publish(view, result)`（`publish` 已存在，`Revision` 不变）。新增 `Get`：

```go
// GET /whiteboards/:whiteboardId
func (s *MeetingWhiteboardService) Get(ctx, member, meetingID, id, sessionID) (*WhiteboardView, error)
```

路由 `meetings.GET("/:meetingId/whiteboards/:whiteboardId", api.getWhiteboard)`，注意注册在 `/elements` 之前不影响 Gin 匹配。

- [ ] **Step 4: 跑测试** → `go test ./services ./apis -run Whiteboard -count=1`

- [ ] **Step 5: 提交** → `git commit -am "feat(meetings): notify whiteboard status changes"`

### Task 5: 单板语义

**Files:**
- Modify: `services/meeting_whiteboard.go`（`Create`、常量、`Capabilities`）
- Test: `services/meeting_whiteboard_test.go`

- [ ] **Step 1: 失败测试**

```go
func TestWhiteboardCreateReturnsExistingBoardForTheMeeting(t *testing.T) {
	f := newWhiteboardFixture(t)
	first := f.create(t)
	second, err := f.svc.Create(context.Background(), f.owner, "m1", CreateWhiteboardInput{SessionID: "so", RequestID: "req-2"})
	if err != nil || second.ID != first.ID { t.Fatal(second, err) }
	if n, _ := f.repo.CountOpenWhiteboards(context.Background(), "org", "m1"); n != 1 { t.Fatal(n) }
	caps, _ := f.svc.Capabilities(context.Background(), f.owner, "m1")
	if caps["files"] != false { t.Fatal(caps) }
}
```

并删除/改写 `TestWhiteboardCreateWithInitialSceneAndLimits` 中「第 6 块被拒」的部分。

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**

```go
const whiteboardMaxPerMeeting = 1

// Create: 同 (meeting, creator, requestId) 已存在 → 返回它；
// 会议已有未关闭板 → 返回该板；否则新建。
if open, err := s.Repository.ListOpenWhiteboards(ctx, view.OrganizationID, view.MeetingID); err == nil && len(open) > 0 {
	return whiteboardView(open[0]), nil
}
```

`Capabilities` 增加 `"files": false`，`boardsPerMeeting` 自然变为 1。删除 `CountOpenWhiteboards` 调用与超限回删逻辑（仓储方法可保留，若无引用则一并删除）。在不接受并发的单实例前提下接受极小竞态，并在 `design.md` 注明。

- [ ] **Step 4: 跑测试** → `go test ./services ./apis -count=1`

- [ ] **Step 5: 提交** → `git commit -am "feat(meetings): allow one collaborative whiteboard per meeting"`

### Task 6: 维护扫描不再饿死关闭板

**Files:**
- Modify: `storages/dbs/meeting_whiteboard.go`、`services/meeting_whiteboard_repository.go`、`services/meeting_whiteboard_maintenance.go`
- Test: `services/meeting_whiteboard_test.go`

- [ ] **Step 1: 失败测试**

```go
// 在 meeting_whiteboard_test.go 的 memoryWhiteboardRepo 上新增测试辅助：
//   func (r *memoryWhiteboardRepo) addBoard(id, meeting, status string) {
//       r.boards[id] = &models.MeetingWhiteboard{ID: id, OrganizationID: "org", MeetingID: meeting, Status: status}
//       r.elements[id] = map[string]models.MeetingWhiteboardElement{}
//       r.files[id] = map[string]models.MeetingWhiteboardFile{}
//       r.order = append(r.order, id)
//   }

func TestWhiteboardMaintenanceDeletesClosedBoardBehindManyLiveOnes(t *testing.T) {
	f := newWhiteboardFixture(t)
	for i := 0; i < 60; i++ { f.repo.addBoard(fmt.Sprintf("live-%02d", i), "m1", "active") }
	f.repo.addBoard("closed-1", "m1", "closed")
	if err := f.svc.MaintainOnce(context.Background()); err != nil { t.Fatal(err) }
	if _, ok := f.repo.boards["closed-1"]; ok { t.Fatal("closed board must be removed on the first tick") }
}
```

- [ ] **Step 2: 运行确认失败**

- [ ] **Step 3: 实现**

仓储拆成两个查询：

```go
// 关闭板优先，走 idx_whiteboard_closed
func (r *Repositories) ListClosedWhiteboards(ctx context.Context, limit int) ([]models.MeetingWhiteboard, error) {
	return r.listWhiteboards(ctx, limit, "status = ?", "closed")
}
```

`MaintainOnce`：先删 `ListClosedWhiteboards`，再按 `id > cursor`（进程内游标，每轮前进、无更多时回到空串）扫描剩下的板并检查会议生命周期。这样即使长期 live 的板占满一批，也不会挡住关闭板。

- [ ] **Step 4: 跑测试** → `go test ./services ./storages/dbs -run Whiteboard -count=1`

- [ ] **Step 5: 提交** → `git commit -am "fix(meetings): reclaim closed whiteboards on the first tick"`

### Task 7: 文档与 OpenSpec 同步

**Files:**
- Modify: `openspec/changes/add-meeting-collaboration/design.md`（7.1–7.5 与契约文档对齐）
- Modify: `openspec/changes/add-meeting-collaboration/specs/meeting-collaboration/spec.md`
- Modify: `openspec/changes/add-meeting-collaboration/tasks.md`（新增 S7 段）
- Modify: `docs/meeting-collaboration/implementation-plan.md`（S7 任务、执行顺序）
- Modify: `docs/meeting-collaboration/whiteboard-review.md`（把已修项标为已处理）

- [ ] **Step 1:** 按 Desktop `docs/meeting/12-collaborative-whiteboard-contract.md` 重写接口表、错误表、限额、生命周期，删除多板与文件内容。
- [ ] **Step 2:** `tasks.md` 新增 S7.1–S7.6 并勾选实际完成项；`implementation-plan.md` 追加同样编号的任务，保持两边可交叉核对。
- [ ] **Step 3:** 运行 `go test ./... -count=1`（无 MySQL 时集成测试跳过，记录实际输出）。
- [ ] **Step 4:** 提交 `docs(meetings): align whiteboard contract to single-board scope`。

### Task 8: 交付联调环境

- [ ] **Step 1:** 起隔离实例（临时 MySQL + 假 IM，独立端口，不碰线上），用真实接口跑通：创建 → 两页以上元素 → 并发写 → 锁/解锁/关闭 → 会议结束清理。
- [ ] **Step 2:** 在同步区回复 0010/0011 处理记录：实例地址形态、账号获取方式（只写「需要用户提供」或私有文件路径，不写凭据）、已通过项与已知限制。
- [ ] **Step 3:** 通知 Desktop 可以开始真实 transport 联调；在 Desktop 完成第 8–12 项验收前不默认打开开关。

---

## 执行顺序

Task 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8。Task 1、2 是其余任务的地基；Task 5、6 可与 Task 3、4 交换顺序。每个任务独立可测、独立提交。
