import { describe, expect, it, vi } from 'vitest';
import { ClearStudentsCommand } from './clear-students/clear-students.command';
import { ClearStudentsHandler } from './clear-students/clear-students.handler';
import { DeleteStudentCommand } from './delete-student/delete-student.command';
import { DeleteStudentHandler } from './delete-student/delete-student.handler';

describe('Student fixture administration', () => {
  it('denies both destructive operations by default', async () => {
    const uow = { clearAllStudents: vi.fn(), deleteStudent: vi.fn() };
    await expect(
      new ClearStudentsHandler(uow).execute(new ClearStudentsCommand()),
    ).resolves.toEqual({ kind: 'fixture_only' });
    await expect(
      new DeleteStudentHandler(uow).execute(new DeleteStudentCommand('DEMO001')),
    ).resolves.toEqual({ kind: 'fixture_only' });
    expect(uow.clearAllStudents).not.toHaveBeenCalled();
    expect(uow.deleteStudent).not.toHaveBeenCalled();
  });
});
