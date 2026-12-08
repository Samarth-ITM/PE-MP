# CORE PRD
## AI-Powered Multi-App Workflow Reliability Monitor

**Project:** Case Study No. 199  
**Document:** Product Requirements Document  
**Version:** 1.0  
**Status:** Initial project specification  
**Scope:** Backend-first implementation, automation integration, frontend, testing, and deployment

---

# 1. Project Overview

## 1.1 Problem Statement

Organizations use automation platforms such as n8n and Zapier to automate repetitive tasks.

These workflows can fail, become delayed, or repeatedly encounter the same errors. Without a centralized monitoring system, workflow owners may not know about these problems until they affect the business or a user reports them.

The organization needs a simple system that collects execution records, detects failures, summarizes errors, notifies workflow owners, and tracks incidents until they are resolved.

## 1.2 Project Objective

Build a lightweight, AI-powered monitoring system that monitors automations running through n8n and Zapier.

The system must:

1. Collect workflow execution records.
2. Detect failed, delayed, and repeatedly failing workflows.
3. Use deterministic rules for retry eligibility and alert thresholds.
4. Generate short, understandable AI summaries of technical errors.
5. Notify the appropriate workflow owners.
6. Group related failures into incidents.
7. Track incident resolution and recurring failure causes.
8. Prevent infinite retries and duplicate incident alerts.
9. Protect API keys, tokens, and personal information.

The project must be simple enough for a college-level implementation while demonstrating the complete monitoring and incident-management process.

## 1.3 Target Users

- Automation administrators.
- Workflow owners.
- Technical support personnel.
- Organizations using n8n or Zapier.

## 1.4 Primary Use Case

An organization has an attendance automation running in n8n.

The automation fails because a connected service is temporarily unavailable.

The monitoring system receives the execution record, identifies the failure, applies retry rules, generates a plain-language explanation, and alerts the workflow owner.

If the same problem continues, the system updates the existing incident rather than creating repeated notifications.

Once the workflow succeeds again, the incident is marked resolved.

The same monitoring system must also work with execution records received from Zapier.

---

# 2. Product Scope

## 2.1 In-Scope Requirements

The following functionality is mandatory.

| ID | Requirement |
|---|---|
| FR-01 | Receive execution records from n8n and Zapier. |
| FR-02 | Store execution status, timestamps, workflow IDs, duration, and error information. |
| FR-03 | Detect failed and delayed executions. |
| FR-04 | Identify repeated failures using configurable thresholds. |
| FR-05 | Apply deterministic retry eligibility and retry limits. |
| FR-06 | Generate short AI-powered error summaries. |
| FR-07 | Preserve diagnostic error information. |
| FR-08 | Redact secrets and personal information before AI processing and notifications. |
| FR-09 | Send alerts to the appropriate workflow owners. |
| FR-10 | Group related failures into incidents. |
| FR-11 | Prevent duplicate incident alerts. |
| FR-12 | Track incident status and resolution. |
| FR-13 | Maintain execution and incident history. |
| FR-14 | Display workflow health and incident information in a simple frontend. |
| FR-15 | Support testing, validation, and deployment of the complete system. |

## 2.2 Implementation Order

The project will be implemented in the following order:

1. Backend and database.
2. Deterministic monitoring and incident logic.
3. n8n integration and testing.
4. Zapier integration and testing.
5. AI summarization and notifications.
6. Frontend dashboard.
7. Security testing, final validation, and deployment.

The frontend must not be built before the backend and its core integrations have been tested.

---

# 3. Functional Requirements

## 3.1 Execution Log Collection

The system must receive execution records from n8n and Zapier through webhooks.

Each execution record must contain:

- Workflow ID.
- Workflow name.
- Source platform.
- Execution ID.
- Execution status.
- Execution start time.
- Execution completion time, when available.
- Execution duration, when available.
- Error message, when available.
- Workflow owner or configured notification destination.

The system must also record the time at which it received the execution record.

The system must support the following execution statuses:

- SUCCESS
- FAILED
- RUNNING
- DELAYED

A successful execution must not create a failure incident.

A failed execution must be stored even if AI summarization or notification delivery fails.

The system must reject malformed execution records and return a clear error response.

Duplicate execution records must not create duplicate executions or duplicate incidents.

## 3.2 Workflow Monitoring

The system must monitor workflow execution records and identify:

- Successful executions.
- Failed executions.
- Repeated failures.
- Delayed executions.
- Workflows with unresolved incidents.

The system must maintain a history of workflow executions.

A workflow must be identifiable independently of the platform from which its records originate.

## 3.3 Deterministic Rule Engine

The rule engine must make monitoring decisions using fixed, configurable rules.

The same execution record and configuration must produce the same monitoring decision.

The AI model must not determine:

- Whether an execution failed.
- Whether an execution is delayed.
- Whether a retry is allowed.
- Whether an incident is critical.
- Whether an alert should be sent.
- Whether an incident is resolved.

These decisions must be made by deterministic application logic.

### Default monitoring configuration

| Rule | Default condition | Action |
|---|---|---|
| R1 | Execution status is FAILED | Record the failure. |
| R2 | Execution duration exceeds 300 seconds | Flag the execution as delayed. |
| R3 | Three failures occur within 10 minutes for the same workflow | Create or update a critical incident. |
| R4 | A retryable failure occurs | Allow a retry after 30 seconds. |
| R5 | The first retry fails | Allow one final retry after 60 seconds. |
| R6 | Maximum retry attempts are reached | Stop retrying and alert the owner. |
| R7 | An identical incident already has an active alert | Update the incident without sending another identical alert. |
| R8 | A later execution succeeds | Resolve the corresponding incident, if the recovery conditions are met. |

All thresholds and retry settings must be configurable.

The defaults above must be used unless a configuration explicitly changes them.

## 3.4 Retry Management

The system must determine retry eligibility using predefined error categories and rules.

### Retryable failures

Examples:

- Temporary network failures.
- HTTP 503 service unavailable.
- HTTP 429 rate limits.
- Temporary connection timeouts.

### Non-retryable failures

Examples:

- HTTP 401 unauthorized.
- HTTP 403 forbidden.
- Invalid input data.
- Invalid request format.

A non-retryable failure must not trigger an automatic retry.

The system must enforce:

- Maximum of two automatic retries per original execution.
- Fixed retry delays.
- Persistent retry attempt tracking.
- No retry after the retry limit is reached.
- No retry for non-retryable failures.

The monitoring system must not independently rerun arbitrary workflows through undocumented platform APIs.

Instead, it must provide a controlled retry mechanism through a configured callback or webhook integration with the automation platform.

The retry mechanism must include the original execution ID, workflow ID, and retry attempt number.

If no retry callback is configured, the system must record the retry decision without attempting to execute the workflow.

A retry must not reset the retry counter or create an unlimited retry chain.

## 3.5 AI Error Summarization

The system must use an AI model to generate a short plain-language explanation of technical errors.

The summary must:

- Explain what failed.
- Identify the available technical reason.
- Avoid unnecessary technical jargon.
- Avoid inventing a cause that is not supported by the error information.
- Be short enough to fit inside an alert.
- Preserve the original diagnostic error separately.

The AI must not execute workflows, modify configurations, change incident statuses, or make retry decisions.

If AI summarization fails, the system must continue processing the incident.

A fallback message must be generated from the available error information.

The system must not require AI availability for basic monitoring functionality.

## 3.6 Error and Secret Redaction

The system must identify and redact sensitive information before sending errors to the AI model or notification service.

Sensitive information includes:

- API keys.
- Access tokens.
- Passwords.
- Authorization headers.
- Personal email addresses.
- Phone numbers.
- Other identifiable personal information present in the error message.

Sensitive values must be replaced with a placeholder such as `[REDACTED]`.

The redaction process must preserve enough surrounding error information for diagnosis.

The original error must be retained in a protected diagnostic form, with sensitive values removed or replaced.

Notifications and AI summaries must never contain unredacted secrets or personal information.

The system must not log real credentials.

## 3.7 Incident Management

An incident represents one or more related workflow failures.

Each incident must contain:

- Incident ID.
- Workflow ID.
- Workflow name.
- Error category.
- First failure time.
- Latest failure time.
- Number of related failures.
- Severity.
- AI-generated summary.
- Incident status.
- Related execution IDs.
- Notification status.
- Resolution information, when available.

The system must support the following incident statuses:

- OPEN
- ACKNOWLEDGED
- RESOLVED

Related failures must be grouped using the workflow ID and normalized error category.

A repeated failure belonging to an existing incident must update that incident rather than create an unnecessary new incident.

A new incident must be created when a failure is unrelated to an existing incident or the previous incident has been resolved and the new failure represents a new occurrence.

## 3.8 Alerting and Notifications

The system must notify the configured workflow owner when:

- A critical incident is created.
- A workflow exceeds its delay threshold.
- Retry attempts are exhausted.
- An incident requires attention according to the configured alert rules.

Telegram will be used as the initial notification channel.

The notification must include:

- Incident ID.
- Workflow name.
- Severity.
- Failure count.
- First and latest failure times.
- Plain-language error summary.
- Incident status.
- Link or reference to execution details.

The notification must not include API keys, tokens, passwords, or personal information.

The system must prevent duplicate incident alerts.

An existing incident may generate a new notification when:

- Its severity increases.
- A defined reminder interval expires while the incident remains unresolved.
- A new critical condition is reached.

Notification failures must be recorded.

A notification failure must not delete the incident or its execution records.

## 3.9 Incident Resolution

The system must allow an incident to be acknowledged and resolved.

An incident must be resolvable manually through the application.

A successful subsequent execution may automatically resolve an incident when it belongs to the same workflow and corresponds to the failure being monitored.

The system must record:

- Incident resolution status.
- Resolution timestamp.
- Resolution method.
- Relevant recovery execution.

A resolved incident must remain available in historical records.

The system must not automatically resolve an incident merely because a retry was attempted.

Recovery must be verified through a successful execution.

## 3.10 Workflow Health

The system must display the recent health of each workflow.

Health must be calculated using the last 20 executions, or fewer if fewer than 20 exist.

\[
\text{Success Rate} =
\frac{\text{Successful Executions}}{\text{Total Executions}}
\times 100
\]

The default health classifications are:

| Health | Condition |
|---|---|
| HEALTHY | Success rate is at least 95%, with no active critical incident. |
| DEGRADED | Success rate is at least 80% but below 95%, or a non-critical incident is active. |
| CRITICAL | Success rate is below 80%, or a critical incident is active. |
| UNKNOWN | No execution history is available. |

The system must display the latest execution status separately from the historical health score.

A workflow with a high historical success rate must still display its latest failure.

## 3.11 Frontend Dashboard

The frontend must be built only after the backend and core integrations have passed their tests.

The frontend must provide:

1. A workflow overview.
2. Workflow health status.
3. Recent execution history.
4. Incident list.
5. Incident details.
6. AI error summaries.
7. Diagnostic error information.
8. Incident acknowledgement and resolution controls.

The frontend must be simple, readable, and functional.

It must not introduce additional monitoring logic that conflicts with the backend.

The backend remains the source of truth for execution status, incident status, retry decisions, and health calculations.

---

# 4. Non-Functional Requirements

## 4.1 Reliability

- Failed executions must not disappear because an external service is unavailable.
- Duplicate execution records must not create duplicate incidents.
- AI failures must not stop monitoring.
- Notification failures must not stop monitoring.
- Retry limits must remain enforced across application restarts.
- Incident history must remain available after recovery.

## 4.2 Security

- Secrets must not be committed to source code.
- Credentials must be stored in environment configuration.
- Sensitive data must be redacted before AI processing.
- Sensitive data must be redacted before notifications.
- The system must not expose secrets through application logs.
- External webhook inputs must be validated.
- The system must use HTTPS for external integrations.

## 4.3 Simplicity

The project must use the smallest architecture capable of satisfying the requirements.

The implementation must avoid:

- Unnecessary microservices.
- Multiple databases.
- Complex distributed infrastructure.
- Unnecessary AI agents.
- Machine learning for monitoring decisions.
- Unnecessary dependencies.
- Duplicate business logic.
- Unnecessary documentation.

## 4.4 Maintainability

- Monitoring rules must be configurable.
- Business logic must remain separate from external integrations.
- The backend must expose a documented interface for the frontend.
- Tests must be reproducible.
- The repository must remain understandable to a student with basic programming knowledge.

---

# 5. Recommended Technology Direction

The project will use TypeScript across the backend and frontend.

The exact backend framework and implementation details will be defined in the technical design document before implementation.

The product requirements are:

- Backend: TypeScript.
- Frontend: React with Vite and TypeScript.
- Database: A lightweight relational database.
- Automation integrations: n8n and Zapier webhooks.
- AI: An external AI model accessed through a configurable API.
- Notifications: Telegram.
- Deployment: A simple deployment environment capable of running the backend, database, and frontend.

The backend must be implemented and validated before the frontend.

The technology choice must not change the functional requirements defined in this document.

---

# 6. Project Boundaries and Explicit Non-Goals

The project is a monitoring system, not an automation execution platform.

The following are explicitly outside the scope:

- Building a replacement for n8n or Zapier.
- Creating a custom workflow builder.
- Supporting every automation platform.
- Implementing direct integrations with dozens of external services.
- Predicting future failures using machine learning.
- Automatically diagnosing root causes beyond available evidence.
- Automatically changing workflow configurations.
- Implementing a complex role-based access control system.
- Building an enterprise-grade distributed monitoring architecture.
- Creating a mobile application.
- Implementing advanced analytics or business intelligence.
- Creating a complex frontend with extensive customization.

The project must not expand beyond the requirements in this document without explicit approval.

---

# 7. Data and State Requirements

The system must maintain two primary types of records.

## 7.1 Execution Record

An execution record represents one workflow execution.

It must contain enough information to identify the workflow, determine its status, calculate its duration, and diagnose its failure.

The system must preserve the relationship between an execution and its incident.

## 7.2 Incident Record

An incident represents a related operational problem.

It must maintain the relationship between all associated executions.

The system must preserve incident state across repeated failures, retries, and application restarts.

The system must not create a new incident merely because the same failure was received again.

The database must be the source of truth for execution history, retry counters, incident status, and alert deduplication.

---

# 8. Acceptance Criteria

The project will be considered functionally complete only when the following conditions are demonstrated.

## 8.1 Execution Collection

- A successful execution from n8n is received and stored.
- A failed execution from n8n is received and stored.
- A successful execution from Zapier is received and stored.
- A failed execution from Zapier is received and stored.
- Malformed records are rejected.
- Duplicate execution records do not create duplicate executions.

## 8.2 Monitoring Rules

- A failed execution is correctly identified.
- A delayed execution is correctly identified.
- Repeated failures trigger an incident at the configured threshold.
- Retry eligibility is determined by deterministic rules.
- Non-retryable failures do not trigger retries.
- Retry limits are enforced.
- A successful recovery is recorded correctly.

## 8.3 AI and Security

- A technical error is converted into a short plain-language summary.
- The summary does not invent unsupported causes.
- The raw diagnostic error remains available.
- API keys and tokens are redacted before AI processing.
- Personal information is redacted before notifications.
- AI failure does not stop monitoring.

## 8.4 Incident and Alerting

- Related failures are grouped into one incident.
- Duplicate alerts are prevented.
- Incident status can be acknowledged and resolved.
- Notification failure does not delete incident information.
- Execution details can be accessed through the incident record.

## 8.5 Frontend

- Workflow health is displayed.
- Recent executions are displayed.
- Active incidents are displayed.
- Incident details are accessible.
- Incident status can be updated.
- The frontend uses backend data rather than duplicating monitoring logic.

## 8.6 Final Validation

- Backend tests pass.
- n8n integration tests pass.
- Zapier integration tests pass.
- Retry and alert deduplication tests pass.
- Security and redaction tests pass.
- Frontend integration tests pass.
- The system can be deployed using documented instructions.
- The final implementation matches this PRD.

---

# 9. Detailed Problem Statement Compliance Checklist

This checklist maps the original case study to the required implementation.

## Original Problem Statement

"An organization runs several n8n/Zapier automations and needs visibility into failed or delayed executions. Build a monitoring workflow that summarizes errors and alerts workflow owners."

- [ ] Support execution records from n8n.
- [ ] Support execution records from Zapier.
- [ ] Detect failed executions.
- [ ] Detect delayed executions.
- [ ] Provide visibility into execution history.
- [ ] Generate understandable error summaries.
- [ ] Alert the appropriate workflow owners.

## Objective 1: Collect Execution Information

"Collect execution status, timestamps, workflow IDs, and error messages from available logs."

- [ ] Collect execution status.
- [ ] Collect execution timestamps.
- [ ] Collect workflow IDs.
- [ ] Collect error messages.
- [ ] Collect execution duration.
- [ ] Store execution records.
- [ ] Preserve diagnostic error information.
- [ ] Maintain execution history.

## Objective 2: AI Summarization

"Prompt a short plain-language summary while preserving the raw error for diagnosis."

- [ ] Use an AI model to summarize technical errors.
- [ ] Produce short plain-language explanations.
- [ ] Preserve the diagnostic error.
- [ ] Prevent AI from inventing unsupported causes.
- [ ] Continue monitoring if AI summarization fails.

## Objective 3: Deterministic Rules

"Use deterministic rules for retry eligibility and alert thresholds."

- [ ] Define deterministic retry eligibility.
- [ ] Define deterministic retry limits.
- [ ] Define retry delays.
- [ ] Define failure thresholds.
- [ ] Define delay thresholds.
- [ ] Define alert thresholds.
- [ ] Keep monitoring decisions independent of AI output.

## Objective 4: Security

"Never expose API keys, tokens, or personal data in notifications."

- [ ] Identify sensitive information.
- [ ] Redact sensitive information before AI processing.
- [ ] Redact sensitive information before notifications.
- [ ] Preserve diagnostic information without exposing secrets.
- [ ] Test redaction using synthetic secret values.
- [ ] Verify notifications do not contain sensitive information.

## Outcome 1: Repeated Failures and Delays

"Notify owners when a workflow fails repeatedly or exceeds a delay threshold."

- [ ] Detect repeated failures.
- [ ] Detect delayed executions.
- [ ] Identify the workflow owner.
- [ ] Send alerts through the configured notification channel.
- [ ] Include relevant incident information in alerts.

## Outcome 2: Grouping and Execution Details

"Group related failures and link to execution details."

- [ ] Group related failures.
- [ ] Maintain incident IDs.
- [ ] Associate executions with incidents.
- [ ] Provide execution details.
- [ ] Prevent duplicate incident creation.

## Outcome 3: Resolution and Recurring Causes

"Track resolution status and recurring failure causes."

- [ ] Track open incidents.
- [ ] Track acknowledged incidents.
- [ ] Track resolved incidents.
- [ ] Record resolution timestamps.
- [ ] Maintain recurring failure history.
- [ ] Associate repeated failures with existing incidents.

## Outcome 4: Retry and Alert Safety

"Avoid infinite retry loops and duplicate incident alerts."

- [ ] Enforce maximum retry attempts.
- [ ] Persist retry counters.
- [ ] Stop retries when the limit is reached.
- [ ] Prevent retries for non-retryable failures.
- [ ] Prevent duplicate incident alerts.
- [ ] Allow controlled reminders or severity escalation.

## Deliverable 1: Monitoring Automations

"Meta-workflow monitoring n8n/Zapier automations."

- [ ] Build the monitoring backend.
- [ ] Integrate n8n through webhooks.
- [ ] Integrate Zapier through webhooks.
- [ ] Test both integrations.
- [ ] Demonstrate failure detection and notification.

## Deliverable 2: Error Summarization Prompt

"Error summarization prompt with secret-redaction rules."

- [ ] Create a defined error summarization prompt.
- [ ] Define input and output format.
- [ ] Define secret-redaction requirements.
- [ ] Define unsupported-cause prevention.
- [ ] Test the summarization process.

## Deliverable 3: Synthetic Logs and Alerts

"Synthetic execution log examples and alerts."

- [ ] Create synthetic successful execution records.
- [ ] Create synthetic failed execution records.
- [ ] Create synthetic delayed execution records.
- [ ] Create repeated-failure examples.
- [ ] Generate sample alerts.
- [ ] Demonstrate retry and recovery behavior.

## Deliverable 4: Reliability and Security Tests

"Retry, alert deduplication, and security test report."

- [ ] Test retry eligibility.
- [ ] Test retry limits.
- [ ] Test duplicate alert prevention.
- [ ] Test incident grouping.
- [ ] Test secret redaction.
- [ ] Test personal data redaction.
- [ ] Document actual test results.
- [ ] Report failures and limitations honestly.

---

# 10. Additional Features Beyond the Original Case Study

The following features are additions. They are not substitutes for the original requirements.

## Extra 1: Workflow Health Score

- [ ] Calculate success rate over the last 20 executions.
- [ ] Classify workflows as HEALTHY, DEGRADED, CRITICAL, or UNKNOWN.
- [ ] Display the latest execution status separately.
- [ ] Display workflow health in the frontend.

Purpose: Provide a quick overview of the health of multiple automations.

## Extra 2: Incident Grouping and Alert Deduplication

- [ ] Group related failures into one incident.
- [ ] Update the incident when the same failure repeats.
- [ ] Avoid duplicate notifications.
- [ ] Allow alerts when severity increases or a reminder interval expires.

Purpose: Reduce notification spam and make recurring failures easier to manage.

## Extra 3: Automatic Recovery Verification

- [ ] Verify recovery using a successful execution.
- [ ] Do not mark an incident resolved merely because a retry was attempted.
- [ ] Record the successful recovery execution.
- [ ] Update the incident status after verified recovery.

Purpose: Ensure that the monitoring system confirms recovery rather than assuming it happened.

---

# 11. Final Scope Rule

This PRD defines the complete functional scope of the project.

The implementation agent must:

1. Follow the requirements in this document.
2. Implement only the features explicitly listed here.
3. Avoid adding unnecessary functionality.
4. Avoid changing requirements without approval.
5. Report missing information rather than inventing requirements.
6. Test each implemented requirement.
7. Report actual test results.
8. Stop and request clarification if a requirement cannot be implemented as written.

The project is complete when the required functionality is implemented, the acceptance criteria are satisfied, the integrations are tested, the frontend is validated, and deployment is demonstrated.

The goal is not to produce the largest monitoring system.

The goal is to produce the smallest reliable system that completely satisfies this case study.
