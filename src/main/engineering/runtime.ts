import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { learningCheckSchema, type LearningEnvironment, type LearningResult, type LearningMode } from '@shared/contracts/engineering';
import type { LearningLesson } from '@shared/engineering/course';
import { baseSchemaSource, entrySourceFor, verifierSource } from './go-source';
import goMod from './lab.go.mod?raw';
import goSum from './lab.go.sum?raw';

const MAX_OUTPUT = 64 * 1024;
const SANDBOX = '/usr/bin/sandbox-exec';
const ALLOWED_MAXMEMORY = new Set(['2mb', '4mb', '16mb', '64mb']);
const ALLOWED_POLICIES = new Set(['noeviction', 'allkeys-lru', 'volatile-lru', 'allkeys-lfu']);
const ALLOWED_FLUSH_MODES = new Set([0, 1, 2]);
const ALLOWED_ISOLATIONS = new Set(['READ-COMMITTED', 'REPEATABLE-READ']);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function kill(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL') {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
}

async function findExecutable(name: string): Promise<string | null> {
  for (const directory of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/local/go/bin', '/opt/homebrew/opt/mysql/bin', ...((process.env.PATH ?? '').split(':'))]) {
    if (!directory.startsWith('/')) continue;
    const path = join(directory, name);
    try { await access(path, constants.X_OK); return await realpath(path); } catch { /* 继续查找固定程序名。 */ }
  }
  return null;
}

async function requireExecutable(name: string, installHint: string): Promise<string> {
  const found = await findExecutable(name);
  if (!found) throw new Error(`找不到 ${name}。请先安装（${installHint}），然后重新检测。`);
  return found;
}

export function createLearningRuntime(root: string) {
  const active = new Set<ChildProcess>();
  let cancelled = false;
  let busy = false;
  let closing = false;
  let running: Promise<unknown> | undefined;

  const baseEnv = () => ({
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    HOME: root,
    TMPDIR: root,
    LANG: 'en_US.UTF-8',
    CGO_ENABLED: '0',
    GOENV: 'off',
    GOTOOLCHAIN: 'local',
    GOMODCACHE: join(root, 'modules'),
    GOCACHE: join(root, 'build-cache'),
    GOMAXPROCS: '2',
    GOMEMLIMIT: '256MiB'
  });

  function command(bin: string, args: string[], cwd: string, timeout: number, extra: Record<string, string> = {}) {
    return new Promise<{ output: string; code: number }>((resolve, reject) => {
      if (cancelled || closing) { reject(new Error('实验已停止')); return; }
      const child = spawn(bin, args, { cwd, env: { ...baseEnv(), ...extra }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      active.add(child);
      let output = '';
      let reason = '';
      const watchMemory = Boolean(extra.HUAN_REDIS_SOCKET || extra.HUAN_MYSQL_SOCKET);
      const memoryTimer = watchMemory ? setInterval(() => {
        if (!child.pid) return;
        execFile('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)], { timeout: 1000 }, (error, stdout) => {
          if (!error && Number(stdout.trim()) > 512 * 1024) {
            reason = '进程实际内存超过 512 MiB，已停止。请减少分配的数据。';
            kill(child);
          }
        });
      }, 500) : undefined;
      const timer = setTimeout(() => {
        reason = `运行超过 ${timeout / 1000} 秒，已停止。请检查循环或阻塞调用。`;
        kill(child);
      }, timeout);
      const collect = (data: Buffer) => {
        if (output.length >= MAX_OUTPUT) return;
        output += data.toString('utf8').slice(0, MAX_OUTPUT - output.length);
        if (output.length >= MAX_OUTPUT) {
          reason = '输出超过 64 KiB，已停止。请减少打印或检查循环。';
          kill(child);
        }
      };
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      child.once('error', error => { clearTimeout(timer); clearInterval(memoryTimer); active.delete(child); reject(error); });
      child.once('close', code => {
        clearTimeout(timer);
        clearInterval(memoryTimer);
        active.delete(child);
        if (reason) output += `\n${reason}`;
        resolve({ output, code: reason ? -1 : code ?? -1 });
      });
    });
  }

  function stampHash(extra: string) {
    return createHash('sha256').update(goMod + goSum + extra).digest('hex');
  }

  async function environment(): Promise<LearningEnvironment> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    let go = '';
    let redis = '';
    let mysql = '';
    let sandbox: boolean;
    let goOk = false;
    let redisOk = false;
    let mysqlOk = false;
    let goPrepared = false;
    let mysqlTemplatePrepared = false;
    let goError = '';
    let redisError = '';
    let mysqlError = '';

    try {
      await access(SANDBOX, constants.X_OK);
      sandbox = process.platform === 'darwin';
    } catch {
      sandbox = false;
    }

    try {
      const goPath = await requireExecutable('go', 'macOS: brew install go');
      const goInfo = await command(goPath, ['version'], root, 5000);
      go = goInfo.output.trim();
      const goVersion = /go(\d+)\.(\d+)/.exec(go);
      if (goInfo.code !== 0 || !goVersion || Number(goVersion[1]) < 1 || (Number(goVersion[1]) === 1 && Number(goVersion[2]) < 24)) {
        throw new Error('本课程需要 Go 1.24 或更新版本，请更新 Go 后重新检测。');
      }
      goOk = true;
      try {
        goPrepared = (await readFile(join(root, 'prepared'), 'utf8')) === stampHash(go);
      } catch { /* 尚未准备 Go 依赖。 */ }
    } catch (error) {
      goError = error instanceof Error ? error.message : String(error);
    }

    try {
      const redisPath = await requireExecutable('redis-server', 'macOS: brew install redis');
      await requireExecutable('redis-cli', 'macOS: brew install redis');
      const redisInfo = await command(redisPath, ['--version'], root, 5000);
      redis = redisInfo.output.trim();
      const redisVersion = /v=(\d+)\.(\d+)/.exec(redis);
      if (redisInfo.code !== 0 || !redisVersion || Number(redisVersion[1]) < 7) {
        throw new Error('Redis 课程需要 Redis 7 或更新版本。');
      }
      redisOk = true;
    } catch (error) {
      redisError = error instanceof Error ? error.message : String(error);
    }

    try {
      const mysqldPath = await requireExecutable('mysqld', 'macOS: brew install mysql');
      await requireExecutable('mysql', 'macOS: brew install mysql');
      const mysqlInfo = await command(mysqldPath, ['--version'], root, 5000);
      mysql = mysqlInfo.output.trim();
      if (mysqlInfo.code !== 0 || !mysql) throw new Error('mysqld 无法启动，请检查本机 MySQL 安装。');
      mysqlOk = true;
      try {
        await access(join(root, 'mysql-template', 'lab'), constants.F_OK);
        mysqlTemplatePrepared = (await readFile(join(root, 'mysql-prepared'), 'utf8')) === stampHash(go + mysql);
      } catch { /* 尚未初始化 MySQL 模板目录。 */ }
    } catch (error) {
      mysqlError = error instanceof Error ? error.message : String(error);
    }

    const ready = goOk && redisOk && sandbox;
    const prepared = ready && goPrepared;
    const mysqlReady = goOk && mysqlOk && sandbox;
    const mysqlPrepared = mysqlReady && goPrepared && mysqlTemplatePrepared;

    const message = !goOk
      ? goError
      : !sandbox
        ? '当前平台缺少 macOS sandbox-exec 隔离环境。'
        : !redisOk
          ? redisError
          : prepared
            ? 'Go 与 Redis 沙箱已就绪。每次运行自动拉起全新隔离实例，仅通过专属 Unix socket 通信。'
            : '首次请点击「准备实验依赖」（仅首次需联网下载 Go 驱动）；之后实验均在本地隔离运行。';

    const mysqlMessage = !goOk
      ? goError
      : !sandbox
        ? '当前平台缺少 macOS sandbox-exec 隔离环境。'
        : !mysqlOk
          ? mysqlError
          : mysqlPrepared
            ? 'Go 与 MySQL (InnoDB) 沙箱已就绪。每次运行以 APFS 瞬时克隆全新隔离数据目录并拉起专属实例。'
            : '首次请点击「准备实验依赖」（预热 Go 驱动与 MySQL 初始模板目录，约 2~5 秒，之后每次实验秒级启动）。';

    return { ready, prepared, go, redis, mysql, mysqlReady, mysqlPrepared, sandbox, message, mysqlMessage };
  }

  async function moduleFiles(directory: string) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'go.mod'), goMod);
    await writeFile(join(directory, 'go.sum'), goSum);
  }

  async function waitForExit(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(resolve => child.once('close', () => resolve()));
  }

  async function initMysqlTemplate(mysqld: string, mysqlCli: string): Promise<void> {
    const templateDir = join(root, 'mysql-template');
    const tmpSockDir = await mkdtemp('/private/tmp/huan-mysql-tpl-');
    const sock = join(tmpSockDir, 'mysql.sock');
    const pidFile = join(tmpSockDir, 'mysql.pid');
    let server: ChildProcess | undefined;
    try {
      await rm(templateDir, { recursive: true, force: true });
      await mkdir(templateDir, { recursive: true, mode: 0o700 });
      const init = await command(mysqld, [
        '--no-defaults',
        '--initialize-insecure',
        `--datadir=${templateDir}`,
        '--innodb-redo-log-capacity=8388608',
        '--innodb-buffer-pool-size=32M',
        '--log-error-verbosity=1'
      ], root, 60000);
      if (init.code !== 0 || cancelled) throw new Error(`MySQL 模板初始化失败：\n${init.output}`);

      server = spawn(mysqld, [
        '--no-defaults',
        `--datadir=${templateDir}`,
        `--socket=${sock}`,
        `--pid-file=${pidFile}`,
        `--tmpdir=${tmpSockDir}`,
        '--skip-networking',
        '--mysqlx=OFF',
        '--skip-log-bin',
        '--innodb-redo-log-capacity=8388608',
        '--innodb-buffer-pool-size=32M',
        '--performance-schema=OFF',
        '--log-error-verbosity=1'
      ], { cwd: root, env: baseEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      active.add(server);
      let log = '';
      server.stdout?.on('data', d => { log = (log + String(d)).slice(-4000); });
      server.stderr?.on('data', d => { log = (log + String(d)).slice(-4000); });
      server.once('close', () => { if (server) active.delete(server); });

      let booted = false;
      for (let i = 0; i < 80; i++) {
        if (cancelled) throw new Error('准备已取消');
        if (server.exitCode !== null || server.signalCode !== null) throw new Error(`MySQL 模板启动失败：${log}`);
        const ping = await command(mysqlCli, ['--no-defaults', `--socket=${sock}`, '-u', 'root', '-e', 'SELECT 1'], root, 2000);
        if (ping.code === 0) { booted = true; break; }
        await delay(100);
      }
      if (!booted) throw new Error(`MySQL 模板启动超时：${log}`);

      const createDb = await command(mysqlCli, [
        '--no-defaults', `--socket=${sock}`, '-u', 'root',
        '-e', 'CREATE DATABASE IF NOT EXISTS lab CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;'
      ], root, 5000);
      if (createDb.code !== 0) throw new Error(`初始化 lab 库失败：${createDb.output}`);

      // 优雅关闭，保证模板数据目录干净落盘。
      kill(server, 'SIGTERM');
      await waitForExit(server);
      server = undefined;
    } finally {
      if (server) {
        kill(server, 'SIGKILL');
        await waitForExit(server);
      }
      await rm(tmpSockDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function prepare() {
    if (busy) throw new Error('已有实验或依赖准备正在进行。');
    busy = true;
    cancelled = false;
    const task = (async () => {
      try {
        const env = await environment();
        if (!env.ready && !env.mysqlReady) throw new Error(env.message || env.mysqlMessage);
        const directory = join(root, 'bootstrap');
        await moduleFiles(directory);
        await writeFile(
          join(directory, 'main.go'),
          'package main\nimport (_ "github.com/go-sql-driver/mysql"; _ "github.com/redis/go-redis/v9"; _ "modernc.org/sqlite")\nfunc main() {}\n'
        );
        const go = await requireExecutable('go', 'macOS: brew install go');
        const downloaded = await command(go, ['mod', 'download', 'all'], directory, 180000, {
          GOPROXY: 'https://proxy.golang.org', GOSUMDB: 'sum.golang.org'
        });
        if (downloaded.code !== 0 || cancelled) throw new Error(`依赖准备未完成：\n${downloaded.output}`);
        const built = await command(go, ['build', '-mod=readonly', '-o', 'warmup', '.'], directory, 180000, {
          GOPROXY: 'off', GOSUMDB: 'off'
        });
        if (built.code !== 0 || cancelled) throw new Error(`Go 编译预热失败：\n${built.output}`);
        await writeFile(join(root, 'prepared'), stampHash(env.go));

        if (env.mysqlReady) {
          const mysqld = await requireExecutable('mysqld', 'macOS: brew install mysql');
          const mysqlCli = await requireExecutable('mysql', 'macOS: brew install mysql');
          await initMysqlTemplate(mysqld, mysqlCli);
          await writeFile(join(root, 'mysql-prepared'), stampHash(env.go + env.mysql));
        }
        return await environment();
      } finally {
        busy = false;
        cancelled = false;
      }
    })();
    running = task;
    return task;
  }

  function redisProfile(directory: string, binary: string, redis: string) {
    const quote = (text: string) => JSON.stringify(text);
    return `(version 1)\n(allow default)\n` +
      `(deny file-read-data (require-all (subpath "/Users") (require-not (subpath ${quote(directory)}))))\n` +
      `(deny file-write* (require-all (require-not (subpath ${quote(directory)})) (require-not (literal "/dev/null"))))\n` +
      `(deny network*)\n(allow network* (local unix-socket (subpath ${quote(directory)})) (remote unix-socket (subpath ${quote(directory)})))\n` +
      `(deny process-fork)\n(deny signal)\n(deny process-exec (require-all (require-not (literal ${quote(binary)})) (require-not (literal ${quote(redis)})) (require-not (literal "/bin/bash"))))\n`;
  }

  function mysqlProfile(directory: string, binary: string, mysqld: string) {
    const quote = (text: string) => JSON.stringify(text);
    // MySQL (InnoDB) 多线程引擎需要向自身线程发信号；同样禁止越界读用户目录、禁止外网与任意外部进程执行。
    return `(version 1)\n(allow default)\n` +
      `(deny file-read-data (require-all (subpath "/Users") (require-not (subpath ${quote(directory)}))))\n` +
      `(deny file-write* (require-all (require-not (subpath ${quote(directory)})) (require-not (literal "/dev/null"))))\n` +
      `(deny network*)\n(allow network* (local unix-socket (subpath ${quote(directory)})) (remote unix-socket (subpath ${quote(directory)})))\n` +
      `(deny process-fork)\n(deny signal)\n(allow signal (target self))\n` +
      `(deny process-exec (require-all (require-not (literal ${quote(binary)})) (require-not (literal ${quote(mysqld)})) (require-not (literal "/bin/bash"))))\n`;
  }

  async function summarizeKey(cli: string, socket: string, directory: string, key: string, typeName: string): Promise<string> {
    if (typeName === 'string') {
      const lenRes = await command(cli, ['-s', socket, 'STRLEN', key], directory, 1000);
      const byteLen = Number(lenRes.output.trim()) || 0;
      if (byteLen > 64) return `${byteLen} 字节`;
      const preview = await command(cli, ['-s', socket, '--raw', 'GETRANGE', key, '0', '64'], directory, 1000);
      const compact = preview.output.replace(/\r?\n/g, ' ').trim();
      return compact ? `"${compact.slice(0, 48)}"` : '""（空字符串）';
    }
    if (typeName === 'hash') {
      const n = await command(cli, ['-s', socket, 'HLEN', key], directory, 1000);
      return `${n.output.trim()} 个字段`;
    }
    if (typeName === 'set') {
      const n = await command(cli, ['-s', socket, 'SCARD', key], directory, 1000);
      return `${n.output.trim()} 个成员`;
    }
    if (typeName === 'zset') {
      const n = await command(cli, ['-s', socket, 'ZCARD', key], directory, 1000);
      return `${n.output.trim()} 个成员`;
    }
    if (typeName === 'list') {
      const n = await command(cli, ['-s', socket, 'LLEN', key], directory, 1000);
      return `${n.output.trim()} 项`;
    }
    if (typeName === 'stream') {
      const n = await command(cli, ['-s', socket, 'XLEN', key], directory, 1000);
      return `${n.output.trim()} 条消息`;
    }
    return '';
  }

  async function inspectMysqlTables(mysqlCli: string, socket: string, directory: string): Promise<string> {
    const sql = `
      SELECT
        t.TABLE_NAME,
        COALESCE(t.ENGINE, '-'),
        COALESCE(t.TABLE_ROWS, 0),
        ROUND(COALESCE(t.DATA_LENGTH, 0) / 1024, 1),
        ROUND(COALESCE(t.INDEX_LENGTH, 0) / 1024, 1),
        COALESCE((
          SELECT GROUP_CONCAT(DISTINCT s.INDEX_NAME ORDER BY s.INDEX_NAME SEPARATOR ', ')
          FROM information_schema.STATISTICS s
          WHERE s.TABLE_SCHEMA = 'lab' AND s.TABLE_NAME = t.TABLE_NAME
        ), '无索引')
      FROM information_schema.TABLES t
      WHERE t.TABLE_SCHEMA = 'lab' AND t.TABLE_TYPE = 'BASE TABLE'
      ORDER BY t.TABLE_NAME
      LIMIT 24;
    `;
    const res = await command(mysqlCli, ['--no-defaults', `--socket=${socket}`, '-u', 'root', '-N', '-B', 'lab', '-e', sql], directory, 3000);
    if (res.code !== 0) return '';
    const rows = res.output.trim().split('\n').filter(Boolean);
    if (!rows.length) return '';
    let block = '\n\n[数据观察 · InnoDB 表与索引快照]\n';
    for (const row of rows) {
      const cols = row.split('\t');
      if (cols.length < 6) continue;
      block += `${cols[0]} · ${cols[1]} · 约 ${cols[2]} 行 · 数据 ${cols[3]} KB / 索引 ${cols[4]} KB · 索引: ${cols[5]}\n`;
    }
    return block;
  }

  async function runRedisLesson(lesson: LearningLesson, code: string, env: LearningEnvironment) {
    if (!env.ready || !env.prepared) throw new Error(env.message);
    const directory = await mkdtemp('/private/tmp/huan-redis-');
    let output = '';
    const checks: LearningResult['checks'] = [];
    let outcome: LearningResult['outcome'] = 'failed';
    try {
      await moduleFiles(directory);
      const socket = join(directory, 'r.sock');
      const binary = join(directory, 'lab');
      await writeFile(join(directory, 'run.go'), code);
      await writeFile(join(directory, 'entry.go'), entrySourceFor('redis'));
      await writeFile(join(directory, 'verify.go'), verifierSource(lesson));
      const built = await command(await requireExecutable('go', 'macOS: brew install go'), ['build', '-mod=readonly', '-trimpath', '-o', binary, '.'], directory, 90000, {
        GOPROXY: 'off', GOSUMDB: 'off'
      });
      output += built.output;
      if (built.code !== 0) throw new Error('编译未通过。请按编译器给出的文件与行号检查 run 函数、语法、类型或未使用的 import。');

      const redis = await requireExecutable('redis-server', 'macOS: brew install redis');
      const cli = await requireExecutable('redis-cli', 'macOS: brew install redis');
      const policy = join(directory, 'sandbox.sb');
      await writeFile(policy, redisProfile(directory, binary, redis));
      const requestedMaxmemory = lesson.runtimeOptions?.maxmemory ?? '64mb';
      const requestedPolicy = lesson.runtimeOptions?.maxmemoryPolicy ?? 'noeviction';
      const maxmemory = ALLOWED_MAXMEMORY.has(requestedMaxmemory) ? requestedMaxmemory : '64mb';
      const maxmemoryPolicy = ALLOWED_POLICIES.has(requestedPolicy) ? requestedPolicy : 'noeviction';

      const startRedis = async () => {
        const child = spawn(SANDBOX, ['-f', policy, redis, '--port', '0', '--unixsocket', socket, '--unixsocketperm', '700', '--dir', directory,
          '--save', '', '--appendonly', 'no', '--maxmemory', maxmemory, '--maxmemory-policy', maxmemoryPolicy, '--daemonize', 'no', '--loglevel', 'warning'],
        { cwd: directory, env: baseEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        active.add(child);
        let log = '';
        let spawnError: Error | undefined;
        child.stdout?.on('data', data => { log = (log + String(data)).slice(-4000); });
        child.stderr?.on('data', data => { log = (log + String(data)).slice(-4000); });
        child.once('error', error => { spawnError = error; active.delete(child); });
        child.once('close', () => active.delete(child));
        for (let i = 0; i < 40; i++) {
          if (cancelled) throw new Error('实验已停止');
          if (spawnError || child.exitCode !== null || child.signalCode !== null) throw new Error(`Redis 启动失败：${spawnError?.message ?? log}`);
          const ping = await command(cli, ['-s', socket, 'PING'], directory, 1500);
          if (ping.code === 0 && ping.output.trim() === 'PONG') return child;
          await delay(100);
        }
        throw new Error(`Redis 启动超时：${log}`);
      };

      let server = await startRedis();
      const execution = await command(SANDBOX, ['-f', policy, '/bin/bash', '-c', 'ulimit -t 15; ulimit -f 16384; exec "$@"', 'lab', binary], directory, 20000,
        { HUAN_REDIS_SOCKET: socket, HOME: directory, TMPDIR: directory });
      output += execution.output;
      if (execution.code !== 0) throw new Error('程序未正常结束。检查上方错误；文件写入仅限本次目录，网络仅允许专属 Redis socket。');

      if (lesson.runtimeOptions?.restartBeforeVerify || lesson.id === 'persistence') {
        kill(server);
        await waitForExit(server);
        output += '\n[执行器] 已向本次 Redis 发送 SIGKILL 模拟意外断电，正从同一 RDB 目录重新启动…\n';
        server = await startRedis();
      }

      const verified = await command(SANDBOX, ['-f', policy, binary, 'verify'], directory, 15000,
        { HUAN_REDIS_SOCKET: socket, HOME: directory, TMPDIR: directory });
      for (const line of verified.output.split('\n')) {
        if (line.startsWith('HUAN_CHECK:')) {
          try { checks.push(learningCheckSchema.parse(JSON.parse(line.slice(11)))); }
          catch { output += '\n验收结果格式无效。'; }
        } else if (line) output += `\n${line}`;
      }
      outcome = verified.code === 0 && checks.length > 0 && checks.every(item => item.passed) ? 'passed' : 'failed';

      const keys = await command(cli, ['-s', socket, '--scan', '--count', '24'], directory, 3000);
      const keyList = keys.output.trim().split('\n').filter(Boolean).slice(0, 12);
      if (keyList.length > 0) {
        output += '\n\n[数据观察 · 最多 12 个键]\n';
        for (const key of keyList) {
          if (key.length > 150) continue;
          const type = await command(cli, ['-s', socket, 'TYPE', key], directory, 1000);
          const typeName = type.output.trim();
          const ttl = await command(cli, ['-s', socket, 'PTTL', key], directory, 1000);
          const summary = await summarizeKey(cli, socket, directory, key, typeName);
          output += `${key} · ${typeName} · PTTL=${ttl.output.trim()} ms${summary ? ` · ${summary}` : ''}\n`;
        }
      }
      return { output, checks, outcome, directory };
    } catch (error) {
      output += `\n${cancelled ? '已停止本次运行，未完成的步骤不计为通过。' : error instanceof Error ? error.message : String(error)}`;
      return { output, checks, outcome, directory };
    }
  }

  async function runMysqlLesson(lesson: LearningLesson, code: string, env: LearningEnvironment) {
    if (!env.mysqlReady || !env.mysqlPrepared) throw new Error(env.mysqlMessage);
    const directory = await mkdtemp('/private/tmp/huan-mysql-');
    let output = '';
    const checks: LearningResult['checks'] = [];
    let outcome: LearningResult['outcome'] = 'failed';
    try {
      await moduleFiles(directory);
      const datadir = join(directory, 'datadir');
      const socket = join(directory, 'mysql.sock');
      const pidFile = join(directory, 'mysql.pid');
      const binary = join(directory, 'lab');

      await writeFile(join(directory, 'run.go'), code);
      await writeFile(join(directory, 'entry.go'), entrySourceFor('mysql'));
      await writeFile(join(directory, 'schema_base.go'), baseSchemaSource(lesson));
      await writeFile(join(directory, 'verify.go'), verifierSource(lesson));

      // 并行：编译 Go 实验代码 + APFS 写时复制克隆干净的 MySQL InnoDB 模板目录。
      const go = await requireExecutable('go', 'macOS: brew install go');
      const templateDir = join(root, 'mysql-template');
      const [built, cloned] = await Promise.all([
        command(go, ['build', '-mod=readonly', '-trimpath', '-o', binary, '.'], directory, 90000, {
          GOPROXY: 'off', GOSUMDB: 'off'
        }),
        command('/bin/cp', ['-cR', templateDir, datadir], directory, 15000).then(res =>
          res.code === 0 ? res : command('/bin/cp', ['-R', templateDir, datadir], directory, 30000)
        )
      ]);
      output += built.output;
      if (built.code !== 0) throw new Error('编译未通过。请按编译器给出的文件与行号检查 run 函数、语法、类型或未使用的 import。');
      if (cloned.code !== 0) throw new Error(`克隆临时 MySQL 数据目录失败：${cloned.output}`);

      const mysqld = await requireExecutable('mysqld', 'macOS: brew install mysql');
      const mysqlCli = await requireExecutable('mysql', 'macOS: brew install mysql');
      const policy = join(directory, 'sandbox.sb');
      await writeFile(policy, mysqlProfile(directory, binary, mysqld));

      const flushMode = lesson.runtimeOptions?.innodbFlushLogAtTrxCommit;
      const safeFlush = flushMode !== undefined && ALLOWED_FLUSH_MODES.has(flushMode) ? flushMode : 1;
      const requestedIso = lesson.runtimeOptions?.transactionIsolation ?? 'REPEATABLE-READ';
      const safeIso = ALLOWED_ISOLATIONS.has(requestedIso) ? requestedIso : 'REPEATABLE-READ';
      const requestedWait = lesson.runtimeOptions?.lockWaitTimeout ?? 5;
      const safeWait = Math.max(1, Math.min(30, Math.round(requestedWait)));
      const deadlockDetect = lesson.runtimeOptions?.innodbDeadlockDetect !== false ? 'ON' : 'OFF';

      const startMysql = async () => {
        const child = spawn(SANDBOX, [
          '-f', policy,
          mysqld,
          '--no-defaults',
          `--datadir=${datadir}`,
          `--socket=${socket}`,
          `--pid-file=${pidFile}`,
          `--tmpdir=${directory}`,
          '--skip-networking',
          '--mysqlx=OFF',
          '--skip-log-bin',
          '--innodb-redo-log-capacity=8388608',
          '--innodb-buffer-pool-size=32M',
          `--innodb-flush-log-at-trx-commit=${safeFlush}`,
          `--transaction-isolation=${safeIso}`,
          `--innodb-lock-wait-timeout=${safeWait}`,
          `--innodb-deadlock-detect=${deadlockDetect}`,
          '--performance-schema=ON',
          '--log-error-verbosity=1'
        ], { cwd: directory, env: baseEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        active.add(child);
        let log = '';
        let spawnError: Error | undefined;
        child.stdout?.on('data', data => { log = (log + String(data)).slice(-4000); });
        child.stderr?.on('data', data => { log = (log + String(data)).slice(-4000); });
        child.once('error', error => { spawnError = error; active.delete(child); });
        child.once('close', () => active.delete(child));
        for (let i = 0; i < 80; i++) {
          if (cancelled) throw new Error('实验已停止');
          if (spawnError || child.exitCode !== null || child.signalCode !== null) throw new Error(`MySQL 启动失败：${spawnError?.message ?? log}`);
          const ping = await command(mysqlCli, ['--no-defaults', `--socket=${socket}`, '-u', 'root', '-e', 'SELECT 1'], directory, 2000);
          if (ping.code === 0) return child;
          await delay(100);
        }
        throw new Error(`MySQL 启动超时：${log}`);
      };

      let server = await startMysql();
      const execution = await command(SANDBOX, ['-f', policy, '/bin/bash', '-c', 'ulimit -t 25; ulimit -f 16384; exec "$@"', 'lab', binary], directory, 30000,
        { HUAN_MYSQL_SOCKET: socket, HOME: directory, TMPDIR: directory });
      output += execution.output;
      if (execution.code !== 0) throw new Error('程序未正常结束。检查上方错误；文件写入仅限本次目录，网络仅允许专属 MySQL socket。');

      if (lesson.runtimeOptions?.restartBeforeVerify) {
        kill(server, 'SIGKILL');
        await waitForExit(server);
        output += '\n[执行器] 已向本次 MySQL (InnoDB) 发送 SIGKILL 模拟意外断电，正从同一数据目录执行 Redo/Undo 崩溃恢复重启…\n';
        server = await startMysql();
      }

      const verified = await command(SANDBOX, ['-f', policy, binary, 'verify'], directory, 20000,
        { HUAN_MYSQL_SOCKET: socket, HOME: directory, TMPDIR: directory });
      for (const line of verified.output.split('\n')) {
        if (line.startsWith('HUAN_CHECK:')) {
          try { checks.push(learningCheckSchema.parse(JSON.parse(line.slice(11)))); }
          catch { output += '\n验收结果格式无效。'; }
        } else if (line) output += `\n${line}`;
      }
      outcome = verified.code === 0 && checks.length > 0 && checks.every(item => item.passed) ? 'passed' : 'failed';

      output += await inspectMysqlTables(mysqlCli, socket, directory);
      return { output, checks, outcome, directory };
    } catch (error) {
      output += `\n${cancelled ? '已停止本次运行，未完成的步骤不计为通过。' : error instanceof Error ? error.message : String(error)}`;
      return { output, checks, outcome, directory };
    }
  }

  async function run(lesson: LearningLesson, mode: LearningMode, code: string): Promise<LearningResult> {
    if (busy) throw new Error('已有实验或依赖准备正在进行。');
    busy = true;
    cancelled = false;
    const task = (async () => {
      const started = Date.now();
      let directory = '';
      let output = '';
      let versions = '';
      let outcome: LearningResult['outcome'] = 'failed';
      let checks: LearningResult['checks'] = [];
      try {
        const env = await environment();
        versions = lesson.engine === 'mysql'
          ? `${env.go}; ${env.mysql}; go-sql-driver/mysql v1.11.0`
          : `${env.go}; ${env.redis}; go-redis v9.17.2; SQLite driver v1.40.1`;
        const result = lesson.engine === 'mysql'
          ? await runMysqlLesson(lesson, code, env)
          : await runRedisLesson(lesson, code, env);
        output = result.output;
        checks = result.checks;
        outcome = result.outcome;
        directory = result.directory;
      } catch (error) {
        output += `\n${cancelled ? '已停止本次运行，未完成的步骤不计为通过。' : error instanceof Error ? error.message : String(error)}`;
      } finally {
        if (cancelled) outcome = 'cancelled';
        const children = [...active];
        for (const child of children) kill(child);
        await Promise.all(children.map(waitForExit));
        if (directory) {
          await rm(directory, { recursive: true, force: true }).catch(error => { output += `\n清理目录失败：${String(error)}`; });
        }
        busy = false;
        cancelled = false;
      }
      return {
        id: randomUUID(),
        lessonId: lesson.id,
        mode,
        at: new Date().toISOString(),
        outcome,
        output: output.slice(0, MAX_OUTPUT),
        checks,
        durationMs: Date.now() - started,
        versions,
        codeHash: createHash('sha256').update(code).digest('hex')
      };
    })();
    running = task;
    return task;
  }

  function cancel() {
    if (!busy) return false;
    cancelled = true;
    for (const child of active) kill(child);
    return true;
  }

  return {
    environment: async () => {
      if (busy) throw new Error('请等待当前操作完成再检测环境。');
      cancelled = false;
      return environment();
    },
    prepare,
    run,
    cancel,
    close: async () => { closing = true; cancel(); await running?.catch(() => undefined); }
  };
}
