import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { learningStateSchema, lessonProgressSchema, type LearningState } from '@shared/contracts/engineering';

export function createLearningStore(root: string) {
  const path = join(root, 'progress.json');
  let queue = Promise.resolve();
  async function read(): Promise<{ state: LearningState; revision: string | null }> {
    try {
      const text = await readFile(path, 'utf8');
      return { state: learningStateSchema.parse(JSON.parse(text)), revision: createHash('sha256').update(text).digest('hex') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: learningStateSchema.parse({ version: 1 }), revision: null };
      throw new Error(`学习记录无法读取，原文件已保留：${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  async function update(action: (state: LearningState) => void) {
    const task = queue.then(async () => {
      const { state, revision } = await read();
      action(state);
      learningStateSchema.parse(state);
      await mkdir(root, { recursive: true, mode: 0o700 });
      const temporary = join(root, `.progress-${randomUUID()}.tmp`);
      try {
        const file = await open(temporary, 'wx', 0o600);
        try { await file.writeFile(JSON.stringify(state, null, 2) + '\n'); await file.sync(); }
        finally { await file.close(); }
        if ((await read()).revision !== revision) throw new Error('学习记录被外部修改，请重新载入后再保存。');
        await rename(temporary, path);
      } finally { await unlink(temporary).catch(() => undefined); }
      return state;
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
  }
  return { load: async () => { await queue; return (await read()).state; }, update, flush: () => queue };
}

export function progressFor(state: LearningState, id: string) {
  return state.lessons[id] ??= lessonProgressSchema.parse({});
}
