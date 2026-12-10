export interface School {
  id: string;
  name: string;
  code: string;
  address?: string;
  phone?: string;
  email?: string;
  logoUrl?: string;
  primaryColor: string;
  entryTime: string;
  lateTime: string;
}

export interface Grade {
  id: string;
  name: string;
  section: string;
  year: number;
  schoolId: string;
  _count?: { students: number };
}

export interface Student {
  id: string;
  studentCode: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  rfidUid?: string;
  rfidBlocked?: boolean;
  rfidAssignedAt?: string | null;
  colplexId?: string | null;
  birthDate?: string;
  address?: string;
  isActive: boolean;
  gradeId: string;
  grade: Grade;
  schoolId: string;
  createdAt: string;
}

export type AttendanceStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED';
export type ExcuseType = 'MEDICAL' | 'FAMILY' | 'OFFICIAL' | 'OTHER';
export type UserRole = 'ADMIN' | 'DIRECTOR' | 'TEACHER' | 'SECRETARY' | 'COORDINATOR';
export type ExcuseStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_INFO';

export interface Reader {
  id: string;
  name: string;
  location?: string;
  ipAddress?: string;
  isOnline: boolean;
  connected?: boolean;
  hasCredential?: boolean;
  lastSeen?: string;
  isActive: boolean;
  firmwareVersion?: string | null;
  wifiRssi?: number | null;
  pendingEvents?: number;
  lastSyncAt?: string | null;
  lastCardAt?: string | null;
  lastCardUid?: string | null;
  lastAttendanceAt?: string | null;
  lastLatencyMs?: number | null;
  lastError?: string | null;
  lastErrorAt?: string | null;
  mode?: string;
  linkSession?: { id: string; mode: 'SINGLE' | 'CONTINUOUS'; status: string; userId?: string | null; userName?: string | null; expiresAt: string } | null;
  _count?: { attendances: number };
}

export interface Attendance {
  id: string;
  date: string;
  checkInTime?: string;
  status: AttendanceStatus;
  isManual: boolean;
  studentId: string;
  student: Student;
  readerId?: string;
  reader?: Reader;
}

// Estudiante tal como lo devuelve la API de excusas (solo lo necesario, sin datos de contacto).
export interface ExcuseStudent {
  id: string;
  studentCode: string;
  firstName: string;
  lastName: string;
  isActive?: boolean;
  grade?: { id: string; name: string; section: string };
}

export interface ExcuseAuditEntry {
  id: string;
  action: 'CREATED' | 'UPDATED' | 'APPROVED' | 'REJECTED' | 'DELETED';
  userName?: string;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

export interface Excuse {
  id: string;
  reason: string;
  description?: string | null;
  type: ExcuseType;
  status: ExcuseStatus;
  studentId: string;
  student: ExcuseStudent;
  dateFrom?: string | null;
  dateTo?: string | null;
  // Periodo de ausencia ya resuelto por el servidor (usa la fecha de registro en excusas antiguas).
  absenceFrom: string;
  absenceTo: string;
  createdBy?: string | null;
  source?: 'STAFF' | 'FAMILY';
  approvedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  createdAt: string;
  audits?: ExcuseAuditEntry[];
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName?: string;
  role: UserRole;
  isActive: boolean;
  school: School;
}

export interface AttendanceStats {
  total: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  rate: number;
}

// ---------- Calendario escolar y registro masivo ----------
export type CalendarDayType = 'NORMAL' | 'HOLIDAY' | 'VACATION' | 'SUSPENSION' | 'VOLUNTEERING' | 'EXCURSION' | 'SPORTS' | 'INSTITUTIONAL' | 'VIRTUAL' | 'SPECIAL_SCHEDULE' | 'MAKEUP' | 'CUSTOM';
export type CalendarScope = 'SCHOOL' | 'GRADES' | 'SECTIONS' | 'STUDENTS';
export interface CalendarScopeItem { gradeName?: string | null; gradeId?: string | null; studentId?: string | null }
export interface CalendarException {
  id: string; name: string; type: CalendarDayType; customType: string | null;
  dateFrom: string; dateTo: string; reason: string | null; notes: string | null;
  startTime: string | null; endTime: string | null; lateTime: string | null;
  mandatory: boolean; countsAttendance: boolean; separateAttendance: boolean;
  method: 'RFID' | 'MANUAL' | 'BULK' | 'IMPORT' | null; scope: CalendarScope; scopes: CalendarScopeItem[];
  location: string | null; responsible: string | null;
}
export interface CalendarDay {
  date: string; counts: boolean; lateTime: string | null; type: CalendarDayType | null; name: string | null; exceptionId: string | null;
  activities: { id: string; name: string; type: CalendarDayType; mandatory: boolean }[];
}
export type BulkBatchStatus = 'DRAFT' | 'CONFIRMED' | 'REVERTED';
export type BulkAttStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED';
export interface BulkBatch {
  id: string; name: string; date: string; method: 'EXCEPTION' | 'SELECTION'; scope: CalendarScope; scopeData: CalendarScopeItem[] | null;
  defaultStatus: BulkAttStatus | null; overrides: Record<string, BulkAttStatus> | null; exceptionId: string | null;
  exception?: { id: string; name: string; type: CalendarDayType } | null; reason: string | null;
  status: BulkBatchStatus; createdBy: string | null; createdAt: string; confirmedAt: string | null; confirmedBy: string | null; revertedAt: string | null; revertReason: string | null;
}
export interface BulkEligible {
  id: string; studentCode: string; firstName: string; lastName: string; grade: string; section: string;
  existing: { status: BulkAttStatus; source: string } | null; excused: boolean;
}
export interface BulkSummary {
  target: 'OFFICIAL' | 'ACTIVITY'; eligible: number; recorded: number; notRecorded: number; counts: Record<BulkAttStatus, number>;
  excludedByCalendar: number; ignoredOverrides: number; rate: number | null; conflicts: number;
  conflictSample: { studentId: string; code: string; name: string; existingStatus: BulkAttStatus; existingSource: string; newStatus: BulkAttStatus }[];
}
