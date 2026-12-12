# CS-08D 服务器操作清单（可复制粘贴）

用途：候选人在 **Linux 候选服务器**上按顺序执行。执行前把下方变量改成实际值。  
约束：先盘点、先关写入、再重置；**未执行不得声称已删除**。密钥不要贴到聊天/台账。

```bash
# ===== 先改这些 =====
export APP_DIR=/path/to/gap/backend          # 后端仓库目录
export AVATAR_DIR_PATH="$APP_DIR/.data/avatars"
export PGURL='postgresql://USER:PASS@127.0.0.1:5432/DBNAME'  # 与服务器 .env 的 DATABASE_URL 一致
export TS="$(date -Iseconds)"
mkdir -p /tmp/cs08d && echo "CS-08D start $TS" | tee /tmp/cs08d/run.log
```

---

## 0) 基线检查（只读）

```bash
cd "$APP_DIR"
python3 --version
python3 -c "import PIL; print('Pillow', PIL.__version__)"
test -f scripts/normalize-avatar.py && echo "normalize-avatar.py OK"
ss -lntp | grep 3010 || netstat -lntp 2>/dev/null | grep 3010
curl -sS http://127.0.0.1:3010/v1/health
curl -sS -o /tmp/cs08d/cb.txt -w "%{http_code}\n" "https://jobpending.yihetiancheng.top/v1/wechat/avatar-review-callback"
# 期望：health={"status":"ok"}；回调无签名多为 401
```

`.env` 键名核对（**不要** `cat` 出 Secret）：

```bash
cd "$APP_DIR"
grep -E '^(PORT|WECHAT_APP_ID|WECHAT_APP_SECRET|WECHAT_CALLBACK_TOKEN|WECHAT_CALLBACK_AES_KEY|WECHAT_AVATAR_MEDIA_ORIGIN|WECHAT_CODE_EXCHANGE_URL|AVATAR_PYTHON|AVATAR_OSS_)=|^AVATAR_OSS_' .env \
  | sed -E 's/=.+Secret.+$/=***/; s/(SECRET|TOKEN|AES_KEY|ACCESS_KEY_SECRET)=.+/\1=***/'
# 期望要点：
# PORT=3010
# WECHAT_AVATAR_MEDIA_ORIGIN=https://jobpending.yihetiancheng.top   # 无尾 /
# WECHAT_CODE_EXCHANGE_URL 空或不存在
# AVATAR_OSS_* 已填；AVATAR_OSS_WRITE_ENABLED 本阶段应为 false
```

nginx 片段参考（若尚未反代）：

```nginx
location /v1/ {
    proxy_pass http://127.0.0.1:3010;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
curl -sS https://jobpending.yihetiancheng.top/v1/health
```

---

## 1) 部署代码 + 迁移（写入保持关闭）

```bash
cd "$APP_DIR"
git fetch && git status
# 拉取含 CS-08A（026/027）的提交后：
npm ci
npm run build

# 强制先关写入再起服务
grep -q '^AVATAR_OSS_WRITE_ENABLED=' .env \
  && sed -i 's/^AVATAR_OSS_WRITE_ENABLED=.*/AVATAR_OSS_WRITE_ENABLED=false/' .env \
  || echo 'AVATAR_OSS_WRITE_ENABLED=false' >> .env
grep '^AVATAR_OSS_WRITE_ENABLED=' .env

# 迁移（只 up；禁止对业务库 db:down）
npm run db:up

# 按你现有方式重启进程，示例其一：
# systemctl restart gap-backend
# 或：pm2 restart gap-backend
# 或：pkill -f 'node dist/main.js'; PORT=3010 node dist/main.js &

curl -sS http://127.0.0.1:3010/v1/health
curl -sS https://jobpending.yihetiancheng.top/v1/health
```

---

## 2) 切换前存量盘点（只读，先留证）

```bash
psql "$PGURL" -v ON_ERROR_STOP=1 <<'SQL' | tee /tmp/cs08d/inventory-$TS.txt
\echo === migrations ===
SELECT name FROM schema_migrations WHERE name LIKE '%avatar%' OR name LIKE '025%' OR name LIKE '026%' OR name LIKE '027%' ORDER BY name;

\echo === users / avatar_key ===
SELECT count(*) AS users FROM users;
SELECT count(*) AS avatar_key_nonempty FROM users WHERE avatar_key IS NOT NULL AND btrim(avatar_key) <> '';
SELECT count(*) AS avatar_key_oss FROM users WHERE avatar_key LIKE 'oss:%';
SELECT count(*) AS avatar_key_review FROM users WHERE avatar_key LIKE 'review:%';
SELECT count(*) AS avatar_key_other FROM users
  WHERE avatar_key IS NOT NULL AND btrim(avatar_key) <> ''
    AND avatar_key NOT LIKE 'oss:%' AND avatar_key NOT LIKE 'review:%';
SELECT count(*) AS avatar_review_image_nonnull FROM users WHERE avatar_review_image IS NOT NULL;

\echo === in-flight reviews / jobs（表不存在会报错，记下即可）===
SELECT count(*) AS reviews_with_image FROM avatar_reviews WHERE image IS NOT NULL;
SELECT count(*) AS ops_avatar_processing
  FROM operations o
  JOIN avatar_reviews r ON r.user_id=o.user_id AND r.operation_id=o.id
  WHERE o.status='processing';
SELECT state, count(*) FROM avatar_oss_jobs GROUP BY state ORDER BY state;
SQL

# 磁盘旧头像
if [ -d "$AVATAR_DIR_PATH" ]; then
  find "$AVATAR_DIR_PATH" -type f | tee /tmp/cs08d/disk-avatars-$TS.txt | wc -l
else
  echo "AVATAR_DIR missing: $AVATAR_DIR_PATH" | tee /tmp/cs08d/disk-avatars-$TS.txt
fi
```

OSS 对象计数（有 ossutil / 控制台任选；缺 List 权限则在控制台截图前缀 `avatars/`）：

```bash
# 示例（按本机已装工具改）：
# ossutil ls oss://job-pending/avatars/ --endpoint oss-cn-hangzhou.aliyuncs.com | tee /tmp/cs08d/oss-list-$TS.txt
```

把 `/tmp/cs08d/inventory-*.txt`、磁盘计数、OSS 截图/列表发回运维记录。

---

## 3) 存量重置（破坏性；负责人确认窗口后再跑）

确认窗口后执行。目标：清空旧引用、取消在途旧审核；用户需重新上传。  
**切换后已成功的 `oss:` 新头像若要保留，先把「保留 oss」分支打开；若策略是连切换后也清空，用「全部清空」。**

### 3A 推荐：放弃全部非空头像（含 review / 磁盘引用 / 旧 oss）

```bash
psql "$PGURL" -v ON_ERROR_STOP=1 <<'SQL' | tee /tmp/cs08d/reset-$TS.txt
BEGIN;

-- 取消在途头像审核
UPDATE operations o
SET status='completed',
    result='{"outcome":"not_applied","error":{"code":"AVATAR_REVIEW_SUPERSEDED","message":"CS-08D reset"}}'::jsonb,
    updated_at=clock_timestamp()
FROM avatar_reviews r
WHERE r.user_id=o.user_id AND r.operation_id=o.id
  AND o.status='processing';

UPDATE avatar_reviews
SET image=NULL, fetch_hash=NULL
WHERE image IS NOT NULL OR fetch_hash IS NOT NULL;

-- 清空用户头像引用与 DB 字节
UPDATE users
SET avatar_key=NULL,
    avatar_review_image=NULL,
    updated_at=clock_timestamp()
WHERE avatar_key IS NOT NULL OR avatar_review_image IS NOT NULL;

-- 未完成 OSS 任务标 done，避免重置后继续写旧对象（按需）
UPDATE avatar_oss_jobs
SET state='done'
WHERE state <> 'done';

-- 复核
SELECT count(*) AS avatar_key_left FROM users WHERE avatar_key IS NOT NULL;
SELECT count(*) AS review_image_left FROM users WHERE avatar_review_image IS NOT NULL;
SELECT count(*) AS reviews_with_image FROM avatar_reviews WHERE image IS NOT NULL;
SELECT count(*) AS jobs_not_done FROM avatar_oss_jobs WHERE state <> 'done';

COMMIT;
SQL
```

### 3B 磁盘文件清理（在 3A 复核为 0 之后）

```bash
if [ -d "$AVATAR_DIR_PATH" ]; then
  find "$AVATAR_DIR_PATH" -type f | tee /tmp/cs08d/disk-before-delete-$TS.txt | wc -l
  # 确认清单无误后再删：
  find "$AVATAR_DIR_PATH" -type f -delete
  find "$AVATAR_DIR_PATH" -type f | wc -l   # 期望 0
fi
```

### 3C OSS 旧对象清理

- 仅删除**确认无当前引用、且属放弃存量**的 `avatars/` 对象。  
- 无 List 权限时用控制台按前缀清理，并截图前后数量。  
- 可选对账（会删孤儿，先在测试 Bucket 演练过再用）：

```bash
cd "$APP_DIR"
# AVATAR_OSS_RECONCILE=true npm run avatar:oss-reconcile
```

### 3D 备份回潮风险

记下备份目录/快照 ID；确认旧备份恢复不会把已放弃头像写回读路径。本步通常只记录，不在此清单里直接删生产备份。

---

## 4) 开启 OSS 写入 + 冒烟

```bash
cd "$APP_DIR"
sed -i 's/^AVATAR_OSS_WRITE_ENABLED=.*/AVATAR_OSS_WRITE_ENABLED=true/' .env
grep '^AVATAR_OSS_WRITE_ENABLED=' .env
# 重启后端进程（同第 1 步方式）
curl -sS http://127.0.0.1:3010/v1/health
```

真机/体验版冒烟（人工）：

1. 上传头像 → 审核中仍见旧头像（若无旧头像则为空）  
2. 通过后 `applied`，本人可读  
3. 控制台/工具确认对象键形如 `avatars/{user}/{operation}.png`  
4. 另一账号不可读  

把结果（脱敏，无 Secret）回传。

---

## 5) 回退演练（关写入，OSS 已写入头像仍可读）

```bash
cd "$APP_DIR"
sed -i 's/^AVATAR_OSS_WRITE_ENABLED=.*/AVATAR_OSS_WRITE_ENABLED=false/' .env
grep '^AVATAR_OSS_WRITE_ENABLED=' .env
# 重启后端

# 人工：已 applied 的 OSS 头像 GET /v1/me/avatar 仍 200
# 人工：新上传审核通过后不应再写入新 OSS 对象（保持旧头像/不可用提示按产品约定）
```

演练结束后，若继续对外联调，再按负责人决定是否重新打开写入：

```bash
sed -i 's/^AVATAR_OSS_WRITE_ENABLED=.*/AVATAR_OSS_WRITE_ENABLED=true/' .env
# 重启
```

---

## 6) 回传运维的最小证据包

把这些文件/截图发回（脱敏）：

```text
/tmp/cs08d/run.log
/tmp/cs08d/inventory-*.txt
/tmp/cs08d/reset-*.txt          # 若已执行重置
/tmp/cs08d/disk-avatars-*.txt
health / 回调 HTTP 状态
迁移是否含 026、027
AVATAR_OSS_WRITE_ENABLED 开关变更时间线（false→true→false→…）
真机冒烟与回退演练结论（通过/失败/未做）
```

完成后通知：测试继续 **CS-07**；产品 **CS-08E** 审核清理与告知证据。

---

## 执行状态（2026-12-08）

负责人确认本清单第 0～5 步已完成。运维收口见 [CS-08D-claim.md](CS-08D-claim.md)（状态：开发完成待批量验收）。公网独立复测：health 200、回调 401、无会话 `/me/avatar` 401。
