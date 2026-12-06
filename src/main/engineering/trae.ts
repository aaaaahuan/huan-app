import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { screen, shell, systemPreferences, type BrowserWindow, type Rectangle } from 'electron';
import type { LearningMode, OpenInTraeResult } from '@shared/contracts/engineering';
import type { LearningLesson } from '@shared/engineering/course';
import { baseSchemaSource, verifierSource } from './go-source';
import goMod from './lab.go.mod?raw';
import goSum from './lab.go.sum?raw';

const execFileAsync = promisify(execFile);
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const ALLOWED_MAXMEMORY = new Set(['2mb', '4mb', '16mb', '64mb']);
const ALLOWED_POLICIES = new Set(['noeviction', 'allkeys-lru', 'volatile-lru', 'allkeys-lfu']);
const ALLOWED_FLUSH_MODES = new Set([0, 1, 2]);
const ALLOWED_ISOLATIONS = new Set(['READ-COMMITTED', 'REPEATABLE-READ']);

async function findTraeCli(): Promise<string | null> {
  const candidates = [
    '/usr/local/bin/trae',
    '/opt/homebrew/bin/trae',
    '/Applications/Trae.app/Contents/Resources/app/bin/trae',
    '/Applications/Trae CN.app/Contents/Resources/app/bin/trae'
  ];
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK);
      return await realpath(path);
    } catch {
      // 继续尝试下一个候选路径。
    }
  }
  return null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function buildRedisTraeMainGo(lesson: LearningLesson): string {
  const maxmemory = lesson.runtimeOptions?.maxmemory && ALLOWED_MAXMEMORY.has(lesson.runtimeOptions.maxmemory)
    ? lesson.runtimeOptions.maxmemory
    : '64mb';
  const maxmemoryPolicy = lesson.runtimeOptions?.maxmemoryPolicy && ALLOWED_POLICIES.has(lesson.runtimeOptions.maxmemoryPolicy)
    ? lesson.runtimeOptions.maxmemoryPolicy
    : 'noeviction';
  const restartBeforeVerify = Boolean(lesson.runtimeOptions?.restartBeforeVerify);

  return `package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/redis/go-redis/v9"
)

var failed bool

func expect(label string, passed bool, detail string) {
	if passed {
		fmt.Printf("  ✅ PASS | %s (%s)\\n", label, detail)
	} else {
		fmt.Printf("  ❌ FAIL | %s (%s)\\n", label, detail)
		failed = true
	}
}

func findRedisServer() (string, error) {
	for _, candidate := range []string{"/opt/homebrew/bin/redis-server", "/usr/local/bin/redis-server"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return exec.LookPath("redis-server")
}

func startRedis(bin, dir, socket string) (*exec.Cmd, error) {
	cmd := exec.Command(bin,
		"--port", "0",
		"--unixsocket", socket,
		"--unixsocketperm", "700",
		"--dir", dir,
		"--save", "",
		"--appendonly", "no",
		"--maxmemory", ${JSON.stringify(maxmemory)},
		"--maxmemory-policy", ${JSON.stringify(maxmemoryPolicy)},
		"--daemonize", "no",
		"--loglevel", "warning",
	)
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	probe := redis.NewClient(&redis.Options{Network: "unix", Addr: socket, Protocol: 2})
	defer probe.Close()
	for i := 0; i < 40; i++ {
		if err := probe.Ping(context.Background()).Err(); err == nil {
			return cmd, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
	_, _ = cmd.Process.Wait()
	return nil, fmt.Errorf("临时 Redis 启动超时")
}

func stopRedis(cmd *exec.Cmd, hard bool) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	if hard {
		_ = cmd.Process.Signal(syscall.SIGKILL)
	} else {
		_ = cmd.Process.Signal(syscall.SIGTERM)
	}
	_, _ = cmd.Process.Wait()
}

func printKeySnapshot(ctx context.Context, rdb *redis.Client) {
	var keys []string
	iter := rdb.Scan(ctx, 0, "*", 24).Iterator()
	for iter.Next(ctx) && len(keys) < 12 {
		keys = append(keys, iter.Val())
	}
	if len(keys) == 0 {
		return
	}
	fmt.Println("\\n[Redis 实时键值快照 · 最多 12 个键]")
	for _, key := range keys {
		t, _ := rdb.Type(ctx, key).Result()
		pttl, _ := rdb.PTTL(ctx, key).Result()
		ttlText := fmt.Sprintf("%s", pttl)
		if pttl == -1 {
			ttlText = "永不过期(-1)"
		} else if pttl == -2 {
			ttlText = "不存在(-2)"
		}
		fmt.Printf("  • %-28s  %-8s  TTL=%s\\n", key, t, ttlText)
	}
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// 每次运行使用全新临时目录，保证 SQLite 与 RDB 文件互不干扰且不污染当前代码目录。
	tmpDir, err := os.MkdirTemp("", "huan-trae-redis-*")
	if err != nil {
		fmt.Fprintln(os.Stderr, "创建临时目录失败:", err)
		os.Exit(1)
	}
	defer os.RemoveAll(tmpDir)
	if err := os.Chdir(tmpDir); err != nil {
		fmt.Fprintln(os.Stderr, "切换临时工作目录失败:", err)
		os.Exit(1)
	}

	var rdb *redis.Client
	var redisProc *exec.Cmd
	var redisBin, socket string

	if addr := strings.TrimSpace(os.Getenv("REDIS_ADDR")); addr != "" {
		fmt.Println("[环境] 连接自定义 Redis:", addr)
		rdb = redis.NewClient(&redis.Options{Addr: addr, Protocol: 2})
	} else {
		redisBin, err = findRedisServer()
		if err != nil {
			fmt.Fprintln(os.Stderr, "未找到 redis-server，请先安装：brew install redis")
			os.Exit(1)
		}
		socket = filepath.Join(tmpDir, "r.sock")
		redisProc, err = startRedis(redisBin, tmpDir, socket)
		if err != nil {
			fmt.Fprintln(os.Stderr, "启动临时 Redis 失败:", err)
			os.Exit(1)
		}
		defer func() { stopRedis(redisProc, false) }()
		fmt.Printf("[环境] 已启动专属临时 Redis（maxmemory=%s, policy=%s）\\n\\n", ${JSON.stringify(maxmemory)}, ${JSON.stringify(maxmemoryPolicy)})
		rdb = redis.NewClient(&redis.Options{
			Network: "unix", Addr: socket, Protocol: 2,
			DialTimeout: time.Second, ReadTimeout: 2 * time.Second, WriteTimeout: 2 * time.Second,
			ContextTimeoutEnabled: true, MaxRetries: -1, DisableIdentity: true,
		})
	}
	defer rdb.Close()

	fmt.Println("=== 1. 运行 run.go ===")
	if err := run(ctx, rdb); err != nil {
		fmt.Fprintln(os.Stderr, "\\n运行失败:", err)
		os.Exit(1)
	}

	if ${restartBeforeVerify ? 'true' : 'false'} && redisProc != nil {
		fmt.Println("\\n[执行器] 已向临时 Redis 发送 SIGKILL 模拟意外断电，正从同一 RDB 目录重启…")
		_ = rdb.Close()
		stopRedis(redisProc, true)
		redisProc, err = startRedis(redisBin, tmpDir, socket)
		if err != nil {
			fmt.Fprintln(os.Stderr, "重启 Redis 失败:", err)
			os.Exit(1)
		}
		rdb = redis.NewClient(&redis.Options{
			Network: "unix", Addr: socket, Protocol: 2,
			DialTimeout: time.Second, ReadTimeout: 2 * time.Second, WriteTimeout: 2 * time.Second,
			ContextTimeoutEnabled: true, MaxRetries: -1, DisableIdentity: true,
		})
		defer rdb.Close()
	}

	fmt.Println("\\n=== 2. 自动验收结果 ===")
	verify(ctx, rdb)
	printKeySnapshot(ctx, rdb)

	if failed {
		fmt.Println("\\n❌ 尚未全部通过，请根据上方提示继续修改 run.go 后重新执行 go run .")
		os.Exit(1)
	}
	fmt.Println("\\n🎉 全部验收通过！")
}
`;
}

function buildMysqlTraeMainGo(lesson: LearningLesson, runtimeRoot: string): string {
  const flushMode = lesson.runtimeOptions?.innodbFlushLogAtTrxCommit;
  const safeFlush = flushMode !== undefined && ALLOWED_FLUSH_MODES.has(flushMode) ? flushMode : 1;
  const requestedIso = lesson.runtimeOptions?.transactionIsolation ?? 'REPEATABLE-READ';
  const safeIso = ALLOWED_ISOLATIONS.has(requestedIso) ? requestedIso : 'REPEATABLE-READ';
  const safeWait = Math.max(1, Math.min(30, Math.round(lesson.runtimeOptions?.lockWaitTimeout ?? 5)));
  const deadlockDetect = lesson.runtimeOptions?.innodbDeadlockDetect !== false ? 'ON' : 'OFF';
  const restartBeforeVerify = Boolean(lesson.runtimeOptions?.restartBeforeVerify);
  const templateDir = join(runtimeRoot, 'mysql-template');

  return `package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	_ "github.com/go-sql-driver/mysql"
)

var failed bool

func expect(label string, passed bool, detail string) {
	if passed {
		fmt.Printf("  ✅ PASS | %s (%s)\\n", label, detail)
	} else {
		fmt.Printf("  ❌ FAIL | %s (%s)\\n", label, detail)
		failed = true
	}
}

func findMysqld() (string, error) {
	for _, candidate := range []string{"/opt/homebrew/bin/mysqld", "/usr/local/bin/mysqld", "/opt/homebrew/opt/mysql/bin/mysqld"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return exec.LookPath("mysqld")
}

func prepareDataDir(bin, datadir string) (bool, error) {
	tpl := ${JSON.stringify(templateDir)}
	if _, err := os.Stat(filepath.Join(tpl, "lab")); err == nil {
		if err := exec.Command("/bin/cp", "-cR", tpl, datadir).Run(); err == nil {
			return true, nil
		}
		if err := exec.Command("/bin/cp", "-R", tpl, datadir).Run(); err == nil {
			return true, nil
		}
	}
	if err := os.MkdirAll(datadir, 0o700); err != nil {
		return false, err
	}
	initCmd := exec.Command(bin,
		"--no-defaults",
		"--initialize-insecure",
		"--datadir="+datadir,
		"--innodb-redo-log-capacity=8388608",
		"--innodb-buffer-pool-size=32M",
		"--log-error-verbosity=1",
	)
	if out, err := initCmd.CombinedOutput(); err != nil {
		return false, fmt.Errorf("mysqld 初始化失败: %v\\n%s", err, string(out))
	}
	return false, nil
}

func startMysql(bin, datadir, tmpDir, socket string) (*exec.Cmd, error) {
	cmd := exec.Command(bin,
		"--no-defaults",
		"--datadir="+datadir,
		"--socket="+socket,
		"--pid-file="+filepath.Join(tmpDir, "mysql.pid"),
		"--tmpdir="+tmpDir,
		"--skip-networking",
		"--mysqlx=OFF",
		"--skip-log-bin",
		"--innodb-redo-log-capacity=8388608",
		"--innodb-buffer-pool-size=32M",
		"--innodb-flush-log-at-trx-commit=${safeFlush}",
		"--transaction-isolation=${safeIso}",
		"--innodb-lock-wait-timeout=${safeWait}",
		"--innodb-deadlock-detect=${deadlockDetect}",
		"--performance-schema=ON",
		"--log-error-verbosity=1",
	)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	dsn := fmt.Sprintf("root@unix(%s)/?timeout=2s", socket)
	probe, err := sql.Open("mysql", dsn)
	if err != nil {
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
		return nil, err
	}
	defer probe.Close()
	for i := 0; i < 80; i++ {
		if err := probe.Ping(); err == nil {
			return cmd, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
	_, _ = cmd.Process.Wait()
	return nil, fmt.Errorf("临时 MySQL 启动超时")
}

func stopMysql(cmd *exec.Cmd, hard bool) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	if hard {
		_ = cmd.Process.Signal(syscall.SIGKILL)
	} else {
		_ = cmd.Process.Signal(syscall.SIGTERM)
	}
	_, _ = cmd.Process.Wait()
}

func openLabDB(socket string) (*sql.DB, error) {
	dsn := fmt.Sprintf("root@unix(%s)/lab?parseTime=true&multiStatements=true&interpolateParams=true&timeout=5s&readTimeout=15s&writeTimeout=15s", socket)
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(32)
	db.SetMaxIdleConns(16)
	return db, nil
}

func printTableSnapshot(ctx context.Context, db *sql.DB) {
	rows, err := db.QueryContext(ctx, \`
		SELECT t.TABLE_NAME, COALESCE(t.ENGINE, '-'), COALESCE(t.TABLE_ROWS, 0),
			ROUND(COALESCE(t.DATA_LENGTH, 0)/1024, 1), ROUND(COALESCE(t.INDEX_LENGTH, 0)/1024, 1)
		FROM information_schema.TABLES t
		WHERE t.TABLE_SCHEMA = 'lab' AND t.TABLE_TYPE = 'BASE TABLE'
		ORDER BY t.TABLE_NAME LIMIT 24\`)
	if err != nil {
		return
	}
	defer rows.Close()
	printed := false
	for rows.Next() {
		var name, eng string
		var cnt int64
		var dataKB, idxKB float64
		if err := rows.Scan(&name, &eng, &cnt, &dataKB, &idxKB); err == nil {
			if !printed {
				fmt.Println("\\n[InnoDB 表与索引快照]")
				printed = true
			}
			fmt.Printf("  • %-22s  %-8s  约 %-6d 行  数据 %.1f KB / 索引 %.1f KB\\n", name, eng, cnt, dataKB, idxKB)
		}
	}
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	tmpDir, err := os.MkdirTemp("", "huan-trae-mysql-*")
	if err != nil {
		fmt.Fprintln(os.Stderr, "创建临时目录失败:", err)
		os.Exit(1)
	}
	defer os.RemoveAll(tmpDir)

	var db *sql.DB
	var mysqlProc *exec.Cmd
	var mysqldBin, datadir, socket string

	if customDSN := strings.TrimSpace(os.Getenv("MYSQL_DSN")); customDSN != "" {
		fmt.Println("[环境] 连接自定义 MySQL:", customDSN)
		db, err = sql.Open("mysql", customDSN)
		if err != nil {
			fmt.Fprintln(os.Stderr, "连接失败:", err)
			os.Exit(1)
		}
	} else {
		mysqldBin, err = findMysqld()
		if err != nil {
			fmt.Fprintln(os.Stderr, "未找到 mysqld，请先安装：brew install mysql")
			os.Exit(1)
		}
		datadir = filepath.Join(tmpDir, "datadir")
		hasLab, err := prepareDataDir(mysqldBin, datadir)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		socket = filepath.Join(tmpDir, "mysql.sock")
		mysqlProc, err = startMysql(mysqldBin, datadir, tmpDir, socket)
		if err != nil {
			fmt.Fprintln(os.Stderr, "启动临时 MySQL 失败:", err)
			os.Exit(1)
		}
		defer func() { stopMysql(mysqlProc, false) }()
		if !hasLab {
			admin, err := sql.Open("mysql", fmt.Sprintf("root@unix(%s)/?timeout=3s", socket))
			if err == nil {
				_, _ = admin.ExecContext(ctx, "CREATE DATABASE IF NOT EXISTS lab CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci")
				_ = admin.Close()
			}
		}
		db, err = openLabDB(socket)
		if err != nil {
			fmt.Fprintln(os.Stderr, "连接 lab 库失败:", err)
			os.Exit(1)
		}
		fmt.Printf("[环境] 已启动专属临时 MySQL InnoDB（isolation=%s, flush_log=%d）\\n\\n", "${safeIso}", ${safeFlush})
	}
	defer db.Close()

	if err := initBaseSchema(ctx, db); err != nil {
		fmt.Fprintln(os.Stderr, "\\n初始化前序商城基线表结构失败:", err)
		os.Exit(1)
	}

	fmt.Println("=== 1. 运行 run.go ===")
	if err := run(ctx, db); err != nil {
		fmt.Fprintln(os.Stderr, "\\n运行失败:", err)
		os.Exit(1)
	}

	if ${restartBeforeVerify ? 'true' : 'false'} && mysqlProc != nil {
		fmt.Println("\\n[执行器] 已向临时 MySQL (InnoDB) 发送 SIGKILL 模拟意外断电，正从同一数据目录执行崩溃恢复重启…")
		_ = db.Close()
		stopMysql(mysqlProc, true)
		mysqlProc, err = startMysql(mysqldBin, datadir, tmpDir, socket)
		if err != nil {
			fmt.Fprintln(os.Stderr, "重启 MySQL 失败:", err)
			os.Exit(1)
		}
		db, err = openLabDB(socket)
		if err != nil {
			fmt.Fprintln(os.Stderr, "重连 lab 库失败:", err)
			os.Exit(1)
		}
		defer db.Close()
	}

	fmt.Println("\\n=== 2. 自动验收结果 ===")
	verify(ctx, db)
	printTableSnapshot(ctx, db)

	if failed {
		fmt.Println("\\n❌ 尚未全部通过，请根据上方提示继续修改 run.go 后重新执行 go run .")
		os.Exit(1)
	}
	fmt.Println("\\n🎉 全部验收通过！")
}
`;
}

function buildTraeReadme(lesson: LearningLesson, mode: LearningMode): string {
  const modeLabel = mode === 'example' ? '① 标准示例模式' : '② 实战排错挑战模式';
  const commands = lesson.commands.map(c => `- \`${c.cmd}\`：${c.desc}`).join('\n');
  const hints = mode === 'challenge'
    ? `\n## 排错提示\n\n${lesson.hints.map((h, i) => `${i + 1}. ${h}`).join('\n')}\n`
    : '';
  const engineSummary = lesson.engine === 'mysql'
    ? '`main.go` 会自动克隆隔离的本机 MySQL (InnoDB) 实例（Unix Socket 通信、不占用 3306 端口、退出自动清理），执行你编辑的 `run.go` 并自动运行 `verify.go` 输出逐项验收结果与 InnoDB 表/索引快照。'
    : '`main.go` 会自动拉起一个专属的临时本机 `redis-server`（不占用 6379 端口、退出自动清理），执行你编辑的 `run.go` 并自动运行 `verify.go` 输出逐项验收结果与 Redis 键值快照。';

  const deliverableBlock = lesson.deliverable
    ? `\n## 本节演进与固定产出\n\n- **承接基线**：${lesson.deliverable.inherited}\n${lesson.deliverable.items.map(item => `- **${item.target}**：${item.detail}`).join('\n')}\n- **服务层产出**：${lesson.deliverable.serviceOutput}\n- **验收目标**：${lesson.deliverable.verificationGoal}\n`
    : '';
  const baseSchemaFileHint = lesson.baseSchema?.trim()
    ? '\n- `schema_base.sql` / `schema_base.go`：前序章节已建成的「小欢甄选」基线表结构（运行前自动初始化）'
    : '';

  return `# ${lesson.title}

- **所属模块**：${lesson.module}
- **当前模式**：${modeLabel}
- **学习目标**：${lesson.goal}

## 在 Trae 中一键运行（零配置）

直接在 Trae 终端运行：

\`\`\`bash
go run .
\`\`\`

> ${engineSummary}
${deliverableBlock}
## 真实问题场景

**${lesson.scenario.title}**

${lesson.scenario.problem}

> **后果**：${lesson.scenario.impact}

## 本节任务

${mode === 'example' ? '阅读并运行 `run.go` 观察真实输出与底层指标变化；你可以任意修改代码验证不同 SQL/索引/隔离级别效果。' : lesson.task}

## 核心命令 / SQL 速查

${commands}
${hints}
## 文件说明

- \`run.go\`：**你需要编辑的业务代码文件**
- \`main.go\`：零配置环境引导器（自动启停临时引擎 + 执行验收）
- \`verify.go\`：本节自动化验收脚本${baseSchemaFileHint}
`;
}

export async function prepareTraeProject(options: {
  labsRoot: string;
  runtimeRoot: string;
  lesson: LearningLesson;
  lessonIndex: number;
  mode: LearningMode;
  savedCode?: string;
  reset?: boolean;
}): Promise<{ dir: string; runGoPath: string; created: boolean; alreadyExists: boolean }> {
  const { labsRoot, runtimeRoot, lesson, lessonIndex, mode, savedCode, reset = false } = options;
  const prefix = lesson.engine === 'mysql' ? 'mysql-' : '';
  const folderName = `${prefix}${String(lessonIndex + 1).padStart(2, '0')}-${lesson.id}-${mode}`;
  const dir = join(labsRoot, folderName);
  const runGoPath = join(dir, 'run.go');

  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, 'go.mod'), goMod);
  await writeFile(join(dir, 'go.sum'), goSum);
  await writeFile(
    join(dir, 'main.go'),
    lesson.engine === 'mysql' ? buildMysqlTraeMainGo(lesson, runtimeRoot) : buildRedisTraeMainGo(lesson)
  );
  if (lesson.engine === 'mysql') {
    await writeFile(join(dir, 'schema_base.go'), baseSchemaSource(lesson));
    if (lesson.baseSchema?.trim()) {
      await writeFile(join(dir, 'schema_base.sql'), `-- 继承自前序章节的「小欢甄选」基线表结构\n\n${lesson.baseSchema.trim()}\n`);
    }
  }
  await writeFile(join(dir, 'verify.go'), verifierSource(lesson));
  await writeFile(join(dir, 'README.md'), buildTraeReadme(lesson, mode));

  // 如果 huan-app 已经预热过离线 Go 模块缓存，配置给 Trae 的 gopls 和终端直接复用，零等待无红线。
  const modCache = join(runtimeRoot, 'modules');
  if (await exists(modCache)) {
    const vscodeDir = join(dir, '.vscode');
    await mkdir(vscodeDir, { recursive: true, mode: 0o700 });
    const settings = {
      'go.toolsEnvVars': { GOMODCACHE: modCache },
      'terminal.integrated.env.osx': { GOMODCACHE: modCache }
    };
    await writeFile(join(vscodeDir, 'settings.json'), JSON.stringify(settings, null, 2) + '\n');
  }

  const template = mode === 'example' ? lesson.example : lesson.challenge;
  const alreadyExists = await exists(runGoPath);
  let created = false;
  if (!alreadyExists || reset) {
    const content = reset ? template : (savedCode?.trim() ? savedCode : template);
    await writeFile(runGoPath, content);
    created = !alreadyExists;
  }
  return { dir, runGoPath, created, alreadyExists };
}

async function exitFullScreenIfNeeded(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed() || !window.isFullScreen()) return;
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      window.removeListener('leave-full-screen', done);
      resolve();
    }, 1500);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    window.once('leave-full-screen', done);
    window.setFullScreen(false);
  });
}

async function snapHostWindowLeft(window: BrowserWindow): Promise<{ left: Rectangle; right: Rectangle } | null> {
  if (window.isDestroyed()) return null;
  await exitFullScreenIfNeeded(window);
  if (window.isDestroyed()) return null;
  if (window.isMinimized()) window.restore();
  if (window.isMaximized()) window.unmaximize();

  const { workArea } = screen.getDisplayMatching(window.getBounds());
  // 左半屏给教程阅读（约 46%），右半屏留给 Trae IDE（约 54%）；放宽最小宽度以适配 14 寸屏。
  const idealLeft = Math.floor(workArea.width * 0.46);
  const maxLeft = Math.max(480, workArea.width - 520);
  const leftWidth = Math.max(Math.min(540, Math.floor(workArea.width * 0.5)), Math.min(idealLeft, maxLeft));
  const rightWidth = Math.max(480, workArea.width - leftWidth);
  const left: Rectangle = { x: workArea.x, y: workArea.y, width: leftWidth, height: workArea.height };
  const right: Rectangle = { x: workArea.x + leftWidth, y: workArea.y, width: rightWidth, height: workArea.height };

  window.setMinimumSize(Math.min(540, leftWidth), 600);
  window.setBounds(left, true);
  return { left, right };
}

const TILE_TRAE_APPLESCRIPT = `
on run argv
  set folderName to item 1 of argv
  set targetX to (item 2 of argv) as integer
  set targetY to (item 3 of argv) as integer
  set targetW to (item 4 of argv) as integer
  set targetH to (item 5 of argv) as integer
  tell application "System Events"
    set matchedProcs to (every application process whose bundle identifier is "com.trae.app" or bundle identifier is "com.trae.cn" or name is "Trae" or name is "Trae CN")
    if (count of matchedProcs) is 0 then return "NO_PROCESS"
    set p to item 1 of matchedProcs
    set wins to windows of p
    if (count of wins) is 0 then return "NO_WINDOW"
    set targetWin to missing value
    repeat with w in wins
      try
        if (name of w) contains folderName then
          set targetWin to w
          exit repeat
        end if
      end try
    end repeat
    if targetWin is missing value then set targetWin to item 1 of wins
    try
      if value of attribute "AXFullScreen" of targetWin is true then
        set value of attribute "AXFullScreen" of targetWin to false
        delay 0.6
      end if
    end try
    set position of targetWin to {targetX, targetY}
    set size of targetWin to {targetW, targetH}
    return "OK"
  end tell
end run
`;

async function tileTraeWindowRight(folderName: string, bounds: Rectangle): Promise<'tiled' | 'needs-permission' | 'failed'> {
  if (process.platform !== 'darwin') return 'failed';
  if (!systemPreferences.isTrustedAccessibilityClient(false)) {
    // 使用 macOS 官方辅助功能 API 弹出系统授权指引，不阻塞 Trae 启动。
    systemPreferences.isTrustedAccessibilityClient(true);
    return 'needs-permission';
  }
  const args = [
    '-e', TILE_TRAE_APPLESCRIPT,
    folderName,
    String(Math.round(bounds.x)),
    String(Math.round(bounds.y)),
    String(Math.round(bounds.width)),
    String(Math.round(bounds.height))
  ];
  for (let attempt = 0; attempt < 10; attempt++) {
    await delay(attempt === 0 ? 700 : 450);
    try {
      const { stdout } = await execFileAsync('/usr/bin/osascript', args, { timeout: 3000 });
      if (stdout.trim() === 'OK') return 'tiled';
    } catch {
      // Trae 窗口尚在初始化时短暂重试。
    }
  }
  return 'failed';
}

export async function openLessonInTrae(options: {
  window?: BrowserWindow;
  labsRoot: string;
  runtimeRoot: string;
  lesson: LearningLesson;
  lessonIndex: number;
  mode: LearningMode;
  savedCode?: string;
  reset?: boolean;
}): Promise<OpenInTraeResult> {
  const { window, mode, reset = false, lesson } = options;
  const { dir, runGoPath, created, alreadyExists } = await prepareTraeProject(options);

  const cli = await findTraeCli();
  if (!cli) {
    await shell.openPath(dir);
    return {
      dir,
      file: runGoPath,
      created,
      launched: false,
      message: '未检测到本地 Trae CLI，已在 Finder 打开实验工程目录；拖入 Trae 后运行 go run . 即可。'
    };
  }

  // 先将当前应用窗口贴靠屏幕左半屏（若在原生全屏则自动退出全屏），为 Trae 腾出右侧半屏。
  const split = window ? await snapHostWindowLeft(window).catch(() => null) : null;

  await new Promise<void>((resolve, reject) => {
    const child = spawn(cli, [dir, '-g', `${runGoPath}:1`], {
      cwd: dir,
      detached: true,
      stdio: 'ignore'
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });

  const tileStatus = split ? await tileTraeWindowRight(basename(dir), split.right) : 'failed';

  const modeText = mode === 'example' ? '示例' : '实战挑战';
  const engineLabel = lesson.engine === 'mysql' ? 'Go + MySQL (InnoDB)' : 'Go + Redis';
  const baseNote = reset
    ? `已重置${modeText}模板并在 Trae 中打开，终端运行 go run . 即可自动启动临时实例并验收。`
    : alreadyExists
      ? `已在 Trae 中打开（已保留你此前在 Trae 中的修改），终端运行 go run . 即可验收。`
      : `已生成零配置 ${engineLabel} 工程并在 Trae 中打开，终端运行 go run . 即可一键跑通并验收。`;

  const note = tileStatus === 'tiled'
    ? `已自动完成左右同屏分屏（左教程 / 右 Trae）。${baseNote}`
    : tileStatus === 'needs-permission'
      ? `已将本窗口靠左并打开 Trae；首次自动把 Trae 对齐右半屏需在「系统设置 → 隐私与安全性 → 辅助功能」勾选 huan-app。${baseNote}`
      : split
        ? `已将本窗口靠左并打开 Trae（若 Trae 未自动靠右，可将其贴靠右半屏）。${baseNote}`
        : baseNote;

  return { dir, file: runGoPath, created, launched: true, message: note };
}
