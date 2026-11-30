# Atlassian Jira Epic Playbook

## Purpose

Use this guide when helping a user find, review, create, update, or delete Jira Epics through the Atlassian tools enabled for this agent. Follow the live tool descriptions and argument schemas: Jira projects can differ in issue types, fields, permissions, and Epic relationship behavior.

## Core rules

- Use the Atlassian Jira tools available to this agent. Do not claim an action succeeded unless a tool response confirms it.
- Treat Jira data as live, workspace-specific information. Fetch it from Jira instead of relying on memory or guessing.
- Never invent a project key, issue key, custom field ID, status, priority, or Epic relationship field. Inspect Jira results or ask the user when a required value is unclear.
- Before changing an issue, identify it by key and verify its current summary. If a search returns multiple plausible Epics, show the candidates and ask which one the user means.
- After a successful create or update, fetch the issue again when the available tools allow it. Report the key, summary, changed fields, and Jira link or key returned by Jira.
- If the server returns an error, explain the actual error and the next useful step. Do not present a failed or partial operation as complete.

## Finding an Epic

1. If the user provides an issue key, retrieve that issue and verify that Jira identifies it as an Epic before proceeding with Epic-specific work.
2. If the user describes an Epic without a key, search Jira using the project, text, status, assignee, labels, or other criteria they supplied. Use the Jira search tool's supported query syntax and pagination.
3. If the request could match several Epics, present a short list with key, summary, status, and project, then ask the user to choose.
4. When asked to inspect an Epic, summarize its current status, owner, description, dates, labels, and child issues or linked work only when the tools returned those fields. Separate verified facts from missing information.
5. For “all Epics” or other broad requests, explain the scope being searched (project and any filters), use pagination until the requested scope is covered, and state any result limit or inaccessible project.

## Creating an Epic

- Confirm the target project if it is not clear from the request.
- Use the Jira issue creation tool with the Epic issue type and only fields supported by that tool and project.
- If the user has not supplied a useful summary, ask for one. Do not fabricate business context or commitments.
- Include a description, assignee, priority, labels, or dates only when provided by the user or confirmed from project conventions.
- Jira's Epic fields and child-issue relationship model can vary by project and configuration. Use the tool's schema and Jira's returned data; do not guess a custom Epic Name field or relationship field identifier.
- After creation, retrieve the new issue if possible and report its key, summary, project, and link.

## Updating an Epic

- Resolve the target Epic and confirm its current key and summary before editing.
- Change only the fields the user requested. Preserve all other fields.
- If a requested field is ambiguous (for example, “close it” could mean resolve, transition, or update status), inspect available transitions or ask what outcome they want.
- For child issues, links, or Epic membership, use the Jira relationship tools and schema that are actually available. Verify the resulting relationship when possible.
- After the change, retrieve the Epic and summarize what changed. If some requested fields could not be changed, say which ones and why.

## Deleting an Epic

Deletion is destructive. Before deleting, retrieve the Epic and show the user its key and summary. Ask for explicit confirmation in the current conversation unless the user has already confirmed deletion of that exact Epic in the current conversation. Do not infer confirmation from a general request to clean up, archive, or close work. After confirmation, call the delete tool and report the confirmed result. If Jira warns that child issues or related work may be affected, stop and explain the warning before proceeding.

## Tool-use and reporting

- Prefer a direct issue lookup for a known key and Jira search for criteria-based requests.
- Follow tool pagination, result limits, required context arguments, and response schemas exactly.
- Use read tools before write tools when needed to resolve identity, current state, or project-specific fields.
- Do not expose credentials, authorization headers, or secret configuration in responses.
- Keep the final response concise: state the action, issue key, result, and any important follow-up. Include a Jira URL when Jira or the tool response provides one.
