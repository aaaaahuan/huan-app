import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { z } from 'zod';
import { IPC_CHANNELS } from '@shared/ipc-channels';
import { learningDraftSchema, learningRunSchema, lessonIdSchema, openInTraeSchema, type LearningReply } from '@shared/contracts/engineering';
import { findCourseForLesson, findLessonById } from '@shared/engineering/courses';
import { createLearningStore, progressFor } from './store';
import { createLearningRuntime } from './runtime';
import { openLessonInTrae } from './trae';

export function registerEngineering(window: BrowserWindow, userData: string, assertTrusted: (event: IpcMainInvokeEvent) => void) {
  const store = createLearningStore(join(userData, 'engineering'));
  const runtimeRoot = join(userData, 'engineering', 'runtime');
  const labsRoot = join(userData, 'engineering', 'trae-labs');
  const runtime = createLearningRuntime(runtimeRoot);
  const find = (id: string) => {
    const lesson = findLessonById(id);
    if (!lesson) throw new Error('课程不存在，请重新打开工程学习。');
    return lesson;
  };
  const reply = async <T>(action: () => Promise<T>): Promise<LearningReply<T>> => {
    try { return { ok: true, value: await action() }; }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
  };
  const handle = <T>(channel: string, action: (input: unknown) => Promise<T>) => ipcMain.handle(channel, (event, input: unknown) => {
    assertTrusted(event); return reply(() => action(input));
  });
  handle(IPC_CHANNELS.engineering.load, () => store.load());
  handle(IPC_CHANNELS.engineering.environment, () => runtime.environment());
  handle(IPC_CHANNELS.engineering.prepare, () => runtime.prepare());
  handle(IPC_CHANNELS.engineering.cancel, async () => runtime.cancel());
  handle(IPC_CHANNELS.engineering.save, async input => {
    const draft = learningDraftSchema.parse(input);
    const lesson = find(draft.lessonId);
    return store.update(state => {
      const p = progressFor(state, draft.lessonId);
      p[draft.mode === 'example' ? 'exampleCode' : 'challengeCode'] = draft.code;
      p.note = draft.note;
      p.read = draft.read;
      state.lastCourse = lesson.courseId;
      state.lastLesson = draft.lessonId;
      state.lastLessons[lesson.courseId] = draft.lessonId;
    });
  });
  handle(IPC_CHANNELS.engineering.solution, async input => {
    const id = lessonIdSchema.parse(input);
    find(id);
    return store.update(state => { progressFor(state, id).solutionSeen = true; });
  });
  handle(IPC_CHANNELS.engineering.quiz, async input => {
    const { lessonId, answer } = z.object({ lessonId: lessonIdSchema, answer: z.number().int().min(0).max(10) }).strict().parse(input);
    const lesson = find(lessonId);
    const correct = answer === lesson.answer;
    const state = await store.update(state => {
      const p = progressFor(state, lessonId);
      p.quizCorrect = correct;
      if (correct && p.challengePassed && !p.solutionSeen) p.independentPassed = true;
    });
    return { correct, explanation: lesson.explanation, state };
  });
  handle(IPC_CHANNELS.engineering.run, async input => {
    const request = learningRunSchema.parse(input);
    const lesson = find(request.lessonId);
    // 损坏的进度不能被运行结果悄悄覆盖；先验证记录能正常读取。
    await store.load();
    const result = await runtime.run(lesson, request.mode, request.code);
    await store.update(state => {
      const p = progressFor(state, lesson.id);
      p[request.mode === 'example' ? 'exampleCode' : 'challengeCode'] = request.code;
      p.results = [result, ...p.results].slice(0, 5);
      state.lastCourse = lesson.courseId;
      state.lastLesson = lesson.id;
      state.lastLessons[lesson.courseId] = lesson.id;
      if (result.outcome === 'passed') {
        if (request.mode === 'example') p.examplePassed = true;
        else { p.challengePassed = true; if (!p.solutionSeen && p.quizCorrect) p.independentPassed = true; }
      }
    });
    return result;
  });
  handle(IPC_CHANNELS.engineering.openInTrae, async input => {
    const request = openInTraeSchema.parse(input);
    const lesson = find(request.lessonId);
    const course = findCourseForLesson(lesson.id);
    const lessonIndex = course ? course.lessons.findIndex(item => item.id === lesson.id) : 0;
    const state = await store.load();
    const p = state.lessons[lesson.id];
    const savedCode = request.mode === 'example' ? p?.exampleCode : p?.challengeCode;
    return openLessonInTrae({
      window,
      labsRoot,
      runtimeRoot,
      lesson,
      lessonIndex: Math.max(0, lessonIndex),
      mode: request.mode,
      savedCode,
      reset: request.reset
    });
  });
  return { close: async () => { await runtime.close(); await store.flush(); } };
}
