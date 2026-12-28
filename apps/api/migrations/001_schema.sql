-- Kromo schema. Runs unchanged on MySQL 8+ and MariaDB 10.4+.
-- Every DATETIME is UTC. The clinic's own calendar day is stored separately as a DATE.
-- Money is stored in whole taka as INT, so there is no rounding to reconcile.

CREATE TABLE branches (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code CHAR(3) NOT NULL UNIQUE,
  name VARCHAR(60) NOT NULL,
  address VARCHAR(160) NOT NULL,
  phone VARCHAR(20) NOT NULL
);

CREATE TABLE users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  role ENUM('patient','receptionist','technician','pathologist','doctor','manager') NOT NULL,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(20) NULL UNIQUE,          -- patients sign in with this
  email VARCHAR(160) NULL UNIQUE,         -- staff sign in with this
  password_hash VARCHAR(100) NULL,
  branch_id INT NULL,                     -- NULL for patients and for managers, who see every branch
  active BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (branch_id) REFERENCES branches(id)
);

CREATE TABLE sessions (
  token_hash CHAR(64) PRIMARY KEY,        -- the raw token only ever lives in the cookie
  user_id INT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (user_id), INDEX (expires_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE otp_codes (
  phone VARCHAR(20) PRIMARY KEY,
  code_hash CHAR(64) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  sent_at DATETIME NOT NULL
);

-- One record per person for the whole business, not per branch.
CREATE TABLE patients (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(12) NULL UNIQUE,
  name VARCHAR(100) NOT NULL,
  name_key VARCHAR(100) NOT NULL,         -- lower-cased, single-spaced: stops accidental re-registration
  phone VARCHAR(20) NOT NULL,             -- a family may share one phone
  birth_year SMALLINT NULL,
  sex ENUM('female','male','other') NULL,
  registered_branch_id INT NULL,
  version INT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY one_record_per_person (phone, name_key),
  INDEX (name_key),
  FOREIGN KEY (registered_branch_id) REFERENCES branches(id)
);

CREATE TABLE doctors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL UNIQUE,
  specialty VARCHAR(60) NOT NULL,
  fee INT NOT NULL,
  slot_minutes INT NOT NULL DEFAULT 10,
  FOREIGN KEY (user_id) REFERENCES users(id),
  CHECK (fee >= 0), CHECK (slot_minutes BETWEEN 5 AND 60)
);

-- The weekly pattern. A job turns it into dated sittings two weeks ahead.
CREATE TABLE schedules (
  id INT AUTO_INCREMENT PRIMARY KEY,
  doctor_id INT NOT NULL,
  branch_id INT NOT NULL,
  room VARCHAR(10) NOT NULL,
  weekday TINYINT NOT NULL,               -- 0 is Sunday
  start_minute SMALLINT NOT NULL,         -- minutes after midnight, clinic time
  end_minute SMALLINT NOT NULL,
  UNIQUE (doctor_id, weekday, start_minute),
  FOREIGN KEY (doctor_id) REFERENCES doctors(id),
  FOREIGN KEY (branch_id) REFERENCES branches(id),
  CHECK (end_minute > start_minute)
);

CREATE TABLE sittings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  doctor_id INT NOT NULL,
  branch_id INT NOT NULL,
  room VARCHAR(10) NOT NULL,
  clinic_date DATE NOT NULL,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  leaves_at DATETIME NULL,                -- set when the doctor has to leave early
  status ENUM('scheduled','cancelled') NOT NULL DEFAULT 'scheduled',
  change_reason VARCHAR(200) NULL,
  started_at DATETIME NULL,
  UNIQUE KEY one_sitting (doctor_id, starts_at),
  INDEX (branch_id, clinic_date), INDEX (ends_at),
  FOREIGN KEY (doctor_id) REFERENCES doctors(id),
  FOREIGN KEY (branch_id) REFERENCES branches(id),
  CHECK (ends_at > starts_at)
);

CREATE TABLE appointments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  sitting_id INT NOT NULL,
  patient_id INT NULL,                    -- NULL only while held
  serial INT NOT NULL,
  slot_at DATETIME NOT NULL,
  status ENUM('held','booked','waiting','stepped_out','with_doctor','done','no_show','cancelled') NOT NULL,
  source ENUM('online','desk') NOT NULL DEFAULT 'online',
  hold_hash CHAR(64) NULL,
  hold_expires_at DATETIME NULL,
  arrived_at DATETIME NULL,
  called_at DATETIME NULL,
  finished_at DATETIME NULL,
  version INT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- 1 while the row occupies its slot, NULL once cancelled. NULLs never collide in a unique key,
  -- so the database itself refuses a second live appointment for the same serial.
  live TINYINT GENERATED ALWAYS AS (IF(status = 'cancelled', NULL, 1)) STORED,
  UNIQUE KEY one_patient_per_slot (sitting_id, serial, live),
  UNIQUE KEY one_slot_per_patient (sitting_id, patient_id, live),
  INDEX (patient_id, slot_at), INDEX (status, hold_expires_at),
  FOREIGN KEY (sitting_id) REFERENCES sittings(id),
  FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE visits (
  appointment_id INT PRIMARY KEY,
  patient_id INT NOT NULL,
  doctor_id INT NOT NULL,
  notes VARCHAR(2000) NOT NULL DEFAULT '',
  prescription VARCHAR(2000) NOT NULL DEFAULT '',
  follow_up_on DATE NULL,
  version INT NOT NULL DEFAULT 1,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (patient_id),
  FOREIGN KEY (appointment_id) REFERENCES appointments(id),
  FOREIGN KEY (patient_id) REFERENCES patients(id),
  FOREIGN KEY (doctor_id) REFERENCES doctors(id)
);

CREATE TABLE tests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL UNIQUE,
  tube ENUM('EDTA','SST','Fluoride','Citrate','Heparin') NOT NULL,
  price INT NOT NULL,
  promise_minutes INT NOT NULL,
  CHECK (price >= 0)
);

CREATE TABLE analytes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  test_id INT NOT NULL,
  name VARCHAR(60) NOT NULL,
  unit VARCHAR(20) NOT NULL,
  low DECIMAL(10,2) NOT NULL,
  high DECIMAL(10,2) NOT NULL,
  scale_max DECIMAL(10,2) NOT NULL,
  position TINYINT NOT NULL,
  FOREIGN KEY (test_id) REFERENCES tests(id)
);

CREATE TABLE invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  branch_id INT NOT NULL,
  appointment_id INT NULL UNIQUE,
  total INT NOT NULL,
  discount INT NOT NULL DEFAULT 0,
  paid INT NOT NULL DEFAULT 0,            -- running totals, only changed with the row locked
  refunded INT NOT NULL DEFAULT 0,
  void BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (patient_id), INDEX (branch_id, created_at),
  FOREIGN KEY (patient_id) REFERENCES patients(id),
  FOREIGN KEY (branch_id) REFERENCES branches(id),
  FOREIGN KEY (appointment_id) REFERENCES appointments(id),
  CONSTRAINT money_adds_up CHECK (discount >= 0 AND discount <= total AND paid >= 0 AND refunded >= 0
    AND refunded <= paid AND paid - refunded <= total)
);

CREATE TABLE samples (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  branch_id INT NOT NULL,
  test_id INT NOT NULL,
  invoice_id INT NOT NULL,
  ordered_by INT NOT NULL,
  status ENUM('ordered','collected','testing','review','released','rejected') NOT NULL DEFAULT 'ordered',
  collected_at DATETIME NULL,
  promised_at DATETIME NULL,
  tested_by INT NULL,
  released_by INT NULL,
  released_at DATETIME NULL,
  revision INT NOT NULL DEFAULT 0,
  reject_reason VARCHAR(200) NULL,
  version INT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (branch_id, status), INDEX (patient_id, status),
  FOREIGN KEY (patient_id) REFERENCES patients(id),
  FOREIGN KEY (branch_id) REFERENCES branches(id),
  FOREIGN KEY (test_id) REFERENCES tests(id),
  FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  FOREIGN KEY (ordered_by) REFERENCES users(id),
  FOREIGN KEY (tested_by) REFERENCES users(id),
  FOREIGN KEY (released_by) REFERENCES users(id)
);

-- Results are never overwritten. A correction adds a new revision beside the old one.
CREATE TABLE results (
  sample_id INT NOT NULL,
  revision INT NOT NULL,
  analyte_id INT NOT NULL,
  value DECIMAL(10,2) NOT NULL,
  entered_by INT NOT NULL,
  entered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (sample_id, revision, analyte_id),
  FOREIGN KEY (sample_id) REFERENCES samples(id),
  FOREIGN KEY (analyte_id) REFERENCES analytes(id),
  FOREIGN KEY (entered_by) REFERENCES users(id)
);

CREATE TABLE report_shares (
  token_hash CHAR(64) PRIMARY KEY,
  sample_id INT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_by INT NOT NULL,
  FOREIGN KEY (sample_id) REFERENCES samples(id),
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE invoice_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  description VARCHAR(120) NOT NULL,
  amount INT NOT NULL,
  FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  CHECK (amount >= 0)
);

-- Append-only ledger. A refund is a new row, never an edited payment.
CREATE TABLE payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  kind ENUM('payment','refund') NOT NULL,
  amount INT NOT NULL,
  method ENUM('cash','card','mobile') NOT NULL,
  request_key VARCHAR(64) NOT NULL UNIQUE, -- the same request sent twice is recorded once
  taken_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (created_at),
  FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  FOREIGN KEY (taken_by) REFERENCES users(id),
  CHECK (amount > 0)
);

-- Discounts and refunds wait here until a manager decides.
CREATE TABLE approvals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  kind ENUM('discount','refund') NOT NULL,
  amount INT NOT NULL,
  reason VARCHAR(200) NOT NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  requested_by INT NOT NULL,
  decided_by INT NULL,
  decided_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (status),
  FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  FOREIGN KEY (requested_by) REFERENCES users(id),
  FOREIGN KEY (decided_by) REFERENCES users(id),
  CHECK (amount > 0)
);

-- Outbox: a text is written in the same transaction as the change it announces,
-- then delivered (and retried) by a worker.
CREATE TABLE messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  phone VARCHAR(20) NOT NULL,
  body VARCHAR(400) NOT NULL,
  dedupe_key VARCHAR(120) NULL UNIQUE,
  status ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  next_try_at DATETIME NOT NULL,
  sent_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (status, next_try_at)
);

CREATE TABLE audit_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor_id INT NULL,
  actor_name VARCHAR(100) NOT NULL,
  actor_role VARCHAR(20) NOT NULL,
  branch_id INT NULL,
  action VARCHAR(60) NOT NULL,
  entity VARCHAR(30) NOT NULL,
  entity_id INT NULL,
  before_json TEXT NULL,
  after_json TEXT NULL,
  reason VARCHAR(200) NULL,
  INDEX (entity, entity_id), INDEX (at)
);
