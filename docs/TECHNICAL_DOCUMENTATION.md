# PugArch Connect Portal — Technical Documentation

**Version:** v5.0  
**Platform:** connect.pugarch.in / sahaj.pugarch.in  
**Date:** December 2026  
**Repository:** `connect.pugarch` (monorepo: backend + frontend)  
**Status:** Production

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Architecture](#2-system-architecture)
3. [Technology Stack](#3-technology-stack)
4. [Multi-Tenancy Architecture](#4-multi-tenancy-architecture)
5. [Data Models & Database Schema](#5-data-models--database-schema)
6. [Features & Modules](#6-features--modules)
7. [Business Logic & Workflows (Flowcharts)](#7-business-logic--workflows-flowcharts)
8. [Data Storage & Data Flow](#8-data-storage--data-flow)
9. [API Reference](#9-api-reference)
10. [Security & Compliance](#10-security--compliance)
11. [Integrations](#11-integrations)
12. [Deployment & Infrastructure](#12-deployment--infrastructure)
13. [Configuration Reference](#13-configuration-reference)
14. [Glossary](#14-glossary)

---

## 1. Executive Summary

### 1.1 Product Overview

The **PugArch Connect Portal** is a multi-tenant, WhatsApp-first citizen engagement and grievance-redressal platform built for property/construction management and government-adjacent service delivery. It enables companies (tenants) to manage citizens, grievances, appointments, leads, and communications through a unified admin portal and an AI-powered WhatsApp chatbot.

Each company is an isolated tenant with its own branding, modules, departments, users, roles, WhatsApp configuration, and data. The platform serves three primary actor types:

| Actor | Role | Primary Interface |
|-------|------|-------------------|
| Citizen | End user / complainant | WhatsApp chatbot only |
| Officer / Staff | Department user | Admin web portal (Next.js) |
| Super Admin | Platform operator | Superadmin web portal |

### 1.2 Key Capabilities

- **Multi-tenant SaaS architecture** — complete data isolation per company
- **Grievance Management** — end-to-end lifecycle with SLA tracking, escalation, defaulter reports
- **Appointment Management** — citizen appointment booking with status workflow
- **WhatsApp Chatbot & Dynamic Flow Engine** — configurable, multi-language conversational flows (React Flow canvas persisted to DB)
- **Lead Capture** — WhatsApp/web/manual lead tracking for sales pipelines
- **Notifications** — WhatsApp, Email (SMTP), and In-App notifications with per-role/per-action preferences
- **Voice Hub** — AI voice call & IVR integration for outbound citizen calls
- **Role-Based Access Control (RBAC)** — hierarchical roles (Super Admin → Company Admin → Dept Admin → Sub-Dept Admin → Operator) with granular permissions
- **Template & Flow Builder** — Meta WhatsApp template provisioning and sync, dynamic flow designer
- **Analytics & Reporting** — dashboard metrics, defaulter/officer reports, CSV export
- **Audit Logging** — full action trail (CREATE, READ, UPDATE, DELETE, LOGIN, etc.)
- **Import/Export** — bulk data operations (XLSX/CSV)

### 1.3 Supported Languages

English (`en`), Hindi (`hi`), Odia (`or`), Marathi (`mr`) — localized company names, department names, chatbot messages, and grievance confirmations.

---

## 2. System Architecture

### 2.1 High-Level Architecture

```mermaid
flowchart TD
    subgraph Citizen_Channel ["Citizen Channel - WhatsApp Chatbot Only"]
        WA["WhatsApp Mobile Citizen Chatbot"]
    end

    subgraph Frontend ["Admin Portal - Staff Only Next.js Port 3000 8080"]
        CP["Admin Portal Super Admin Company Admin Officer"]
    end

    subgraph API_Gateway ["Backend API Node.js Express TypeScript Port 5001"]
        GW["Express Router Middleware"]
        AUTH["Auth Middleware JWT"]
        RBAC["RBAC Middleware Staff Access"]
        RL["Rate Limiting"]
    end

    subgraph Services ["Business Services"]
        GM["Grievance Service"]
        AM["Appointment Service"]
        WM["WhatsApp Service Citizen Inbound"]
        FM["Flow Engine Service Chatbot"]
        NM["Notification Service"]
        VM["Voice Hub Service Outbound AI Calls"]
        EM["Email Service"]
    end

    subgraph Data_Layer ["Data Layer"]
        Mongo["MongoDB 7 Primary DB"]
        Redis["Redis 7 Cache Sessions TTL"]
        GCS["Google Cloud Storage Media Documents"]
    end

    subgraph External ["External Services"]
        Meta["Meta WhatsApp Business API"]
        SMTP["SMTP Mail Server"]
        VoiceSvc["Voice Hub Provider"]
    end

    WA -->|WhatsApp Webhook| API_Gateway
    CP -->|REST API JWT Auth| API_Gateway

    API_Gateway --> AUTH --> RBAC --> RL --> GW
    GW --> GM
    GW --> AM
    GW --> WM
    GW --> FM
    GW --> NM
    GW --> VM
    GW --> EM

    WM <--> Meta
    NM <--> SMTP
    VM <--> VoiceSvc
    EM <--> SMTP

    GM --> Mongo
    AM --> Mongo
    WM --> Mongo
    FM --> Mongo
    NM --> Mongo
    VM --> Mongo
    EM --> Mongo

    GM -->|Sessions Rate limits| Redis
    WM -->|Sessions Rate limits| Redis
    NM -->|Cache| Redis

    WM -->|Media upload download| GCS
    GM -->|Media GCS URLs| GCS
```

### 2.2 Deployment Topology

```mermaid
flowchart LR
    subgraph Docker_Compose ["Local Docker Compose"]
        Portal["portal Node.js Backend Frontend"]
        Mongo["mongo 7.0 MongoDB"]
        Redis["redis 7-alpine Redis"]
    end

    subgraph GCP ["Google Cloud Production"]
        CloudRun["GCP Cloud Run Container"]
        SecretMgr["Secret Manager JWT API keys"]
        GCS["GCS Bucket Media"]
        CloudSQL["Cloud SQL MongoDB Atlas Managed DB"]
        Memorystore["Memorystore Redis"]
    end

    User["End Users Citizens Staff"] -->|HTTPS| LB["Load Balancer Nginx"]
    LB --> Portal
    LB --> CloudRun

    Portal --> Mongo
    Portal --> Redis
    CloudRun --> CloudSQL
    CloudRun --> Memorystore
    CloudRun --> GCS

    CI["GitHub Actions Cloud Build"] -->|cloudbuild yaml| CloudRun
```

### 2.3 Request Routing Flow

```
Client Request
     │
     ▼
┌─────────────────┐
│  Nginx / LB     │  (SSL termination, reverse proxy to :8080)
└─────────────────┘
     │
     ▼
┌─────────────────┐
│  Express App    │  server.ts
│  - helmet       │  (CSP disabled for webhooks)
│  - cors         │  (pugarch.in + vercel subdomains)
│  - morgan       │  (request logging)
│  - rate-limit   │  (2000 req / 15 min API; 50 auth)
└─────────────────┘
     │
     ├─ /webhook* ────────────────► WhatsApp / Voice Hub webhooks (no auth)
     ├─ /health ───────────────────► Health check (DB + Redis status)
     └─ /api/* ─────────────────────► ensureDb middleware ─────────►
                                          authenticate (JWT)
                                          rbac (permissions)
                                          route handler
                                          ├─ controller / service
                                          ├─ Mongoose model ────► MongoDB
                                          ├─ ioredis ───────────► Redis
                                          └─ GCS / SMTP / Meta API
     │
     ▼
┌─────────────────┐
│  Global error   │  errorHandler + notFoundHandler
│  handler        │  (standardized {success, message, error})
└─────────────────┘
```

---

## 3. Technology Stack

### 3.1 Backend

| Layer | Technology | Version | Purpose |
|-------|-----------|---------|---------|
| Runtime | Node.js | 20.x | Server runtime |
| Language | TypeScript | 5.3.3 | Type-safe source |
| Framework | Express | 4.22.1 | HTTP server & routing |
| ODM | Mongoose | 8.21.0 | MongoDB object modeling |
| Validation | Zod / Joi | 3.22.4 / 17.11.0 | Request & schema validation |
| Auth | jsonwebtoken + bcryptjs | 9.0.3 / 2.4.3 | JWT access/refresh tokens, password hashing |
| Cache / Queue | ioredis + bull | 5.3.2 / 4.12.0 | Redis client, job queues |
| Storage | @google-cloud/storage | 7.19.0 | GCS media uploads/signed URLs |
| HTTP Client | axios | 1.6.2 | External API calls (Meta, Voice Hub) |
| Email | nodemailer | 6.10.1 | SMTP email delivery |
| Logging | winston | 3.11.0 | Structured logging |
| File parsing | xlsx | 0.18.5 | Import/Export spreadsheets |
| Date handling | date-fns + moment-timezone | 3.x / 0.6.x | IST-aware date handling |
| Testing | jest | - | Unit/integration tests |

### 3.2 Frontend

| Layer | Technology | Version | Purpose |
|-------|-----------|---------|---------|
| Framework | Next.js | 14.x (App Router) | React framework, SSR/SSG |
| Language | TypeScript | 5.x | Type-safe UI |
| Styling | Tailwind CSS | 3.x | Utility-first CSS |
| UI Components | shadcn/ui + Radix UI | - | Accessible component primitives |
| Icons | Lucide React | - | Iconography |
| State | React Context + hooks | - | Client state management |
| Data Fetching | fetch / axios | - | API communication |
| Deployment | Vercel + Docker | - | Hosting & containerization |

### 3.3 Data & Infrastructure

| Component | Technology | Purpose |
|-----------|-----------|---------|
| Primary Database | MongoDB 7.0 | Document store (all business entities) |
| Cache / Sessions | Redis 7 | Session store, rate-limit counters, TTL expiry |
| Object Storage | Google Cloud Storage | Citizen media (images, documents, video) |
| Messaging | Meta WhatsApp Business API | Citizen WhatsApp communication |
| Email | SMTP (configurable) | Transactional email |
| Voice | Voice Hub (external) | AI outbound calls / IVR |
| Container | Docker | Portable deployment |
| Orchestration | Docker Compose / GCP Cloud Run | Local & production orchestration |
| CI/CD | cloudbuild.yaml + GitHub Actions | Build & deploy pipeline |

---

## 4. Multi-Tenancy Architecture

The platform is built for **strict multi-tenancy**. Every company is a logical tenant with complete data isolation.

### 4.1 Tenant Isolation Model

```
Company (Tenant) ────┬── Users (companyId)
                     ├─ Departments (companyId)
                     ├─ Roles (companyId)
                     ├─ Grievances (companyId)
                     ├─ Appointments (companyId)
                     ├─ Leads (companyId)
                     ├─ CitizenProfiles (companyId)
                     ├─ WhatsAppConfig (companyId — unique)
                     ├─ WhatsAppTemplates (companyId)
                     ├─ Notifications (companyId)
                     └─ AuditLogs (companyId)
```

### 4.2 Isolation Enforcement

1. **Company-scoped queries** — Every find/query on tenant-owned collections includes `companyId` (except Super Admin with explicit `companyId` param).
2. **Unique per-company identifiers** — `userId` (USER000001), `grievanceId` (GRV000001), `appointmentId` (APT000001), `departmentId` (DEPT000001) are generated per-company via atomic counters (`Counter` collection / `idGenerator` utility), preventing ID collisions across tenants.
3. **Compound unique indexes** — `email`/`phone` are unique within a company (partial filter expression), allowing the same contact in different companies.
4. **Middleware enforcement** — `databaseSafetyContextMiddleware`, `authenticate`, `requirePermission`, and `requireDatabaseConnection` wrap all `/api` routes.
5. **RBAC scoping** — `resolveUserHierarchyLevel()` and `getDepartmentHierarchyIds()` restrict Department/Sub-Dept Admins to their subtree.

### 4.3 Access Levels

| Level | Role | Scope |
|-------|------|-------|
| 0 | Super Admin | Platform-wide (all companies) |
| 1 | Company Admin | Entire company |
| 2 | Department Admin | Department + sub-departments |
| 3 | Sub-Department Admin | Own sub-department |
| 4 | Operator | Own assigned items only |

---

## 5. Data Models & Database Schema

The platform uses **MongoDB** with Mongoose ODM. There are **22+ collections**. Below is the entity-relationship overview followed by field-level documentation for each model.

### 5.1 Entity Relationship Diagram

```mermaid
erDiagram
    COMPANY ||--o{ USER : "owns"
    COMPANY ||--o{ DEPARTMENT : "contains"
    COMPANY ||--o{ GRIEVANCE : "owns"
    COMPANY ||--o{ APPOINTMENT : "owns"
    COMPANY ||--o{ LEAD : "owns"
    COMPANY ||--o{ CITIZEN_PROFILE : "owns"
    COMPANY ||--o{ WHATSAPP_CONFIG : "configures"
    COMPANY ||--o{ WHATSAPP_TEMPLATE : "owns"
    COMPANY ||--o{ NOTIFICATION : "owns"
    COMPANY ||--o{ AUDIT_LOG : "logs"
    COMPANY ||--o{ CHATBOT_FLOW : "owns"
    COMPANY ||--o{ ROLE : "defines"

    USER ||--o{ GRIEVANCE : "assigned_to"
    USER ||--o{ APPOINTMENT : "assigned_to"
    USER ||--o{ LEAD : "assigned_to"
    USER }|--|| COMPANY : "belongs_to"
    USER }|--|| ROLE : "has_custom_role"
    USER ||--o{ DEPARTMENT : "member_of"

    DEPARTMENT ||--o{ DEPARTMENT : "parent_child (hierarchical)"
    DEPARTMENT ||--o{ GRIEVANCE : "handles"
    DEPARTMENT ||--o{ APPOINTMENT : "handles"

    GRIEVANCE }|--|| CITIZEN_PROFILE : "updates"
    GRIEVANCE ||--o{ MEDIA : "contains"
    GRIEVANCE ||--o{ STATUS_HISTORY : "tracks"
    GRIEVANCE ||--o{ TIMELINE : "records"
    GRIEVANCE ||--o{ REMINDER_HISTORY : "logs"

    APPOINTMENT ||--o{ STATUS_HISTORY : "tracks"
    APPOINTMENT ||--o{ TIMELINE : "records"

    WHATSAPP_SESSION }|--|| COMPANY : "belongs_to"
    WHATSAPP_SESSION ||--o{ CHATBOT_FLOW : "stores_flow_state"
```

### 5.2 Collection Reference

| # | Collection | Description |
|---|-----------|-------------|
| 1 | `users` | Platform & company staff users |
| 2 | `companies` | Tenant companies (branding, modules, settings) |
| 3 | `roles` | Custom RBAC roles per company |
| 4 | `departments` | Hierarchical departments |
| 5 | `modules` | Configurable feature modules |
| 6 | `grievances` | Citizen grievances/tickets |
| 7 | `appointments` | Citizen appointments |
| 8 | `leads` | Sales/business leads |
| 9 | `citizenProfiles` | Citizen consent & profile data |
| 10 | `whatsappSessions` | WhatsApp conversation state (TTL) |
| 11 | `chatbotFlows` | Dynamic WhatsApp flow definitions |
| 12 | `whatsappTemplates` | Meta WhatsApp message templates |
| 13 | `companyWhatsAppConfigs` | Per-company WhatsApp Business API config |
| 14 | `companyEmailConfigs` | Per-company SMTP config |
| 15 | `companyVoiceConfigs` | Per-company voice config |
| 16 | `notifications` | In-app notifications |
| 17 | `auditLogs` | Immutable action audit trail |
| 18 | `appointmentAvailability` | Appointment slot availability |
| 19 | `counter` | Atomic ID counters per company |
| 20 | `processedWhatsAppMessage` | Deduplication of inbound WhatsApp messages |
| 21 | `platformIntegrationConfig` | Third-party integrations |
| 22 | `companyEmailTemplate` | Email templates per company |
| 23 | `companyTemplateMapping` | Event → template mapping |

> Note: `whatsapp_templates/` folder also contains Meta Flow JSON definitions (`pugarch_grievance_v1_flow.json`, `fsm_saafai_reports_v2_flow.json`).

---

### 5.3 Model Field Documentation

#### 5.3.1 `users` — Platform Users

Stores staff/citizen-users who log into the admin portal. Passwords are hashed with bcrypt (salt 10).

| Field | Type | Required | Index | Description |
|-------|------|----------|-------|-------------|
| `userId` | String | No | Yes | Auto-generated `USER000001` per company |
| `firstName` | String | Yes | — | |
| `lastName` | String | Yes | — | |
| `email` | String | No | Yes (sparse) | Unique within company (lowercased) |
| `password` | String | No | Yes (select:false) | bcrypt hash, excluded from queries |
| `phone` | String | Yes | Yes | Normalized E.164-ish, unique within company |
| `designations` | [String] | — | — | Multiple designations (virtual `designation` = [0]) |
| `departmentIds` | [ObjectId → Department] | — | Yes | Multiple departments |
| `companyId` | ObjectId → Company | — | Yes | Tenant isolation |
| `isActive` | Boolean | — | Yes | Soft deactivation |
| `isSuperAdmin` | Boolean | — | Yes | Platform-wide super admin flag |
| `role` | String | — | Yes | Dynamic role string |
| `level` | Number | — | Yes | Authorization level (0–4) |
| `customRoleId` | ObjectId → Role | — | Yes | Company-defined role |
| `createdBy` | ObjectId → User | — | Yes | Hierarchical creation tracking |
| `notificationSettings` | Object | — | — | Per-action email/whatsapp overrides |
| `responsibleAreas` | [String] | — | Yes | Forest FSM areas (e.g. COMP_12) |
| `lastLogin` | Date | — | — | Last successful login |
| `resetPasswordOtp*` | — | — | select:false | OTP hash, expiry, channel, attempts |

**Compound indexes:** `(companyId, customRoleId)`, `(departmentIds, customRoleId)`, `(companyId, isActive)`, `(companyId, createdAt)`, `(phone, companyId)` unique, `(email, companyId)`, `(userId, companyId)` unique.

#### 5.3.2 `companies` — Tenant Companies

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `companyId` | String | No | Auto `CMP000001`, unique |
| `name` | String | Yes | Display name |
| `nameHi` / `nameOr` / `nameMr` | String | — | Localized names |
| `companyType` | String | Yes | `GOVERNMENT` \| `CUSTOM_ENTERPRISE` |
| `enabledModules` | [String] | — | Active module keys |
| `selectedLanguages` | [String] | — | `en`, `hi`, `or`, `mr` (en always first) |
| `theme` | Object | — | `primaryColor`, `secondaryColor`, `logoUrl` |
| `branding` | Object | — | brandTitle, brandSubtitle, adminTitle, localized names |
| `notificationSettings.roles` | Map | — | Per-role email/whatsapp prefs |
| `slaSettings.defaultSlaHours` | Number | — | Default 120 (5 days) |
| `settings` | Object | — | allowAdminOverrideFrozenGrievances, allowOverdueReminder, etc. |
| `isActive` / `isSuspended` | Boolean | — | Tenant enable/disable |
| `permissionsVersion` | Number | — | Version cache-buster for permissions |

#### 5.3.3 `roles` — RBAC Roles

Company-scoped custom roles with granular module/action permissions. Only `SUPER_ADMIN` is static/system.

| Field | Type | Description |
|-------|------|-------------|
| `roleId` | String | Auto `ROLE0001` per company |
| `key` | String | Legacy system key (e.g. `COMPANY_ADMIN`) |
| `companyId` | ObjectId → Company | Tenant (optional for global roles) |
| `level` | Number | Authorization level (default 5) |
| `scope` | String | `company` \| `department` \| `subdepartment` \| `assigned` |
| `name` | String | Role name (unique per company) |
| `permissions` | [{module, actions[]}] | Granular permissions (e.g. grievances: [view, create, assign]) |
| `isSystem` | Boolean | Cannot be deleted if true |

#### 5.3.4 `departments` — Hierarchical Departments

Supports parent/child hierarchy (main department → sub-departments/offices).

| Field | Type | Description |
|-------|------|-------------|
| `departmentId` | String | Auto `DEPT000001`, unique |
| `companyId` | ObjectId → Company | Tenant |
| `parentDepartmentId` | ObjectId → Department | Parent for hierarchy |
| `name` / `nameHi` / `nameOr` / `nameMr` | String | Localized names |
| `description*` | String | Localized descriptions |
| `contactUserId` | ObjectId → User | Department head/contact |
| `contactPerson` / `contactEmail` / `contactPhone` | String | Contact details |
| `isActive` | Boolean | |
| `displayOrder` | Number | Sort order in lists (lower = higher priority) |

#### 5.3.5 `grievances` — Citizen Grievances (Core Entity)

The central business entity. Every citizen complaint/ticket.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `grievanceId` | String | No | Auto `GRV000001` per company |
| `companyId` | ObjectId → Company | Yes | Tenant |
| `departmentId` | ObjectId → Department | — | Assigned department |
| `subDepartmentId` | ObjectId → Department | — | Sub-department/office |
| `additionalDepartmentIds` | [ObjectId] | — | Extra departments |
| `additionalAssigneeIds` | [ObjectId → User] | — | Extra assignees |
| `citizenName` | String | Yes | |
| `citizenPhone` | String | Yes | Indexed |
| `phone_number` | String | — | Legacy fallback |
| `citizenWhatsApp` | String | — | WhatsApp number |
| `description` | String | Yes | Complaint text (sanitized) |
| `message` | String | — | Legacy fallback |
| `category` | String | — | Department name used as category |
| `status` | String | Yes | PENDING \| ASSIGNED \| IN_PROGRESS \| REVERTED \| RESOLVED \| REJECTED |
| `admin_consent` | Boolean | — | Admin consent flag |
| `isFlagged` | Boolean | — | Flagged for review |
| `statusHistory` | [{status, changedBy, changedAt, remarks}] | — | Full status audit trail |
| `assignedTo` | ObjectId → User | — | Primary assignee |
| `assignedAt` | Date | — | Assignment timestamp |
| `location` | {type:'Point', coordinates:[lon,lat], address} | — | GeoJSON 2dsphere index |
| `media` | [{url, type, mimeType, originalName, uploadedByRole, uploadedAt, uploadedBy, isGCS}] | — | Attachments (image/document/video) |
| `resolution` | String | — | Resolution text |
| `resolvedAt` / `closedAt` | Date | — | Timestamps |
| `slaDueDate` / `slaHours` | Date / Number | — | SLA deadline & hours |
| `slaBreached` | Boolean | — | SLA breach flag |
| `reminderCount` / `lastReminderAt` | Number / Date | — | Escalation reminders |
| `reminderHistory` | [{reminderNumber, sentAt, sentBy, triggerType, remarks, channel}] | — | Reminder log |
| `reopenedCount` | Number | — | Reopen count |
| `isDefaulterIgnored` | Boolean | — | Defaulter flag |
| `language` | String | — | `en` \| `hi` \| `mr` \| `or` |
| `timeline` | [{action, details, performedBy, timestamp}] | — | Action timeline |

**Indexes:** `(companyId, status)`, `(companyId, createdAt)`, `(departmentId, status)`, `(assignedTo, status)`, `(companyId, reminderCount, status)`, `(companyId, grievanceId)` unique sparse, `citizenPhone`.

**Lifecycle:** `PENDING → ASSIGNED → IN_PROGRESS → RESOLVED/REJECTED`, with `REVERTED` possible at any active stage back to company admin.

#### 5.3.6 `appointments` — Citizen Appointments

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `appointmentId` | String | No | Auto `APT000001` per company |
| `companyId` / `departmentId` / `subDepartmentId` | ObjectId | Yes / — / — | Tenant + dept |
| `citizenName` / `citizenPhone` / `citizenWhatsApp` / `citizenEmail` | String | Yes / Yes / — / — | Citizen details |
| `purpose` | String | Yes | Reason for appointment |
| `appointmentDate` | Date | Yes | Indexed |
| `appointmentTime` | String | Yes | |
| `duration` | Number | — | Minutes (default 30) |
| `status` | String | Yes | REQUESTED \| SCHEDULED \| CONFIRMED \| COMPLETED \| CANCELLED |
| `statusHistory`, `timeline` | arrays | — | Audit trail |
| `assignedTo` | ObjectId → User | — | Assigned officer |
| `location` / `notes` / `cancellationReason` | String | — | |
| `cancelledAt` / `completedAt` | Date | — | |

**Indexes:** `(companyId, status)`, `(companyId, createdAt)`, `(departmentId, appointmentDate)`, `(assignedTo, appointmentDate)`, `(companyId, appointmentId)` unique sparse.

#### 5.3.7 `citizenProfiles` — Citizen Consent & Profile

Tracks WhatsApp consent and subscription status for citizens (GDPR/Meta consent compliance).

| Field | Type | Description |
|-------|------|-------------|
| `companyId` / `phone_number` | ObjectId / String | Unique per company+phone |
| `name` | String | Citizen name |
| `citizen_consent` / `consentGiven` | Boolean | Citizen opted in |
| `citizen_consent_timestamp` | Date | When consent given |
| `consent_source` | String | `whatsapp_button` \| `whatsapp_text` |
| `notification_consent` | Boolean | Notification opt-in |
| `admin_consent` | Boolean | Admin consent |
| `opt_out` / `isSubscribed` | Boolean | Opt-out / subscription |
| `lastUserInteractionAt` | Date | Last activity |
| `lastGrievanceDate` | Date | Last grievance date |
| `isFlagged` | Boolean | |

#### 5.3.8 `whatsappSessions` — Conversation State

Stores per-citizen WhatsApp chatbot session state with TTL auto-expiry.

| Field | Type | Description |
|-------|------|-------------|
| `phoneNumber` / `companyId` | String / ObjectId | Indexed |
| `currentFlow` / `currentStep` | String | Active flow & step |
| `sessionData` | Mixed | Arbitrary flow state (`{}` default) |
| `language` | String | Session language (default `en`) |
| `lastMessageAt` | Date | Last activity |
| `isActive` | Boolean | |
| `hasConsent` | Boolean | null=pending, true=opted-in, false=opted-out |
| `unsubscribedAt` | Date | |
| `expiresAt` | Date | **TTL index** — auto-deletes when expired |

#### 5.3.9 `chatbotFlows` — Dynamic Flow Definitions

Persisted React Flow canvas + step definitions for the WhatsApp chatbot.

| Field | Type | Description |
|-------|------|-------------|
| `flowId` | String | Auto `FLOW000001` |
| `companyId` | ObjectId → Company | Tenant |
| `flowName` / `flowDescription` | String | |
| `flowType` | String | `grievance` \| `appointment` \| `tracking` \| `custom` |
| `isActive` / `version` | Boolean / Number | |
| `startStepId` | String | Entry step |
| `steps` | [IFlowStep] | Step definitions (message, buttons, list, input, media, condition, api_call, delay, assign_department, dynamic_response, end) |
| `triggers` | [IFlowTrigger] | keyword / button_click / menu_selection / webhook |
| `supportedLanguages` / `defaultLanguage` | [String] / String | |
| `translations` | Mixed | Per-language strings |
| `settings` | Object | sessionTimeout, typingIndicator, readReceipts, maxRetries, fallbackMessage |
| `usageCount` / `lastUsedAt` | Number / Date | Analytics |
| `nodes` / `edges` | Mixed | Persisted React Flow canvas state |

#### 5.3.10 `whatsappTemplates` — Meta Templates

| Field | Type | Description |
|-------|------|-------------|
| `metaTemplateId` / `businessAccountId` | String | Meta platform IDs |
| `name` / `language` / `category` | String | Template identity (`UTILITY` \| `AUTHENTICATION` \| `MARKETING`) |
| `status` | String | `APPROVED` \| `PENDING` \| `REJECTED` |
| `header` / `body` / `footer` | Object | Content, variables, sample values |
| `buttons` | [{type, text, value, otp_type, autofill_text}] | Interactive buttons |
| `isActive` / `lastSyncedAt` | Boolean / Date | |

#### 5.3.11 `companyWhatsAppConfigs` — WhatsApp Business API Config

Per-company WhatsApp credentials and chatbot settings.

| Field | Type | Description |
|-------|------|-------------|
| `phoneNumber` / `displayPhoneNumber` | String | Actual + formatted number |
| `phoneNumberId` / `businessAccountId` / `wabaId` | String | Meta IDs |
| `accessToken` / `verifyToken` / `appSecret` | String | API credentials |
| `webhookUrl` / `webhookSecret` | String | Webhook endpoints |
| `chatbotSettings` | Object | enabled, defaultLanguage, welcomeMessage, businessHours schedule |
| `activeFlows` | [{flowId, flowType, isActive, priority}] | Assigned flows |
| `rateLimits` | Object | per minute/hour/day message caps |
| `stats` | Object | sent/received/conversations counters |
| `templateMappings` | Map | eventKey → template name |
| `reportFlowConfig` / `grievanceFlowConfig` | Object | Meta Flow (single-screen) config with public/private keys |
| `isActive` / `isVerified` | Boolean | |

#### 5.3.12 Supporting Models (Brief)

- **`notifications`** — In-app notifications: `userId`, `companyId`, `eventType` (GRIEVANCE_RECEIVED, ASSIGNED, RESOLVED, REVERTED, REMINDER, REOPENED), `title`, `message`, `meta`, `isRead`.
- **`auditLogs`** — Immutable trail: `userId`, `action` (CREATE/READ/UPDATE/DELETE/LOGIN/LOGOUT/IMPORT/EXPORT/ASSIGN/STATUS_CHANGE/CONFIG_CHANGE/WHATSAPP_MSG/CONSENT_CHANGE), `resource`, `resourceId`, `companyId`, `departmentId`, `details`, `ipAddress`, `userAgent`, `timestamp`.
- **`leads`** — `leadId` (LEAD000001), `name`, `companyName`, `projectType`, `projectDescription`, `budgetRange`, `timeline`, `contactInfo`, `email`, `phone`, `status` (NEW/CONTACTED/QUALIFIED/CONVERTED/LOST), `source` (whatsapp/web/manual), `assignedTo`.
- **`appointmentAvailability`** — Slot availability for appointment booking.
- **`counter`** — Atomic counters for ID generation (`USER`, `GRV`, `APT`, `DEPT`, `CMP`, `FLOW`, `ROLE`, `LEAD`).
- **`processedWhatsAppMessage`** — Deduplication of inbound WhatsApp messages.
- **`modules`** — Feature module registry: `key`, `name`, `description`, `category` (CORE/COMMUNICATION/ADVANCED/UTILITY), `permissions` (default actions).

---

## 6. Features & Modules

The platform exposes **15 configurable modules** (defined in `config/constants.ts` `Module` enum and the `modules` collection):

| Module | Key | Category | Description |
|--------|-----|----------|-------------|
| Grievance | `GRIEVANCE` | CORE | Citizen grievance registration, tracking, SLA |
| Appointment | `APPOINTMENT` | CORE | Citizen appointment booking & status |
| Document Upload | `DOCUMENT_UPLOAD` | COMMUNICATION | Media/document attachments |
| Geo Location | `GEO_LOCATION` | COMMUNICATION | Grievance geo-tagging (2dsphere) |
| Auto Notification | `AUTO_NOTIFICATION` | COMMUNICATION | Automated WhatsApp/SMS reminders |
| Email Notification | `EMAIL_NOTIFICATION` | COMMUNICATION | SMTP email alerts |
| Voice Call | `VOICE_CALL` | ADVANCED | Voice Hub outbound calls |
| Report Download | `REPORT_DOWNLOAD` | ADVANCED | CSV/Excel export |
| Customer Support | `CUSTOMER_SUPPORT` | ADVANCED | WhatsApp-based support |
| Assignment WhatsApp | `ASSIGNMENT_WHATSAPP` | COMMUNICATION | WhatsApp on assignment |
| Status Update WhatsApp | `STATUS_UPDATE_WHATSAPP` | COMMUNICATION | WhatsApp on status change |
| Company Info | `COMPANY_INFO` | UTILITY | Company profile/branding |
| Status Tracking | `STATUS_TRACKING` | UTILITY | Citizen status tracking |
| Lead Capture | `LEAD_CAPTURE` | UTILITY | Sales lead tracking |
| Hierarchical Departments | `HIERARCHICAL_DEPARTMENTS` | ADVANCED | Dept/sub-dept tree |
| Analytics | `ANALYTICS` | ADVANCED | Dashboard metrics |

### 6.1 Grievance Management (Core)

**Citizen journey (WhatsApp flow):**
1. Citizen messages the company WhatsApp number.
2. Chatbot greets in selected language and presents department list.
3. Citizen selects department → describes issue → optionally uploads media/location.
4. Chatbot captures consent (WhatsApp button).
5. Grievance created with `GRVxxxxx` ID, status `PENDING`, SLA due date (default 120h).
6. Auto-assigned to department head or company admin.
7. Citizen receives WhatsApp confirmation + grievance ID.
8. Officer updates status → citizen notified via WhatsApp at each change.
9. On resolution, citizen receives closure message; can reopen.

**Admin journey:**
- List/filter grievances by status, date range, department, assignee, SLA (overdue/on-track).
- View detail with full media (GCS signed URLs), status history, timeline.
- Assign/reassign, revert to company admin, change status, add resolution.
- Defaulter report: officers with 2+ reminders on active grievances; show-cause notices.
- CSV export of defaulter reports.

### 6.2 Appointment Management

Citizens book appointments (date, time, purpose, department). Status flow: `REQUESTED → SCHEDULED → CONFIRMED → COMPLETED/CANCELLED`. Auto-assigned to department admin. Citizens notified on status change via WhatsApp.

### 6.3 WhatsApp Chatbot & Dynamic Flow Engine

- Configurable flow builder (React Flow canvas persisted as `nodes`/`edges`).
- Step types: start, message, buttons, list, input, media, condition, api_call, delay, assign_department, dynamic_response, end.
- Multi-language (`messageTextTranslations`), per-step validation, API calls, conditions.
- Triggers: keyword, button_click, menu_selection, webhook.
- Session state in `whatsappSessions` with TTL expiry.
- Meta WhatsApp Flows (single-screen grievance v1, FSM/Saafai v2) configured via `grievanceFlowConfig` / `reportFlowConfig` with public/private keys.

### 6.4 Lead Capture

Tracks leads from WhatsApp, web, or manual entry. Status pipeline: `NEW → CONTACTED → QUALIFIED → CONVERTED → LOST`. Assignable to sales officers.

### 6.5 Notifications

Three channels with independent per-role, per-action preferences:
- **WhatsApp** — via Meta WhatsApp Business API templates & free-form messages.
- **Email** — via nodemailer/SMTP.
- **In-App** — stored in `notifications` collection, marked read/unread.

Event types: `GRIEVANCE_RECEIVED`, `GRIEVANCE_ASSIGNED`, `GRIEVANCE_RESOLVED`, `GRIEVANCE_STATUS_UPDATE`, `GRIEVANCE_REMINDER`, `GRIEVANCE_REVERTED`, `GRIEVANCE_REOPENED`, `APPOINTMENT_CREATED`, `APPOINTMENT_SCHEDULED`.

Preference resolution: company role settings → user override → defaults (all enabled).

### 6.6 Voice Hub (AI Voice Calls)

Outbound AI voice calls to citizens (grievance confirmation, reminders, show-cause). Configurable via `companyVoiceConfigs` / `PlatformVoiceConfig`. Callbacks handled at `/webhook/voice-hub`. Env-gated by `VOICE_HUB_ENABLED`.

### 6.7 Role-Based Access Control (RBAC)

- Super Admin (level 0): platform-wide, cross-tenant.
- Company Admin (level 1): full company scope.
- Department Admin (level 2): department + descendants.
- Sub-Dept Admin (level 3): own sub-department; can only create Operators.
- Operator (level 4): own assigned items only.

Hierarchical creation rules enforced in `user.routes.ts` (Sub-Dept Admin → Operator only; Dept Admin → Sub-Dept/Operator; Company Admin → any within company). Password reset for others restricted to Company Admin+.

### 6.8 Templates & Flow Builder

- Meta WhatsApp template provisioning, sync cron (`whatsappTemplateSyncCron`), status tracking.
- Flow Builder UI (`/flow-builder`, `/flows/builder`) for designing chatbot flows; saved as `ChatbotFlow` documents with React Flow canvas state.

### 6.9 Import / Export

Bulk import (XLSX/CSV, max 10,000 rows, batch 500) and export (CSV with UTF-8 BOM for Excel) for grievances, users, defaulters. Audit-logged as `IMPORT`/`EXPORT`.

### 6.10 Analytics & Dashboard

Dashboard metrics: grievance counts by status, SLA overdue/on-track, defaulter officers, appointment stats, WhatsApp message stats. Role-scoped.

---

## 7. Business Logic & Workflows (Flowcharts)

### 7.1 Grievance Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING : Citizen submits via WhatsApp
    PENDING --> ASSIGNED : Auto-assign to Dept Head or Company Admin
    PENDING --> REVERTED : Officer cannot handle - revert to Company Admin
    ASSIGNED --> IN_PROGRESS : Officer starts work
    IN_PROGRESS --> REVERTED : Reassign needed
    IN_PROGRESS --> RESOLVED : Issue fixed plus resolution text
    IN_PROGRESS --> REJECTED : Invalid or duplicate
    REVERTED --> ASSIGNED : Company Admin re-assigns
    RESOLVED --> [*] : Citizen notified closed
    REJECTED --> [*] : Citizen notified
    RESOLVED --> REOPENED : Citizen reopens reopened count increment
    REOPENED --> IN_PROGRESS : Back to officer

    note right of PENDING : SLA clock starts default 120 hours
    note right of IN_PROGRESS : Reminder cron fires at SLA intervals
    note right of REVERTED : Show-cause notice if 2 plus reminders ignored
```

### 7.2 3-Level SLA Escalation Engine

```mermaid
flowchart TD
    Start["Grievance Created"] --> SLA["SLA Due Date equals createdAt plus defaultSlaHours default 120 hours"]
    SLA --> Cron["SLA Escalation Cron periodic scan"]
    Cron --> Overdue{"Grievance overdue?"}
    Overdue -->|No| Idle["Remain active no action"]
    Overdue -->|Yes| Reminder["Send Reminder N via WhatsApp and In-App"]
    Reminder --> Count{"Reminder count greater than or equal 2?"}
    Count -->|No| Reschedule["Next scheduled reminder"]
    Count -->|Yes| Defaulter["Mark officer defaulter"]
    Defaulter --> ShowCause["Collector Show-Cause Notice WhatsApp and In-App"]
    ShowCause --> Escalate["Escalate to Department Head to District Collector"]
    Escalate --> Resolved["Grievance RESOLVED or REJECTED"]
```

### 7.3 Appointment Lifecycle

```mermaid
stateDiagram-v2
    [*] --> REQUESTED : Citizen requests appointment
    REQUESTED --> SCHEDULED : Admin approves and schedules
    SCHEDULED --> CONFIRMED : Citizen or admin confirms
    CONFIRMED --> COMPLETED : Appointment held
    CONFIRMED --> CANCELLED : Cancelled by citizen or admin
    SCHEDULED --> CANCELLED : Cancelled
    COMPLETED --> [*]
    CANCELLED --> [*]

    note right of REQUESTED : Auto-assign to department admin
    note right of CONFIRMED : Citizen notified via WhatsApp
```

### 7.4 WhatsApp Dynamic Flow Engine

```mermaid
flowchart TD
    WA["Inbound WhatsApp Message"] --> Dedup{"Processed WhatsApp Message duplicate?"}
    Dedup -->|Yes| Drop["Ignore idempotent"]
    Dedup -->|No| Session["Load or create whatsAppSession"]
    Session --> FlowMatch{"Active flow triggered by keyword or button?"}
    FlowMatch -->|No| Welcome["Send welcome or main menu"]
    FlowMatch -->|Yes| StepEngine["Execute current flow step"]
    
    StepEngine --> StepType{"Step type"}
    StepType -->|message| Msg["Send message text go to nextStep"]
    StepType -->|buttons| Buttons["Render buttons wait for click"]
    StepType -->|list| List["Render WhatsApp list wait selection"]
    StepType -->|input| Input["Request input validate save to sessionData field"]
    StepType -->|condition| Cond["Evaluate condition trueStep or falseStep"]
    StepType -->|api_call| APICall["Call external endpoint save response"]
    StepType -->|media| Media["Send image document or video"]
    StepType -->|delay| Delay["Wait N seconds or minutes"]
    StepType -->|assign_department| Assign["Set grievance department"]
    StepType -->|end| End["Terminate session send closing"]
    
    Msg --> Session
    Buttons --> Session
    List --> Session
    Input --> Session
    Cond --> Session
    APICall --> Session
    Media --> Session
    Delay --> Session
    Assign --> Session
    
    Session --> Store["Persist sessionData and currentStep to whatsAppSession TTL"]
    Store --> Meta["Send via Meta WhatsApp API"]
```

### 7.5 Authentication Flow (SSO & Password)

```mermaid
sequenceDiagram
    participant C as Client Portal
    participant A as API auth
    participant U as User Model MongoDB
    participant W as WhatsApp Meta
    
    C->>A: POST login phone password or sso login JWT SSO token
    A->>U: findOne by phone or email plus password if login
    alt User found and active
        A->>U: comparePassword bcrypt
        alt Password valid
            A->>A: generateToken plus generateRefreshToken JWT
            A->>U: update lastLogin audit LOGIN
            A-->>C: accessToken refreshToken user permissions
        else Password invalid
            A-->>C: 401 Invalid credentials
        end
    else Not found or inactive
        A-->>C: 404 or 403
    end
    
    note over C W: Forgot password sends OTP via WhatsApp template requireConsent false
```

### 7.6 Citizen Consent Flow (WhatsApp)

```mermaid
flowchart TD
    Citizen["Citizen messages WhatsApp"] --> ConsentCheck{"CitizenProfile citizen consent?"}
    ConsentCheck -->|Not set| ConsentMsg["Send consent request with WhatsApp button"]
    ConsentMsg --> ButtonTap{"Citizen taps Yes or No"}
    ButtonTap -->|Yes| SetConsent["SET citizen consent true consent source whatsApp button opt out false is subscribed true"]
    ButtonTap -->|No| OptOut["SET opt out true is subscribed false"]
    SetConsent --> Flow["Proceed to grievance or appointment flow"]
    OptOut --> Stop["Stop all notifications"]
```

---

## 8. Data Storage & Data Flow

### 8.1 Where Data Is Stored

| Data Type | Store | Collection / Key | Retention |
|-----------|-------|------------------|-----------|
| Business entities (users, companies, grievances, appointments, leads, departments, roles, modules) | MongoDB | respective collections | Indefinite (soft-delete via `isActive`) |
| Citizen consent & profiles | MongoDB | `citizenProfiles` | Indefinite |
| WhatsApp conversation state | MongoDB + Redis | `whatsappSessions` (TTL via `expiresAt`) + Redis cache | TTL auto-expire |
| Media (images, documents, video) | Google Cloud Storage | GCS bucket; URL stored in `grievances.media` | Indefinite |
| WhatsApp message stats | MongoDB | `companyWhatsAppConfigs.stats` | Indefinite |
| Notifications (in-app) | MongoDB | `notifications` | Indefinite |
| Audit trail | MongoDB | `auditLogs` | Immutable, indefinite |
| Rate-limit counters | Redis | in-memory counters | Window-based (15 min) |
| Session / JWT | Stateless (JWT) + Redis optional | accessToken (7d), refreshToken (30d) | Token expiry |

### 8.2 Data Flow: Citizen Submits a Grievance via WhatsApp

```
1. Citizen sends message to company WhatsApp number
2. Meta WhatsApp Server → POST /webhook (whatsappRoutes)
3. express.json verify captures rawBody for signature verification
4. Deduplication check via ProcessedWhatsAppMessage (idempotency)
5. Load/create whatsAppSession (phoneNumber + companyId)
6. Dynamic Flow Engine matches trigger → executes chatbot flow steps
7. Flow collects: citizenName, citizenPhone, description, category/department, media, location, consent
8. POST /api/grievances (enforceWhatsAppGrievanceCompliance middleware)
   - Validates required fields
   - Sanitizes description
   - Resolves department name as category
   - Captures company default SLA hours
   - Creates Grievance doc → grievanceId (GRVxxxxx), slaDueDate, statusHistory, timeline
   - Upserts CitizenProfile (lastGrievanceDate, consent)
   - Auto-assigns: Department contactUserId → hierarchical admins → Company Admin
   - Saves grievance (statusHistory + timeline initialized)
9. Parallel notifications:
   - notifyCompanyAdmins (GRIEVANCE_RECEIVED) — In-App + WhatsApp
   - notifyUser to assignee (GRIEVANCE_ASSIGNED)
   - triggerGrievanceNotifications — WhatsApp template to citizen
   - triggerCitizenGrievanceVoiceCall — Voice Hub outbound call
10. Media uploaded to GCS; signed URLs returned on GET
11. Response 201: { grievanceId, status, slaDueDate }
```

### 8.3 Data Flow: Admin Updates Grievance Status

```
1. Admin (authenticated JWT, requirePermission STATUS_CHANGE_GRIEVANCE)
2. PUT /api/grievances/:id/status
3. RBAC + company scope + department hierarchy check
4. Load Grievance, verify access (company match OR assignee OR dept hierarchy)
5. Append to statusHistory + timeline
6. Update timestamps (resolvedAt/closedAt) based on status
7. Save → triggers SLA recalculation if slaHours modified
8. Parallel: notifyCitizenOnStatusChange (WhatsApp), notifyHierarchyOnStatusChange
9. Audit log: AuditAction.STATUS_CHANGE on 'Grievance'
10. Return updated grievance with signed media URLs
```

---

## 9. API Reference

Base URL: `https://connect.pugarch.in/api` (production) or `http://127.0.0.1:5001/api` (local)

All API responses follow the envelope:
```json
{ "success": true, "message": "...", "data": { ... } }
```
Errors:
```json
{ "success": false, "message": "...", "error": "..." }
```

### 9.1 Authentication — `POST /api/auth`

| Endpoint | Method | Access | Description |
|----------|--------|--------|-------------|
| `/login` | POST | Public | Phone/email + password login; returns accessToken + refreshToken |
| `/sso/login` | POST | Public | SSO JWT token login from main dashboard |
| `/forgot-password` | POST | Public | Request OTP via WhatsApp (account enumeration protected) |
| `/reset-password` | POST | Public | Reset password with OTP (max 5 attempts) |
| `/me` | GET | Private | Current user profile + permissions |
| `/profile` | PUT | Private | Update own profile/password |
| `/register` | POST | Private (SuperAdmin/CompanyAdmin) | Create new user with hierarchical checks |
| `/:id` | GET/PUT/DELETE | Private | User CRUD with department/level scoping |
| `/:id/reset-password` | POST | Private | Admin reset another user's password |
| `/:id/activate` | PUT | Private | Activate/deactivate user |

**Tokens:** Access token expires `7d`; refresh token `30d` (env `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`).

### 9.2 Companies — `GET/POST/PUT /api/companies`

Tenant management: create company, update branding/theme/notification settings, enable modules, activate/suspend. Super Admin scoped.

### 9.3 Departments — `/api/departments`

CRUD for hierarchical departments with localized names, contact details, `displayOrder`, parent/child tree.

### 9.4 Users — `/api/users`

Full user management with RBAC: list (paginated, search across name/email/phone/role/department), create, get, update, delete (blocked if active grievances/appointments assigned), activate/deactivate, reset password.

### 9.5 Roles — `/api/roles`

Company-scoped custom roles: `key`, `name`, `level`, `scope`, `permissions` (module → actions[]).

### 9.6 Modules — `/api/modules`

Feature module registry: `key`, `name`, `description`, `category`, default `permissions`.

### 9.7 Grievances — `/api/grievances`

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | List grievances (paginated, role-scoped, filters: status, department, assignee, SLA, date range, search) |
| `/` | POST | Create grievance (WhatsApp/portal); auto-assign + notifications |
| `/:id` | GET | Get single grievance with populated media (GCS signed URLs), statusHistory, timeline |
| `/:id/status` | PUT | Update status (+timeline, notifications, audit) |
| `/:id/revert` | PUT | Revert to Company Admin (requires remarks) |
| `/defaulters` | GET | Officers with 2+ reminders on active grievances (+summary stats) |
| `/defaulters/export` | GET | CSV export of defaulter report |
| `/defaulters/:officerId/show-cause` | POST | Issue Collector show-cause notice (WhatsApp + In-App) |
| `/cron/trigger-scan` | POST | Manual SLA escalation scan |
| `/consent/citizen` | POST | Capture citizen WhatsApp consent |
| `/consent/admin` | POST | Capture admin consent |

**Grievance statuses:** `PENDING`, `ASSIGNED`, `IN_PROGRESS`, `REVERTED`, `RESOLVED`, `REJECTED`.

### 9.8 Appointments — `/api/appointments`

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | List appointments (scoped by role/department) |
| `/` | POST | Create appointment (public for WhatsApp integration) |
| `/:id` | GET | Get appointment |
| `/:id` | PUT | Update appointment details |
| `/:id/status` | PUT | Update status (REQUESTED→SCHEDULED→CONFIRMED→COMPLETED/CANCELLED) + citizen notification |
| `/bulk` | DELETE | Bulk delete |
| `/:id` | DELETE | Delete |

### 9.9 WhatsApp — Webhooks & Config

**Webhooks (no auth, raw body captured for signature verification):**
- `POST /webhook` / `/api/webhook` / `/api/whatsapp` — Meta WhatsApp inbound messages & status
- `POST /webhook/voice-hub` / `/api/webhook/voice-hub` — Voice Hub callbacks

**Config — `/api/whatsapp-config`:**
- Per-company WhatsApp Business API credentials (phoneNumberId, accessToken, verifyToken, webhook secret)
- Chatbot settings (welcome message, business hours, supported languages)
- Active flows assignment with priority
- Rate limits & message stats
- Meta Flow config (grievanceFlowConfig, reportFlowConfig with public/private keys)

**Templates — `/api/templates`:**
- WhatsApp template CRUD; Meta category (UTILITY/AUTHENTICATION/MARKETING); status (APPROVED/PENDING/REJECTED); header/body/footer/buttons; sync with Meta.

### 9.10 Chatbot Flows — `/api/chatbot-flows`

CRUD for dynamic chatbot flows: flow definition (steps, triggers, languages, settings), React Flow canvas (`nodes`/`edges`), usage analytics.

### 9.11 Voice Hub — `/api/voice-config` + webhooks

Voice configuration per company; outbound AI call triggers; callback handling.

### 9.12 Email Config — `/api/email-config`

Per-company SMTP configuration (host, port, user, from name).

### 9.13 Integration Config — `/api/integrations`

Third-party platform integration settings.

### 9.14 Leads — `/api/lead`

Lead CRUD: name, project details, budget, timeline, contact, status pipeline, source, assignment.

### 9.15 Dashboard — `/api/dashboard`

Role-scoped dashboard metrics (counts by status, SLA breakdown, recent activity).

### 9.16 Analytics — `/api/analytics`

Reporting aggregates (grievance trends, department performance, WhatsApp stats).

### 9.17 Defaulters — `/api/defaulters` (nested under grievances)

Defaulter officer reports + CSV export + show-cause notices.

### 9.18 Assignment — `/api/assignments`

Griveance/appointment assignment operations.

### 9.19 Status — `/api/status`

Status reference data and transitions.

### 9.20 Availability — `/api/availability`

Appointment slot availability.

### 9.21 Import/Export — `/api/import`, `/api/export`

Bulk import (XLSX/CSV) and export (CSV) endpoints.

### 9.22 Audit — `/api/audit`

Audit log query (action, resource, company, date range).

### 9.23 Notifications — `/api/notifications`

In-app notification list, mark-as-read.

### 9.24 Health — `/api/health`, `/health`

Service health (DB connection, Redis, user count, maintenance mode).

### 9.25 Rate Limits

| Scope | Limit | Window |
|-------|-------|--------|
| General API | 2000 requests | 15 minutes |
| Auth login | 50 requests | 15 minutes |
| WhatsApp messages | per company rateLimits (default 60/min, 1000/hr, 10000/day) | configured |

### 9.26 HTTP Status Codes

| Code | Meaning |
|------|---------|
| 200 | Success |
| 201 | Created |
| 400 | Validation error |
| 401 | Unauthorized (invalid/missing token) |
| 403 | Forbidden (insufficient permissions / cross-tenant) |
| 404 | Not found |
| 429 | Rate limited |
| 500 | Server error |

---

## 10. Security & Compliance

### 10.1 Authentication & Authorization

- **JWT** access + refresh tokens; secrets `JWT_SECRET`, `JWT_REFRESH_SECRET` (min 32 chars recommended).
- Passwords hashed with **bcrypt** (salt 10); excluded from query projection (`select: false`).
- SSO login via signed JWT (`JWT_SECRET`); SSO tokens expire and are validated per request.
- Password reset via **WhatsApp OTP** (SHA-256 hash, 10-minute expiry, max 5 attempts) — prevents account enumeration (always returns generic success).
- Route-level protection: `authenticate` (JWT), `requirePermission` (RBAC), `requireDatabaseConnection`.

### 10.2 Multi-Tenant Isolation

- All tenant queries scoped by `companyId`; Super Admin requires explicit `companyId` param for cross-tenant access.
- Compound unique indexes prevent email/phone duplication within a company.
- Department/Sub-Dept hierarchy enforced via `getDepartmentHierarchyIds()` and `resolveUserHierarchyLevel()`.

### 10.3 Webhook Security

- WhatsApp webhooks capture `rawBody` for **signature verification** (`verifyWebhookSignature` utility) using `appSecret`.
- Helmet CSP disabled for webhook endpoints; cross-origin resource policy allowed.

### 10.4 CORS

- Development: all origins.
- Production: allowlist (`connect.pugarch.in`, `sahaj.pugarch.in`, Vercel domains, `*.pugarch.in`, `*.vercel.app`) + `FRONTEND_URL` env; credentials enabled.

### 10.5 Rate Limiting & Brute Force

- `express-rate-limit` on `/api/` (2000/15min) and `/api/auth/login`, `/api/auth/sso` (50/15min).
- Per-company WhatsApp rate limits in `companyWhatsAppConfigs.rateLimits`.
- OTP attempt lockout (5 attempts).

### 10.6 Data Protection

- Citizen PII (phone, name) stored encrypted-in-transit (TLS); phone normalized.
- Media stored in GCS with signed URLs (time-limited access).
- Consent tracking (`citizen_consent`, `opt_out`, `admin_consent`) for WhatsApp/Meta compliance.
- `admin_consent` required before certain WhatsApp outreach.

### 10.7 Audit

- Immutable `auditLogs` capture: user, action, resource, resourceId, company, department, details, IP, userAgent, timestamp.
- Actions: CREATE, READ, UPDATE, DELETE, LOGIN, LOGOUT, IMPORT, EXPORT, ASSIGN, STATUS_CHANGE, CONFIG_CHANGE, WHATSAPP_MSG, CONSENT_CHANGE.

---

## 11. Integrations

| Integration | Purpose | Configuration |
|-------------|---------|---------------|
| **Meta WhatsApp Business API** | Citizen messaging, templates, flows | `CompanyWhatsAppConfig` (phoneNumberId, accessToken, verifyToken, webhook) |
| **Google Cloud Storage** | Citizen media (images/documents/video) | `GCP_PROJECT_ID`, `GCS_BUCKET_NAME`, service account key |
| **SMTP** | Transactional email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` |
| **Redis** | Sessions, caching, rate limits | `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` |
| **MongoDB** | Primary database | `MONGODB_URI` |
| **Voice Hub** | AI outbound calls / IVR | `VOICE_HUB_ENABLED`, `VOICE_HUB_BASE_URL`, `VOICE_HUB_API_KEY`, callback secret |
| **Meta WhatsApp Flows** | Single-screen in-chat forms | `grievanceFlowConfig` / `reportFlowConfig` (public/private keys, flowId) |

### 11.1 WhatsApp Template Sync

`whatsappTemplateSyncCron` periodically synchronizes templates from Meta to local `whatsappTemplates` collection (status, language, components).

### 11.2 SLA Escalation Cron

`slaEscalationCron` scans for overdue grievances, sends reminders, flags defaulters (2+ reminders), triggers show-cause workflows.

---

## 12. Deployment & Infrastructure

### 12.1 Local Development (Docker Compose)

`docker-compose.yml` defines three services:
- **portal** — Node.js backend + frontend (port 8080), env: `MONGODB_URI`, `REDIS_HOST`, `JWT_SECRET`, `NODE_ENV`
- **mongo** — `mongo:7.0` (port 27017, volume `mongo_data`)
- **redis** — `redis:7-alpine` (port 6379)

```bash
docker compose up -d
```

### 12.2 Production (GCP Cloud Run)

- Containerized via `Dockerfile` (multi-stage build).
- Deployed to **GCP Cloud Run** via `cloudbuild.yaml` CI/CD.
- Environment secrets managed via **Secret Manager**.
- Managed DB: MongoDB Atlas / Cloud SQL; cache: Memorystore (Redis); storage: GCS bucket.
- Frontend hosted on **Vercel** (`vercel.json` in frontend/).

### 12.3 Health Checks

- `GET /health` — returns `OK` or `MAINTENANCE` based on DB connection + user count; used by load balancer.
- Maintenance mode triggers when DB disconnected or `users` collection empty (unless `ALLOW_EMPTY_USERS_ON_STARTUP=true`).

### 12.4 Scripts

| Script | Purpose |
|--------|---------|
| `seed:superadmin` | Seed initial Super Admin user |
| `seed:modules` | Seed feature modules |
| `sync:system` | Sync system config |
| `migrate:redis` | Migrate Redis data |
| `create:indexes` | Create production indexes |
| `provisionFsmSaafaiV2Flow` | Provision FSM/Saafai v2 flow |

---

## 13. Configuration Reference

### 13.1 Environment Variables (`.env.example`)

| Variable | Required | Description | Example |
|----------|----------|-------------|---------|
| `NODE_ENV` | Yes | `development` \| `production` | `production` |
| `PORT` | No | Server port | `5001` |
| `FRONTEND_URL` | No | CORS origin allowlist | `https://connect.pugarch.in` |
| `API_BASE_URL` | No | Backend base URL | `http://127.0.0.1:5001` |
| `MONGODB_URI` | **Yes** | MongoDB connection string | `mongodb+srv://...` |
| `REDIS_HOST` / `REDIS_PORT` | No | Redis connection | `127.0.0.1` / `6379` |
| `REDIS_PASSWORD` | No | Redis password | |
| `JWT_SECRET` | **Yes** | Access token signing secret (min 32 chars) | |
| `JWT_REFRESH_SECRET` | **Yes** | Refresh token secret | |
| `JWT_EXPIRES_IN` | No | Access token TTL | `7d` |
| `JWT_REFRESH_EXPIRES_IN` | No | Refresh token TTL | `30d` |
| `GCP_PROJECT_ID` / `GCS_BUCKET_NAME` | No | GCS media storage | |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | No | Email SMTP | `smtp.gmail.com` / `465` |
| `WHATSAPP_*_TEMPLATE` | No | WhatsApp template name overrides | |
| `VOICE_HUB_*` | No | Voice Hub AI call config | |
| `ALLOW_EMPTY_USERS_ON_STARTUP` | No | Allow startup with empty users | `true` |

### 13.2 System Limits & Defaults

| Setting | Default |
|---------|---------|
| SLA hours (grievance) | 120 (5 days) |
| Appointment duration | 30 minutes |
| Pagination default page/limit | 1 / 20 |
| Pagination max limit | 100 |
| Max file upload | 10 MB |
| Import max rows | 10,000 |
| Import batch size | 500 |
| Chatbot session timeout | 30 minutes |
| WhatsApp rate limit (per min/hr/day) | 60 / 1,000 / 10,000 |
| OTP expiry | 10 minutes |
| OTP max attempts | 5 |
| Password min length | 5 chars |

### 13.3 Allowed File Types

- **Images:** jpeg, png, jpg, webp
- **Documents:** pdf, msword, openxmlformats-officedocument.wordprocessingml.document

---

## 14. Glossary

| Term | Definition |
|------|------------|
| Tenant / Company | An isolated organization (CMPxxxxx) with its own data, users, branding, and WhatsApp config |
| Grievance | A citizen complaint/ticket (GRVxxxxx) with full lifecycle, SLA, and assignment |
| Appointment | A citizen booking (APTxxxxx) for a department/service |
| Citizen Profile | Consent and subscription record for a WhatsApp citizen |
| Chatbot Flow | A configurable conversation flow (steps, triggers, React Flow canvas) |
| Meta WhatsApp Flow | Single-screen in-chat form (grievance v1, FSM/Saafai v2) |
| RBAC | Role-Based Access Control with 5 hierarchy levels |
| Scope | Authorization scope: company / department / subdepartment / assigned |
| SLA | Service Level Agreement deadline (default 120 hours) |
| Defaulter | An officer with 2+ reminders on active, unresolved grievances |
| Show-Cause | Formal Collector directive sent to a defaulting officer |
| GCS | Google Cloud Storage (citizen media) |
| TTL | Time-to-live (Redis/MongoDB auto-expiry for sessions) |
| Webhook | HTTP callback from Meta WhatsApp / Voice Hub |
| Idempotency | Deduplication of inbound WhatsApp messages via `processedWhatsAppMessage` |
| SSO | Single Sign-On via signed JWT from main dashboard |
| IST | Indian Standard Time (Asia/Kolkata) used for all date displays |

---

## Appendix: Quick Reference — Key Endpoints by Feature

| Feature | Base Route | Key Actions |
|---------|-----------|-------------|
| Auth | `/api/auth` | login, sso/login, forgot-password, reset-password, me, register |
| Companies | `/api/companies` | CRUD, branding, modules, suspend/activate |
| Departments | `/api/departments` | Hierarchical CRUD |
| Users | `/api/users` | CRUD, RBAC, activate/deactivate, reset-password |
| Roles | `/api/roles` | Custom role CRUD |
| Modules | `/api/modules` | Feature registry |
| Grievances | `/api/grievances` | List, create, detail, status, revert, defaulters, export |
| Appointments | `/api/appointments` | List, create, detail, status, CRUD |
| WhatsApp Config | `/api/whatsapp-config` | Credentials, chatbot settings, flows, rate limits |
| Templates | `/api/templates` | WhatsApp template CRUD + Meta sync |
| Chatbot Flows | `/api/chatbot-flows` | Flow builder CRUD |
| Voice | `/api/voice-config` + `/webhook/voice-hub` | Voice Hub config & callbacks |
| Email | `/api/email-config` | SMTP config |
| Leads | `/api/leads` | Lead pipeline CRUD |
| Dashboard | `/api/dashboard` | Role-scoped metrics |
| Analytics | `/api/analytics` | Reports |
| Audit | `/api/audit` | Audit log query |
| Notifications | `/api/notifications` | In-app notifications |
| Import/Export | `/api/import`, `/api/export` | Bulk operations |
| Health | `/health`, `/api/health` | Service health |

---

*End of documentation. This document reflects the codebase at version v5.0. For the deployable PDF/HTML versions, see `docs/PugArch_Connect_Portal_Documentation.{pdf,html}`.*

---

## PDF Conversion Guide (Markdown Preview Enhanced)

### Recommended Method: Mermaid CLI (mmdc)

For the most reliable PDF output with Mermaid diagrams, use the Mermaid CLI:

```bash
# Install Mermaid CLI
npm install -g @mermaid-js/mermaid-cli

# Convert Mermaid diagrams to images (for embedding in PDF)
mmdc -i diagram.mmd -o diagram.png

# Or use a Markdown-to-PDF tool that supports Mermaid rendering
```

### Alternative: VS Code "Markdown PDF" Extension

1. Install the **Markdown PDF** extension in VS Code.
2. Open `TECHNICAL_DOCUMENTATION.md`.
3. Press `Ctrl+Shift+P` → `Markdown PDF: Export (pdf)`.
4. Ensure Mermaid rendering is enabled in extension settings.

### Alternative: Browser Print → PDF

1. Open the file in a browser with Mermaid rendering (Markdown Preview Enhanced, GitHub, etc.).
2. Verify all diagrams render correctly.
3. Use **Print → Save as PDF**.
4. Enable "Background graphics" in print settings for diagram colors.

### Troubleshooting PDF Issues

| Issue | Fix |
|-------|-----|
| Mermaid diagrams blank in PDF | Use Mermaid CLI (`mmdc`) or a browser with Mermaid support |
| Diagrams cut off | Reduce node text length; avoid long labels |
| Special characters break diagrams | All special chars have been removed from Mermaid labels in this doc |
| Colors missing | Enable background graphics in print settings |

### What Was Fixed in This Document

1. **Citizen access corrected**: Citizens use WhatsApp chatbot only (not Web Portal). Web Portal is for staff/admins.
2. **Mermaid labels cleaned**: Removed em-dashes (`—`), arrows (`→`), slashes (`/`), parentheses (`()`), ampersands (`&`), and comparison operators (`>=`, `==`) from all Mermaid node/edge labels.
3. **Removed `style` blocks**: Styling commands that often fail in PDF export have been removed.
4. **Removed dotted edges**: `-.->` edges replaced with standard `->` for compatibility.
5. **Quoted all labels**: Node and subgraph labels use double-quote syntax (`"Label Text"`) to handle spaces safely.
