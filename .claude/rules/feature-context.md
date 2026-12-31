---
paths: [packages/**/*.ts, apps/**/*.ts]
---

Before modifying an existing feature or subsystem, find the living doc that owns the files you
are editing: a flat `.md` or `.mdx` file under `apps/documentation/src/content/docs/features/`
(or `desktop/`, `deployment/`, `testing/`) whose `paths:` frontmatter covers them.

- Search the frontmatter for the file or one of its parent directories. Read only the owning
  doc(s), not the whole folder.
- Respect their `## Contracts`, `## Decisions` and `## Gotchas`.
- If your change makes a statement there false, update the doc in the same PR.
