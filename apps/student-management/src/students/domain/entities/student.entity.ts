import { DomainInvariantViolation } from '../errors/domain-error';
import { StudentId } from '../value-objects/student-id.vo';

export type EnrollmentStatus = 'ACTIVE' | 'SUSPENDED' | 'GRADUATED' | 'WITHDRAWN';

export interface StudentProfileFields {
  fullName: string;
  faculty: string;
  enrollmentStatus: EnrollmentStatus;
}

const MAX_NAME_LENGTH = 128;
const MAX_FACULTY_LENGTH = 128;
const VALID_ENROLLMENT_STATUSES: ReadonlySet<EnrollmentStatus> = new Set([
  'ACTIVE',
  'SUSPENDED',
  'GRADUATED',
  'WITHDRAWN',
]);

export interface StudentUpdateResult {
  readonly changed: boolean;
  readonly eventType: 'student.status-changed.v1' | 'student.profile-updated.v1' | null;
}

/**
 * Pure DDD Aggregate Root representing a Student in the Student Management Bounded Context.
 */
export class Student {
  private constructor(
    private readonly _studentId: StudentId,
    private _fullName: string,
    private _faculty: string,
    private _enrollmentStatus: EnrollmentStatus,
    private _studentVersion: number,
  ) {}

  static create(props: {
    mssv: string | StudentId;
    fullName: string;
    faculty?: string;
    enrollmentStatus?: EnrollmentStatus;
  }): Student {
    return Student.reconstitute({
      mssv: props.mssv,
      fullName: props.fullName,
      faculty: props.faculty ?? 'General Studies',
      enrollmentStatus: props.enrollmentStatus ?? 'ACTIVE',
      studentVersion: 1,
    });
  }

  static reconstitute(props: {
    mssv: string | StudentId;
    fullName: string;
    faculty: string;
    enrollmentStatus: EnrollmentStatus;
    studentVersion: number;
  }): Student {
    const studentId = props.mssv instanceof StudentId ? props.mssv : StudentId.from(props.mssv);
    const fullName = Student.normalizeText(props.fullName, MAX_NAME_LENGTH, 'Student full name');
    const faculty = Student.normalizeText(props.faculty, MAX_FACULTY_LENGTH, 'Faculty');
    if (!VALID_ENROLLMENT_STATUSES.has(props.enrollmentStatus)) {
      throw new DomainInvariantViolation(`Invalid enrollment status: ${props.enrollmentStatus}`);
    }
    if (!Number.isSafeInteger(props.studentVersion) || props.studentVersion < 1) {
      throw new DomainInvariantViolation('Student version must be a positive integer');
    }
    return new Student(studentId, fullName, faculty, props.enrollmentStatus, props.studentVersion);
  }

  private static normalizeText(raw: string, maxLength: number, label: string): string {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > maxLength) {
      throw new DomainInvariantViolation(`${label} must be 1–${maxLength} characters`);
    }
    return trimmed;
  }

  get studentId(): StudentId {
    return this._studentId;
  }

  get mssv(): string {
    return this._studentId.value;
  }

  get fullName(): string {
    return this._fullName;
  }

  get faculty(): string {
    return this._faculty;
  }

  get enrollmentStatus(): EnrollmentStatus {
    return this._enrollmentStatus;
  }

  get studentVersion(): number {
    return this._studentVersion;
  }

  updateProfile(patch: {
    fullName?: string;
    faculty?: string;
    enrollmentStatus?: EnrollmentStatus;
  }): StudentUpdateResult {
    const nextFullName =
      patch.fullName !== undefined
        ? Student.normalizeText(patch.fullName, MAX_NAME_LENGTH, 'Student full name')
        : this._fullName;
    const nextFaculty =
      patch.faculty !== undefined
        ? Student.normalizeText(patch.faculty, MAX_FACULTY_LENGTH, 'Faculty')
        : this._faculty;
    const nextStatus = patch.enrollmentStatus ?? this._enrollmentStatus;

    if (!VALID_ENROLLMENT_STATUSES.has(nextStatus)) {
      throw new DomainInvariantViolation(`Invalid enrollment status: ${nextStatus}`);
    }

    const statusChanged = nextStatus !== this._enrollmentStatus;
    const profileChanged = nextFullName !== this._fullName || nextFaculty !== this._faculty;
    if (!statusChanged && !profileChanged) {
      return { changed: false, eventType: null };
    }

    if (this._studentVersion === Number.MAX_SAFE_INTEGER) {
      throw new DomainInvariantViolation('Student version exhausted');
    }
    this._fullName = nextFullName;
    this._faculty = nextFaculty;
    this._enrollmentStatus = nextStatus;
    this._studentVersion += 1;

    return {
      changed: true,
      eventType: statusChanged ? 'student.status-changed.v1' : 'student.profile-updated.v1',
    };
  }
}
