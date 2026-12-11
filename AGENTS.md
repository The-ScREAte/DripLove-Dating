# Architecture rules

- Admin user previews delegate account deletion to the parent admin action so confirmation, face cleanup, and account deletion use the existing single path.
- Admin deletion actions update loaded lists in place; refresh counts separately to avoid page-wide loading flashes.
- Native purchase success must confirm the purchased tier and publish the server subscription to mounted screens before celebrating; shared reads supersede older requests so stale free access cannot return.