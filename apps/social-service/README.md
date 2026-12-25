# Social Service

NestJS microservice for Canari's social side: the feed, associations, forms, bookings and the communities (autonomous groups that anyone creates, tied to no association). Runs on port **3014**.

## Domains

### Posts

News feed with Markdown content, media attachments, polls, and reactions.

- Paginated feed with infinite scroll
- Post creation with image, poll, embedded form
- Comments with text, mentions, images, GIFs
- Emoji reactions
- Pin/unpin (admin)
- Report (moderation) - one store, `content_reports`, written by `POST /api/moderation/reports`. Posts, comments and people can be reported; five pending reports auto-hide a post. See [moderation-and-blocking](../../docs/wiki/moderation-and-blocking.md).

### Channels & Workspaces

Encrypted community spaces with role-based access control.

- Workspace → channels hierarchy
- Two-level access: workspace roles (Admin/Moderator/Member, editable base permissions) + channel visibility (public = all members, private = explicit `allowedUsers`, admins always)
- Per-channel `writePolicy` (`everyone` / `admins_moderators` / `admins`) for announcement channels
- Admin-only community deletion (`DELETE workspaces/:id`): hard delete, gated on a `confirmationName` matching the community name, broadcast as `workspace.deleted`
- Server-assisted symmetric encryption (HKDF-derived per-channel keys from workspace master secret)
- Key distribution tracked per device (`channel_key_distributions`)
- Channel push notifications with per-channel level (`all`, `mentions`, `none`)
- Full-text search (client-side decrypt + match)

### Forms

Dynamic form builder with payments.

- Custom field types with pricing modifiers
- Online payment (Lydia) or cash
- Excel export of submissions
- Scheduled reminders via cron
- Can grant membership tags on completion

### Associations

Club management platform.

- Profile, logo, colors, description
- Member roster with roles and permissions
- Calendar events
- Document storage
- Boutique products (Lydia)
- Cotisations (membership dues) via time-bounded tags

### Payment delegation

An association without its own payment account can delegate payments to a parent association. All online payments (shop, forms, paid posts) route to the parent's payment account while the child retains its own identity.

## Databases

| Store | Purpose |
|---|---|
| PostgreSQL | Channels, workspaces, memberships, forms, submissions, associations, products, user tags, **and posts, comments and reactions** |
| Redis | `chat:channel_events` pub/sub |

## Startup

```bash
cd apps/social-service
bun run start:dev
```

## See also

- [Wiki: social-service](../../docs/wiki/services/social-service.md) - Full API, env vars, encryption model
- [Wiki: Cotisations](../../docs/wiki/cotisations.md) - Membership dues model
- [Wiki: Payments module](../../docs/wiki/frontend/modules/payments.md) - Payment delegation
