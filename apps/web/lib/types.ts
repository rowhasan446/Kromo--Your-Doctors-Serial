export type Role = 'patient' | 'receptionist' | 'technician' | 'pathologist' | 'doctor' | 'manager';
export interface Me { user: { id: number; role: Role; name: string; phone: string | null; branchId: number | null; branch: string | null } | null; people?: { id: number; code: string; name: string }[] }
export type Status = 'booked' | 'waiting' | 'stepped_out' | 'with_doctor' | 'done' | 'no_show';
export interface Slot { serial: number; at: string }
export interface DoctorDay { id: number; name: string; specialty: string; fee: number; next: { at: string; branch: string; room: string } | null; sittings: { id: number; branchId: number; branch: string; room: string; startsAt: string; endsAt: string; cancelled: boolean; open: Slot[] }[] }
export interface Hold { id: number; token: string; serial: number; at: string; expiresAt: string; doctor: string; branch: string; room: string; fee: number }
export interface MyAppointment { id: number; serial: number; slotAt: string; status: Status; patient: string; doctor: string; specialty: string; branch: string; room: string; needsNewTime: number }
export interface Place { id: number; sittingId: number; serial: number; status: Status; slotAt: string; patient: string; doctor: string; specialty: string; branch: string; room: string; startsAt: string; started: boolean; due: number; needsNewTime: boolean; line: number[]; serving: number | null; ahead: number; expectedAt: string }
export interface ReportRow { id: number; test: string; status: string; releasedAt: string | null; promisedAt: string | null; patient: string }
export interface Value { name: string; unit: string; low: number; high: number; scaleMax: number; value: number; previous: number | null }
export interface Report { id: number; code: string; test: string; releasedAt: string; collectedAt: string; revision: number; patient: string; patientCode: string; branch: string; releasedBy: string; previousAt: string | null; correction: string | null; values: Value[] }
export interface Bill { id: number; total: number; discount: number; paid: number; refunded: number; due: number }
export interface BoardAppointment { id: number; serial: number; at: string; status: Status; needsNewTime: boolean; patient: { id: number; name: string; code: string; phone: string }; invoice: Bill | null }
export interface BoardSitting { id: number; doctor: string; specialty: string; room: string; startsAt: string; endsAt: string; leavesAt: string | null; cancelled: boolean; reason: string | null; slotMinutes: number; appointments: BoardAppointment[] }
export interface Board { now: string; sittings: BoardSitting[] }
export interface Person { id: number; code: string; name: string; phone: string; birthYear: number | null; sex: 'female' | 'male' | 'other' | null; version: number }
export interface Sample { id: number; code: string; status: 'ordered' | 'collected' | 'testing' | 'review' | 'released'; version: number; promisedAt: string | null; releasedAt: string | null; test: string; tube: 'EDTA' | 'SST' | 'Fluoride' | 'Citrate' | 'Heparin'; patient: string; patientCode: string; testedBy: string | null; testedById: number | null; due: number; note: string | null; late: boolean }
export interface TestType { id: number; name: string; tube: string; price: number; promiseMinutes: number }
