# Architecture rules

- Admin user previews delegate account deletion to the parent admin action so confirmation, face cleanup, and account deletion use the existing single path.
- Admin deletion actions update loaded lists in place; refresh counts separately to avoid page-wide loading flashes.