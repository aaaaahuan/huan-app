import type { CourseDefinition, CourseId, LearningLesson } from './course';
import { redisCourse } from './redis-course';
import { mysqlCourse } from './mysql/mysql-course';

export const engineeringCourses: CourseDefinition[] = [redisCourse, mysqlCourse];

export const allLessons: LearningLesson[] = engineeringCourses.flatMap(course => course.lessons);

export function findCourseById(id: CourseId): CourseDefinition {
  return engineeringCourses.find(course => course.id === id) ?? redisCourse;
}

export function findLessonById(id: string): LearningLesson | undefined {
  return allLessons.find(item => item.id === id);
}

export function findCourseForLesson(lessonId: string): CourseDefinition | undefined {
  return engineeringCourses.find(course => course.lessons.some(item => item.id === lessonId));
}
