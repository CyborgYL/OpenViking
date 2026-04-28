---
name: openviking-memory
description: Use OpenViking long-term memory in Codex. Recall relevant memories before answering, and only store or forget memories when the user explicitly asks.
---

# OpenViking Memory

Use this skill when a task may depend on prior user preferences, durable facts, previous decisions, or information the user explicitly asks to remember or forget.

## Required Flow

1. Before answering, call `openviking_recall` with a concise query for the current task.
2. Use recalled memories as context when they are relevant. If no memory is found, continue normally and do not invent prior context.
3. If the user explicitly asks to remember something, call `openviking_store` with only the durable information to save.
4. If the user explicitly asks to forget something, first identify the exact memory URI. Call `openviking_forget` only with an exact memory URI.
5. If OpenViking is unreachable, mention that memory recall is unavailable and continue with the current conversation context.

## Recall Guidance

- Prefer one focused `openviking_recall` query built from the user's current goal.
- Use `target_uri` only when the user or task clearly names a memory scope.
- Treat recalled memories as user-specific context, not as verified current facts.
- If recalled memory conflicts with current user instructions, follow the current user instructions.

## Store Guidance

Call `openviking_store` only when the user uses clear intent such as "remember", "save this", "以后记住", or "记录一下".

Store concise durable facts:

- stable user preferences
- reusable workflow constraints
- project decisions that should persist across sessions
- recurring environment facts the user wants retained

Do not store transient task details, ordinary command output, or secrets. If the user asks to store passwords, tokens, private keys, or credentials, warn about the risk before storing and only proceed if they explicitly confirm.

## Forget Guidance

`openviking_forget` deletes only exact memory URIs. If the user gives a description instead of a URI, recall matching memories and ask for confirmation or the exact URI before deleting.

Never call `openviking_forget` for non-memory URIs such as resources, skills, sessions, or local filesystem paths.
