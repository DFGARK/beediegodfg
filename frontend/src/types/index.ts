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
export type ExcuseStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface Reader {
  id: string;
  name: string;
  location?: string;
  ipAddress?: string;
  isOnline: boolean;
  lastSeen?: string;
  isActive: boolean;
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
