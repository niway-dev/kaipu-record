---
title: "Workspace directory — open one of your workspaces on a new machine"
description: "Proposal: an optional, opt-in list of your workspaces in your Kaipu account, so a new machine opens an existing workspace by its id in a few clicks instead of creating a new one."
---

# Workspace directory

> **Status: 🔵 Proposed** (2026-12-03). Design agreed with the owner in conversation. Builds on the
> shared library layer of [synced workspaces](/specs/2026-12-03-synced-workspaces-shared-library-design/)
> (NIW2-912). Design: [Workspace directory](/specs/2026-12-03-workspace-directory-design/) · ADR
> [0072](/architecture/decisions/0072-the-account-keeps-an-optional-directory-of-workspace-references/) ·
> Tracker: [NIW2-945](https://linear.app/niway/issue/NIW2-945/workspace-directory-an-optional-list-of-your-workspaces-in-your-kaipu).

## The problem

Each machine starts from zero. To use your Google Drive workspace on a second Mac you add it again
by hand and must remember which folder and which account it was.

## The proposal

- Turn on **Show on my other machines** for a workspace (off by default, needs sign-in).
- On another machine, **Open one of my workspaces…** lists what you published, says whether this
  machine can reach each one and what is missing, and opens the same workspace with one click.
- The workspace's id in its folder stays the authority. The account owns nothing and grants nothing,
  and Kaipu without an account works as today.
