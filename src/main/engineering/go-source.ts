import type { LearningLesson } from '@shared/engineering/course';
import { entrySourceFor, goEntry, mysqlGoEntry } from '@shared/engineering/go-entry';

export { goEntry, mysqlGoEntry, entrySourceFor };

export function baseSchemaSource(lesson: LearningLesson): string {
  const sql = lesson.baseSchema?.trim() ?? '';
  if (!sql) {
    return `package main

import (
\t"context"
\t"database/sql"
)

func initBaseSchema(_ context.Context, _ *sql.DB) error {
\treturn nil
}
`;
  }
  return `package main

import (
\t"context"
\t"database/sql"
)

const mallBaseSchemaSQL = ${JSON.stringify(sql)}

func initBaseSchema(ctx context.Context, db *sql.DB) error {
\t_, err := db.ExecContext(ctx, mallBaseSchemaSQL)
\treturn err
}
`;
}

export function verifierSource(lesson: LearningLesson): string {
  if (lesson.engine === 'mysql') {
    const imports = ['"context"', '"database/sql"', '_ "github.com/go-sql-driver/mysql"'];
    if (lesson.verify.includes('fmt.')) imports.push('"fmt"');
    if (lesson.verify.includes('time.')) imports.push('"time"');
    if (lesson.verify.includes('strings.')) imports.push('"strings"');
    if (lesson.verify.includes('strconv.')) imports.push('"strconv"');
    if (lesson.verify.includes('sync.')) imports.push('"sync"');
    if (lesson.verify.includes('math.')) imports.push('"math"');
    if (lesson.verify.includes('errors.')) imports.push('"errors"');
    if (lesson.verify.includes('sort.')) imports.push('"sort"');
    return `package main\nimport (\n${imports.join('\n')}\n)\nfunc verify(ctx context.Context, db *sql.DB) {\n${lesson.verify}\n}\n`;
  }

  const imports = ['"context"', '"github.com/redis/go-redis/v9"'];
  if (lesson.verify.includes('fmt.')) imports.push('"fmt"');
  if (lesson.verify.includes('time.')) imports.push('"time"');
  if (lesson.verify.includes('strings.')) imports.push('"strings"');
  if (lesson.verify.includes('strconv.')) imports.push('"strconv"');
  if (lesson.verify.includes('sql.')) {
    imports.push('"database/sql"');
    imports.push('_ "modernc.org/sqlite"');
  }
  return `package main\nimport (\n${imports.join('\n')}\n)\nfunc verify(ctx context.Context, rdb *redis.Client) {\n${lesson.verify}\n}\n`;
}
