import type { CourseEngine } from './course';

export const goEntry = `package main

import (
    "context"
    "encoding/json"
    "fmt"
    "os"
    "time"
    "github.com/redis/go-redis/v9"
)

var failed bool
func expect(label string, passed bool, detail string) {
    data, _ := json.Marshal(map[string]interface{}{"label":label,"passed":passed,"detail":detail})
    fmt.Println("HUAN_CHECK:"+string(data))
    if !passed { failed = true }
}

func main() {
    ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
    defer cancel()
    rdb := redis.NewClient(&redis.Options{
        Network: "unix", Addr: os.Getenv("HUAN_REDIS_SOCKET"),
        Protocol: 2, DialTimeout: time.Second, ReadTimeout: 2*time.Second,
        WriteTimeout: 2*time.Second, ContextTimeoutEnabled: true,
        MaxRetries: -1, DisableIdentity: true,
    })
    defer rdb.Close()
    if err := rdb.Ping(ctx).Err(); err != nil { fmt.Fprintln(os.Stderr, "连接失败:",err); os.Exit(1) }
    if len(os.Args)>1 && os.Args[1]=="verify" {
        verify(ctx,rdb)
        if failed { os.Exit(2) }
        return
    }
    if err := run(ctx,rdb); err != nil { fmt.Fprintln(os.Stderr,"运行失败:",err); os.Exit(1) }
}
`;

export const mysqlGoEntry = `package main

import (
    "context"
    "database/sql"
    "encoding/json"
    "fmt"
    "os"
    "time"
    _ "github.com/go-sql-driver/mysql"
)

var failed bool
func expect(label string, passed bool, detail string) {
    data, _ := json.Marshal(map[string]interface{}{"label":label,"passed":passed,"detail":detail})
    fmt.Println("HUAN_CHECK:"+string(data))
    if !passed { failed = true }
}

func main() {
    ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
    defer cancel()
    socket := os.Getenv("HUAN_MYSQL_SOCKET")
    dsn := fmt.Sprintf("root@unix(%s)/lab?parseTime=true&multiStatements=true&interpolateParams=true&timeout=5s&readTimeout=15s&writeTimeout=15s", socket)
    db, err := sql.Open("mysql", dsn)
    if err != nil { fmt.Fprintln(os.Stderr, "初始化驱动失败:", err); os.Exit(1) }
    defer db.Close()
    db.SetMaxOpenConns(32)
    db.SetMaxIdleConns(16)
    db.SetConnMaxLifetime(2 * time.Minute)
    if err := db.PingContext(ctx); err != nil { fmt.Fprintln(os.Stderr, "连接 MySQL 失败:", err); os.Exit(1) }
    if len(os.Args) > 1 && os.Args[1] == "verify" {
        verify(ctx, db)
        if failed { os.Exit(2) }
        return
    }
    if err := initBaseSchema(ctx, db); err != nil { fmt.Fprintln(os.Stderr, "初始化基线表结构失败:", err); os.Exit(1) }
    if err := run(ctx, db); err != nil { fmt.Fprintln(os.Stderr, "运行失败:", err); os.Exit(1) }
}
`;

export function entrySourceFor(engine: CourseEngine): string {
  return engine === 'mysql' ? mysqlGoEntry : goEntry;
}
